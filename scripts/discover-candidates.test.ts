import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { DiscoveryFetchResult } from '@modernizer/crawler'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import {
  CANDIDATES_CSV_HEADER,
  EMPTY_RUN,
  RunWriter,
  buildPlacesQuery,
  buildRunSummary,
  candidatesToCsv,
  candidatesToResume,
  classifyLoadedPage,
  classifyPageFailure,
  isUnreachable,
  readExistingRun,
  formatRunFunnel,
  inspectionsToJson,
  writeRunSummary,
  fetchHomepage,
  rankCandidates,
  readContinuingCandidates,
  scoreCandidate,
  scoreCandidates,
  toWaybackLookupUrl,
  dedupeByPlaceId,
  fetchAllPagesForQuery,
  parseZips,
  greenfieldLeadsToCsv,
  isKnownChain,
  routeStage2,
  runDiscovery,
  createSeenLeadFilter,
  loadSeenPlaceIds,
  skipKnownLeads,
  unreachableToCsv,
  type ContinuingCandidate,
  type GreenfieldLead,
  type KnownLeadFilter,
  type DiscoveryResult,
  type RawPlaceResultWithVertical,
  type ScoredCandidate,
  type ScoringResult,
  contentPageFetcher,
} from './discover-candidates.js'

// Fabricated (not recorded from a live call — no GOOGLE_PLACES_API_KEY is available in
// this environment) Places API (New) response shapes, matching the fields requested via
// the field mask in discover-candidates.ts. Used to build against and unit-test the
// pipeline without network access; confirm against a live call before trusting them.
interface FakePlace {
  id: string
  name: string
  websiteUri?: string
  userRatingCount?: number
  rating?: number
  nationalPhoneNumber?: string
  formattedAddress?: string
  location?: { latitude: number; longitude: number }
}

const textSearchPage = (
  places: FakePlace[],
  nextPageToken?: string
): { places: unknown[]; nextPageToken?: string } => ({
  places: places.map(({ name, ...rest }) => ({ ...rest, displayName: { text: name } })),
  ...(nextPageToken ? { nextPageToken } : {}),
})

const textQueryOf = (init: RequestInit): string =>
  z.object({ textQuery: z.string() }).parse(JSON.parse(String(init.body))).textQuery

describe('buildPlacesQuery', () => {
  it('formats business type, city, and state into a query string', () => {
    expect(buildPlacesQuery('plumber', { city: 'Austin', state: 'TX' })).toBe(
      'plumber Austin TX'
    )
  })

  it('puts the ZIP in place of the city when one is given', () => {
    expect(buildPlacesQuery('plumber', { city: 'Virginia Beach', state: 'VA' }, '23451')).toBe(
      'plumber 23451 VA'
    )
  })
})

describe('parseZips', () => {
  it('splits, trims, and drops repeated ZIPs', () => {
    expect(parseZips('23451, 23452,23451')).toEqual(['23451', '23452'])
  })

  it('rejects anything that is not exactly 5 digits', () => {
    expect(() => parseZips('23451,2345,234520,abcde,')).toThrow(
      '--zips must be comma-separated 5-digit ZIPs, got: "2345", "234520", "abcde", ""'
    )
  })
})

describe('isKnownChain', () => {
  it('matches known chains case-insensitively as a substring', () => {
    expect(isKnownChain("Domino's Pizza")).toBe(true)
    expect(isKnownChain('JIFFY LUBE #482')).toBe(true)
    expect(isKnownChain('jiffy lube of austin')).toBe(true)
  })

  it('does not match independent businesses', () => {
    expect(isKnownChain("Rosa's Family Diner")).toBe(false)
    expect(isKnownChain('Austin Plumbing Co')).toBe(false)
  })
})

describe('dedupeByPlaceId', () => {
  it('drops later duplicates and keeps first-seen order', () => {
    const records = [
      { placeId: 'a', n: 1 },
      { placeId: 'b', n: 2 },
      { placeId: 'a', n: 3 },
    ]
    expect(dedupeByPlaceId(records)).toEqual([
      { placeId: 'a', n: 1 },
      { placeId: 'b', n: 2 },
    ])
  })
})

describe('routeStage2', () => {
  const base: Omit<RawPlaceResultWithVertical, 'placeId' | 'name'> = {
    website: 'https://example.com',
    reviewCount: 50,
    rating: 4.5,
    phone: '(512) 555-0100',
    address: '1 Test St',
    vertical: 'plumber',
    latitude: null,
    longitude: null,
  }

  it('routes no-website results to greenfield regardless of review count', () => {
    const records: RawPlaceResultWithVertical[] = [
      { ...base, placeId: 'p1', name: 'No Site Co', website: null, reviewCount: 1 },
    ]
    const { continuing, greenfield } = routeStage2(records)
    expect(continuing).toHaveLength(0)
    expect(greenfield).toHaveLength(1)
  })

  it('drops has-website results below the minimum review count', () => {
    const records: RawPlaceResultWithVertical[] = [
      { ...base, placeId: 'p2', name: 'Too New Co', reviewCount: 4 },
    ]
    expect(routeStage2(records)).toEqual({ continuing: [], greenfield: [], filteredCount: 1 })
  })

  it('keeps has-website results at the minimum review count', () => {
    const records: RawPlaceResultWithVertical[] = [
      { ...base, placeId: 'p3', name: 'Min Boundary Co', reviewCount: 5 },
    ]
    expect(routeStage2(records).continuing).toHaveLength(1)
  })

  it('keeps has-website results with a high review count', () => {
    const records: RawPlaceResultWithVertical[] = [
      { ...base, placeId: 'p5', name: 'Busy Cafe Co', reviewCount: 769 },
    ]
    expect(routeStage2(records)).toEqual({ continuing: records, greenfield: [], filteredCount: 0 })
  })

  it('drops known chains even with a qualifying review count', () => {
    const records: RawPlaceResultWithVertical[] = [
      { ...base, placeId: 'p6', name: "Domino's Pizza", reviewCount: 50 },
    ]
    expect(routeStage2(records)).toEqual({ continuing: [], greenfield: [], filteredCount: 1 })
  })

  it('continues has-website, non-chain, in-range results', () => {
    const records: RawPlaceResultWithVertical[] = [
      { ...base, placeId: 'p7', name: 'Good Prospect Co', reviewCount: 50 },
    ]
    const { continuing } = routeStage2(records)
    expect(continuing).toEqual(records)
  })
})

