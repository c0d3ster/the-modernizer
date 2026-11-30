#!/usr/bin/env tsx
// Market discovery pipeline per docs/market-discovery.md "Full Programmatic Pipeline".
// Stage 1: Google Places API (New) Text Search per business type, paginated up to 3 pages.
// Phone and address come back in the same call via the field mask, so there is no separate
// Place Details step.
// Stage 2: dedup by place_id, then route by website presence / review count / known chain.
// Stage 3: fetch each continuing candidate's homepage (plain GET, no JS) and compute the
// static sub-score, including SSL and Wayback staleness.
// Stage 4: PageSpeed Insights categories and build-quality audits when PSI_API_KEY is set, plus
// the visual score (headless browser screenshots judged by Claude) when ANTHROPIC_API_KEY is set.
// Stage 5: rank by the composite score ascending and write candidates.csv.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Command } from 'commander'
import { staticFetch } from '@modernizer/crawler'
import type { StaticFetchResult } from '@modernizer/crawler'
import {
  computeFinalScore,
  computeStaleness,
  computeStaticScore,
  computeStaticV2,
  createRateLimiter,
  createVisualScorer,
  detectPlatforms,
  fetchCdxSnapshots,
  fetchPsiScore,
} from '@modernizer/discovery'
import type {
  CdxSnapshot,
  FinalScoreSignal,
  PsiScoreResult,
  StalenessSource,
  StaticScoreResult,
  StaticV2Result,
  VisualOutcome,
} from '@modernizer/discovery'
import { CANDIDATE_SCORE_COLUMNS, CSV_LIST_SEPARATOR, parseCsvRecords } from '@modernizer/schema'
import type { DetectedProjectFeature, SearchArea } from '@modernizer/schema'
import { z } from 'zod'

const PLACES_TEXT_SEARCH_ENDPOINT = 'https://places.googleapis.com/v1/places:searchText'

// Places API (New) requires a field mask; only the listed fields are returned (and billed).
// `nextPageToken` must be in the mask or pagination silently stops after page 1.
const PLACES_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.websiteUri',
  'places.userRatingCount',
  'places.rating',
  'places.nationalPhoneNumber',
  'places.formattedAddress',
  // Map pins for the lead map; same Text Search call, no extra request
  'places.location',
  'nextPageToken',
].join(',')

// Courtesy delay between page requests for a single query.
const PAGE_DELAY_MS = 250
const PAGE_SIZE = 20
const MAX_PAGES_PER_QUERY = 3
const MIN_REVIEW_COUNT = 5
const MAX_REVIEW_COUNT = 500

const textSearchRateLimit = createRateLimiter(PAGE_DELAY_MS)

// Per docs/market-discovery.md Method P1 query templates.
export const DEFAULT_BUSINESS_TYPES = [
  'restaurant',
  'plumber',
  'hvac contractor',
  'auto body shop',
  'chiropractor',
  'dentist',
  'personal injury attorney',
  'veterinarian',
  'landscaper',
]

// Starter list of common national/regional chains, matched case-insensitively as a
// substring of the business name. The doc gives no algorithm beyond two examples
// (Domino's, Jiffy Lube) — this is a starting point to expand as more chains turn up
// in real results, not an exhaustive list.
const KNOWN_CHAINS = [
  "domino's",
  'jiffy lube',
  'pizza hut',
  "papa john's",
  'subway',
  "mcdonald's",
  'starbucks',
  'great clips',
  'supercuts',
  'sport clips',
  'h&r block',
  'valvoline',
  'midas',
  'firestone',
  'aamco',
  'meineke',
  'les schwab',
  'taco bell',
  'burger king',
  "wendy's",
  'chipotle',
  'panera bread',
]

export const isKnownChain = (name: string): boolean => {
  const lower = name.toLowerCase()
  return KNOWN_CHAINS.some((chain) => lower.includes(chain))
}

export interface DiscoveryConfig {
  // city and state label every output row, even when the queries are split by ZIP
  city: string
  state: string
  businessTypes: string[]
  // One query per business type per ZIP; omitted = one city-wide query per type
  zips?: string[]
}

export const buildPlacesQuery = (
  businessType: string,
  config: Pick<DiscoveryConfig, 'city' | 'state'>,
  zip?: string
): string => `${businessType} ${zip ?? config.city} ${config.state}`

const ZIP_PATTERN = /^\d{5}$/

// Parses the comma-separated --zips value, rejecting anything that isn't a 5-digit ZIP.
export const parseZips = (value: string): string[] => {
  const zips = value.split(',').map((zip) => zip.trim())
  const invalid = zips.filter((zip) => !ZIP_PATTERN.test(zip))
  if (invalid.length) {
    throw new Error(`--zips must be comma-separated 5-digit ZIPs, got: ${invalid.map((zip) => `"${zip}"`).join(', ')}`)
  }
  return [...new Set(zips)]
}

export interface PlacesFetchOptions {
  apiKey?: string
  fetchImpl?: typeof fetch
  // Called once per Places request, for the request count
  onRequest?: () => void
}

// Untrusted external API boundary — validated rather than cast, matching psi-score.ts's
// PsiResponseSchema pattern. `websiteUri` is what routes a result to greenfield vs.
// continuing, so it deliberately stays optional rather than defaulting to a string.
const PlacesTextSearchPlaceSchema = z.object({
  id: z.string(),
  displayName: z.object({ text: z.string() }),
  websiteUri: z.string().optional(),
  userRatingCount: z.number().optional(),
  rating: z.number().optional(),
  nationalPhoneNumber: z.string().optional(),
  formattedAddress: z.string().optional(),
  location: z.object({ latitude: z.number(), longitude: z.number() }).optional(),
})

