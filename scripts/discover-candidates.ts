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
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Command } from 'commander'
import { browserDiscoveryFetch, closeBrowser, discoveryFetch } from '@modernizer/crawler'
import type { DiscoveryFetchResult, PageFetchFailure, StaticFetchResult } from '@modernizer/crawler'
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
  MAYBE_THRESHOLD,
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
import { captureSiteContent } from '@modernizer/extractor'
import type { SitePage } from '@modernizer/extractor'
import {
  CANDIDATE_SCORE_COLUMNS,
  CSV_LIST_SEPARATOR,
  detectedProjectFeatureSchema,
  leadSiteContentSchema,
  parseCsvRecords,
  searchAreaSchema,
} from '@modernizer/schema'
import type { DetectedProjectFeature, LeadSiteContent, SearchArea } from '@modernizer/schema'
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
// Text Search's hard limit per query
export const MAX_RESULTS_PER_QUERY = PAGE_SIZE * MAX_PAGES_PER_QUERY

// Whether a query hit the cap. Re-checked from the result count when reading older run summaries,
// whose truncated flag missed queries that returned exactly 60.
export const isCapped = ({ resultCount, truncated }: { resultCount: number; truncated: boolean }): boolean =>
  truncated || resultCount >= MAX_RESULTS_PER_QUERY
// No upper bound: busy local businesses (restaurants and cafes especially) pass hundreds of
// reviews fast, and a high count says nothing about whether their site needs work
const MIN_REVIEW_COUNT = 5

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

export interface LatLng {
  latitude: number
  longitude: number
}

// Places API (New) locationRestriction rectangle: results must fall inside it
export interface Rectangle {
  low: LatLng
  high: LatLng
}

const fetchTextSearchPage = async (
  query: string,
  pageToken: string | undefined,
  { apiKey, fetchImpl = fetch, onRequest }: PlacesFetchOptions,
  restriction?: Rectangle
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
      ...(restriction ? { locationRestriction: { rectangle: restriction } } : {}),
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
  // Google has more than it returned, so the query needs a finer split: it returned the full
  // MAX_RESULTS_PER_QUERY (Google stops issuing page tokens at the cap, so a full 60 is the only
  // sign), or a page token was still offered after the last allowed page (pages can come back
  // part-full, so this happens under 60 too)
  truncated: boolean
}