describe('greenfieldLeadsToCsv', () => {
  it('writes the header and rows matching the doc schema exactly', () => {
    const csv = greenfieldLeadsToCsv([
      {
        businessName: 'Rosa\'s Diner',
        phone: '(512) 555-0100',
        address: '100 Main St, Austin, TX',
        city: 'Austin',
        state: 'TX',
        vertical: 'restaurant',
        reviewCount: 3,
        rating: 4.2,
        placeId: 'place-1',
        latitude: 30.2672,
        longitude: -97.7431,
      },
    ])

    const lines = csv.trim().split('\n')
    expect(lines[0]).toBe(
      'business_name,phone,address,city,state,vertical,review_count,rating,place_id,latitude,longitude'
    )
    expect(lines[1]).toBe(
      'Rosa\'s Diner,(512) 555-0100,"100 Main St, Austin, TX",Austin,TX,restaurant,3,4.2,place-1,30.2672,-97.7431'
    )
  })

  it('escapes embedded quotes', () => {
    const csv = greenfieldLeadsToCsv([
      {
        businessName: 'The "Best" Shop',
        phone: '',
        address: '',
        city: 'Austin',
        state: 'TX',
        vertical: 'plumber',
        reviewCount: 0,
        rating: null,
        placeId: 'place-2',
        latitude: null,
        longitude: null,
      },
    ])
    expect(csv).toContain('"The ""Best"" Shop"')
  })
})

describe('fetchAllPagesForQuery', () => {
  it('stops after 3 pages even when a next_page_token keeps being returned', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () =>
        textSearchPage(
          [{ id: `p-${Math.random()}`, name: 'Infinite Co', userRatingCount: 10 }],
          'always-another-token'
        ),
    })) as unknown as typeof fetch

    const { results, truncated } = await fetchAllPagesForQuery('plumber Austin TX', {
      apiKey: 'test-key',
      fetchImpl,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(results).toHaveLength(3)
    // A token remains after page 3: more results than the cap returned
    expect(truncated).toBe(true)
  }, 10000)

  it('POSTs to the Places API (New) with key, field mask, and page token headers/body', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({
      ok: true,
      json: async () => textSearchPage([{ id: 'p1', name: 'One Co' }], 'tok-2'),
    }))
    const fetchImpl = fetchMock as unknown as typeof fetch

    await fetchAllPagesForQuery('plumber Austin TX', { apiKey: 'test-key', fetchImpl })

    const [firstCall, secondCall] = fetchMock.mock.calls
    if (!firstCall || !secondCall) throw new Error('expected two page requests')
    const [firstUrl, firstInit] = firstCall
    expect(firstUrl).toBe('https://places.googleapis.com/v1/places:searchText')
    expect(firstInit.method).toBe('POST')
    const headers = firstInit.headers as Record<string, string>
    expect(headers['X-Goog-Api-Key']).toBe('test-key')
    expect(headers['X-Goog-FieldMask']).toContain('nextPageToken')
    expect(headers['X-Goog-FieldMask']).toContain('places.websiteUri')
    expect(headers['X-Goog-FieldMask']).toContain('places.location')
    expect(JSON.parse(String(firstInit.body))).toEqual({
      textQuery: 'plumber Austin TX',
      pageSize: 20,
    })

    // Second page re-sends the same textQuery plus the token from page 1.
    expect(JSON.parse(String(secondCall[1].body))).toEqual({
      textQuery: 'plumber Austin TX',
      pageSize: 20,
      pageToken: 'tok-2',
    })
  }, 10000)

  it('returns no results when the response omits `places` entirely', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({}),
    })) as unknown as typeof fetch

    const pages = await fetchAllPagesForQuery('nothing Austin TX', {
      apiKey: 'test-key',
      fetchImpl,
    })
    expect(pages).toEqual({ results: [], truncated: false })
  })

  it('stops paging on an empty page even when it carries a next page token', async () => {
    const pages = [
      textSearchPage([{ id: 'p1', name: 'One Co' }], 'tok-2'),
      textSearchPage([], 'tok-3'),
    ]
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => pages.shift() ?? textSearchPage([{ id: 'unexpected', name: 'Extra Co' }]),
    })) as unknown as typeof fetch

    const { results, truncated } = await fetchAllPagesForQuery('plumber 23451 VA', {
      apiKey: 'test-key',
      fetchImpl,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(results.map((result) => result.placeId)).toEqual(['p1'])
    expect(truncated).toBe(false)
  }, 10000)

  it('is not truncated when a query ends early with no next page token', async () => {
    const pages = [
      textSearchPage([{ id: 'p1', name: 'One Co' }], 'tok-2'),
      textSearchPage([{ id: 'p2', name: 'Two Co' }]),
    ]
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => pages.shift() ?? textSearchPage([{ id: 'unexpected', name: 'Extra Co' }]),
    })) as unknown as typeof fetch

    const { results, truncated } = await fetchAllPagesForQuery('plumber 23451 VA', {
      apiKey: 'test-key',
      fetchImpl,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(results.map((result) => result.placeId)).toEqual(['p1', 'p2'])
    expect(truncated).toBe(false)
  }, 10000)
})

