import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { DiscoveryFetchResult } from '@modernizer/crawler'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import {
  boundingBox,
  buildRunSummary,
  expandTruncatedQueries,
  fetchAllPagesForQuery,
  fetchHomepage,
  greenfieldLeadsToCsv,
  isCapped,
  countScoring,
  readContinuingCandidates,
  readExistingRun,
  scoreCandidate,
  scoreCandidates,
  searchSplit,
  socialPageOf,
  splitRectangle,
  worthBrowserRetry,
  writeRunSummary,
  type ContinuingCandidate,
  type Rectangle,
} from './discover-candidates.js'

// Fabricated Places API (New) pages, shaped like the field mask in discover-candidates.ts
interface FakePlace {
  id: string
  name: string
  websiteUri?: string
  userRatingCount?: number
}

const textSearchPage = (places: FakePlace[], nextPageToken?: string): { places: unknown[]; nextPageToken?: string } => ({
  places: places.map(({ name, ...rest }) => ({ ...rest, displayName: { text: name } })),
  ...(nextPageToken ? { nextPageToken } : {}),
})

const latLng = z.object({ latitude: z.number(), longitude: z.number() })
const requestSchema = z.object({
  textQuery: z.string(),
  locationRestriction: z.object({ rectangle: z.object({ low: latLng, high: latLng }) }).optional(),
})
const requestOf = (init: RequestInit | undefined): z.infer<typeof requestSchema> =>
  requestSchema.parse(JSON.parse(String(init?.body)))

const MODERN_HTML = '<html><head><meta name="viewport" content="width=device-width"></head><body><p>Modern site</p></body></html>'

const loaded = (url: string, html = MODERN_HTML): DiscoveryFetchResult => ({ html, statusCode: 200, finalUrl: url })

const knownCandidate: ContinuingCandidate = {
  name: 'Good Plumbing Co',
  website: 'https://goodplumbing.example.com',
  placeId: 'known-1',
  reviewCount: 42,
  rating: 4.4,
  phone: '',
  address: '1 Good St',
  city: 'Virginia Beach',
  state: 'VA',
  vertical: 'plumber',
  latitude: 36.85,
  longitude: -76.05,
}