// `places` is omitted entirely (not an empty array) when a query has no matches.
const PlacesTextSearchResponseSchema = z.object({
  places: z.array(PlacesTextSearchPlaceSchema).optional(),
  nextPageToken: z.string().optional(),
})

export interface RawPlaceResult {
  placeId: string
  name: string
  website: string | null
  reviewCount: number
  rating: number | null
  phone: string
  address: string
  latitude: number | null
  longitude: number | null
}

const mapTextSearchPlace = (
  place: z.infer<typeof PlacesTextSearchPlaceSchema>
): RawPlaceResult => ({
  placeId: place.id,
  name: place.displayName.text,
  website: place.websiteUri ?? null,
  reviewCount: place.userRatingCount ?? 0,
  rating: place.rating ?? null,
  phone: place.nationalPhoneNumber ?? '',
  address: place.formattedAddress ?? '',
  latitude: place.location?.latitude ?? null,
  longitude: place.location?.longitude ?? null,
})

const fetchTextSearchPage = async (
  query: string,
  pageToken: string | undefined,
  { apiKey, fetchImpl = fetch, onRequest }: PlacesFetchOptions
): Promise<{ results: RawPlaceResult[]; nextPageToken: string | null }> => {
  if (!apiKey) throw new Error('GOOGLE_PLACES_API_KEY is not set')

  // textQuery is re-sent with every page; Google requires the same query params as the
  // request that issued the token.
  const response = await fetchImpl(PLACES_TEXT_SEARCH_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': PLACES_FIELD_MASK,
    },
    body: JSON.stringify({
      textQuery: query,
      pageSize: PAGE_SIZE,
      ...(pageToken ? { pageToken } : {}),
    }),
    signal: AbortSignal.timeout(30000),
  })
  // Counted once Google answers, so a request that never arrived isn't counted as billed
  onRequest?.()
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300)
    throw new Error(`Places Text Search HTTP ${response.status}: ${detail}`)
  }

  const json: unknown = await response.json()
  const parsed = PlacesTextSearchResponseSchema.parse(json)

  return {
    results: (parsed.places ?? []).map(mapTextSearchPlace),
    nextPageToken: parsed.nextPageToken ?? null,
  }
}

export interface QueryPages {
  results: RawPlaceResult[]
  // A next page token remained after the last allowed page: the query has more results
  // than it returned and needs a finer split
  truncated: boolean
}

// Requests up to MAX_PAGES_PER_QUERY pages (60 results) for a single query, rate-limited
// with a small delay between pages. An empty page ends paging even if it carries a token,
// so a narrow (e.g. per-ZIP) query doesn't pay for pages that can't hold results.
export const fetchAllPagesForQuery = async (
  query: string,
  options: PlacesFetchOptions
): Promise<QueryPages> => {
  const results: RawPlaceResult[] = []
  let pageToken: string | undefined
  let pagesFetched = 0

  do {
    await textSearchRateLimit()
    const page = await fetchTextSearchPage(query, pageToken, options)
    results.push(...page.results)
    pageToken = page.results.length ? (page.nextPageToken ?? undefined) : undefined
    pagesFetched += 1
  } while (pageToken && pagesFetched < MAX_PAGES_PER_QUERY)

  return { results, truncated: Boolean(pageToken) }
}

export const dedupeByPlaceId = <T extends { placeId: string }>(records: T[]): T[] => {
  const seen = new Set<string>()
  const deduped: T[] = []
  for (const record of records) {
    if (seen.has(record.placeId)) continue
    seen.add(record.placeId)
    deduped.push(record)
  }
  return deduped
}

export interface RawPlaceResultWithVertical extends RawPlaceResult {
  vertical: string
}

export interface Stage2Routing {
  continuing: RawPlaceResultWithVertical[]
  greenfield: RawPlaceResultWithVertical[]
  // Has-website results dropped for a known chain or out-of-bounds review count
  filteredCount: number
}

// Per docs/market-discovery.md Stage 2: no-website results route straight to greenfield,
// unconditionally — the doc's flowchart only applies the review_count and chain filters
// on the has-website branch.
export const routeStage2 = (records: RawPlaceResultWithVertical[]): Stage2Routing => {
  const continuing: RawPlaceResultWithVertical[] = []
  const greenfield: RawPlaceResultWithVertical[] = []
  let filteredCount = 0

  for (const record of records) {
    if (!record.website) {
      greenfield.push(record)
      continue
    }
    const outOfBounds = record.reviewCount < MIN_REVIEW_COUNT || record.reviewCount > MAX_REVIEW_COUNT
    if (outOfBounds || isKnownChain(record.name)) {
      filteredCount += 1
      continue
    }
    continuing.push(record)
  }

  return { continuing, greenfield, filteredCount }
}

// The full Stage 1 record per the doc, preserved (not trimmed to name/website/place_id/
// review_count) so candidates.csv and #9's outreach package have phone/address/
// city/state available.
export interface ContinuingCandidate {
  name: string
  website: string
  placeId: string
  reviewCount: number
  // Google's star average; null when unrated, or in handoff files written before it was kept
  rating: number | null
  phone: string
  address: string
  city: string
  state: string
  // Business type of the Places query that found it, e.g. "plumber"
  vertical: string
  // From Places; null for handoff files written before coordinates were kept
  latitude: number | null
  longitude: number | null
}

// Matches the doc's greenfield-leads.csv schema exactly:
// business_name, phone, address, city, state, vertical, review_count, rating, place_id,
// latitude, longitude.
export interface GreenfieldLead {
  businessName: string
  phone: string
  address: string
  city: string
  state: string
  vertical: string
  reviewCount: number
  rating: number | null
  placeId: string
  latitude: number | null
  longitude: number | null
}