describe('runDiscovery', () => {
  it('throws when no API key is available', async () => {
    const originalKey = process.env['GOOGLE_PLACES_API_KEY']
    delete process.env['GOOGLE_PLACES_API_KEY']

    await expect(
      runDiscovery({ city: 'Austin', state: 'TX', businessTypes: ['plumber'] })
    ).rejects.toThrow('GOOGLE_PLACES_API_KEY')

    if (originalKey) process.env['GOOGLE_PLACES_API_KEY'] = originalKey
  })

  it('dedups, filters, and maps phone/address from the single Text Search call', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({
      ok: true,
      json: async () =>
        textSearchPage([
          {
            id: 'continuing-1',
            name: 'Good Plumbing Co',
            websiteUri: 'https://goodplumbing.example.com',
            userRatingCount: 42,
            rating: 4.6,
            nationalPhoneNumber: '(512) 555-0101',
            formattedAddress: '1 Good St',
            location: { latitude: 30.2672, longitude: -97.7431 },
          },
          {
            id: 'greenfield-1',
            name: 'No Site Plumbing',
            userRatingCount: 8,
            rating: 3.9,
            nationalPhoneNumber: '(512) 555-0102',
            formattedAddress: '2 None St',
          },
          {
            id: 'dropped-chain',
            name: 'Jiffy Lube',
            websiteUri: 'https://jiffylube.example.com',
            userRatingCount: 200,
          },
          {
            id: 'dropped-review-count',
            name: 'Too Few Reviews Co',
            websiteUri: 'https://tinyco.example.com',
            userRatingCount: 2,
          },
        ]),
    }))
    const fetchImpl = fetchMock as unknown as typeof fetch

    const { continuing, greenfield, placesRequests } = await runDiscovery(
      { city: 'Austin', state: 'TX', businessTypes: ['plumber'] },
      { apiKey: 'test-key', fetchImpl }
    )

    // Without zips: one city-wide query per business type, as before
    expect(placesRequests).toBe(1)
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({
      textQuery: 'plumber Austin TX',
      pageSize: 20,
    })

    expect(continuing).toEqual([
      {
        name: 'Good Plumbing Co',
        website: 'https://goodplumbing.example.com',
        placeId: 'continuing-1',
        reviewCount: 42,
        rating: 4.6,
        phone: '(512) 555-0101',
        address: '1 Good St',
        city: 'Austin',
        state: 'TX',
        vertical: 'plumber',
        latitude: 30.2672,
        longitude: -97.7431,
      },
    ])

    expect(greenfield).toEqual([
      {
        businessName: 'No Site Plumbing',
        phone: '(512) 555-0102',
        address: '2 None St',
        city: 'Austin',
        state: 'TX',
        vertical: 'plumber',
        reviewCount: 8,
        rating: 3.9,
        placeId: 'greenfield-1',
        latitude: null,
        longitude: null,
      },
    ])

    // One query, one page, no follow-up enrichment calls.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('runs one query per business type per ZIP and keeps a place found by two ZIPs once', async () => {
    const shared = {
      id: 'shared-1',
      name: 'Border Plumbing',
      nationalPhoneNumber: '(757) 555-0100',
      formattedAddress: '1 Line Rd',
    }
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const textQuery = textQueryOf(init)
      // Both plumber ZIP queries return the shared place, plus one place of their own
      const places = textQuery.startsWith('plumber')
        ? [shared, { id: `own-${textQuery}`, name: `Own ${textQuery}` }]
        : []
      return { ok: true, json: async () => textSearchPage(places) }
    })
    const fetchImpl = fetchMock as unknown as typeof fetch

    const { greenfield, placesRequests } = await runDiscovery(
      {
        city: 'Virginia Beach',
        state: 'VA',
        businessTypes: ['plumber', 'dentist'],
        zips: ['23451', '23452'],
      },
      { apiKey: 'test-key', fetchImpl }
    )

    expect(fetchMock.mock.calls.map(([, init]) => textQueryOf(init))).toEqual([
      'plumber 23451 VA',
      'plumber 23452 VA',
      'dentist 23451 VA',
      'dentist 23452 VA',
    ])
    expect(placesRequests).toBe(4)

    expect(greenfield.map((lead) => lead.placeId)).toEqual([
      'shared-1',
      'own-plumber 23451 VA',
      'own-plumber 23452 VA',
    ])
    // Rows are labeled with --city/--state, not the ZIP
    expect(greenfield[0]).toMatchObject({ city: 'Virginia Beach', state: 'VA', vertical: 'plumber' })
  }, 10000)

  it('does not count a request that failed before Google answered, and records the failed query', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (textQueryOf(init) === 'dentist 23452 VA') throw new Error('ECONNRESET')
      return { ok: true, json: async () => textSearchPage([]) }
    })
    const fetchImpl = fetchMock as unknown as typeof fetch
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    const { placesRequests, failedQueries } = await runDiscovery(
      { city: 'Virginia Beach', state: 'VA', businessTypes: ['plumber', 'dentist'], zips: ['23451', '23452'] },
      { apiKey: 'test-key', fetchImpl }
    )
    stderr.mockRestore()

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(placesRequests).toBe(3)
    expect(failedQueries).toEqual(['dentist 23452 VA'])
  })
})

const fetchResult = (
  finalUrl: string,
  html = '<html></html>'
): { html: string; statusCode: number; finalUrl: string } => ({
  html,
  statusCode: 200,
  finalUrl,
})

describe('fetchHomepage', () => {
  it('uses https when it works and reports SSL present', async () => {
    const fetchPage = vi.fn(async (url: string) => fetchResult(url))
    const result = await fetchHomepage('http://example.com', fetchPage)

    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(fetchPage).toHaveBeenCalledWith('https://example.com')
    expect(result).toEqual({ html: '<html></html>', url: 'https://example.com', noSsl: false })
  })

  it('adds an https scheme to bare domains', async () => {
    const fetchPage = vi.fn(async (url: string) => fetchResult(url))
    await fetchHomepage('example.com', fetchPage)
    expect(fetchPage).toHaveBeenCalledWith('https://example.com')
  })

  it('falls back to http and flags no_ssl when https fails', async () => {
    const fetchPage = vi.fn(async (url: string) =>
      url.startsWith('https://') ? null : fetchResult(url)
    )
    const result = await fetchHomepage('https://example.com', fetchPage)

    expect(fetchPage).toHaveBeenLastCalledWith('http://example.com')
    expect(result).toMatchObject({ noSsl: true })
  })

  it('does not flag no_ssl when the http fallback redirects to https', async () => {
    const fetchPage = vi.fn(async (url: string) =>
      url.startsWith('https://') ? null : fetchResult('https://example.com/')
    )
    const result = await fetchHomepage('https://example.com', fetchPage)
    expect(result).toMatchObject({ noSsl: false })
  })

  it('reports a dead site when neither fetch gets a response', async () => {
    const fetchPage = vi.fn(async () => null)
    expect(await fetchHomepage('https://example.com', fetchPage)).toEqual({ siteStatus: 'dead', detail: 'network: no response' })
  })

  it('keeps a thin page: a small site is still a site to score', async () => {
    const fetchPage = vi.fn(async (url: string) => fetchResult(url, '<html><body>Hi</body></html>'))
    expect(await fetchHomepage('https://example.com', fetchPage)).toMatchObject({ url: 'https://example.com' })
  })

  it('reports a parked domain lander as parked', async () => {
    const lander = '<html><body><img src="https://l.cdn-fileserver.com/bping.php?lf=6&vgd_rpth=%2Fola"></body></html>'
    const fetchPage = vi.fn(async (url: string) => fetchResult(url, lander))
    expect(await fetchHomepage('https://pitarestaurantva.com', fetchPage)).toEqual({
      siteStatus: 'parked',
      detail: 'parked domain lander',
    })
  })

  it('reports a bot check as blocked, even when the http fallback is dead', async () => {
    const fetchPage = vi.fn(async (url: string): Promise<DiscoveryFetchResult> =>
      url.startsWith('https://')
        ? { failure: 'status', status: 403, detail: 'Forbidden' }
        : { failure: 'network', status: null, detail: 'ECONNREFUSED' }
    )
    expect(await fetchHomepage('https://example.com', fetchPage)).toEqual({ siteStatus: 'blocked', detail: 'HTTP 403' })
  })

  it('reports a Cloudflare challenge page that answered 200 as blocked', async () => {
    const challenge = '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/x.js"></script></body></html>'
    const fetchPage = vi.fn(async (url: string) => fetchResult(url, challenge))
    expect(await fetchHomepage('https://example.com', fetchPage)).toMatchObject({ siteStatus: 'blocked' })
  })
})