describe('splitting capped queries', () => {
  it('pads a bounding box and splits it into four quarters', () => {
    const box = boundingBox([
      { latitude: 36.8, longitude: -76.2 },
      { latitude: 36.9, longitude: -76.0 },
    ])
    expect(box?.low.latitude).toBeCloseTo(36.79)
    expect(box?.high.longitude).toBeCloseTo(-75.98)

    const quarters = splitRectangle({ low: { latitude: 36, longitude: -76 }, high: { latitude: 37, longitude: -75 } })
    expect(quarters).toHaveLength(4)
    expect(quarters[0]).toEqual({ low: { latitude: 36, longitude: -76 }, high: { latitude: 36.5, longitude: -75.5 } })
    expect(quarters[3]).toEqual({ low: { latitude: 36.5, longitude: -75.5 }, high: { latitude: 37, longitude: -75 } })
    expect(boundingBox([])).toBeNull()
  })

  it('searches each quarter with a location restriction and splits a quarter that still caps', async () => {
    let calls = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      calls += 1
      const rectangle = requestOf(init).locationRestriction?.rectangle
      if (!rectangle) throw new Error('expected a location restriction')
      // Only the south-west quarter of the whole box caps
      const capped = rectangle.low.latitude === 36 && rectangle.low.longitude === -76 && rectangle.high.latitude === 36.5
      const id = `${rectangle.low.latitude},${rectangle.low.longitude},${calls}`
      return { ok: true, json: async () => textSearchPage([{ id, name: id }], capped ? `page-${calls}` : undefined) }
    })
    const box: Rectangle = { low: { latitude: 36, longitude: -76 }, high: { latitude: 37, longitude: -75 } }

    const found = await searchSplit('plumber', box, { apiKey: 'test-key', fetchImpl: fetchMock as unknown as typeof fetch })

    expect(requestOf(fetchMock.mock.calls[0]?.[1]).textQuery).toBe('plumber')
    // 4 quarters; the capped one used 3 pages and split into 4 more
    expect(found.queries).toHaveLength(8)
    expect(found.queries.filter(({ truncated }) => truncated)).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(3 + 3 + 4)
    expect(found.raw.every(({ vertical }) => vertical === 'plumber')).toBe(true)
    expect(found.stillTruncated).toEqual([])
  }, 20000)

  it('adds new places from capped queries to the run folder and leaves them for --resume', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'expand-'))
    await writeFile(path.join(dir, 'continuing-candidates.json'), JSON.stringify([knownCandidate]))
    await writeFile(
      path.join(dir, 'greenfield-leads.csv'),
      greenfieldLeadsToCsv([
        {
          businessName: 'No Site Plumbing',
          phone: '',
          address: '',
          city: 'Virginia Beach',
          state: 'VA',
          vertical: 'plumber',
          reviewCount: 9,
          rating: null,
          placeId: 'green-1',
          latitude: 36.8,
          longitude: -76.1,
        },
      ])
    )
    await writeRunSummary(
      buildRunSummary({
        discovery: {
          config: { city: 'Virginia Beach', state: 'VA', businessTypes: ['plumber'], zips: ['23464'] },
          result: {
            continuing: [],
            greenfield: [],
            placesRequests: 3,
            // As older runs stored it: a full 60 with truncated false, since Google gave no page
            // token past the cap
            queries: [{ query: 'plumber 23464 VA', vertical: 'plumber', area: '23464', resultCount: 60, truncated: false }],
            failedQueries: [],
            foundCount: 60,
            dedupedCount: 60,
            filteredCount: 10,
          },
        },
        candidates: [knownCandidate],
        scoring: { ranked: [], unreachable: [] },
        ranAt: new Date('2026-12-01T09:00:00.000Z'),
      }),
      dir
    )

    // Every quarter returns the two places the run already has, plus a new one with a site and
    // a new one without
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      return {
        ok: true,
        json: async () =>
          textSearchPage([
            { id: 'known-1', name: 'Good Plumbing Co', websiteUri: 'https://goodplumbing.example.com', userRatingCount: 42 },
            { id: 'green-1', name: 'No Site Plumbing', userRatingCount: 9 },
            { id: `new-${calls}`, name: `New ${calls}`, websiteUri: `https://new${calls}.example.com`, userRatingCount: 20 },
            { id: `new-green-${calls}`, name: `New Green ${calls}`, userRatingCount: 8 },
          ]),
      }
    }) as unknown as typeof fetch

    const expansion = await expandTruncatedQueries(dir, { apiKey: 'test-key', fetchImpl })

    expect(expansion.placesRequests).toBe(4)
    expect(expansion.newContinuing.map(({ placeId }) => placeId)).toEqual(['new-1', 'new-2', 'new-3', 'new-4'])
    expect(expansion.newContinuing[0]).toMatchObject({ city: 'Virginia Beach', state: 'VA', vertical: 'plumber' })
    expect(expansion.newGreenfield).toHaveLength(4)

    const continuing = await readContinuingCandidates(path.join(dir, 'continuing-candidates.json'))
    expect(continuing.map(({ placeId }) => placeId)).toEqual(['known-1', 'new-1', 'new-2', 'new-3', 'new-4'])
    const greenfieldText = await readFile(path.join(dir, 'greenfield-leads.csv'), 'utf-8')
    expect(greenfieldText.match(/,green-1,/g)).toHaveLength(1)
    expect(greenfieldText).toContain('new-green-4')

    const { summary } = await readExistingRun(dir)
    expect(summary).toMatchObject({
      scoringComplete: false,
      ranAt: '2026-12-01T09:00:00.000Z',
      coverage: { foundCount: 76, dedupedCount: 68, filteredCount: 10, truncatedQueries: [] },
    })
    expect(summary?.queries).toHaveLength(5)
    expect(summary?.queries?.[0]).toMatchObject({ query: 'plumber 23464 VA', expanded: true })
    expect(summary?.queries?.slice(1).every(({ split }) => split)).toBe(true)

    // Expanding again finds nothing left to split
    const again = await expandTruncatedQueries(dir, { apiKey: 'test-key', fetchImpl })
    expect(again.placesRequests).toBe(0)
    expect(again.newContinuing).toEqual([])
  }, 20000)

  it('counts a query as capped when it returned the full 60 or Google still offered a page', () => {
    expect(isCapped({ resultCount: 60, truncated: false })).toBe(true)
    expect(isCapped({ resultCount: 36, truncated: true })).toBe(true)
    expect(isCapped({ resultCount: 59, truncated: false })).toBe(false)
  })

  it('flags a query that returned a full 60 with no page token after it as capped', async () => {
    let page = 0
    const fetchImpl = vi.fn(async () => {
      page += 1
      const places = Array.from({ length: 20 }, (_, i) => ({ id: `p${page}-${i}`, name: `Place ${page}-${i}` }))
      return { ok: true, json: async () => textSearchPage(places, page < 3 ? `token-${page}` : undefined) }
    }) as unknown as typeof fetch

    const { results, truncated } = await fetchAllPagesForQuery('restaurant 23464 VA', { apiKey: 'test-key', fetchImpl })

    expect(results).toHaveLength(60)
    expect(truncated).toBe(true)
  }, 20000)
})