// One Places query's coverage; `area` is the ZIP it searched, or the city when unsplit
export interface QueryCoverage {
  query: string
  vertical: string
  area: string
  resultCount: number
  truncated: boolean
}

export interface DiscoveryResult {
  continuing: ContinuingCandidate[]
  greenfield: GreenfieldLead[]
  // Places Text Search requests made (each one is billed)
  placesRequests: number
  // Successful queries only; a failed query is logged, skipped and listed in failedQueries
  queries: QueryCoverage[]
  // Queries that errored, so their results are missing from the run
  failedQueries: string[]
  // Raw results across all queries, then after dedupe, then dropped by Stage 2's filters
  foundCount: number
  dedupedCount: number
  filteredCount: number
}

export const runDiscovery = async (
  config: DiscoveryConfig,
  options: PlacesFetchOptions = {}
): Promise<DiscoveryResult> => {
  const apiKey = options.apiKey ?? process.env['GOOGLE_PLACES_API_KEY']
  if (!apiKey) {
    throw new Error(
      'GOOGLE_PLACES_API_KEY is not set. Set it in the environment to run discovery against the live Places API (New).'
    )
  }
  let placesRequests = 0
  const fetchOptions: PlacesFetchOptions = {
    ...options,
    apiKey,
    onRequest: (): void => {
      placesRequests += 1
      options.onRequest?.()
    },
  }

  const allRaw: RawPlaceResultWithVertical[] = []
  const queries: QueryCoverage[] = []
  const failedQueries: string[] = []
  const areas: (string | undefined)[] = config.zips?.length ? config.zips : [undefined]

  for (const businessType of config.businessTypes) {
    for (const zip of areas) {
      const query = buildPlacesQuery(businessType, config, zip)
      try {
        const { results, truncated } = await fetchAllPagesForQuery(query, fetchOptions)
        allRaw.push(...results.map((result) => ({ ...result, vertical: businessType })))
        queries.push({ query, vertical: businessType, area: zip ?? config.city, resultCount: results.length, truncated })
      } catch (err) {
        failedQueries.push(query)
        process.stderr.write(
          `Skipping query "${query}": ${err instanceof Error ? err.message : String(err)}\n`
        )
      }
    }
  }

  // Neighboring ZIPs overlap, so the same place can come back from several queries
  const deduped = dedupeByPlaceId(allRaw)
  const { continuing: continuingRaw, greenfield: greenfieldRaw, filteredCount } = routeStage2(deduped)

  const continuing = continuingRaw.map(
    (record): ContinuingCandidate => ({
      name: record.name,
      website: record.website ?? '',
      placeId: record.placeId,
      reviewCount: record.reviewCount,
      rating: record.rating,
      phone: record.phone,
      address: record.address,
      city: config.city,
      state: config.state,
      vertical: record.vertical,
      latitude: record.latitude,
      longitude: record.longitude,
    })
  )

  const greenfield = greenfieldRaw.map(
    (record): GreenfieldLead => ({
      businessName: record.name,
      phone: record.phone,
      address: record.address,
      city: config.city,
      state: config.state,
      vertical: record.vertical,
      reviewCount: record.reviewCount,
      rating: record.rating,
      placeId: record.placeId,
      latitude: record.latitude,
      longitude: record.longitude,
    })
  )

  return {
    continuing,
    greenfield,
    placesRequests,
    queries,
    failedQueries,
    foundCount: allRaw.length,
    dedupedCount: deduped.length,
    filteredCount,
  }
}

const csvEscape = (value: string | number | boolean): string => {
  const str = String(value)
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
}

const toCsvRow = (values: (string | number | boolean)[]): string =>
  values.map(csvEscape).join(',')

const GREENFIELD_CSV_HEADER = [
  'business_name',
  'phone',
  'address',
  'city',
  'state',
  'vertical',
  'review_count',
  'rating',
  'place_id',
  'latitude',
  'longitude',
]

export const greenfieldLeadsToCsv = (leads: GreenfieldLead[]): string => {
  const rows = leads.map((lead) =>
    toCsvRow([
      lead.businessName,
      lead.phone,
      lead.address,
      lead.city,
      lead.state,
      lead.vertical,
      lead.reviewCount,
      lead.rating ?? '',
      lead.placeId,
      lead.latitude ?? '',
      lead.longitude ?? '',
    ])
  )
  return [toCsvRow(GREENFIELD_CSV_HEADER), ...rows].join('\n') + '\n'
}

export const writeGreenfieldCsv = async (leads: GreenfieldLead[], filePath: string): Promise<void> => {
  await writeFile(filePath, greenfieldLeadsToCsv(leads), 'utf-8')
}

// ---------------------------------------------------------------------------
// Stages 3-5: score continuing candidates and output the ranked candidates.csv
// ---------------------------------------------------------------------------

// PSI dominates wall-clock time (several seconds up to ~60s per URL), so candidates are
// scored a few at a time. Wayback CDX calls stay at 1 req/sec regardless, via the
// module-level rate limiter in @modernizer/discovery's fetchCdxSnapshots.
const DEFAULT_SCORING_CONCURRENCY = 4

export interface HomepageFetch {
  html: string
  url: string
  noSsl: boolean
}