describe('classifyPageFailure', () => {
  it('treats 401, 403 and 429 as blocked, and a 503 only with a challenge page', () => {
    for (const status of [401, 403, 429]) {
      expect(classifyPageFailure({ failure: 'status', status, detail: '' }).siteStatus).toBe('blocked')
    }
    expect(classifyPageFailure({ failure: 'status', status: 503, detail: '<div class="cf-chl-widget">' }).siteStatus).toBe(
      'blocked'
    )
    expect(classifyPageFailure({ failure: 'status', status: 503, detail: 'Service Unavailable' })).toEqual({
      siteStatus: 'dead',
      detail: 'HTTP 503',
    })
  })

  it('treats DNS, TLS, timeouts, 404s and non-HTML as dead', () => {
    expect(classifyPageFailure({ failure: 'network', status: null, detail: 'ENOTFOUND' })).toEqual({
      siteStatus: 'dead',
      detail: 'network: ENOTFOUND',
    })
    expect(classifyPageFailure({ failure: 'tls', status: null, detail: 'CERT_HAS_EXPIRED' }).siteStatus).toBe('dead')
    expect(classifyPageFailure({ failure: 'timeout', status: null, detail: 'no response within 30s' }).siteStatus).toBe('dead')
    expect(classifyPageFailure({ failure: 'status', status: 404, detail: '' })).toEqual({ siteStatus: 'dead', detail: 'HTTP 404' })
    expect(classifyPageFailure({ failure: 'non_html', status: 200, detail: 'application/pdf' })).toEqual({
      siteStatus: 'dead',
      detail: 'not HTML (application/pdf)',
    })
  })

  it('does not mistake a contact form reCAPTCHA for a bot check', () => {
    expect(classifyLoadedPage('<html><body><form><div class="g-recaptcha"></div></form></body></html>')).toBeNull()
  })
})

describe('toWaybackLookupUrl', () => {
  it('strips scheme, query, and a bare root path', () => {
    expect(toWaybackLookupUrl('https://example.com/?utm_source=gmb')).toBe('example.com')
  })

  it('keeps a non-root path', () => {
    expect(toWaybackLookupUrl('https://example.com/austin/?ref=x')).toBe('example.com/austin/')
  })

  it('returns unparseable input unchanged', () => {
    expect(toWaybackLookupUrl('not a url')).toBe('not a url')
  })
})

const baseCandidate: ContinuingCandidate = {
  name: 'Good Plumbing Co',
  website: 'https://goodplumbing.example.com',
  placeId: 'p1',
  reviewCount: 42,
  rating: 4.4,
  phone: '(512) 555-0101',
  address: '1 Good St, Austin, TX',
  city: 'Austin',
  state: 'TX',
  vertical: 'plumber',
  latitude: 30.2672,
  longitude: -97.7431,
}

const MODERN_HTML = `<html><head>
  <meta name="viewport" content="width=device-width">
  <meta property="og:title" content="Modern">
</head><body><img src="a.jpg" srcset="a.jpg 1x, a@2x.jpg 2x" alt=""><p>Modern site</p><p>© 2026 Good Plumbing</p></body></html>`

// scoreCandidate for a site that loads; fails the test if it didn't
const scoreReachable = async (...args: Parameters<typeof scoreCandidate>): Promise<ScoredCandidate> => {
  const result = await scoreCandidate(...args)
  if (isUnreachable(result)) throw new Error(`expected a scored site, got ${result.siteStatus}: ${result.detail}`)
  return result
}

describe('scoreCandidate', () => {
  const now = new Date('2026-01-01T00:00:00Z')

  it('scores on static v2 alone when PSI and the visual score are unavailable', async () => {
    const scored = await scoreReachable(baseCandidate, {
      fetchPage: async (url) => fetchResult(url, MODERN_HTML),
      fetchSnapshots: async () => [],
      fetchPsi: async () => null,
      now,
    })

    expect(scored.psiAvailable).toBe(false)
    expect(scored.score).toBe(100)
    expect(scored.pitch).toBe(false)
    expect(scored.staticV2.score).toBe(100)
    expect(scored.staticScore.score).toBe(100)
    expect(scored.missing).toEqual(['visual', 'code', 'seo', 'accessibility', 'bestPractices'])
    expect(scored.stalenessSource).toBe('none')
  })

  it('fills platform from the static homepage HTML when there is no visual score (--no-visual)', async () => {
    const wordpress = MODERN_HTML.replace('</head>', '<link rel="stylesheet" href="/wp-content/themes/astra/style.css"></head>')
    const scored = await scoreReachable(baseCandidate, {
      fetchPage: async (url) => fetchResult(url, wordpress),
      fetchSnapshots: async () => [],
      fetchPsi: async () => null,
      now,
    })

    expect(scored.platform).toEqual(['WordPress'])
    expect(scored.detectedFeatures).toEqual([])
    const [, row] = candidatesToCsv([scored]).split('\n')
    expect(row?.endsWith(',WordPress,,p1,42,4.4')).toBe(true)
  })

  it('keeps the inspection platform and features when the visual score failed', async () => {
    const detectedFeatures = [{ feature: 'online_booking' as const, label: 'Online Booking', detail: 'Booking (Calendly)' }]
    const scored = await scoreReachable(baseCandidate, {
      fetchPage: async (url) => fetchResult(url, MODERN_HTML),
      fetchSnapshots: async () => [],
      fetchPsi: async () => null,
      scoreVisual: async () => ({ points: null, costUsd: 0, platform: ['Squarespace'], detectedFeatures }),
      now,
    })

    expect(scored.missing).toContain('visual')
    expect(scored.platform).toEqual(['Squarespace'])
    expect(scored.detectedFeatures).toEqual(detectedFeatures)
  })

  it('combines visual at half with static v2 and the PSI signals at a tenth each', async () => {
    const scoreVisual = vi.fn(async () => ({ points: 50, costUsd: 0.03, platform: [], detectedFeatures: [] }))
    const scored = await scoreReachable(baseCandidate, {
      fetchPage: async (url) => fetchResult(url, MODERN_HTML),
      fetchSnapshots: async () => [],
      fetchPsi: async () => ({ performance: 40, seo: 60, accessibility: 80, score: 61, bestPractices: 90, code: 70 }),
      scoreVisual,
      now,
    })

    expect(scoreVisual).toHaveBeenCalledWith('https://goodplumbing.example.com', 'good-plumbing-co-p1')
    expect(scored.psiAvailable).toBe(true)
    expect(scored.score).toBeCloseTo(0.5 * 50 + 0.1 * (100 + 70 + 60 + 80 + 90))
    expect(scored.pitch).toBe(true)
    expect(scored.missing).toEqual([])
  })

  it('looks up staleness on the fetched URL without query params', async () => {
    const fetchSnapshots = vi.fn(async () => [{ timestamp: '20200101000000', digest: 'a' }])
    const scored = await scoreReachable(
      { ...baseCandidate, website: 'https://goodplumbing.example.com/?utm_source=gmb' },
      {
        fetchPage: async (url) => fetchResult(url, MODERN_HTML),
        fetchSnapshots,
        fetchPsi: async () => null,
        now,
      }
    )

    expect(fetchSnapshots).toHaveBeenCalledWith('goodplumbing.example.com')
    expect(scored.lastChanged).toBe('2020-01-01')
    // 6 years stale -> capped 20-point staleness weight
    expect(scored.staticScore.score).toBe(80)
  })

  it('captures site content from the homepage and the linked about page', async () => {
    const pages: Record<string, string> = {
      'https://goodplumbing.example.com': `<html><head><title>Good Plumbing Co</title></head><body>
        <header><img src="/logo.png" alt="Good Plumbing Co"><nav><a href="/">Home</a><a href="/about">About</a></nav></header>
        <h1>Plumbing done right</h1></body></html>`,
      'https://goodplumbing.example.com/about': '<html><body><p>Three generations of plumbers serving Virginia Beach with honest prices.</p></body></html>',
    }
    const fetchPage = vi.fn(async (url: string) => fetchResult(url, pages[url] ?? '<html></html>'))
    const scored = await scoreReachable(baseCandidate, { fetchPage, fetchSnapshots: async () => [], fetchPsi: async () => null, now })

    expect(fetchPage).toHaveBeenCalledWith('https://goodplumbing.example.com/about')
    expect(scored.siteContent).toMatchObject({
      siteName: 'Good Plumbing Co',
      headline: 'Plumbing done right',
      logoUrl: 'https://goodplumbing.example.com/logo.png',
      about: 'Three generations of plumbers serving Virginia Beach with honest prices.',
    })
  })

  it('scores the site with null site content when the capture fails', async () => {
    const scored = await scoreReachable(baseCandidate, {
      fetchPage: async (url) => fetchResult(url, MODERN_HTML),
      fetchSnapshots: async () => [],
      fetchPsi: async () => null,
      captureContent: async () => {
        throw new Error('boom')
      },
      now,
    })
    expect(scored.siteContent).toBeNull()
  })

  it('returns the candidate with why its site could not be scored', async () => {
    const result = await scoreCandidate(baseCandidate, {
      fetchPage: async () => null,
      fetchSnapshots: async () => [],
      fetchPsi: async () => null,
    })
    expect(result).toEqual({ ...baseCandidate, siteStatus: 'dead', detail: 'network: no response' })
  })
})

