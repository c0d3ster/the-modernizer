#!/usr/bin/env tsx
// Hands one discover-candidates run to c0d3ster, per docs/prd/lead-map.md "Contract with c0d3ster":
// builds a DiscoveryRunExport from the run folder, validates it, and POSTs it to
// <C0D3STER_URL>/api/discovery/runs, then uploads each scored lead's homepage screenshot to
// /api/discovery/runs/:id/assets, where c0d3ster stores it. --dry-run writes the payload to
// <dir>/leads.json instead.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Command } from 'commander'
import {
  CSV_LIST_SEPARATOR,
  DISCOVERY_RUN_EXPORT_VERSION,
  MAYBE_THRESHOLD,
  PITCH_THRESHOLD,
  detectedProjectFeatureSchema,
  discoveryRunExportSchema,
  parseCandidatesCsv,
  parseCsvRecords,
} from '@modernizer/schema'
import type {
  CandidateScore,
  DetectedProjectFeature,
  DiscoveryRunExport,
  Lead,
  LeadKind,
  LeadSiteContent,
  RunCoverageExport,
  SearchArea,
} from '@modernizer/schema'
import { z } from 'zod'

import {
  CANDIDATES_FILE,
  GREENFIELD_LEADS_FILE,
  INSPECTIONS_FILE,
  RUN_SUMMARY_FILE,
  SITE_CONTENT_FILE,
  SITE_STATUSES,
  UNREACHABLE_FILE,
  candidateSlug,
  screenshotSlug,
  runSummaryFileSchema,
  siteContentFileSchema,
} from './discover-candidates.js'

export const DRY_RUN_FILE = 'leads.json'
export const RUNS_ENDPOINT = '/api/discovery/runs'
export const PUSH_TIMEOUT_MS = 60_000
export const SHOTS_DIR = 'shots'
// Under Vercel's 4.5MB request body limit for c0d3ster's ingest route, with headroom
export const MAX_RUN_BODY_BYTES = 4_000_000
// c0d3ster's cap on one screenshot
export const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024

const isNotFound = (err: unknown): boolean => err instanceof Error && 'code' in err && err.code === 'ENOENT'