const withScheme = (url: string): string => (/^https?:\/\//i.test(url) ? url : `https://${url}`)

/**
 * Fetches a candidate's homepage, probing https first so `no_ssl` can be detected per the
 * doc ("https:// fetch fails or returns a cert error"). Falls back to http so the other
 * signals can still be scored on a site with no SSL. If the http fetch redirects back to
 * https, SSL does work and only the first probe failed, so `noSsl` stays false.
 * Returns null when neither fetch yields usable HTML (unreachable, non-2xx, or a page too
 * thin for staticFetch's visible-text threshold).
 */
export const fetchHomepage = async (
  website: string,
  fetchPage: (url: string) => Promise<StaticFetchResult | null> = staticFetch
): Promise<HomepageFetch | null> => {
  const httpsUrl = withScheme(website).replace(/^http:\/\//i, 'https://')

  const httpsResult = await fetchPage(httpsUrl)
  if (httpsResult) {
    return { html: httpsResult.html, url: httpsResult.finalUrl, noSsl: false }
  }

  const httpResult = await fetchPage(httpsUrl.replace(/^https:\/\//i, 'http://'))
  if (!httpResult) return null

  return {
    html: httpResult.html,
    url: httpResult.finalUrl,
    noSsl: !/^https:\/\//i.test(httpResult.finalUrl),
  }
}

// Places website URIs often carry tracking params (e.g. `?utm_source=gmb`), and Wayback
// indexes by exact URL, so staleness is looked up on host + path only.
export const toWaybackLookupUrl = (url: string): string => {
  try {
    const { host, pathname } = new URL(url)
    return `${host}${pathname === '/' ? '' : pathname}`
  } catch {
    return url
  }
}

export interface ScoredCandidate extends ContinuingCandidate {
  // Composite (docs/market-discovery.md "Final score formula"); lower = better prospect
  score: number
  pitch: boolean
  // Composite signals that were unavailable for this site
  missing: FinalScoreSignal[]
  psiAvailable: boolean
  staticScore: StaticScoreResult
  staticV2: StaticV2Result
  lastChanged: string | null
  stalenessSource: StalenessSource
  psi: PsiScoreResult | null
  visual: VisualOutcome | null
  // From the browser inspection; platform falls back to the static homepage HTML without one
  platform: string[]
  detectedFeatures: DetectedProjectFeature[]
}

export interface ScoringOptions {
  fetchPage?: (url: string) => Promise<StaticFetchResult | null>
  fetchSnapshots?: (url: string) => Promise<CdxSnapshot[]>
  fetchPsi?: (url: string) => Promise<PsiScoreResult | null>
  // Screenshots the site and scores it with Claude; omitted = no visual score
  scoreVisual?: (url: string, slug: string) => Promise<VisualOutcome | null>
  concurrency?: number
  now?: Date
  onProgress?: (event: ScoringProgress) => void
}

export interface ScoringProgress {
  candidate: ContinuingCandidate
  completed: number
  total: number
  scored: ScoredCandidate | null
}

export interface ScoringResult {
  // Sorted by score ascending: lowest score = best modernization prospect.
  ranked: ScoredCandidate[]
  // Candidates whose homepage couldn't be fetched at all, so they have no score.
  unreachable: ContinuingCandidate[]
}

// File-name-safe screenshot prefix, e.g. "Brant Plumbing & Heating" -> "brant-plumbing-heating"
export const candidateSlug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'site'

export const scoreCandidate = async (
  candidate: ContinuingCandidate,
  {
    fetchPage = staticFetch,
    fetchSnapshots = fetchCdxSnapshots,
    fetchPsi = fetchPsiScore,
    scoreVisual,
    now = new Date(),
  }: ScoringOptions = {}
): Promise<ScoredCandidate | null> => {
  // Stage 3: plain GET + static signals (SSL, viewport, staleness, etc.)
  const homepage = await fetchHomepage(candidate.website, fetchPage)
  if (!homepage) return null

  const staleness = await computeStaleness(toWaybackLookupUrl(homepage.url), homepage.html, {
    fetchSnapshots,
    now,
  })
  const staticScore = computeStaticScore({
    html: homepage.html,
    noSsl: homepage.noSsl,
    stalenessWeight: staleness.stalenessWeight,
  })

  const staticV2 = computeStaticV2({ html: homepage.html, now })

  // Stage 4: PSI and the visual score run side by side. Both return null when unavailable.
  const [psi, visual] = await Promise.all([fetchPsi(homepage.url), scoreVisual ? scoreVisual(homepage.url, candidateSlug(candidate.name)) : null])
  const final = computeFinalScore({ visual: visual?.points ?? null, staticScore: staticV2.score, psiScore: psi })

  return {
    ...candidate,
    score: final.score,
    pitch: final.pitch,
    missing: final.missing,
    psiAvailable: final.psiAvailable,
    staticScore,
    staticV2,
    lastChanged: staleness.lastChanged,
    stalenessSource: staleness.source,
    psi,
    visual,
    platform: visual?.platform.length ? visual.platform : detectPlatforms(homepage.html),
    detectedFeatures: visual?.detectedFeatures ?? [],
  }
}

const mapWithConcurrency = async <T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = []
  // One shared iterator: each worker pulls the next [index, item] pair, so no index math
  // or element casts are needed.
  const queue = items.entries()

  const worker = async (): Promise<void> => {
    for (const [index, item] of queue) {
      results[index] = await fn(item)
    }
  }

  const workerCount = Math.max(1, Math.min(limit, items.length))
  await Promise.all(Array.from({ length: workerCount }, worker))
  return results
}

// Stage 5 ordering. Array.prototype.sort is stable, so ties keep discovery order.
export const rankCandidates = (candidates: ScoredCandidate[]): ScoredCandidate[] =>
  [...candidates].sort((a, b) => a.score - b.score)

export const scoreCandidates = async (
  candidates: ContinuingCandidate[],
  options: ScoringOptions = {}
): Promise<ScoringResult> => {
  const { concurrency = DEFAULT_SCORING_CONCURRENCY, onProgress } = options
  let completed = 0

  const results = await mapWithConcurrency(candidates, concurrency, async (candidate) => {
    const scored = await scoreCandidate(candidate, options)
    completed++
    onProgress?.({ candidate, completed, total: candidates.length, scored })
    return { candidate, scored }
  })

  const scored = results.flatMap(({ scored }) => (scored ? [scored] : []))
  const unreachable = results.flatMap(({ candidate, scored }) => (scored ? [] : [candidate]))

  return { ranked: rankCandidates(scored), unreachable }
}

// Column order per docs/market-discovery.md "Output Format" > candidates.csv, shared with
// the report and outreach via @modernizer/schema's CandidateScore contract.
export const CANDIDATES_CSV_HEADER = CANDIDATE_SCORE_COLUMNS

const roundScore = (value: number): number => Math.round(value * 10) / 10

const buildCandidateNotes = (candidate: ScoredCandidate): string => {
  const parts = candidate.staticScore.notes ? [candidate.staticScore.notes] : []
  if (candidate.stalenessSource === 'copyright-fallback') {
    parts.push('staleness: copyright fallback (no Wayback data)')
  }
  if (!candidate.psiAvailable) parts.push('psi: unavailable')
  if ((candidate.visual?.points ?? null) === null) parts.push('visual: unavailable')
  if (candidate.missing.length) parts.push(`composite without: ${candidate.missing.join(' ')}`)
  return parts.join(', ')
}

const orEmpty = (value: number | null | undefined): number | '' => (value === null || value === undefined ? '' : roundScore(value))

export const candidatesToCsv = (candidates: ScoredCandidate[]): string => {
  const rows = candidates.map((candidate) => {
    const { staticScore, staticV2, psi } = candidate
    return toCsvRow([
      candidate.name,
      candidate.phone,
      candidate.address,
      candidate.city,
      candidate.state,
      candidate.website,
      roundScore(candidate.score),
      staticScore.noSsl,
      staticScore.noViewport,
      candidate.lastChanged ?? '',
      staticScore.oldJquery,
      staticScore.oldWpTheme,
      staticScore.noOgTags,
      staticScore.tableLayout,
      staticScore.ieCompatible,
      roundScore(staticScore.score),
      psi ? roundScore(psi.score) : '',
      psi ? roundScore(psi.performance) : '',
      psi ? roundScore(psi.seo) : '',
      psi ? roundScore(psi.accessibility) : '',
      buildCandidateNotes(candidate),
      candidate.vertical,
      orEmpty(candidate.visual?.points),
      roundScore(staticV2.score),
      staticV2.copyrightYearsBehind ?? '',
      staticV2.noSrcset,
      staticV2.inlineStyles,
      orEmpty(psi?.bestPractices),
      orEmpty(psi?.code),
      candidate.pitch,
      candidate.latitude ?? '',
      candidate.longitude ?? '',
      candidate.platform.join(CSV_LIST_SEPARATOR),
      candidate.detectedFeatures.map((f) => f.label).join(CSV_LIST_SEPARATOR),
      candidate.placeId,
      candidate.reviewCount,
      candidate.rating ?? '',
    ])
  })
  return [toCsvRow([...CANDIDATES_CSV_HEADER]), ...rows].join('\n') + '\n'
}

// Full detected features per place_id, next to candidates.csv (which only has their labels)
export const inspectionsToJson = (candidates: ScoredCandidate[]): string =>
  JSON.stringify(Object.fromEntries(candidates.map((c) => [c.placeId, c.detectedFeatures])), null, 2) + '\n'

export const writeInspectionsJson = async (candidates: ScoredCandidate[], filePath: string): Promise<void> => {
  await writeFile(filePath, inspectionsToJson(candidates), 'utf-8')
}

export const writeCandidatesCsv = async (
  candidates: ScoredCandidate[],
  filePath: string
): Promise<void> => {
  await writeFile(filePath, candidatesToCsv(candidates), 'utf-8')
}

// Candidates whose homepage couldn't be fetched get no score, but they are not dropped
// silently: they are written to unreachable.csv for manual review (a dead or broken site
// can be an even better modernization prospect than a low-scoring one).
export const UNREACHABLE_CSV_HEADER = [
  'business_name',
  'phone',
  'address',
  'city',
  'state',
  'url',
  'review_count',
  'place_id',
  'latitude',
  'longitude',
  'vertical',
  'rating',
] as const

export const unreachableToCsv = (candidates: ContinuingCandidate[]): string => {
  const rows = candidates.map((candidate) =>
    toCsvRow([
      candidate.name,
      candidate.phone,
      candidate.address,
      candidate.city,
      candidate.state,
      candidate.website,
      candidate.reviewCount,
      candidate.placeId,
      candidate.latitude ?? '',
      candidate.longitude ?? '',
      candidate.vertical,
      candidate.rating ?? '',
    ])
  )
  return [toCsvRow([...UNREACHABLE_CSV_HEADER]), ...rows].join('\n') + '\n'
}

export const writeUnreachableCsv = async (
  candidates: ContinuingCandidate[],
  filePath: string
): Promise<void> => {
  await writeFile(filePath, unreachableToCsv(candidates), 'utf-8')
}

// ---------------------------------------------------------------------------
// Run summary: the coverage funnel per docs/prd/lead-map.md "Run coverage"
// ---------------------------------------------------------------------------

// Field names match DiscoveryRunExport.coverage. The Places counts are null on a
// --from-candidates run, which skips Stages 1-2.
export interface RunCoverage {
  foundCount: number | null
  dedupedCount: number | null
  filteredCount: number | null
  skippedKnownCount: number
  scoredCount: number
  unreachableCount: number
  pitchCount: number
  truncatedQueries: string[] | null
  // Queries that errored; a run with any is incomplete, and push-run refuses it by default
  failedQueries: string[] | null
}

export interface RunSummary {
  city: string | null
  state: string | null
  area: SearchArea | null
  ranAt: string
  coverage: RunCoverage
  queries: QueryCoverage[] | null
}

export interface RunSummaryInput {
  // Stages 1-2; omitted on --from-candidates
  discovery?: { config: DiscoveryConfig; result: DiscoveryResult }
  // Labels city/state when there is no discovery config
  candidates: ContinuingCandidate[]
  // Dropped by the known-lead filters before scoring; default 0
  skippedKnownCount?: number
  scoring: ScoringResult
  ranAt: Date
}

export const RUN_SUMMARY_FILE = 'run-summary.json'

export const buildRunSummary = ({
  discovery,
  candidates,
  skippedKnownCount = 0,
  scoring,
  ranAt,
}: RunSummaryInput): RunSummary => {
  const scoringCounts = {
    skippedKnownCount,
    scoredCount: scoring.ranked.length,
    unreachableCount: scoring.unreachable.length,
    pitchCount: scoring.ranked.filter((candidate) => candidate.pitch).length,
  }

  if (!discovery) {
    return {
      city: candidates[0]?.city ?? null,
      state: candidates[0]?.state ?? null,
      area: null,
      ranAt: ranAt.toISOString(),
      coverage: {
        foundCount: null,
        dedupedCount: null,
        filteredCount: null,
        ...scoringCounts,
        truncatedQueries: null,
        failedQueries: null,
      },
      queries: null,
    }
  }

  const { config, result } = discovery
  return {
    city: config.city,
    state: config.state,
    area: config.zips?.length
      ? { kind: 'zips', zips: config.zips }
      : { kind: 'city', city: config.city, state: config.state },
    ranAt: ranAt.toISOString(),
    coverage: {
      foundCount: result.foundCount,
      dedupedCount: result.dedupedCount,
      filteredCount: result.filteredCount,
      ...scoringCounts,
      truncatedQueries: result.queries.filter((query) => query.truncated).map((query) => query.query),
      failedQueries: result.failedQueries,
    },
    queries: result.queries,
  }
}

export const formatRunFunnel = ({ coverage }: RunSummary): string => {
  const count = (value: number | null): string => (value === null ? '-' : String(value))
  const funnel =
    `Funnel: found ${count(coverage.foundCount)}, deduped ${count(coverage.dedupedCount)}, ` +
    `filtered ${count(coverage.filteredCount)}, skippedKnown ${coverage.skippedKnownCount}, ` +
    `scored ${coverage.scoredCount}, unreachable ${coverage.unreachableCount}, pitch ${coverage.pitchCount}\n`
  const listed = (heading: string, queries: string[] | null): string =>
    queries?.length ? `${heading}:\n` + queries.map((query) => `  ${query}\n`).join('') : ''
  return (
    funnel +
    listed('Truncated queries (hit the 60-result cap, need a finer split)', coverage.truncatedQueries) +
    listed('Failed queries (results missing from this run, re-run them)', coverage.failedQueries)
  )
}

export const writeRunSummary = async (summary: RunSummary, outDir: string): Promise<string> => {
  const filePath = path.join(outDir, RUN_SUMMARY_FILE)
  await writeFile(filePath, JSON.stringify(summary, null, 2) + '\n', 'utf-8')
  return filePath
}

// Validates the interim continuing-candidates.json handoff file (written by a previous
// Stage 1-2 run) before scoring it, so a stale or hand-edited file fails loudly.
const ContinuingCandidatesFileSchema = z.array(
  z.object({
    name: z.string(),
    website: z.string().min(1),
    placeId: z.string(),
    reviewCount: z.number(),
    // Files written before the rating was kept have no field
    rating: z.number().nullable().default(null),
    phone: z.string(),
    address: z.string(),
    city: z.string(),
    state: z.string(),
    // Files written before the vertical was kept have no field
    vertical: z.string().default(''),
    // Nor coordinates, before they were kept
    latitude: z.number().min(-90).max(90).nullable().default(null),
    longitude: z.number().min(-180).max(180).nullable().default(null),
  })
)

export const readContinuingCandidates = async (
  filePath: string
): Promise<ContinuingCandidate[]> => {
  const json: unknown = JSON.parse(await readFile(filePath, 'utf-8'))
  return ContinuingCandidatesFileSchema.parse(json)
}

// ---------------------------------------------------------------------------
// Known-lead skipping per docs/prd/lead-map.md "Known leads"
// ---------------------------------------------------------------------------

// Returns the place_ids among `placeIds` to skip. Batch-shaped and async so the c0d3ster
// known-leads lookup can run as another filter next to the local --skip-seen one.
export type KnownLeadFilter = (placeIds: string[]) => Promise<Set<string>>

export const CANDIDATES_FILE = 'candidates.csv'
export const CONTINUING_CANDIDATES_FILE = 'continuing-candidates.json'
export const GREENFIELD_LEADS_FILE = 'greenfield-leads.csv'
export const UNREACHABLE_FILE = 'unreachable.csv'
export const INSPECTIONS_FILE = 'inspections.json'

const isNotFound = (err: unknown): boolean => err instanceof Error && 'code' in err && err.code === 'ENOENT'

// null when the file doesn't exist; any other read or parse failure throws
const readIfPresent = async (filePath: string, read: (filePath: string) => Promise<string[]>): Promise<string[] | null> => {
  try {
    return await read(filePath)
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

const csvPlaceIdReader =
  ({ required }: { required: boolean }) =>
  async (filePath: string): Promise<string[]> => {
    const [header, ...rows] = parseCsvRecords(await readFile(filePath, 'utf-8'))
    const column = header?.indexOf('place_id') ?? -1
    if (column === -1) {
      if (!required) return []
      throw new Error(`${filePath} has no place_id column`)
    }
    return rows.flatMap((cells) => {
      const placeId = cells[column]
      return placeId ? [placeId] : []
    })
  }

const readCsvPlaceIds = csvPlaceIdReader({ required: true })
// candidates.csv files written before place_id was a column have nothing to match on
const readCandidatesCsvPlaceIds = csvPlaceIdReader({ required: false })

const readJsonPlaceIds = async (filePath: string): Promise<string[]> =>
  (await readContinuingCandidates(filePath)).map(({ placeId }) => placeId)

const fileExists = async (filePath: string): Promise<boolean> => {
  try {
    await stat(filePath)
    return true
  } catch (err) {
    if (isNotFound(err)) return false
    throw err
  }
}

// continuing-candidates.json is written before scoring starts, so a run that crashed partway has
// candidates in it that were never scored. It only counts once the run finished, which
// run-summary.json or candidates.csv (both written after scoring) shows.
const isFinishedRun = async (dir: string): Promise<boolean> =>
  (await fileExists(path.join(dir, RUN_SUMMARY_FILE))) || (await fileExists(path.join(dir, CANDIDATES_FILE)))

// Every place_id in the given run folders' outputs. A folder that is missing, or holds
// none of the output files, is an error rather than a silent no-op.
export const loadSeenPlaceIds = async (dirs: string[]): Promise<Set<string>> => {
  const seen = new Set<string>()
  for (const dir of dirs) {
    const dirStat = await stat(dir).catch((err: unknown) => {
      if (isNotFound(err)) return null
      throw err
    })
    if (!dirStat?.isDirectory()) throw new Error(`--skip-seen: ${dir} is not a directory`)

    const finished = await isFinishedRun(dir)
    const found = await Promise.all([
      finished ? readIfPresent(path.join(dir, CONTINUING_CANDIDATES_FILE), readJsonPlaceIds) : null,
      readIfPresent(path.join(dir, CANDIDATES_FILE), readCandidatesCsvPlaceIds),
      readIfPresent(path.join(dir, GREENFIELD_LEADS_FILE), readCsvPlaceIds),
      readIfPresent(path.join(dir, UNREACHABLE_FILE), readCsvPlaceIds),
    ])
    if (found.every((placeIds) => placeIds === null)) {
      const unfinished = !finished && (await fileExists(path.join(dir, CONTINUING_CANDIDATES_FILE)))
      throw new Error(
        unfinished
          ? `--skip-seen: ${dir} never finished scoring (no ${RUN_SUMMARY_FILE} or ${CANDIDATES_FILE}), so its ` +
              `${CONTINUING_CANDIDATES_FILE} isn't trusted; finish it with --from-candidates first`
          : `--skip-seen: ${dir} has none of ${CONTINUING_CANDIDATES_FILE}, ${CANDIDATES_FILE}, ` +
              `${GREENFIELD_LEADS_FILE}, ${UNREACHABLE_FILE}`
      )
    }
    for (const placeId of found.flatMap((placeIds) => placeIds ?? [])) seen.add(placeId)
  }
  return seen
}

export const createSeenLeadFilter = async (dirs: string[]): Promise<KnownLeadFilter> => {
  const seen = await loadSeenPlaceIds(dirs)
  return async (placeIds): Promise<Set<string>> => new Set(placeIds.filter((placeId) => seen.has(placeId)))
}

export interface KnownLeadSkip {
  candidates: ContinuingCandidate[]
  skippedKnownCount: number
}

// Drops every candidate any filter flags as known
export const skipKnownLeads = async (
  candidates: ContinuingCandidate[],
  filters: KnownLeadFilter[]
): Promise<KnownLeadSkip> => {
  const placeIds = candidates.map(({ placeId }) => placeId)
  const known = await Promise.all(filters.map((filter) => filter(placeIds)))
  const kept = candidates.filter(({ placeId }) => !known.some((skip) => skip.has(placeId)))
  return { candidates: kept, skippedKnownCount: candidates.length - kept.length }
}

interface CliOptions {
  city?: string
  state?: string
  types?: string
  zips?: string
  outDir: string
  fromCandidates?: string
  skipSeen?: string[]
  concurrency: string
  // commander turns --no-visual into visual: false
  visual: boolean
}

const program = new Command()

program
  .name('discover-candidates')
  .description(
    'Market-discovery pipeline (see docs/market-discovery.md): Google Places (New) search, dedup, and filter, then static + PSI scoring into a ranked candidates.csv'
  )
  .option('--city <city>', 'City to search (required unless --from-candidates)')
  .option('--state <state>', 'State to search, e.g. TX (required unless --from-candidates)')
  .option('--types <types>', "Comma-separated business types (default: the doc's target verticals)")
  .option(
    '--zips <zips>',
    'Comma-separated 5-digit ZIPs; runs one query per business type per ZIP (--city/--state still label the rows)'
  )
  .option('--out-dir <dir>', 'Directory to write output files to', '.')
  .option(
    '--from-candidates <path>',
    'Skip Stages 1-2 and score a continuing-candidates.json from a previous run (no Places API cost)'
  )
  .option(
    '--skip-seen <dirs...>',
    `Earlier run folders; candidates whose place_id is in their ${CONTINUING_CANDIDATES_FILE}, ${GREENFIELD_LEADS_FILE} or ${UNREACHABLE_FILE} are not scored again`
  )
  .option('--concurrency <n>', 'Candidates scored in parallel', String(DEFAULT_SCORING_CONCURRENCY))
  .option('--no-visual', 'Skip the visual score (no browser, no Claude cost); the composite uses the other signals')

interface LoadedCandidates {
  candidates: ContinuingCandidate[]
  discovery?: RunSummaryInput['discovery']
}

const loadCandidates = async (
  opts: CliOptions
): Promise<LoadedCandidates> => {
  if (opts.fromCandidates) return { candidates: await readContinuingCandidates(opts.fromCandidates) }

  if (!opts.city || !opts.state) {
    throw new Error('--city and --state are required unless --from-candidates is given')
  }

  const config: DiscoveryConfig = {
    city: opts.city,
    state: opts.state,
    businessTypes: opts.types
      ? opts.types.split(',').map((type) => type.trim())
      : DEFAULT_BUSINESS_TYPES,
    ...(opts.zips ? { zips: parseZips(opts.zips) } : {}),
  }

  const result = await runDiscovery(config)
  const { continuing, greenfield, placesRequests } = result
  process.stdout.write(`Places requests: ${placesRequests}\n`)

  const greenfieldPath = path.join(opts.outDir, GREENFIELD_LEADS_FILE)
  await writeGreenfieldCsv(greenfield, greenfieldPath)

  // Stage 2 -> 3 handoff file, so scoring can be re-run with --from-candidates without
  // repeating the Places API cost.
  const continuingPath = path.join(opts.outDir, CONTINUING_CANDIDATES_FILE)
  await writeFile(continuingPath, JSON.stringify(continuing, null, 2), 'utf-8')

  process.stdout.write(
    `Discovered ${continuing.length} continuing candidate(s) -> ${continuingPath}\n` +
      `Discovered ${greenfield.length} greenfield lead(s) -> ${greenfieldPath}\n`
  )
  return { candidates: continuing, discovery: { config, result } }
}

program.action(async (opts: CliOptions) => {
  try {
    const concurrency = Number.parseInt(opts.concurrency, 10)
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error('--concurrency must be a positive integer')
    }

    await mkdir(opts.outDir, { recursive: true })
    const ranAt = new Date()
    // Read before loadCandidates, which may overwrite a seen folder's files, and so a bad
    // folder fails before any Places cost. M5 adds the c0d3ster lookup to this list.
    const knownLeadFilters = opts.skipSeen?.length ? [await createSeenLeadFilter(opts.skipSeen)] : []
    const { candidates, discovery } = await loadCandidates(opts)
    const { candidates: toScore, skippedKnownCount } = await skipKnownLeads(candidates, knownLeadFilters)
    if (knownLeadFilters.length) process.stdout.write(`Skipped ${skippedKnownCount} known lead(s)\n`)

    if (!process.env['PSI_API_KEY']) {
      process.stderr.write('PSI_API_KEY is not set: the composite will leave out the PSI signals.\n')
    }
    const useVisual = opts.visual && Boolean(process.env['ANTHROPIC_API_KEY'])
    if (opts.visual && !useVisual) {
      process.stderr.write('ANTHROPIC_API_KEY is not set: the composite will leave out the visual score.\n')
    }
    const visualScorer = useVisual
      ? createVisualScorer({
          screenshotDir: path.join(opts.outDir, 'shots'),
          onError: (url, message) => process.stderr.write(`  visual score failed for ${url}: ${message}\n`),
        })
      : null

    const scoring = await scoreCandidates(toScore, {
      concurrency,
      ...(visualScorer && { scoreVisual: visualScorer.score }),
      onProgress: ({ candidate, completed, total, scored }) => {
        const outcome = scored ? `score ${roundScore(scored.score)}${scored.pitch ? ' (pitch)' : ''}` : 'unreachable, skipped'
        process.stderr.write(`[${completed}/${total}] ${candidate.name}: ${outcome}\n`)
      },
    }).finally(() => visualScorer?.close())
    const { ranked, unreachable } = scoring

    const candidatesPath = path.join(opts.outDir, CANDIDATES_FILE)
    await writeCandidatesCsv(ranked, candidatesPath)
    await writeInspectionsJson(ranked, path.join(opts.outDir, INSPECTIONS_FILE))
    await writeUnreachableCsv(unreachable, path.join(opts.outDir, UNREACHABLE_FILE))

    process.stdout.write(
      `Scored ${ranked.length} candidate(s) -> ${candidatesPath}` +
        (unreachable.length ? ` (${unreachable.length} unreachable, skipped)` : '') +
        `, ${ranked.filter((c) => c.pitch).length} to pitch` +
        (visualScorer ? `, visual scoring cost $${visualScorer.costUsd().toFixed(2)}` : '') +
        '\n'
    )

    const summary = buildRunSummary({ ...(discovery && { discovery }), candidates, skippedKnownCount, scoring, ranAt })
    const summaryPath = await writeRunSummary(summary, opts.outDir)
    process.stdout.write(formatRunFunnel(summary) + `Run summary -> ${summaryPath}\n`)
  } catch (err) {
    process.stderr.write(`\nError: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
})

// Only parse argv when run directly — this file's own tests import the functions above
// without wanting commander to execute a CLI action as a side effect. Comparing via
// pathToFileURL (rather than a manual `file://${...}` template) is required on Windows,
// where process.argv[1] is backslash-separated and wouldn't otherwise match import.meta.url.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  program.parse()
}