const scoredFixture = (overrides: Partial<ScoredCandidate> = {}): ScoredCandidate => ({
  ...baseCandidate,
  score: 50,
  pitch: true,
  missing: ['visual', 'code', 'seo', 'accessibility', 'bestPractices'],
  psiAvailable: false,
  staticV2: { score: 60, copyrightYearsBehind: null, noSrcset: true, inlineStyles: 0 },
  visual: null,
  staticScore: {
    score: 50,
    noSsl: false,
    noViewport: true,
    oldJquery: false,
    oldWpTheme: false,
    noOgTags: true,
    tableLayout: false,
    ieCompatible: false,
    notes: 'no_viewport, no_og_tags',
  },
  lastChanged: null,
  stalenessSource: 'none',
  psi: null,
  platform: [],
  detectedFeatures: [],
  siteContent: null,
  ...overrides,
})

describe('rankCandidates', () => {
  it('sorts by score ascending and keeps ties in input order', () => {
    const ranked = rankCandidates([
      scoredFixture({ name: 'C', score: 70 }),
      scoredFixture({ name: 'A1', score: 30 }),
      scoredFixture({ name: 'B', score: 50 }),
      scoredFixture({ name: 'A2', score: 30 }),
    ])
    expect(ranked.map(({ name }) => name)).toEqual(['A1', 'A2', 'B', 'C'])
  })
})

describe('scoreCandidates', () => {
  it('ranks reachable candidates and separates unreachable ones', async () => {
    const pages: Record<string, string> = {
      'https://modern.example.com': MODERN_HTML,
      'https://old.example.com': '<html><body><table><tr><td>Old</td></tr></table><p>© 2015 Old</p></body></html>',
    }
    const progress: number[] = []

    const { ranked, unreachable } = await scoreCandidates(
      [
        { ...baseCandidate, name: 'Modern', website: 'https://modern.example.com' },
        { ...baseCandidate, name: 'Gone', website: 'https://gone.example.com' },
        { ...baseCandidate, name: 'Old', website: 'https://old.example.com' },
      ],
      {
        fetchPage: async (url) => {
          const html = pages[url]
          return html ? fetchResult(url, html) : null
        },
        fetchSnapshots: async () => [],
        fetchPsi: async () => null,
        concurrency: 2,
        onProgress: ({ completed }) => progress.push(completed),
      }
    )

    expect(ranked.map(({ name }) => name)).toEqual(['Old', 'Modern'])
    expect(unreachable.map(({ name }) => name)).toEqual(['Gone'])
    expect(progress.sort()).toEqual([1, 2, 3])
  })
})

describe('candidatesToCsv', () => {
  it('writes the doc-specified header in exact order', () => {
    const [header] = candidatesToCsv([]).split('\n')
    expect(header).toBe(
      'business_name,phone,address,city,state,url,score,no_ssl,no_viewport,last_changed,' +
        'old_jquery,old_wp_theme,no_og_tags,table_layout,ie_compatible,static_score,' +
        'psi_score,psi_performance,psi_seo,psi_accessibility,notes,vertical,' +
        'visual_points,static_v2_score,copyright_years_behind,no_srcset,inline_styles,' +
        'psi_best_practices,psi_code,pitch,latitude,longitude,platform,detected_features,' +
        'place_id,review_count,rating'
    )
  })

  it('leaves PSI and visual columns empty and notes what the composite left out', () => {
    const [, row] = candidatesToCsv([scoredFixture()]).split('\n')
    expect(row).toBe(
      'Good Plumbing Co,(512) 555-0101,"1 Good St, Austin, TX",Austin,TX,' +
        'https://goodplumbing.example.com,50,false,true,,false,false,true,false,false,50,' +
        ',,,,"no_viewport, no_og_tags, psi: unavailable, visual: unavailable, ' +
        'composite without: visual code seo accessibility bestPractices",plumber,' +
        ',60,,true,0,,,true,30.2672,-97.7431,,,p1,42,4.4'
    )
  })

  it('joins platform names and feature labels with "; " even when the visual score failed', () => {
    const [, row] = candidatesToCsv([
      scoredFixture({
        visual: { points: null, costUsd: 0, platform: [], detectedFeatures: [] },
        platform: ['WordPress', 'Elementor'],
        detectedFeatures: [
          { feature: 'online_booking', label: 'Online Booking', detail: 'Booking (Calendly)' },
          { feature: 'reviews', label: 'Reviews & Testimonials', detail: 'Elfsight widget' },
        ],
      }),
    ]).split('\n')

    expect(row).toContain('visual: unavailable')
    expect(row?.endsWith(',WordPress; Elementor,Online Booking; Reviews & Testimonials,p1,42,4.4')).toBe(true)
  })

  it('fills PSI columns rounded to one decimal when available', () => {
    const [, row] = candidatesToCsv([
      scoredFixture({
        address: '1 Good St',
        score: 47.123,
        psiAvailable: true,
        psi: { performance: 41.5, seo: 92, accessibility: 77.77, score: 72.58, bestPractices: 96.04, code: 60 },
        visual: { points: 41, costUsd: 0.03, platform: [], detectedFeatures: [] },
        lastChanged: '2019-04-02',
        stalenessSource: 'wayback',
      }),
    ]).split('\n')

    const cells = row?.split(',') ?? []
    expect(cells[6]).toBe('47.1')
    expect(cells[9]).toBe('2019-04-02')
    expect(row).toContain(',72.6,41.5,92,77.8,')
    expect(row?.endsWith(',41,60,,true,0,96,60,true,30.2672,-97.7431,,,p1,42,4.4')).toBe(true)
  })
})

