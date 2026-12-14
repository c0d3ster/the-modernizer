import { describe, expect, it } from 'vitest'

import { discoveryRunExportSchema, searchAreaSchema } from './discovery-run-export.js'
import type { DiscoveryRunExport, Lead, SearchArea } from './discovery-run-export.js'

const lead: Lead = {
  placeId: 'ChIJ123',
  name: 'Good Plumbing Co',
  kind: 'scored',
  vertical: 'plumber',
  phone: '(757) 555-0101',
  address: '1 Good St, Virginia Beach, VA',
  latitude: 36.85,
  longitude: -75.98,
  url: 'https://goodplumbing.example.com',
  reviewCount: 42,
  rating: 4.6,
  score: 48.5,
  pitch: true,
  signals: { visual: 40, staticV2: 60, code: null, seo: 80, accessibility: 70, bestPractices: 90, performance: 35 },
  notes: 'no_ssl',
  platform: ['WordPress'],
  detectedFeatures: [{ feature: 'reviews', label: 'Reviews & Testimonials', detail: 'Elfsight widget' }],
  screenshotUrl: null,
  hasLogo: null,
  siteContent: null,
}

const runExport = (area: SearchArea): DiscoveryRunExport => ({
  version: 1,
  runId: 'virginia-beach-va-2026-11-21-0930',
  city: 'Virginia Beach',
  state: 'VA',
  area,
  ranAt: '2026-11-21T14:00:00.000Z',
  pitchThreshold: 81,
  maybeThreshold: 86,
  coverage: {
    foundCount: 120,
    dedupedCount: 100,
    filteredCount: 20,
    skippedKnownCount: 0,
    scoredCount: 70,
    unreachableCount: 5,
    deadSiteCount: 3,
    parkedDomainCount: 0,
    socialPageCount: 0,
    blockedCount: 2,
    pitchCount: 30,
    maybeCount: 12,
    truncatedQueries: ['plumber 23451'],
    failedQueries: [],
  },
  leads: [lead, { ...lead, placeId: 'ChIJ456', kind: 'greenfield', url: null, score: null, pitch: null, signals: null, platform: [], detectedFeatures: [] }],
})

const CITY: SearchArea = { kind: 'city', city: 'Virginia Beach', state: 'VA' }

const AREAS: SearchArea[] = [
  CITY,
  { kind: 'zips', zips: ['23451', '23452'] },
  { kind: 'circle', center: { latitude: 36.85, longitude: -75.98 }, radiusMeters: 5000 },
  { kind: 'boundary', type: 'place', geoid: '5182000', name: 'Virginia Beach city' },
  { kind: 'boundary', type: 'zcta', geoid: '23451', name: '23451' },
]

describe('discoveryRunExportSchema', () => {
  it.each(AREAS)('accepts a $kind area', (area) => {
    expect(discoveryRunExportSchema.parse(runExport(area))).toEqual(runExport(area))
  })

  it('rejects any version but 1', () => {
    const payload = { ...runExport(CITY), version: 2 }
    expect(discoveryRunExportSchema.safeParse(payload).success).toBe(false)
  })

  it('rejects an unknown area kind', () => {
    const payload = { ...runExport(CITY), area: { kind: 'polygon', points: [] } }
    expect(discoveryRunExportSchema.safeParse(payload).success).toBe(false)
  })

  it('rejects an unknown lead kind', () => {
    const payload = { ...runExport(CITY), leads: [{ ...lead, kind: 'maybe' }] }
    expect(discoveryRunExportSchema.safeParse(payload).success).toBe(false)
  })
})

describe('searchAreaSchema', () => {
  it('rejects a boundary type outside place and zcta', () => {
    expect(searchAreaSchema.safeParse({ kind: 'boundary', type: 'county', geoid: '51810', name: 'X' }).success).toBe(false)
  })

  it('rejects malformed ZIPs and an empty ZIP list', () => {
    expect(searchAreaSchema.safeParse({ kind: 'zips', zips: ['2345'] }).success).toBe(false)
    expect(searchAreaSchema.safeParse({ kind: 'zips', zips: [] }).success).toBe(false)
  })
})