// Requests up to MAX_PAGES_PER_QUERY pages (60 results) for a single query, rate-limited
// with a small delay between pages. An empty page ends paging even if it carries a token,
// so a narrow (e.g. per-ZIP) query doesn't pay for pages that can't hold results.
export const fetchAllPagesForQuery = async (
  query: string,
  options: PlacesFetchOptions,
  restriction?: Rectangle
): Promise<QueryPages> => {
  const results: RawPlaceResult[] = []
  let pageToken: string | undefined
  let pagesFetched = 0

  do {
    await textSearchRateLimit()
    const page = await fetchTextSearchPage(query, pageToken, options, restriction)
    results.push(...page.results)
    pageToken = page.results.length ? (page.nextPageToken ?? undefined) : undefined
    pagesFetched += 1
  } while (pageToken && pagesFetched < MAX_PAGES_PER_QUERY)

  return { results, truncated: isCapped({ resultCount: results.length, truncated: Boolean(pageToken) }) }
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
    if (record.reviewCount < MIN_REVIEW_COUNT || isKnownChain(record.name)) {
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
  // A rectangle query from --expand-truncated
  split?: boolean
  // A capped query --expand-truncated already split, so it isn't split again
  expanded?: boolean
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
  const { continuing, greenfield, filteredCount } = routeToLeads(deduped, config)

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

export interface RoutedLeads {
  continuing: ContinuingCandidate[]
  greenfield: GreenfieldLead[]
  filteredCount: number
}

// Stage 2 routing, then the row shapes; city and state label every row
export const routeToLeads = (
  records: RawPlaceResultWithVertical[],
  { city, state }: { city: string; state: string }
): RoutedLeads => {
  const { continuing: continuingRaw, greenfield: greenfieldRaw, filteredCount } = routeStage2(records)

  const continuing = continuingRaw.map(
    (record): ContinuingCandidate => ({
      name: record.name,
      website: record.website ?? '',
      placeId: record.placeId,
      reviewCount: record.reviewCount,
      rating: record.rating,
      phone: record.phone,
      address: record.address,
      city,
      state,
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
      city,
      state,
      vertical: record.vertical,
      reviewCount: record.reviewCount,
      rating: record.rating,
      placeId: record.placeId,
      latitude: record.latitude,
      longitude: record.longitude,
    })
  )

  return { continuing, greenfield, filteredCount }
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

// Why a site with a website on Google can't be scored. None of these are dropped:
// - dead: the site doesn't load (DNS, refused or broken connection, TLS, 4xx/5xx, not HTML).
//   They need a new site, so they're leads like greenfield.
// - parked: the domain loads a registrar parking or for-sale lander instead of the business. A lead
//   like dead, sent as its own kind (parked_domain): the business may still own the domain.
// - blocked: a bot check or rate limit answered instead. The site may be fine; review by hand.
// - social: Google's website field is a social profile (a Facebook page), so the business has
//   no site of its own. A lead like greenfield, kept apart because the page is a contact point.
export const SITE_STATUSES = ['dead', 'parked', 'blocked', 'social'] as const
export type SiteStatus = (typeof SITE_STATUSES)[number]

const SOCIAL_HOSTS: Record<string, string> = {
  'facebook.com': 'Facebook page',
  'fb.com': 'Facebook page',
  'fb.me': 'Facebook page',
  'instagram.com': 'Instagram profile',
}

// The social network a website URL points at, or null for a site of the business's own
export const socialPageOf = (website: string): string | null => {
  try {
    const host = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.toLowerCase()
    const match = Object.keys(SOCIAL_HOSTS).find((domain) => host === domain || host.endsWith(`.${domain}`))
    return match ? (SOCIAL_HOSTS[match] ?? null) : null
  } catch {
    return null
  }
}

export interface SiteProblem {
  siteStatus: SiteStatus
  detail: string
}

export type HomepageResult = HomepageFetch | SiteProblem

export const isSiteProblem = (result: HomepageResult): result is SiteProblem => 'siteStatus' in result

// A null page fetch (older fetchers) counts as a site that didn't load
export type PageFetcher = (url: string) => Promise<DiscoveryFetchResult | null>

const withScheme = (url: string): string => (/^https?:\/\//i.test(url) ? url : `https://${url}`)

// Interstitials from bot-check vendors. Specific markers only: a contact form's reCAPTCHA is
// not a block page.
const CHALLENGE_PATTERN =
  /cf-chl|challenge-platform|cf_chl_opt|<title>\s*(?:just a moment|attention required|access denied)|_Incapsula_Resource|px-captcha|sgcaptcha|ddos-guard|captcha-delivery\.com/i

// Registrar and parking landers. l.cdn-fileserver.com/bping with vgd_ params is the
// lander seen on pitarestaurantva.com.
const PARKING_PATTERN =
  /l\.cdn-fileserver\.com\/bping|[?&]vgd_[a-z]+=|sedoparking|parkingcrew|bodis\.com|parklogic|img1\.wsimg\.com\/parking-lander|parked free, courtesy of godaddy|this domain (?:name )?(?:may be |is )?for sale|buy this domain|domain is parked|hugedomains\.com|afternic\.com|dan\.com\/buy-domain|domainmarket\.com/i

const BLOCKING_STATUSES = new Set([401, 403, 429])

export const classifyPageFailure = (failure: PageFetchFailure): SiteProblem => {
  const { failure: reason, status, detail } = failure
  if (status !== null && (BLOCKING_STATUSES.has(status) || (status === 503 && CHALLENGE_PATTERN.test(detail)))) {
    return { siteStatus: 'blocked', detail: `HTTP ${status}` }
  }
  if (reason === 'status') return { siteStatus: 'dead', detail: `HTTP ${status}` }
  if (reason === 'non_html') return { siteStatus: 'dead', detail: `not HTML (${detail})` }
  return { siteStatus: 'dead', detail: `${reason}: ${detail}` }
}

// A page that loaded but isn't the business's site
export const classifyLoadedPage = (html: string): SiteProblem | null => {
  if (PARKING_PATTERN.test(html)) return { siteStatus: 'parked', detail: 'parked domain lander' }
  if (CHALLENGE_PATTERN.test(html)) return { siteStatus: 'blocked', detail: 'bot check page' }
  return null
}

// Splits a page fetch into the loaded page or why it failed
const settle = (
  result: DiscoveryFetchResult | null
): { page: StaticFetchResult; failure: null } | { page: null; failure: PageFetchFailure } => {
  if (result === null) return { page: null, failure: { failure: 'network', status: null, detail: 'no response' } }
  return 'failure' in result ? { page: null, failure: result } : { page: result, failure: null }
}

/**
 * Fetches a candidate's homepage, probing https first so `no_ssl` can be detected per the
 * doc ("https:// fetch fails or returns a cert error"). Falls back to http so the other
 * signals can still be scored on a site with no SSL. If the http fetch redirects back to
 * https, SSL does work and only the first probe failed, so `noSsl` stays false.
 * A thin page still counts: a small site is a site to score. When neither fetch gives the
 * business's page, says why (dead, parked or blocked) instead of dropping it.
 */
// A plain-fetch failure a real browser might get past: a dropped or reset connection, a
// timeout, a bot check. Not a DNS miss or a definite HTTP error like a 404.
const DNS_FAILURE = /ENOTFOUND|EAI_AGAIN/
export const worthBrowserRetry = (failures: PageFetchFailure[]): boolean =>
  failures.every(({ failure, status, detail }) => {
    if (failure === 'network' && DNS_FAILURE.test(detail)) return false
    if (status !== null && failure === 'status') return classifyPageFailure({ failure, status, detail }).siteStatus === 'blocked'
    return failure !== 'non_html'
  })

/**
 * Fetches the homepage with a plain GET, then, if that fails in a way a firewall could cause,
 * loads it once in a headless browser (`fetchInBrowser`) before calling the site dead or blocked.
 */
export const fetchHomepage = async (
  website: string,
  fetchPage: PageFetcher = discoveryFetch,
  fetchInBrowser?: PageFetcher
): Promise<HomepageResult> => {
  const plain = await fetchHomepagePlain(website, fetchPage)
  if (!plain.failures.length || !fetchInBrowser || !worthBrowserRetry(plain.failures)) return plain.result

  const browser = settle(await fetchInBrowser(withScheme(website)))
  if (browser.page) {
    const { html, finalUrl } = browser.page
    return classifyLoadedPage(html) ?? { html, url: finalUrl, noSsl: !/^https:\/\//i.test(finalUrl) }
  }
  const browserProblem = classifyPageFailure(browser.failure)
  return browserProblem.siteStatus === 'blocked' ? browserProblem : plain.result
}

const fetchHomepagePlain = async (
  website: string,
  fetchPage: PageFetcher
): Promise<{ result: HomepageResult; failures: PageFetchFailure[] }> => {
  const httpsUrl = withScheme(website).replace(/^http:\/\//i, 'https://')

  // A page that loaded has no failures to retry, even when it's a parked lander
  const https = settle(await fetchPage(httpsUrl))
  if (https.page) {
    const result = classifyLoadedPage(https.page.html) ?? { html: https.page.html, url: https.page.finalUrl, noSsl: false }
    return { result, failures: [] }
  }

  const http = settle(await fetchPage(httpsUrl.replace(/^https:\/\//i, 'http://')))
  if (http.page) {
    const result = classifyLoadedPage(http.page.html) ?? {
      html: http.page.html,
      url: http.page.finalUrl,
      noSsl: !/^https:\/\//i.test(http.page.finalUrl),
    }
    return { result, failures: [] }
  }
  const failures = [https.failure, http.failure]

  // A bot check on either probe outranks everything (the site may be fine); after that, a probe
  // the server answered (say an http 404) says more than a TLS or network error on the other
  const httpsProblem = classifyPageFailure(https.failure)
  const httpProblem = classifyPageFailure(http.failure)
  if (httpsProblem.siteStatus === 'blocked') return { result: httpsProblem, failures }
  if (httpProblem.siteStatus === 'blocked') return { result: httpProblem, failures }
  const result = https.failure.status === null && http.failure.status !== null ? httpProblem : httpsProblem
  return { result, failures }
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
  // The site's content for the export (docs/prd/lead-map.md "Site content"); null when capture failed
  siteContent: LeadSiteContent | null
}

export interface ScoringOptions {
  fetchPage?: PageFetcher
  // Second try in a headless browser for sites that drop or block a plain fetch
  fetchInBrowser?: PageFetcher
  fetchSnapshots?: (url: string) => Promise<CdxSnapshot[]>
  fetchPsi?: (url: string) => Promise<PsiScoreResult | null>
  // Screenshots the site and scores it with Claude; omitted = no visual score
  scoreVisual?: (url: string, slug: string) => Promise<VisualOutcome | null>
  // Builds the site content from the homepage; defaults to the extractor's capture, which loads the
  // about and contact pages with fetchPage
  captureContent?: (home: SitePage) => Promise<LeadSiteContent | null>
  concurrency?: number
  now?: Date
  onProgress?: (event: ScoringProgress) => void
}

export interface ScoringProgress {
  candidate: ContinuingCandidate
  completed: number
  total: number
  scored: ScoredCandidate | null
  unreachable: UnreachableCandidate | null
  // Set when scoring this candidate threw: it's left unscored for --resume, not written
  error: string | null
}

// A candidate whose site couldn't be scored, and why
export interface UnreachableCandidate extends ContinuingCandidate, SiteProblem {}

export const isUnreachable = (result: ScoredCandidate | UnreachableCandidate): result is UnreachableCandidate =>
  'siteStatus' in result

export interface ScoringResult {
  // Sorted by score ascending: lowest score = best modernization prospect.
  ranked: ScoredCandidate[]
  // Candidates whose site didn't load as the business's page: dead, parked or blocked
  unreachable: UnreachableCandidate[]
}

// File-name-safe screenshot prefix, e.g. "Brant Plumbing & Heating" -> "brant-plumbing-heating"
export const candidateSlug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'site'

// A lead's screenshot prefix: the name for readability plus the place_id, so two businesses with
// the same name (or the same first 60 characters) never share a screenshot
export const screenshotSlug = (name: string, placeId: string): string =>
  `${candidateSlug(name)}-${placeId.replace(/[^A-Za-z0-9_-]/g, '')}`

const pageKey = (url: string): string => {
  const { hostname, pathname, search } = new URL(url)
  return `${hostname.toLowerCase().replace(/^www\./, '')}${pathname.replace(/\/+$/, '')}${search}`
}
const siteKey = (url: string): string => new URL(url).hostname.toLowerCase().replace(/^www\./, '')

// A linked page for site content: only one that loaded as the business's own page. One that
// redirected back to the homepage or off the site (a Facebook page) isn't the about or contact page.
export const contentPageFetcher =
  (fetchPage: PageFetcher, homeUrl: string) =>
  async (url: string): Promise<SitePage | null> => {
    const { page } = settle(await fetchPage(url))
    if (!page || classifyLoadedPage(page.html)) return null
    if (siteKey(page.finalUrl) !== siteKey(homeUrl) || pageKey(page.finalUrl) === pageKey(homeUrl)) return null
    return { url: page.finalUrl, rawHtml: page.html }
  }

export const scoreCandidate = async (
  candidate: ContinuingCandidate,
  {
    fetchPage = discoveryFetch,
    fetchInBrowser,
    fetchSnapshots = fetchCdxSnapshots,
    fetchPsi = fetchPsiScore,
    scoreVisual,
    captureContent = (home): Promise<LeadSiteContent> => captureSiteContent(home, contentPageFetcher(fetchPage, home.url)),
    now = new Date(),
  }: ScoringOptions = {}
): Promise<ScoredCandidate | UnreachableCandidate> => {
  // A social profile isn't the business's own site: nothing to fetch or score
  const social = socialPageOf(candidate.website)
  if (social) return { ...candidate, siteStatus: 'social', detail: social }

  // Stage 3: plain GET + static signals (SSL, viewport, staleness, etc.)
  const homepage = await fetchHomepage(candidate.website, fetchPage, fetchInBrowser)
  if (isSiteProblem(homepage)) return { ...candidate, ...homepage }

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

  // Stage 4: PSI, the visual score and the site content capture run side by side. Each gives null
  // when unavailable; a capture that fails doesn't fail the score.
  const [psi, visual, siteContent] = await Promise.all([
    fetchPsi(homepage.url),
    scoreVisual ? scoreVisual(homepage.url, screenshotSlug(candidate.name, candidate.placeId)) : null,
    captureContent({ url: homepage.url, rawHtml: homepage.html }).catch(() => null),
  ])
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
    siteContent,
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

  // One candidate's unexpected error (a crashed browser, say) doesn't end the run: it's reported
  // and left unscored, so --resume tries it again
  const results = await mapWithConcurrency(candidates, concurrency, async (candidate) => {
    const outcome = await scoreCandidate(candidate, options).then(
      (result) => ({ result, error: null }),
      (err: unknown) => ({ result: null, error: err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err) })
    )
    completed++
    const { result, error } = outcome
    const unreachable = result && isUnreachable(result) ? result : null
    const scored = result && !isUnreachable(result) ? result : null
    onProgress?.({ candidate, completed, total: candidates.length, scored, unreachable, error })
    return result
  })

  const scored = results.flatMap((result) => (result && !isUnreachable(result) ? [result] : []))
  const unreachable = results.flatMap((result) => (result && isUnreachable(result) ? [result] : []))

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

// Candidates whose site couldn't be scored are not dropped: unreachable.csv keeps them with
// why (site_status: dead, parked, social or blocked). Dead and parked sites and social pages are
// leads like greenfield, each sent as its own kind; a blocked one may be fine and needs a look by
// hand. New columns go at the end so older files
// still parse.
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
  'site_status',
  'detail',
] as const

export const unreachableToCsv = (candidates: UnreachableCandidate[]): string => {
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
      candidate.siteStatus,
      candidate.detail,
    ])
  )
  return [toCsvRow([...UNREACHABLE_CSV_HEADER]), ...rows].join('\n') + '\n'
}

export const writeUnreachableCsv = async (
  candidates: UnreachableCandidate[],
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
  // Every candidate whose site couldn't be scored: deadSiteCount + parkedDomainCount + socialPageCount + blockedCount
  unreachableCount: number
  // Sites that don't load: leads that need a new site
  deadSiteCount: number
  // Parking or for-sale pages: leads that need a site
  parkedDomainCount: number
  // A social profile (a Facebook page) instead of a website: leads that need a site
  socialPageCount: number
  // Bot checks and rate limits: the site may be fine
  blockedCount: number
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
  // False while scoring is still running (the summary is written as results come in)
  scoringComplete: boolean
  coverage: RunCoverage
  queries: QueryCoverage[] | null
}

// run-summary.json as read back by --resume, --skip-seen and push-run. Fields added after the
// first version default so older summaries still parse.
export const runSummaryFileSchema = z.object({
  city: z.string().nullable(),
  state: z.string().nullable(),
  area: searchAreaSchema.nullable(),
  ranAt: z.string().datetime(),
  scoringComplete: z.boolean().default(true),
  coverage: z.object({
    foundCount: z.number().nullable(),
    dedupedCount: z.number().nullable(),
    filteredCount: z.number().nullable(),
    skippedKnownCount: z.number(),
    scoredCount: z.number(),
    unreachableCount: z.number(),
    deadSiteCount: z.number().default(0),
    parkedDomainCount: z.number().default(0),
    socialPageCount: z.number().default(0),
    blockedCount: z.number().default(0),
    pitchCount: z.number(),
    truncatedQueries: z.array(z.string()).nullable(),
    failedQueries: z.array(z.string()).nullable().default([]),
  }),
  queries: z
    .array(
      z.object({
        query: z.string(),
        vertical: z.string(),
        area: z.string(),
        resultCount: z.number(),
        truncated: z.boolean(),
        split: z.boolean().optional(),
        expanded: z.boolean().optional(),
      })
    )
    .nullable()
    .default(null),
})

export interface RunSummaryInput {
  // Stages 1-2; omitted on --from-candidates
  discovery?: { config: DiscoveryConfig; result: DiscoveryResult }
  // Labels city/state when there is no discovery config
  candidates: ContinuingCandidate[]
  // Dropped by the known-lead filters before scoring; default 0
  skippedKnownCount?: number
  scoring: ScoringResult
  ranAt: Date
  // Default true; false for the summaries written while scoring is still running
  scoringComplete?: boolean
}

export const RUN_SUMMARY_FILE = 'run-summary.json'

export type ScoringCounts = Pick<
  RunCoverage,
  | 'scoredCount'
  | 'unreachableCount'
  | 'deadSiteCount'
  | 'parkedDomainCount'
  | 'socialPageCount'
  | 'blockedCount'
  | 'pitchCount'
>

export const countScoring = ({
  scoredCount,
  pitchCount,
  unreachable,
}: {
  scoredCount: number
  pitchCount: number
  unreachable: SiteProblem[]
}): ScoringCounts => {
  const count = (...statuses: SiteStatus[]): number =>
    unreachable.filter(({ siteStatus }) => statuses.includes(siteStatus)).length
  return {
    scoredCount,
    unreachableCount: unreachable.length,
    deadSiteCount: count('dead'),
    parkedDomainCount: count('parked'),
    socialPageCount: count('social'),
    blockedCount: count('blocked'),
    pitchCount,
  }
}

export const buildRunSummary = ({
  discovery,
  candidates,
  skippedKnownCount = 0,
  scoring,
  ranAt,
  scoringComplete = true,
}: RunSummaryInput): RunSummary => {
  const scoringCounts = {
    skippedKnownCount,
    ...countScoring({
      scoredCount: scoring.ranked.length,
      pitchCount: scoring.ranked.filter((candidate) => candidate.pitch).length,
      unreachable: scoring.unreachable,
    }),
  }

  if (!discovery) {
    return {
      city: candidates[0]?.city ?? null,
      state: candidates[0]?.state ?? null,
      area: null,
      ranAt: ranAt.toISOString(),
      scoringComplete,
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
    scoringComplete,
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
    `scored ${coverage.scoredCount}, unreachable ${coverage.unreachableCount} ` +
    `(dead ${coverage.deadSiteCount}, parked ${coverage.parkedDomainCount}, social page ${coverage.socialPageCount}, blocked ${coverage.blockedCount}), ` +
    `pitch ${coverage.pitchCount}\n`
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
// LeadSiteContent (or null) per place_id, for push-run
export const SITE_CONTENT_FILE = 'site-content.json'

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

const readRunSummaryFile = async (dir: string): Promise<RunSummary | null> => {
  const filePath = path.join(dir, RUN_SUMMARY_FILE)
  try {
    const json: unknown = JSON.parse(await readFile(filePath, 'utf-8'))
    return runSummaryFileSchema.parse(json)
  } catch (err) {
    if (isNotFound(err)) return null
    throw new Error(`${filePath} is invalid: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// continuing-candidates.json is written before scoring starts, so a run that stopped partway has
// candidates in it that were never scored. It only counts once scoring finished: run-summary.json
// says so (summaries from before scoringComplete existed were only written at the end), or, for
// runs older than run-summary.json, candidates.csv exists.
const isFinishedRun = async (dir: string): Promise<boolean> => {
  const summary = await readRunSummaryFile(dir)
  if (summary) return summary.scoringComplete
  return fileExists(path.join(dir, CANDIDATES_FILE))
}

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

// ---------------------------------------------------------------------------
// Expanding capped queries: Text Search stops at 60 results (3 pages), so a capped query is
// re-run over the quarters of the area its results span, and each quarter that still caps is
// split again, up to MAX_SPLIT_DEPTH
// ---------------------------------------------------------------------------

// 4 then 16 rectangles: at most 20 queries (60 requests) per capped query
export const MAX_SPLIT_DEPTH = 2

// The box around the points, padded so places just past the outermost result are searched too
export const boundingBox = (points: LatLng[], padding = 0.1): Rectangle | null => {
  if (!points.length) return null
  const lats = points.map(({ latitude }) => latitude)
  const lngs = points.map(({ longitude }) => longitude)
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)]
  // A floor so a single point or a straight line still makes a searchable box (~0.5 km)
  const latPad = Math.max((maxLat - minLat) * padding, 0.005)
  const lngPad = Math.max((maxLng - minLng) * padding, 0.005)
  return {
    low: { latitude: minLat - latPad, longitude: minLng - lngPad },
    high: { latitude: maxLat + latPad, longitude: maxLng + lngPad },
  }
}

export const splitRectangle = ({ low, high }: Rectangle): Rectangle[] => {
  const midLat = (low.latitude + high.latitude) / 2
  const midLng = (low.longitude + high.longitude) / 2
  return [
    { low, high: { latitude: midLat, longitude: midLng } },
    { low: { latitude: low.latitude, longitude: midLng }, high: { latitude: midLat, longitude: high.longitude } },
    { low: { latitude: midLat, longitude: low.longitude }, high: { latitude: high.latitude, longitude: midLng } },
    { low: { latitude: midLat, longitude: midLng }, high },
  ]
}

const describeRectangle = ({ low, high }: Rectangle): string =>
  `${low.latitude.toFixed(4)},${low.longitude.toFixed(4)} to ${high.latitude.toFixed(4)},${high.longitude.toFixed(4)}`

export interface SplitSearch {
  raw: RawPlaceResultWithVertical[]
  queries: QueryCoverage[]
  failedQueries: string[]
  // Rectangles that still hit the cap at MAX_SPLIT_DEPTH
  stillTruncated: string[]
}

// Searches `vertical` in each quarter of `rectangle`, splitting a quarter again while it caps
export const searchSplit = async (
  vertical: string,
  rectangle: Rectangle,
  options: PlacesFetchOptions,
  depth = 1
): Promise<SplitSearch> => {
  const found: SplitSearch = { raw: [], queries: [], failedQueries: [], stillTruncated: [] }
  for (const quarter of splitRectangle(rectangle)) {
    const area = describeRectangle(quarter)
    const label = `${vertical} in ${area}`
    try {
      const { results, truncated } = await fetchAllPagesForQuery(vertical, options, quarter)
      found.raw.push(...results.map((result) => ({ ...result, vertical })))
      found.queries.push({ query: label, vertical, area, resultCount: results.length, truncated, split: true })
      if (!truncated) continue
      if (depth >= MAX_SPLIT_DEPTH) {
        found.stillTruncated.push(label)
        continue
      }
      const deeper = await searchSplit(vertical, quarter, options, depth + 1)
      found.raw.push(...deeper.raw)
      found.queries.push(...deeper.queries)
      found.failedQueries.push(...deeper.failedQueries)
      found.stillTruncated.push(...deeper.stillTruncated)
    } catch (err) {
      found.failedQueries.push(label)
      process.stderr.write(`Skipping query "${label}": ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }
  return found
}

interface KnownPlace extends Partial<LatLng> {
  placeId: string
  vertical: string
}

// Places a run folder already has (its scoring input and greenfield leads), with coordinates
const readKnownPlaces = async (dir: string): Promise<KnownPlace[]> => {
  const continuing = await readContinuingCandidates(path.join(dir, CONTINUING_CANDIDATES_FILE))
  const greenfieldText = await readOptionalText(path.join(dir, GREENFIELD_LEADS_FILE))
  const [header, ...rows] = greenfieldText === null ? [] : parseCsvRecords(greenfieldText)
  const column = (name: string): number => header?.indexOf(name) ?? -1
  const greenfield = rows.map((cells): KnownPlace => {
    const latitude = Number(cells[column('latitude')])
    const longitude = Number(cells[column('longitude')])
    return {
      placeId: cells[column('place_id')] ?? '',
      vertical: cells[column('vertical')] ?? '',
      ...(cells[column('latitude')] && Number.isFinite(latitude) ? { latitude } : {}),
      ...(cells[column('longitude')] && Number.isFinite(longitude) ? { longitude } : {}),
    }
  })
  const fromContinuing = continuing.map(
    ({ placeId, vertical, latitude, longitude }): KnownPlace => ({
      placeId,
      vertical,
      ...(latitude !== null ? { latitude } : {}),
      ...(longitude !== null ? { longitude } : {}),
    })
  )
  return [...fromContinuing, ...greenfield]
}

const hasCoordinates = (place: KnownPlace): place is KnownPlace & LatLng =>
  place.latitude !== undefined && place.longitude !== undefined

export interface Expansion {
  summary: RunSummary
  newContinuing: ContinuingCandidate[]
  newGreenfield: GreenfieldLead[]
  placesRequests: number
}

/**
 * Re-runs a finished run's capped queries split by area, and adds the places the folder doesn't
 * already have to continuing-candidates.json and greenfield-leads.csv, so --resume scores them.
 * Known places are this folder's own; the c0d3ster lookup can replace that later.
 */
export const expandTruncatedQueries = async (dir: string, options: PlacesFetchOptions = {}): Promise<Expansion> => {
  const summary = await readRunSummaryFile(dir)
  if (!summary?.queries || summary.city === null || summary.state === null) {
    throw new Error(`--expand-truncated needs ${RUN_SUMMARY_FILE} from a run that ran discovery in ${dir}`)
  }
  // From each query's count, not the stored list, which older runs got wrong for full-60 queries.
  // Split queries from an earlier expansion are left alone: they only split to MAX_SPLIT_DEPTH.
  const truncated = summary.queries
    .filter((query) => !query.split && !query.expanded && isCapped(query))
    .map(({ query }) => query)
  const known = await readKnownPlaces(dir)
  const knownIds = new Set(known.map(({ placeId }) => placeId))

  let placesRequests = 0
  const fetchOptions: PlacesFetchOptions = {
    ...options,
    apiKey: options.apiKey ?? process.env['GOOGLE_PLACES_API_KEY'],
    onRequest: (): void => {
      placesRequests += 1
      options.onRequest?.()
    },
  }

  const searches: SplitSearch[] = []
  const expanded: string[] = []
  for (const query of truncated) {
    const vertical = summary.queries.find((coverage) => coverage.query === query)?.vertical
    // The box of what this vertical already found in the run; Text Search ranks places near
    // the area first, so the capped 60 sit inside the area searched
    const box = boundingBox(known.filter((place) => place.vertical === vertical).filter(hasCoordinates))
    if (!vertical || !box) {
      process.stderr.write(`Can't expand "${query}": no ${vertical ?? 'vertical'} results with coordinates\n`)
      continue
    }
    process.stdout.write(`Expanding "${query}" over ${describeRectangle(box)}\n`)
    searches.push(await searchSplit(vertical, box, fetchOptions))
    expanded.push(query)
  }

  const raw = searches.flatMap(({ raw: found }) => found)
  const fresh = dedupeByPlaceId(raw).filter(({ placeId }) => !knownIds.has(placeId))
  const routed = routeToLeads(fresh, { city: summary.city, state: summary.state })
  const { coverage } = summary
  const updated: RunSummary = {
    ...summary,
    scoringComplete: !routed.continuing.length && summary.scoringComplete,
    coverage: {
      ...coverage,
      foundCount: (coverage.foundCount ?? 0) + raw.length,
      dedupedCount: (coverage.dedupedCount ?? 0) + fresh.length,
      filteredCount: (coverage.filteredCount ?? 0) + routed.filteredCount,
      truncatedQueries: [
        ...truncated.filter((query) => !expanded.includes(query)),
        ...searches.flatMap(({ stillTruncated }) => stillTruncated),
      ],
      failedQueries: [...(coverage.failedQueries ?? []), ...searches.flatMap(({ failedQueries }) => failedQueries)],
    },
    queries: [
      ...summary.queries.map((query) => (expanded.includes(query.query) ? { ...query, expanded: true } : query)),
      ...searches.flatMap(({ queries }) => queries),
    ],
  }

  await appendNewPlaces(dir, routed)
  await writeFileSafely(path.join(dir, RUN_SUMMARY_FILE), JSON.stringify(updated, null, 2) + '\n')
  return { summary: updated, newContinuing: routed.continuing, newGreenfield: routed.greenfield, placesRequests }
}

const appendNewPlaces = async (dir: string, { continuing, greenfield }: RoutedLeads): Promise<void> => {
  const continuingPath = path.join(dir, CONTINUING_CANDIDATES_FILE)
  const existing = await readContinuingCandidates(continuingPath)
  await writeFileSafely(continuingPath, JSON.stringify([...existing, ...continuing], null, 2))

  const greenfieldPath = path.join(dir, GREENFIELD_LEADS_FILE)
  const greenfieldText = await readOptionalText(greenfieldPath)
  const csv = greenfieldLeadsToCsv(greenfield)
  if (greenfieldText === null) {
    await writeFileSafely(greenfieldPath, csv)
    return
  }
  // The header is one line; the rows after it can hold quoted newlines, so cut at the first one
  const headerEnd = csv.indexOf('\n') + 1
  if (!greenfieldText.startsWith(csv.slice(0, headerEnd))) {
    throw new Error(`${greenfieldPath} has older columns; re-run discovery instead of expanding it`)
  }
  if (!greenfield.length) return
  await writeFileSafely(greenfieldPath, greenfieldText.trimEnd() + '\n' + csv.slice(headerEnd))
}

// ---------------------------------------------------------------------------
// Writing results as they finish, and resuming a run
// ---------------------------------------------------------------------------

const SCORE_COLUMN = CANDIDATES_CSV_HEADER.indexOf('score')
const PITCH_COLUMN = CANDIDATES_CSV_HEADER.indexOf('pitch')
const PLACE_ID_COLUMN = CANDIDATES_CSV_HEADER.indexOf('place_id')

const inspectionsFileSchema = z.record(z.string(), z.array(detectedProjectFeatureSchema))
export const siteContentFileSchema = z.record(z.string(), leadSiteContentSchema.nullable())

// What a run folder already holds, for --resume. Scored rows are kept as CSV cells (they can come
// from an older version of this script), re-keyed to today's columns by header name.
export interface ExistingRun {
  scoredRows: string[][]
  inspections: Record<string, DetectedProjectFeature[]>
  siteContent: Record<string, LeadSiteContent | null>
  summary: RunSummary | null
}

export const EMPTY_RUN: ExistingRun = { scoredRows: [], inspections: {}, siteContent: {}, summary: null }

const readOptionalText = async (filePath: string): Promise<string | null> => {
  try {
    return await readFile(filePath, 'utf-8')
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

export const alignCandidateRows = (text: string): string[][] => {
  const [header, ...rows] = parseCsvRecords(text)
  if (!header) return []
  return rows.map((cells) => CANDIDATES_CSV_HEADER.map((column) => cells[header.indexOf(column)] ?? ''))
}

export const readExistingRun = async (dir: string): Promise<ExistingRun> => {
  const candidatesText = await readOptionalText(path.join(dir, CANDIDATES_FILE))
  const inspectionsText = await readOptionalText(path.join(dir, INSPECTIONS_FILE))
  const siteContentText = await readOptionalText(path.join(dir, SITE_CONTENT_FILE))
  return {
    scoredRows: candidatesText === null ? [] : alignCandidateRows(candidatesText),
    inspections: inspectionsText === null ? {} : inspectionsFileSchema.parse(JSON.parse(inspectionsText)),
    siteContent: siteContentText === null ? {} : siteContentFileSchema.parse(JSON.parse(siteContentText)),
    summary: await readRunSummaryFile(dir),
  }
}

const rowScore = (row: string[]): number => Number(row[SCORE_COLUMN])

// Existing rows plus newly scored ones, lowest score first. A newly scored place replaces its
// old row.
export const mergeScoredRows = (existing: string[][], scored: ScoredCandidate[]): string[][] => {
  const [, ...newRows] = parseCsvRecords(candidatesToCsv(scored))
  const replaced = new Set(scored.map(({ placeId }) => placeId))
  const kept = existing.filter((row) => !replaced.has(row[PLACE_ID_COLUMN] ?? ''))
  return [...kept, ...newRows].sort((a, b) => rowScore(a) - rowScore(b))
}

// Rows written to a temp file and renamed into place, so a run stopped mid-write never leaves a
// half-written file
const writeFileSafely = async (filePath: string, text: string): Promise<void> => {
  const tempPath = `${filePath}.tmp`
  await writeFile(tempPath, text, 'utf-8')
  await rename(tempPath, filePath)
}

export const withScoringCounts = (summary: RunSummary, counts: ScoringCounts, scoringComplete: boolean): RunSummary => ({
  ...summary,
  scoringComplete,
  coverage: { ...summary.coverage, ...counts },
})

/**
 * Rewrites candidates.csv, inspections.json, site-content.json, unreachable.csv and run-summary.json after every
 * scored site, so a run that's stopped keeps what it finished and `--resume` can pick it up.
 * Writes are queued one at a time; a write error is kept and thrown by `finish`.
 */
export class RunWriter {
  private readonly scored: ScoredCandidate[] = []
  private readonly unreachable: UnreachableCandidate[] = []
  private queue: Promise<void> = Promise.resolve()
  private error: unknown = null

  constructor(
    private readonly outDir: string,
    private readonly existing: ExistingRun,
    private readonly summary: RunSummary
  ) {}

  add = (result: ScoredCandidate | UnreachableCandidate): void => {
    if (isUnreachable(result)) this.unreachable.push(result)
    else this.scored.push(result)
    this.enqueue(false)
  }

  // Writes the files before anything is scored, so run-summary.json exists from the start
  start = (): void => this.enqueue(false)

  // Writes the final files and returns the final summary
  // scoringComplete is false when a candidate errored, so the run stays resumable
  finish = async (scoringComplete = true): Promise<RunSummary> => {
    this.enqueue(scoringComplete)
    await this.queue
    if (this.error) throw this.error
    return this.currentSummary(scoringComplete)
  }

  private enqueue = (scoringComplete: boolean): void => {
    this.queue = this.queue
      .then(() => this.write(scoringComplete))
      .catch((err: unknown) => {
        this.error ??= err
      })
  }

  private rows = (): string[][] => mergeScoredRows(this.existing.scoredRows, this.scored)

  private currentSummary = (scoringComplete: boolean): RunSummary => {
    const rows = this.rows()
    const counts = countScoring({
      scoredCount: rows.length,
      pitchCount: rows.filter((row) => row[PITCH_COLUMN] === 'true').length,
      unreachable: this.unreachable,
    })
    return withScoringCounts(this.summary, counts, scoringComplete)
  }

  private write = async (scoringComplete: boolean): Promise<void> => {
    const rows = this.rows()
    const inspections = {
      ...this.existing.inspections,
      ...Object.fromEntries(this.scored.map((candidate) => [candidate.placeId, candidate.detectedFeatures])),
    }
    await writeFileSafely(
      path.join(this.outDir, CANDIDATES_FILE),
      [toCsvRow([...CANDIDATES_CSV_HEADER]), ...rows.map(toCsvRow)].join('\n') + '\n'
    )
    const siteContent = {
      ...this.existing.siteContent,
      ...Object.fromEntries(this.scored.map((candidate) => [candidate.placeId, candidate.siteContent])),
    }
    await writeFileSafely(path.join(this.outDir, INSPECTIONS_FILE), JSON.stringify(inspections, null, 2) + '\n')
    await writeFileSafely(path.join(this.outDir, SITE_CONTENT_FILE), JSON.stringify(siteContent, null, 2) + '\n')
    await writeFileSafely(path.join(this.outDir, UNREACHABLE_FILE), unreachableToCsv(this.unreachable))
    await writeFileSafely(
      path.join(this.outDir, RUN_SUMMARY_FILE),
      JSON.stringify(this.currentSummary(scoringComplete), null, 2) + '\n'
    )
  }
}

// Candidates a resumed run still has to score: everything not already in candidates.csv, which
// includes the previously unreachable ones and any the stopped run never got to
export const candidatesToResume = (candidates: ContinuingCandidate[], existing: ExistingRun): ContinuingCandidate[] => {
  const scored = new Set(existing.scoredRows.map((row) => row[PLACE_ID_COLUMN] ?? ''))
  return candidates.filter(({ placeId }) => !scored.has(placeId))
}

interface CliOptions {
  city?: string
  state?: string
  types?: string
  zips?: string
  outDir: string
  fromCandidates?: string
  resume?: string
  expandTruncated?: boolean
  // commander turns --no-browser-retry into browserRetry: false
  browserRetry: boolean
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
    '--resume <dir>',
    `Finish a run folder: score every candidate not already in its ${CANDIDATES_FILE} (unreachable ones and any the run never got to) and merge the results in. No Places API cost; keeps the run's ranAt and Places counts`
  )
  .option(
    '--expand-truncated',
    `With --resume: re-run the queries that hit the 60-result cap split into smaller areas, add the new places to the run, and score them (a few dozen Places requests per capped query)`
  )
  .option('--no-browser-retry', "Don't retry sites that drop or block a plain fetch in a headless browser")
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

const NO_SCORING: ScoringResult = { ranked: [], unreachable: [] }

interface ScoringPlan {
  outDir: string
  toScore: ContinuingCandidate[]
  existing: ExistingRun
  // The summary the writer fills in with scoring counts
  summary: RunSummary
}

// --resume: the folder's own candidates, minus the ones already scored
const planResume = async (dir: string, opts: CliOptions, knownLeadFilters: KnownLeadFilter[]): Promise<ScoringPlan> => {
  if (opts.fromCandidates || opts.city || opts.zips) {
    throw new Error('--resume reads the run folder; it does not take --from-candidates, --city or --zips')
  }
  if (opts.expandTruncated) {
    const { newContinuing, newGreenfield, placesRequests, summary } = await expandTruncatedQueries(dir)
    const stillCapped = summary.coverage.truncatedQueries ?? []
    process.stdout.write(
      `Expanded capped queries with ${placesRequests} Places request(s): ${newContinuing.length} new candidate(s), ` +
        `${newGreenfield.length} new greenfield lead(s)` +
        (stillCapped.length ? `; still capped: ${stillCapped.join(', ')}` : '') +
        '\n'
    )
  }
  const candidates = await readContinuingCandidates(path.join(dir, CONTINUING_CANDIDATES_FILE))
  const existing = await readExistingRun(dir)
  const remaining = candidatesToResume(candidates, existing)
  const { candidates: toScore, skippedKnownCount } = await skipKnownLeads(remaining, knownLeadFilters)

  const base = existing.summary ?? buildRunSummary({ candidates, scoring: NO_SCORING, ranAt: new Date() })
  if (!existing.summary) {
    process.stderr.write(
      `${dir} has no ${RUN_SUMMARY_FILE}, so its search area and Places counts are unknown; push-run won't accept it\n`
    )
  }
  const summary = {
    ...base,
    coverage: { ...base.coverage, skippedKnownCount: base.coverage.skippedKnownCount + skippedKnownCount },
  }
  process.stdout.write(
    `Resuming ${dir}: ${candidates.length - remaining.length} already scored, ${toScore.length} to score\n`
  )
  return { outDir: dir, toScore, existing, summary }
}

const planFresh = async (opts: CliOptions, knownLeadFilters: KnownLeadFilter[], ranAt: Date): Promise<ScoringPlan> => {
  const { candidates, discovery } = await loadCandidates(opts)
  const { candidates: toScore, skippedKnownCount } = await skipKnownLeads(candidates, knownLeadFilters)
  if (knownLeadFilters.length) process.stdout.write(`Skipped ${skippedKnownCount} known lead(s)\n`)
  const summary = buildRunSummary({
    ...(discovery && { discovery }),
    candidates,
    skippedKnownCount,
    scoring: NO_SCORING,
    ranAt,
    scoringComplete: false,
  })
  return { outDir: opts.outDir, toScore, existing: EMPTY_RUN, summary }
}

const describeOutcome = ({ scored, unreachable, error }: Pick<ScoringProgress, 'scored' | 'unreachable' | 'error'>): string => {
  if (scored) {
    const rounded = roundScore(scored.score)
    const tier = scored.pitch ? ' (pitch)' : rounded < MAYBE_THRESHOLD ? ' (maybe)' : ''
    return `score ${rounded}${tier}`
  }
  if (unreachable) return `${unreachable.siteStatus} (${unreachable.detail.slice(0, 80)})`
  return `error, left for --resume (${(error ?? 'no result').slice(0, 80)})`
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

program.action(async (opts: CliOptions): Promise<void> => {
  try {
    const concurrency = Number.parseInt(opts.concurrency, 10)
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error('--concurrency must be a positive integer')
    }

    if (opts.expandTruncated && !opts.resume) throw new Error('--expand-truncated works on a run folder: pass --resume <dir>')
    if (!opts.resume) await mkdir(opts.outDir, { recursive: true })
    const ranAt = new Date()
    // Read before loadCandidates, which may overwrite a seen folder's files, and so a bad
    // folder fails before any Places cost. M5 adds the c0d3ster lookup to this list.
    const knownLeadFilters = opts.skipSeen?.length ? [await createSeenLeadFilter(opts.skipSeen)] : []
    const plan = opts.resume
      ? await planResume(opts.resume, opts, knownLeadFilters)
      : await planFresh(opts, knownLeadFilters, ranAt)
    const writer = new RunWriter(plan.outDir, plan.existing, plan.summary)
    writer.start()

    if (!process.env['PSI_API_KEY']) {
      process.stderr.write('PSI_API_KEY is not set: the composite will leave out the PSI signals.\n')
    }
    const useVisual = opts.visual && Boolean(process.env['ANTHROPIC_API_KEY'])
    if (opts.visual && !useVisual) {
      process.stderr.write('ANTHROPIC_API_KEY is not set: the composite will leave out the visual score.\n')
    }
    const visualScorer = useVisual
      ? createVisualScorer({
          screenshotDir: path.join(plan.outDir, 'shots'),
          onError: (url, message) => process.stderr.write(`  visual score failed for ${url}: ${message}\n`),
        })
      : null

    let errorCount = 0
    await scoreCandidates(plan.toScore, {
      concurrency,
      ...(opts.browserRetry && { fetchInBrowser: browserDiscoveryFetch }),
      ...(visualScorer && { scoreVisual: visualScorer.score }),
      onProgress: ({ candidate, completed, total, scored, unreachable, error }): void => {
        const result = scored ?? unreachable
        if (result) writer.add(result)
        else errorCount += 1
        process.stderr.write(`[${completed}/${total}] ${candidate.name}: ${describeOutcome({ scored, unreachable, error })}\n`)
      },
    }).finally(async () => {
      await visualScorer?.close()
      await closeBrowser()
    })

    const summary = await writer.finish(errorCount === 0)
    const { coverage } = summary
    process.stdout.write(
      `Scored ${coverage.scoredCount} candidate(s) -> ${path.join(plan.outDir, CANDIDATES_FILE)}` +
        (coverage.unreachableCount ? ` (${coverage.unreachableCount} unreachable -> ${UNREACHABLE_FILE})` : '') +
        `, ${coverage.pitchCount} to pitch` +
        (visualScorer ? `, visual scoring cost $${visualScorer.costUsd().toFixed(2)}` : '') +
        (errorCount ? `, ${errorCount} errored and left for --resume` : '') +
        '\n'
    )
    const funnel = formatRunFunnel(summary) + `Run summary -> ${path.join(plan.outDir, RUN_SUMMARY_FILE)}\n`
    await new Promise<void>((resolve) => process.stdout.write(funnel, () => resolve()))
    // Every file is written by now. Exit instead of waiting on whatever handle a dependency left
    // open (browser connections, keep-alive sockets): a finished run once sat after this line.
    process.exit(0)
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