describe('inspectionsToJson', () => {
  it('maps each place_id to its full detected features', () => {
    const detectedFeatures = [{ feature: 'reviews' as const, label: 'Reviews & Testimonials', detail: 'Elfsight widget' }]
    const json = inspectionsToJson([scoredFixture({ detectedFeatures }), scoredFixture({ placeId: 'p2' })])
    expect(JSON.parse(json)).toEqual({ p1: detectedFeatures, p2: [] })
  })
})

describe('readContinuingCandidates', () => {
  it('rejects a file that does not match the continuing-candidate shape', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'discover-'))
    const filePath = path.join(dir, 'continuing-candidates.json')
    await writeFile(filePath, JSON.stringify([{ name: 'Missing fields' }]), 'utf-8')

    await expect(readContinuingCandidates(filePath)).rejects.toThrow()
  })

  it('reads a valid handoff file', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'discover-'))
    const filePath = path.join(dir, 'continuing-candidates.json')
    await writeFile(filePath, JSON.stringify([baseCandidate]), 'utf-8')

    expect(await readContinuingCandidates(filePath)).toEqual([baseCandidate])
  })

  it('reads a file written before candidates kept their vertical', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'discover-'))
    const filePath = path.join(dir, 'continuing-candidates.json')
    const { vertical: _vertical, latitude: _latitude, longitude: _longitude, rating: _rating, ...legacy } = baseCandidate
    await writeFile(filePath, JSON.stringify([legacy]), 'utf-8')

    expect(await readContinuingCandidates(filePath)).toEqual([
      { ...legacy, vertical: '', latitude: null, longitude: null, rating: null },
    ])
  })
})

describe('run coverage', () => {
  const withSite = (id: string, name: string, userRatingCount = 50): FakePlace => ({
    id,
    name,
    websiteUri: `https://${id}.example.com`,
    userRatingCount,
  })

  // 23451 fills all three pages and still has a token (truncated); 23452 ends after one page.
  // The shared place comes back from both, one is a chain, one has too few reviews.
  const pagesByRequest: Record<string, ReturnType<typeof textSearchPage>> = {
    'plumber 23451 VA|': textSearchPage([withSite('shared', 'Shared Plumbing'), withSite('a1', 'A One')], 'a-2'),
    'plumber 23451 VA|a-2': textSearchPage([withSite('a2', 'A Two')], 'a-3'),
    'plumber 23451 VA|a-3': textSearchPage([withSite('a3', 'Jiffy Lube', 200)], 'a-4'),
    'plumber 23452 VA|': textSearchPage([
      withSite('shared', 'Shared Plumbing'),
      withSite('b1', 'B Too New', 2),
      { id: 'b2', name: 'B No Site' },
    ]),
  }

  const zipsConfig = { city: 'Virginia Beach', state: 'VA', businessTypes: ['plumber'], zips: ['23451', '23452'] }

  const discoverZips = async (): Promise<DiscoveryResult> => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const body = z
        .object({ textQuery: z.string(), pageToken: z.string().optional() })
        .parse(JSON.parse(String(init.body)))
      const page = pagesByRequest[`${body.textQuery}|${body.pageToken ?? ''}`]
      if (!page) throw new Error(`unexpected request: ${body.textQuery} ${body.pageToken ?? ''}`)
      return { ok: true, json: async () => page }
    }) as unknown as typeof fetch
    return runDiscovery(zipsConfig, { apiKey: 'test-key', fetchImpl })
  }

  const scoring: ScoringResult = {
    ranked: [scoredFixture({ placeId: 'shared', pitch: true }), scoredFixture({ placeId: 'a1', pitch: false })],
    unreachable: [{ ...baseCandidate, placeId: 'a2', siteStatus: 'parked', detail: 'parked domain lander' }],
  }
  const ranAt = new Date('2026-11-29T08:00:00.000Z')

  it('records each query and counts found, deduped, and filtered', async () => {
    const result = await discoverZips()

    expect(result.queries).toEqual([
      { query: 'plumber 23451 VA', vertical: 'plumber', area: '23451', resultCount: 4, truncated: true },
      { query: 'plumber 23452 VA', vertical: 'plumber', area: '23452', resultCount: 3, truncated: false },
    ])
    expect(result.placesRequests).toBe(4)
    expect(result.foundCount).toBe(7)
    expect(result.dedupedCount).toBe(6)
    // Jiffy Lube (chain) and B Too New (review count)
    expect(result.filteredCount).toBe(2)
    expect(result.continuing.map(({ placeId }) => placeId)).toEqual(['shared', 'a1', 'a2'])
    expect(result.greenfield.map(({ placeId }) => placeId)).toEqual(['b2'])
  }, 10000)

  it('writes run-summary.json with the area, funnel, and truncated queries', async () => {
    const result = await discoverZips()
    const summary = buildRunSummary({
      discovery: { config: zipsConfig, result },
      candidates: result.continuing,
      scoring,
      ranAt,
    })
    const dir = await mkdtemp(path.join(tmpdir(), 'discover-'))
    const filePath = await writeRunSummary(summary, dir)

    expect(filePath).toBe(path.join(dir, 'run-summary.json'))
    const written: unknown = JSON.parse(await readFile(filePath, 'utf-8'))
    expect(written).toEqual({
      city: 'Virginia Beach',
      state: 'VA',
      area: { kind: 'zips', zips: ['23451', '23452'] },
      ranAt: '2026-11-29T08:00:00.000Z',
      scoringComplete: true,
      coverage: {
        foundCount: 7,
        dedupedCount: 6,
        filteredCount: 2,
        skippedKnownCount: 0,
        scoredCount: 2,
        unreachableCount: 1,
        deadSiteCount: 0,
        parkedDomainCount: 1,
        socialPageCount: 0,
        blockedCount: 0,
        pitchCount: 1,
        truncatedQueries: ['plumber 23451 VA'],
        failedQueries: [],
      },
      queries: result.queries,
    })

    expect(formatRunFunnel(summary)).toBe(
      'Funnel: found 7, deduped 6, filtered 2, skippedKnown 0, scored 2, unreachable 1 (dead 0, parked 1, social page 0, blocked 0), pitch 1\n' +
        'Truncated queries (hit the 60-result cap, need a finer split):\n' +
        '  plumber 23451 VA\n'
    )
  }, 10000)

  it('uses a city area when the run was not split by ZIP', () => {
    const summary = buildRunSummary({
      discovery: {
        config: { city: 'Austin', state: 'TX', businessTypes: ['plumber'] },
        result: {
          continuing: [],
          greenfield: [],
          placesRequests: 1,
          queries: [{ query: 'plumber Austin TX', vertical: 'plumber', area: 'Austin', resultCount: 0, truncated: false }],
          failedQueries: ['dentist Austin TX'],
          foundCount: 0,
          dedupedCount: 0,
          filteredCount: 0,
        },
      },
      candidates: [],
      scoring: { ranked: [], unreachable: [] },
      ranAt,
    })

    expect(summary.area).toEqual({ kind: 'city', city: 'Austin', state: 'TX' })
    expect(summary.coverage.truncatedQueries).toEqual([])
    expect(summary.coverage.failedQueries).toEqual(['dentist Austin TX'])
    expect(formatRunFunnel(summary)).toContain(
      'Failed queries (results missing from this run, re-run them):\n  dentist Austin TX\n'
    )
  })

  it('leaves the Places counts null on --from-candidates', () => {
    const summary = buildRunSummary({ candidates: [baseCandidate], scoring, ranAt })

    expect(summary).toEqual({
      city: 'Austin',
      state: 'TX',
      area: null,
      ranAt: '2026-11-29T08:00:00.000Z',
      scoringComplete: true,
      coverage: {
        foundCount: null,
        dedupedCount: null,
        filteredCount: null,
        skippedKnownCount: 0,
        scoredCount: 2,
        unreachableCount: 1,
        deadSiteCount: 0,
        parkedDomainCount: 1,
        socialPageCount: 0,
        blockedCount: 0,
        pitchCount: 1,
        truncatedQueries: null,
        failedQueries: null,
      },
      queries: null,
    })
    expect(formatRunFunnel(summary)).toBe(
      'Funnel: found -, deduped -, filtered -, skippedKnown 0, scored 2, unreachable 1 (dead 0, parked 1, social page 0, blocked 0), pitch 1\n'
    )
  })
})