// null when the file doesn't exist; any other read failure throws
const readOptional = async (filePath: string): Promise<string | null> => {
  try {
    return await readFile(filePath, 'utf-8')
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

const readRequired = async (filePath: string): Promise<string> => {
  const text = await readOptional(filePath)
  if (text === null) throw new Error(`${filePath} is missing`)
  return text
}

const parseJson = (text: string, filePath: string): unknown => {
  try {
    return JSON.parse(text)
  } catch (err) {
    throw new Error(`${filePath} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// ---------------------------------------------------------------------------
// Run folder inputs
// ---------------------------------------------------------------------------

type RunSummaryFile = z.infer<typeof runSummaryFileSchema>

const inspectionsFileSchema = z.record(z.string(), z.array(detectedProjectFeatureSchema))

const emptyToNull = (value: unknown): unknown => (value === '' || value === undefined ? null : value)
const csvNumber = (min: number, max: number): z.ZodType<number | null, z.ZodTypeDef, unknown> =>
  z.preprocess((value) => {
    const cell = emptyToNull(value)
    return typeof cell === 'string' ? Number(cell) : cell
  }, z.number().min(min).max(max).nullable())

// Shared columns of greenfield-leads.csv and unreachable.csv. vertical and rating are missing from
// unreachable files written before they were added.
const placeRowSchema = z.object({
  business_name: z.string(),
  phone: z.string(),
  address: z.string(),
  vertical: z.string().default(''),
  review_count: z.preprocess(Number, z.number().int().nonnegative()),
  rating: csvNumber(0, 5).default(null),
  place_id: z.string().min(1),
  latitude: csvNumber(-90, 90),
  longitude: csvNumber(-180, 180),
})

// site_status and detail are missing from files written before they were added
const unreachableRowSchema = placeRowSchema.extend({
  url: z.string(),
  site_status: z.preprocess(emptyToNull, z.enum(SITE_STATUSES).nullable().default(null)),
  detail: z.string().default(''),
})

type UnreachableRow = z.infer<typeof unreachableRowSchema>

// Dead and parked sites and social pages are leads (they need a site); a blocked one may be fine
const unreachableKind = ({ site_status }: UnreachableRow): 'dead_site' | 'parked_domain' | 'social_page' | 'unreachable' => {
  if (site_status === 'dead') return 'dead_site'
  if (site_status === 'parked') return 'parked_domain'
  if (site_status === 'social') return 'social_page'
  return 'unreachable'
}

const unreachableLead = (row: UnreachableRow): Lead => ({
  ...placeLead(row, unreachableKind(row), row.url || null),
  notes: row.site_status ? `${row.site_status}${row.detail ? `: ${row.detail}` : ''}` : '',
})

type PlaceRow = z.infer<typeof placeRowSchema>

// Header-keyed rows of a CSV; null when the file doesn't exist
const readCsvRows = async <T>(filePath: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T[] | null> => {
  const text = await readOptional(filePath)
  if (text === null) return null
  const [header, ...rows] = parseCsvRecords(text)
  if (!header) return []
  return rows.map((cells, index) => {
    const parsed = schema.safeParse(Object.fromEntries(header.map((column, i) => [column, cells[i]])))
    if (!parsed.success) throw new Error(`${filePath} row ${index + 2} is invalid: ${parsed.error.message}`)
    return parsed.data
  })
}

// ---------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------

const slugify = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const pad = (value: number): string => String(value).padStart(2, '0')

// "<city-slug>-<state>-<local date>-<local HHMM>", e.g. "virginia-beach-va-2026-11-21-0930". The
// time keeps two runs of a city on the same day (say two --zips batches) from overwriting each
// other in c0d3ster, and comes from run-summary.json, so re-pushing a folder keeps its id. Local
// time, so an evening run isn't labeled with tomorrow's UTC date.
export const buildRunId = (city: string, state: string, ranAt: string): string => {
  const at = new Date(ranAt)
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  return `${slugify(city)}-${slugify(state)}-${date}-${pad(at.getHours())}${pad(at.getMinutes())}`
}

const splitList = (cell: string): string[] =>
  cell
    .split(CSV_LIST_SEPARATOR)
    .map((item) => item.trim())
    .filter(Boolean)

interface RunDetails {
  inspections: Record<string, DetectedProjectFeature[]>
  // Missing for runs scored before site content was captured
  siteContent: Record<string, LeadSiteContent | null>
}

const scoredLead = (row: CandidateScore, rowNumber: number, { inspections, siteContent: contentByPlace }: RunDetails): Lead => {
  if (!row.place_id) {
    throw new Error(
      `${CANDIDATES_FILE} row ${rowNumber} has no place_id; files written before the column existed need a re-score`
    )
  }
  const siteContent = contentByPlace[row.place_id] ?? null
  return {
    placeId: row.place_id,
    name: row.business_name,
    kind: 'scored',
    vertical: row.vertical,
    phone: row.phone,
    address: row.address,
    latitude: row.latitude,
    longitude: row.longitude,
    url: row.url,
    reviewCount: row.review_count ?? 0,
    rating: row.rating,
    score: row.score,
    pitch: row.pitch,
    signals: {
      visual: row.visual_points,
      staticV2: row.static_v2_score,
      code: row.psi_code,
      seo: row.psi_seo,
      accessibility: row.psi_accessibility,
      bestPractices: row.psi_best_practices,
      performance: row.psi_performance,
    },
    notes: row.notes,
    platform: splitList(row.platform),
    detectedFeatures: inspections[row.place_id] ?? [],
    screenshotUrl: null,
    hasLogo: siteContent ? Boolean(siteContent.logoUrl) : null,
    siteContent,
  }
}

const placeLead = (row: PlaceRow, kind: Exclude<LeadKind, 'scored'>, url: string | null): Lead => ({
  placeId: row.place_id,
  name: row.business_name,
  kind,
  vertical: row.vertical,
  phone: row.phone,
  address: row.address,
  latitude: row.latitude,
  longitude: row.longitude,
  url,
  reviewCount: row.review_count,
  rating: row.rating,
  score: null,
  pitch: null,
  signals: null,
  notes: '',
  platform: [],
  detectedFeatures: [],
  screenshotUrl: null,
  hasLogo: null,
  siteContent: null,
})

interface DiscoveredRun {
  city: string
  state: string
  area: SearchArea
  coverage: Omit<
    RunCoverageExport,
    'deadSiteCount' | 'parkedDomainCount' | 'socialPageCount' | 'blockedCount' | 'maybeCount'
  >
}

// The payload needs the search area and the Places funnel, which a --from-candidates run doesn't have
const requireDiscovery = ({ city, state, area, coverage }: RunSummaryFile, filePath: string): DiscoveredRun => {
  const { foundCount, dedupedCount, filteredCount, truncatedQueries, failedQueries } = coverage
  if (
    city === null ||
    state === null ||
    area === null ||
    foundCount === null ||
    dedupedCount === null ||
    filteredCount === null ||
    truncatedQueries === null ||
    failedQueries === null
  ) {
    throw new Error(
      `${filePath} has no search area or Places counts (a --from-candidates run); push the run that ran discovery`
    )
  }
  return {
    city,
    state,
    area,
    coverage: {
      foundCount,
      dedupedCount,
      filteredCount,
      skippedKnownCount: coverage.skippedKnownCount,
      scoredCount: coverage.scoredCount,
      unreachableCount: coverage.unreachableCount,
      pitchCount: coverage.pitchCount,
      truncatedQueries,
      failedQueries,
    },
  }
}

/** Builds and validates the DiscoveryRunExport for one run folder. */
export const buildRunExport = async (dir: string): Promise<DiscoveryRunExport> => {
  const summaryPath = path.join(dir, RUN_SUMMARY_FILE)
  const summary = runSummaryFileSchema.parse(parseJson(await readRequired(summaryPath), summaryPath))
  if (!summary.scoringComplete) {
    throw new Error(`${dir} is still scoring, or was stopped partway; finish it with --resume ${dir} first`)
  }
  const { area, city, state, coverage } = requireDiscovery(summary, summaryPath)

  const inspectionsPath = path.join(dir, INSPECTIONS_FILE)
  const inspectionsText = await readOptional(inspectionsPath)
  const inspections = inspectionsText === null ? {} : inspectionsFileSchema.parse(parseJson(inspectionsText, inspectionsPath))
  const siteContentPath = path.join(dir, SITE_CONTENT_FILE)
  const siteContentText = await readOptional(siteContentPath)
  const siteContent = siteContentText === null ? {} : siteContentFileSchema.parse(parseJson(siteContentText, siteContentPath))

  const scored = parseCandidatesCsv(await readRequired(path.join(dir, CANDIDATES_FILE))).map((row, index) =>
    scoredLead(row, index + 2, { inspections, siteContent })
  )
  const greenfield = (await readCsvRows(path.join(dir, GREENFIELD_LEADS_FILE), placeRowSchema)) ?? []
  const unreachable = (await readCsvRows(path.join(dir, UNREACHABLE_FILE), unreachableRowSchema)) ?? []
  const countKind = (kind: ReturnType<typeof unreachableKind>): number =>
    unreachable.filter((row) => unreachableKind(row) === kind).length

  return discoveryRunExportSchema.parse({
    version: DISCOVERY_RUN_EXPORT_VERSION,
    runId: buildRunId(city, state, summary.ranAt),
    city,
    state,
    area,
    ranAt: summary.ranAt,
    pitchThreshold: PITCH_THRESHOLD,
    maybeThreshold: MAYBE_THRESHOLD,
    // Counted from the rows, so files written before site_status existed still add up
    coverage: {
      ...coverage,
      deadSiteCount: countKind('dead_site'),
      parkedDomainCount: countKind('parked_domain'),
      socialPageCount: countKind('social_page'),
      blockedCount: countKind('unreachable'),
      maybeCount: scored.filter(({ pitch, score }) => !pitch && score !== null && score >= PITCH_THRESHOLD && score < MAYBE_THRESHOLD)
        .length,
    },
    leads: [
      ...scored,
      ...greenfield.map((row) => placeLead(row, 'greenfield', null)),
      ...unreachable.map(unreachableLead),
    ],
  } satisfies DiscoveryRunExport)
}

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

export interface PushRunOptions {
  dir: string
  dryRun?: boolean
  // Send a run even though some Places queries failed
  allowPartial?: boolean
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
}

/** Builds the run's payload and POSTs it (or writes leads.json on a dry run). Returns a one-line report. */
export const pushRun = async ({
  dir,
  dryRun = false,
  allowPartial = false,
  env = process.env,
  fetchImpl = fetch,
}: PushRunOptions): Promise<string> => {
  const payload = await buildRunExport(dir)
  const summary = `${payload.runId}: ${payload.leads.length} lead(s)`

  const { failedQueries } = payload.coverage
  if (failedQueries.length && !allowPartial && !dryRun) {
    throw new Error(
      `${failedQueries.length} Places quer${failedQueries.length === 1 ? 'y' : 'ies'} failed in this run ` +
        `(${failedQueries.join(', ')}), so its coverage is incomplete. Re-run discovery, or pass --allow-partial to send it anyway`
    )
  }

  if (dryRun) {
    const filePath = path.join(dir, DRY_RUN_FILE)
    await writeFile(filePath, JSON.stringify(payload, null, 2) + '\n', 'utf-8')
    return `Dry run, nothing sent. ${summary} -> ${filePath}`
  }

  const baseUrl = env['C0D3STER_URL']
  const token = env['DISCOVERY_INGEST_TOKEN']
  if (!baseUrl || !token) {
    throw new Error('C0D3STER_URL and DISCOVERY_INGEST_TOKEN must be set (repo-root .env), or pass --dry-run')
  }

  const url = `${baseUrl.replace(/\/+$/, '')}${RUNS_ENDPOINT}`
  const body = JSON.stringify(payload)
  const bodyBytes = Buffer.byteLength(body)
  if (bodyBytes > MAX_RUN_BODY_BYTES) {
    throw new Error(
      `The run is ${(bodyBytes / 1_000_000).toFixed(1)}MB, over the ${MAX_RUN_BODY_BYTES / 1_000_000}MB c0d3ster accepts in one push. ` +
        'Split the area into smaller runs (--zips batches) until c0d3ster takes site content in parts'
    )
  }
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body,
    // A host that accepts the connection but never answers would otherwise hang the push
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  }).catch((err: unknown) => {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new Error(`POST ${url} got no response within ${PUSH_TIMEOUT_MS / 1000}s`)
    }
    throw err
  })
  if (!response.ok) {
    const body = (await response.text().catch(() => '')).slice(0, 500)
    throw new Error(`POST ${url} failed with ${response.status}${body ? `: ${body}` : ''}`)
  }
  const shots = await uploadScreenshots({ dir, payload, runUrl: url, token, fetchImpl })
  return [`Pushed ${summary} -> ${url} (${response.status})`, shots].filter(Boolean).join('\n')
}

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------

// The desktop top-of-page shots the visual score may have saved for a lead: keyed by place_id,
// then the name-only file runs scored before that wrote
export const screenshotPaths = (dir: string, name: string, placeId: string): string[] =>
  [screenshotSlug(name, placeId), candidateSlug(name)].map((slug) => path.join(dir, SHOTS_DIR, `${slug}-desktop-top.jpg`))

interface UploadScreenshotsOptions {
  dir: string
  payload: DiscoveryRunExport
  runUrl: string
  token: string
  fetchImpl: typeof fetch
}

const describeFailure = async (response: Response): Promise<string> => {
  const body = (await response.text().catch(() => '')).slice(0, 200)
  return `${response.status}${body ? `: ${body}` : ''}`
}

/**
 * Uploads each scored lead's screenshot after the run is in c0d3ster. A lead with no screenshot
 * (no visual score) is skipped. A failed upload is reported, not thrown: the run itself is already
 * stored, and a re-push uploads again. Returns the report lines, or '' when there was nothing to send.
 */
const uploadScreenshots = async ({ dir, payload, runUrl, token, fetchImpl }: UploadScreenshotsOptions): Promise<string> => {
  const assetsUrl = `${runUrl}/${encodeURIComponent(payload.runId)}/assets`
  let uploaded = 0
  const problems: string[] = []
  for (const lead of payload.leads) {
    if (lead.kind !== 'scored') continue
    let file: string | undefined
    let bytes: Buffer | undefined
    for (const candidate of screenshotPaths(dir, lead.name, lead.placeId)) {
      const found = await readFile(candidate).catch((err: unknown) => {
        if (isNotFound(err)) return undefined
        throw err
      })
      if (found) {
        file = candidate
        bytes = found
        break
      }
    }
    if (!file || !bytes) continue
    if (bytes.length > MAX_SCREENSHOT_BYTES) {
      problems.push(`${lead.name}: ${path.basename(file)} is over 2MB, not sent`)
      continue
    }
    const form = new FormData()
    form.append('placeId', lead.placeId)
    form.append('screenshot', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), path.basename(file))
    try {
      const response = await fetchImpl(assetsUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      })
      if (response.ok) uploaded++
      else problems.push(`${lead.name}: ${await describeFailure(response)}`)
    } catch (err) {
      problems.push(`${lead.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!uploaded && !problems.length) return ''
  const head = `Uploaded ${uploaded} screenshot(s) -> ${assetsUrl}`
  if (!problems.length) return head
  return [`${head}; ${problems.length} failed (re-push the run to retry):`, ...problems.map((p) => `  ${p}`)].join('\n')
}

interface CliOptions {
  dryRun?: boolean
  allowPartial?: boolean
}

const program = new Command()

program
  .name('push-run')
  .description('Send a discover-candidates run folder to c0d3ster as a DiscoveryRunExport (docs/prd/lead-map.md)')
  .argument('<dir>', 'Run folder with candidates.csv and run-summary.json')
  .option('--dry-run', `Write the payload to <dir>/${DRY_RUN_FILE} instead of sending it`)
  .option('--allow-partial', 'Send the run even though some Places queries failed')
  .action(async (dir: string, opts: CliOptions): Promise<void> => {
    try {
      const report = await pushRun({ dir, dryRun: opts.dryRun ?? false, allowPartial: opts.allowPartial ?? false })
      process.stdout.write(`${report}\n`)
    } catch (err) {
      process.stderr.write(`\nError: ${err instanceof Error ? err.message : String(err)}\n`)
      process.exit(1)
    }
  })

// Only parse argv when run directly, so tests can import the functions above
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  program.parse()
}