describe('browser retry', () => {
  it('loads a site in the browser when the plain fetch had its connection dropped', async () => {
    const dropped = async (): Promise<DiscoveryFetchResult> => ({
      failure: 'network',
      status: null,
      detail: 'ERR_HTTP2_STREAM_ERROR',
    })
    const fetchInBrowser = vi.fn(async () => loaded('https://premierplumbing.net/'))

    expect(await fetchHomepage('https://premierplumbing.net', dropped, fetchInBrowser)).toMatchObject({
      url: 'https://premierplumbing.net/',
      noSsl: false,
    })
    expect(fetchInBrowser).toHaveBeenCalledWith('https://premierplumbing.net')
  })

  it('does not retry a DNS miss, a 404 or a page that loaded', async () => {
    const fetchInBrowser = vi.fn(async () => loaded('https://example.com'))
    const dns = async (): Promise<DiscoveryFetchResult> => ({ failure: 'network', status: null, detail: 'ENOTFOUND' })
    const notFound = async (): Promise<DiscoveryFetchResult> => ({ failure: 'status', status: 404, detail: '' })
    const parked = async (url: string): Promise<DiscoveryFetchResult> =>
      loaded(url, '<img src="https://l.cdn-fileserver.com/bping.php?vgd_rpth=x">')

    expect(await fetchHomepage('https://gone.example.com', dns, fetchInBrowser)).toMatchObject({ siteStatus: 'dead' })
    expect(await fetchHomepage('https://gone.example.com', notFound, fetchInBrowser)).toMatchObject({ siteStatus: 'dead' })
    expect(await fetchHomepage('https://parked.example.com', parked, fetchInBrowser)).toMatchObject({ siteStatus: 'parked' })
    expect(fetchInBrowser).not.toHaveBeenCalled()
  })

  it('keeps a site blocked when the browser is blocked too', async () => {
    const blocked = async (): Promise<DiscoveryFetchResult> => ({ failure: 'status', status: 403, detail: '' })
    expect(await fetchHomepage('https://example.com', blocked, blocked)).toEqual({ siteStatus: 'blocked', detail: 'HTTP 403' })
  })

  it('treats a dropped connection or a rate limit as worth a retry, and a DNS miss or a 410 as not', () => {
    expect(worthBrowserRetry([{ failure: 'network', status: null, detail: 'UND_ERR_SOCKET' }])).toBe(true)
    expect(worthBrowserRetry([{ failure: 'status', status: 429, detail: '' }])).toBe(true)
    expect(worthBrowserRetry([{ failure: 'network', status: null, detail: 'ENOTFOUND' }])).toBe(false)
    expect(worthBrowserRetry([{ failure: 'status', status: 410, detail: '' }])).toBe(false)
  })
})

describe('social pages', () => {
  it('recognizes Facebook and Instagram URLs, with or without a scheme or subdomain', () => {
    expect(socialPageOf('https://www.facebook.com/kempsville98/')).toBe('Facebook page')
    expect(socialPageOf('http://facebook.com/GivingTreeChiropractic')).toBe('Facebook page')
    expect(socialPageOf('m.facebook.com/somebiz')).toBe('Facebook page')
    expect(socialPageOf('https://www.instagram.com/somebiz')).toBe('Instagram profile')
    expect(socialPageOf('https://notfacebook.com/')).toBeNull()
    expect(socialPageOf('https://goodplumbing.example.com')).toBeNull()
  })

  it('labels a Facebook page as social without fetching it', async () => {
    const fetchPage = vi.fn(async (url: string) => loaded(url))
    const result = await scoreCandidate({ ...knownCandidate, website: 'https://www.facebook.com/kempsville98/' }, { fetchPage })

    expect(result).toMatchObject({ siteStatus: 'social', detail: 'Facebook page' })
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('counts social pages apart from dead sites and blocks', () => {
    expect(
      countScoring({
        scoredCount: 1,
        pitchCount: 0,
        unreachable: [
          { siteStatus: 'social', detail: 'Facebook page' },
          { siteStatus: 'parked', detail: 'parked domain lander' },
          { siteStatus: 'dead', detail: 'HTTP 404' },
          { siteStatus: 'blocked', detail: 'HTTP 403' },
        ],
      })
    ).toEqual({ scoredCount: 1, pitchCount: 0, unreachableCount: 4, deadSiteCount: 1, parkedDomainCount: 1, socialPageCount: 1, blockedCount: 1 })
  })
})

describe('a candidate that errors', () => {
  it('is reported and left unscored for --resume, and the rest of the run carries on', async () => {
    const errors: string[] = []
    const { ranked, unreachable } = await scoreCandidates(
      [
        { ...knownCandidate, name: 'Crashes', placeId: 'crash-1', website: 'https://crash.example.com' },
        { ...knownCandidate, name: 'Fine', placeId: 'fine-1', website: 'https://fine.example.com' },
      ],
      {
        fetchPage: async (url) => {
          if (url.includes('crash')) throw new Error('browser.newPage: Target page, context or browser has been closed')
          return loaded(url)
        },
        fetchSnapshots: async () => [],
        fetchPsi: async () => null,
        onProgress: ({ error }) => {
          if (error) errors.push(error)
        },
      }
    )

    expect(ranked.map(({ placeId }) => placeId)).toEqual(['fine-1'])
    expect(unreachable).toEqual([])
    expect(errors).toEqual(['browser.newPage: Target page, context or browser has been closed'])
  })
})