describe('known-lead skipping', () => {
  const candidate = (placeId: string): ContinuingCandidate => ({ ...baseCandidate, placeId })

  const greenfieldLead = (placeId: string, overrides: Partial<GreenfieldLead> = {}): GreenfieldLead => ({
    businessName: 'Corner Bakery',
    phone: '(512) 555-0100',
    address: '1 Main St, Austin, TX 78701',
    city: 'Austin',
    state: 'TX',
    vertical: 'restaurant',
    reviewCount: 12,
    rating: 4.5,
    placeId,
    latitude: null,
    longitude: null,
    ...overrides,
  })

  interface RunDirFiles {
    continuing?: ContinuingCandidate[]
    // Writes run-summary.json with scoringComplete set to this
    finished?: boolean
    candidatesCsv?: string
    greenfield?: string
    unreachable?: string
  }

  const runDir = async ({ continuing, finished, candidatesCsv, greenfield, unreachable }: RunDirFiles): Promise<string> => {
    const dir = await mkdtemp(path.join(tmpdir(), 'skip-seen-'))
    if (continuing) await writeFile(path.join(dir, 'continuing-candidates.json'), JSON.stringify(continuing))
    if (finished !== undefined) {
      const summary = buildRunSummary({
        candidates: [],
        scoring: { ranked: [], unreachable: [] },
        ranAt: new Date('2026-11-29T08:00:00.000Z'),
        scoringComplete: finished,
      })
      await writeRunSummary(summary, dir)
    }
    if (candidatesCsv !== undefined) await writeFile(path.join(dir, 'candidates.csv'), candidatesCsv)
    if (greenfield !== undefined) await writeFile(path.join(dir, 'greenfield-leads.csv'), greenfield)
    if (unreachable !== undefined) await writeFile(path.join(dir, 'unreachable.csv'), unreachable)
    return dir
  }

  it('unions place_ids from every file across overlapping run dirs', async () => {
    const first = await runDir({
      continuing: [candidate('p1'), candidate('p2')],
      finished: true,
      greenfield: greenfieldLeadsToCsv([greenfieldLead('g1')]),
    })
    const second = await runDir({
      greenfield: greenfieldLeadsToCsv([greenfieldLead('g1'), greenfieldLead('g2')]),
      unreachable: unreachableToCsv([candidate('p2'), candidate('u1')].map((c) => ({ ...c, siteStatus: 'dead' as const, detail: 'HTTP 404' }))),
    })

    const seen = await loadSeenPlaceIds([first, second])

    expect([...seen].sort()).toEqual(['g1', 'g2', 'p1', 'p2', 'u1'])
  })

  it('accepts a finished dir with only continuing-candidates.json', async () => {
    const dir = await runDir({ continuing: [candidate('p1')], finished: true })

    expect([...(await loadSeenPlaceIds([dir]))]).toEqual(['p1'])
  })

  it('ignores continuing-candidates.json from a run that never finished scoring', async () => {
    // Crashed after Stage 2: candidates were handed off but never scored
    const crashed = await runDir({
      continuing: [candidate('p1'), candidate('p2')],
      greenfield: greenfieldLeadsToCsv([greenfieldLead('g1')]),
    })

    expect([...(await loadSeenPlaceIds([crashed]))]).toEqual(['g1'])
    await expect(loadSeenPlaceIds([await runDir({ continuing: [candidate('p1')] })])).rejects.toThrow(
      /never finished scoring/
    )
  })

  it('reads candidates.csv, and treats it as a finished run', async () => {
    const dir = await runDir({
      continuing: [candidate('p1')],
      candidatesCsv: 'business_name,place_id\nAce,s1\n',
    })

    expect([...(await loadSeenPlaceIds([dir]))].sort()).toEqual(['p1', 's1'])
    // Written before place_id was a column: nothing to match on, but not an error
    const old = await runDir({ candidatesCsv: 'business_name,url\nAce,https://ace.example.com\n' })
    expect([...(await loadSeenPlaceIds([old]))]).toEqual([])
  })

  it('rejects a missing dir', async () => {
    const missing = path.join(await mkdtemp(path.join(tmpdir(), 'skip-seen-')), 'nope')

    await expect(loadSeenPlaceIds([missing])).rejects.toThrow(/is not a directory/)
  })

  it('rejects a dir with none of the run output files', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'skip-seen-'))
    await mkdir(path.join(dir, 'shots'))

    await expect(loadSeenPlaceIds([dir])).rejects.toThrow(/has none of continuing-candidates\.json/)
  })

  it('reads place_id from CSVs with quoted commas, quotes and newlines', async () => {
    const written = greenfieldLeadsToCsv([
      greenfieldLead('g1', { businessName: 'Smith, Jones & "Sons"', address: 'Suite 2\n1 Main St, Austin' }),
    ])
    // Columns in another order, CRLF line endings, a quoted place_id
    const handWritten = 'place_id,business_name\r\n"u1","Ace ""Best"", Inc"\r\nu2,Plain\r\n'
    const dir = await runDir({ greenfield: written, unreachable: handWritten })

    expect([...(await loadSeenPlaceIds([dir]))].sort()).toEqual(['g1', 'u1', 'u2'])
  })

  it('rejects a CSV with no place_id column', async () => {
    const dir = await runDir({ unreachable: 'business_name,phone\nAce,555\n' })

    await expect(loadSeenPlaceIds([dir])).rejects.toThrow(/no place_id column/)
  })

  it('skips known candidates, layers filters, and reports the count in the summary', async () => {
    const dir = await runDir({
      continuing: [candidate('p1')],
      finished: true,
      greenfield: greenfieldLeadsToCsv([greenfieldLead('p3')]),
    })
    const seenFilter = await createSeenLeadFilter([dir])
    // Stand-in for the c0d3ster lookup layered on top
    const remoteFilter: KnownLeadFilter = async (placeIds) => new Set(placeIds.filter((id) => id === 'p4'))
    const candidates = ['p1', 'p2', 'p3', 'p4', 'p5'].map(candidate)

    const { candidates: kept, skippedKnownCount } = await skipKnownLeads(candidates, [seenFilter, remoteFilter])

    expect(kept.map(({ placeId }) => placeId)).toEqual(['p2', 'p5'])
    expect(skippedKnownCount).toBe(3)

    const summary = buildRunSummary({
      candidates,
      skippedKnownCount,
      scoring: { ranked: [], unreachable: [] },
      ranAt: new Date('2026-11-29T08:00:00.000Z'),
    })
    expect(summary.coverage.skippedKnownCount).toBe(3)
    expect(formatRunFunnel(summary)).toContain('skippedKnown 3')
  })

  it('keeps every candidate when no filter is given', async () => {
    const candidates = [candidate('p1')]

    expect(await skipKnownLeads(candidates, [])).toEqual({ candidates, skippedKnownCount: 0 })
  })

  it('ignores continuing-candidates.json while a run is still scoring, even with a partial candidates.csv', async () => {
    const dir = await runDir({
      continuing: [candidate('p1'), candidate('p2')],
      finished: false,
      candidatesCsv: 'business_name,place_id\nAce,p1\n',
    })

    expect([...(await loadSeenPlaceIds([dir]))]).toEqual(['p1'])
  })
})

