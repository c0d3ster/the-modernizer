import { z } from 'zod'

import { detectedProjectFeatureSchema } from './inspection.js'
import { leadSiteContentSchema } from './lead-site-content.js'

// The payload `pnpm push-run` sends to c0d3ster's /api/discovery/runs, per docs/prd/lead-map.md
// "Export payload". c0d3ster validates it again with a vendored copy, so keep changes additive
// within a version.
export const DISCOVERY_RUN_EXPORT_VERSION = 1

const latitudeSchema = z.number().min(-90).max(90)
const longitudeSchema = z.number().min(-180).max(180)

// What a run searched. A discriminated union so new kinds land without a schema v2. v1 runs only
// produce 'city' and 'zips'; 'circle' and 'boundary' are for map-based scans.
export const searchAreaSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('city'), city: z.string().min(1), state: z.string().min(1) }),
  z.object({ kind: z.literal('zips'), zips: z.array(z.string().regex(/^\d{5}$/)).min(1) }),
  z.object({
    kind: z.literal('circle'),
    center: z.object({ latitude: latitudeSchema, longitude: longitudeSchema }),
    radiusMeters: z.number().positive(),
  }),
  z.object({
    kind: z.literal('boundary'),
    type: z.enum(['place', 'zcta']),
    geoid: z.string().min(1),
    name: z.string().min(1),
  }),
])

const count = z.number().int().nonnegative()
const signal = z.number().min(0).max(100).nullable()

// dead_site: Google lists a website but it doesn't load, so the business needs a new site.
// parked_domain: the domain resolves to a parking or for-sale page instead of a site. social_page: the listed website is a social profile (a Facebook page), so the
// business has no site of its own. unreachable: a bot check or rate limit answered; the site may
// be fine.
export const LEAD_KINDS = ['scored', 'greenfield', 'dead_site', 'parked_domain', 'social_page', 'unreachable'] as const

export const leadSignalsSchema = z.object({
  visual: signal,
  staticV2: signal,
  code: signal,
  seo: signal,
  accessibility: signal,
  bestPractices: signal,
  // Not in the score; a talking point
  performance: signal,
})

export const leadSchema = z.object({
  // Stable Google id: the upsert key across runs
  placeId: z.string().min(1),
  name: z.string(),
  kind: z.enum(LEAD_KINDS),
  vertical: z.string(),
  phone: z.string(),
  address: z.string(),
  latitude: latitudeSchema.nullable(),
  longitude: longitudeSchema.nullable(),
  url: z.string().nullable(),
  reviewCount: count,
  rating: z.number().min(0).max(5).nullable(),
  // Composite; null for greenfield and unreachable
  score: z.number().min(0).max(100).nullable(),
  pitch: z.boolean().nullable(),
  signals: leadSignalsSchema.nullable(),
  notes: z.string(),
  platform: z.array(z.string()),
  detectedFeatures: z.array(detectedProjectFeatureSchema),
  screenshotUrl: z.string().nullable(),
  // A logo was found on the site; null when the site wasn't captured
  hasLogo: z.boolean().nullable(),
  // null for leads with no site, and for scored leads whose content wasn't captured
  siteContent: leadSiteContentSchema.nullable(),
})

export const runCoverageSchema = z.object({
  foundCount: count,
  dedupedCount: count,
  filteredCount: count,
  skippedKnownCount: count,
  scoredCount: count,
  // deadSiteCount + parkedDomainCount + socialPageCount + blockedCount
  unreachableCount: count,
  deadSiteCount: count,
  parkedDomainCount: count,
  socialPageCount: count,
  blockedCount: count,
  pitchCount: count,
  // Scored from pitchThreshold up to maybeThreshold
  maybeCount: count,
  // Queries that hit the 60-result cap
  truncatedQueries: z.array(z.string()),
  // Queries that errored, so the run is missing their results. push-run only sends a run with
  // any when given --allow-partial.
  failedQueries: z.array(z.string()),
})

export const discoveryRunExportSchema = z.object({
  version: z.literal(DISCOVERY_RUN_EXPORT_VERSION),
  // e.g. "virginia-beach-va-2026-11-21-0930" (local date and time); makes a re-push idempotent
  runId: z.string().min(1),
  city: z.string(),
  state: z.string(),
  area: searchAreaSchema,
  ranAt: z.string().datetime(),
  pitchThreshold: z.number(),
  // Stored per run like pitchThreshold, so old runs keep their meaning
  maybeThreshold: z.number(),
  coverage: runCoverageSchema,
  leads: z.array(leadSchema),
})

export type SearchArea = z.infer<typeof searchAreaSchema>
export type LeadKind = (typeof LEAD_KINDS)[number]
export type LeadSignals = z.infer<typeof leadSignalsSchema>
export type Lead = z.infer<typeof leadSchema>
export type RunCoverageExport = z.infer<typeof runCoverageSchema>
export type DiscoveryRunExport = z.infer<typeof discoveryRunExportSchema>