describe('RunWriter and --resume', () => {
  const candidate = (placeId: string, name = placeId): ContinuingCandidate => ({ ...baseCandidate, placeId, name })
  const ranAt = new Date('2026-11-29T08:00:00.000Z')
  const baseSummary = buildRunSummary({
    candidates: [],
    scoring: { ranked: [], unreachable: [] },
    ranAt,
    scoringComplete: false,
  })
  const readJson = async (filePath: string): Promise<unknown> => JSON.parse(await readFile(filePath, 'utf-8'))

  it('writes each result as it lands, so a stopped run keeps what it finished', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'run-writer-'))
    const writer = new RunWriter(dir, EMPTY_RUN, baseSummary)
    writer.start()
    writer.add(scoredFixture({ placeId: 'a', name: 'A', score: 70, pitch: false }))
    writer.add({ ...candidate('b', 'B'), siteStatus: 'parked', detail: 'parked domain lander' })
    writer.add(scoredFixture({ placeId: 'c', name: 'C', score: 30, pitch: true }))
    const summary = await writer.finish()

    const existing = await readExistingRun(dir)
    expect(existing.scoredRows.map((row) => row[0])).toEqual(['C', 'A'])
    expect(await readFile(path.join(dir, 'unreachable.csv'), 'utf-8')).toContain(',parked,parked domain lander')
    expect(summary.scoringComplete).toBe(true)
    expect(summary.coverage).toMatchObject({
      scoredCount: 2,
      pitchCount: 1,
      unreachableCount: 1,
      deadSiteCount: 0,
      parkedDomainCount: 1,
      blockedCount: 0,
    })
    expect(await readJson(path.join(dir, 'run-summary.json'))).toMatchObject({ scoringComplete: true })
  })

  it('resumes by scoring only what is not in candidates.csv, and merges into the same files', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'run-resume-'))
    const first = new RunWriter(dir, EMPTY_RUN, baseSummary)
    first.add(scoredFixture({ placeId: 'a', name: 'A', score: 60, pitch: false }))
    first.add({ ...candidate('b', 'B'), siteStatus: 'dead', detail: 'network: no response' })
    await first.finish()

    const all = [candidate('a', 'A'), candidate('b', 'B'), candidate('c', 'C')]
    const existing = await readExistingRun(dir)
    // b was unreachable and c never ran: both get scored, a is left alone
    expect(candidatesToResume(all, existing).map(({ placeId }) => placeId)).toEqual(['b', 'c'])

    const resumed = new RunWriter(dir, existing, existing.summary ?? baseSummary)
    resumed.add(scoredFixture({ placeId: 'b', name: 'B', score: 20, pitch: true }))
    resumed.add({ ...candidate('c', 'C'), siteStatus: 'blocked', detail: 'HTTP 403' })
    const summary = await resumed.finish()

    expect((await readExistingRun(dir)).scoredRows.map((row) => row[0])).toEqual(['B', 'A'])
    const unreachableText = await readFile(path.join(dir, 'unreachable.csv'), 'utf-8')
    expect(unreachableText).toContain(',blocked,HTTP 403')
    expect(unreachableText).not.toContain('network: no response')
    expect(summary.ranAt).toBe(ranAt.toISOString())
    expect(summary.coverage).toMatchObject({ scoredCount: 2, pitchCount: 1, unreachableCount: 1, blockedCount: 1 })
  })

  it('re-keys rows from an older candidates.csv by column name', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'run-resume-'))
    await writeFile(path.join(dir, 'candidates.csv'), 'place_id,business_name,score\nold-1,Old Co,55\n')

    const [row] = (await readExistingRun(dir)).scoredRows
    expect(row?.[0]).toBe('Old Co')
    expect(row?.[CANDIDATES_CSV_HEADER.indexOf('score')]).toBe('55')
    expect(row?.[CANDIDATES_CSV_HEADER.indexOf('place_id')]).toBe('old-1')
  })
})

describe('contentPageFetcher', () => {
  const loaded =
    (finalUrl: string) =>
    async (): Promise<DiscoveryFetchResult> =>
      fetchResult(finalUrl, `<html><head><title>About</title></head><body><p>${'Real content about the business. '.repeat(40)}</p></body></html>`)
  it('rejects a linked page that redirected to the homepage or off the site', async () => {
    const home = 'https://goodplumbing.example.com/'
    expect(await contentPageFetcher(loaded('https://goodplumbing.example.com/'), home)('https://goodplumbing.example.com/about')).toBeNull()
    expect(await contentPageFetcher(loaded('https://www.facebook.com/goodplumbing'), home)('https://goodplumbing.example.com/about')).toBeNull()
    expect(await contentPageFetcher(loaded('https://www.goodplumbing.example.com/about/'), home)('https://goodplumbing.example.com/about')).toEqual(
      expect.objectContaining({ url: 'https://www.goodplumbing.example.com/about/' })
    )
  })
})
