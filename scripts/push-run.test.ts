import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { CANDIDATE_SCORE_COLUMNS, discoveryRunExportSchema } from '@modernizer/schema'
import type { CandidateScore } from '@modernizer/schema'
import { describe, expect, it, vi } from 'vitest'

import { greenfieldLeadsToCsv, unreachableToCsv } from './discover-candidates.js'
import type { UnreachableCandidate } from './discover-candidates.js'
import { MAX_RUN_BODY_BYTES, MAX_SCREENSHOT_BYTES, buildRunExport, buildRunId, pushRun, screenshotPaths } from './push-run.js'

// Where the visual score writes a scored lead's desktop shot today (place_id in the name)
const shotFile = (dir: string): string => screenshotPaths(dir, 'Good Plumbing Co', 'scored-1')[0] ?? ''

type CandidateCells = Partial<Record<keyof CandidateScore, string>>

const SCORED_ROW: CandidateCells = {
  business_name: 'Good Plumbing Co',
  phone: '(757) 555-0101',
  address: '1 Good St, Virginia Beach, VA',
  city: 'Virginia Beach',
  state: 'VA',
  url: 'https://goodplumbing.example.com',
  score: '48.5',
  no_ssl: 'true',
  no_viewport: 'false',
  old_jquery: 'false',
  old_wp_theme: 'false',
  no_og_tags: 'true',
  table_layout: 'false',
  ie_compatible: 'false',
  static_score: '60',
  psi_score: '70',
  psi_performance: '35',
  psi_seo: '80',
  psi_accessibility: '75',
  notes: 'no_ssl, no_og_tags',
  vertical: 'plumber',
  visual_points: '40',
  static_v2_score: '60',
  psi_best_practices: '90',
  psi_code: '55',
  pitch: 'true',
  latitude: '36.85',
  longitude: '-75.98',
  platform: 'WordPress; Elementor',
  detected_features: 'Reviews & Testimonials',
  place_id: 'scored-1',
  review_count: '42',
  rating: '4.6',
}

const quote = (cell: string): string => `"${cell.replace(/"/g, '""')}"`

const candidatesCsv = (rows: CandidateCells[]): string =>
  [
    CANDIDATE_SCORE_COLUMNS.join(','),
    ...rows.map((row) => CANDIDATE_SCORE_COLUMNS.map((column) => quote(row[column] ?? '')).join(',')),
  ].join('\n') + '\n'

const unreachable: UnreachableCandidate = {
  name: 'Gone Salon',
  website: 'https://gone.example.com',
  placeId: 'unreachable-1',
  reviewCount: 9,
  rating: null,
  phone: '',
  address: '3 Gone St',
  city: 'Virginia Beach',
  state: 'VA',
  vertical: 'salon',
  latitude: null,
  longitude: null,
  siteStatus: 'blocked',
  detail: 'HTTP 403',
}

const social: UnreachableCandidate = {
  ...unreachable,
  name: 'Kempsville Body Shop',
  website: 'https://www.facebook.com/kempsvillebodyshop/',
  placeId: 'social-1',
  vertical: 'auto body shop',
  siteStatus: 'social',
  detail: 'Facebook page',
}

const parked: UnreachableCandidate = {
  ...unreachable,
  name: 'PiTA Restaurant',
  website: 'https://pitarestaurantva.com/',
  placeId: 'parked-1',
  vertical: 'restaurant',
  siteStatus: 'parked',
  detail: 'parked domain lander',
}

const RUN_SUMMARY = {
  city: 'Virginia Beach',
  state: 'VA',
  area: { kind: 'zips', zips: ['23451'] },
  // Built from local time so the runId below doesn't depend on the machine's time zone
  ranAt: new Date(2026, 10, 21, 9, 30).toISOString(),
  coverage: {
    foundCount: 60,
    dedupedCount: 50,
    filteredCount: 10,
    skippedKnownCount: 0,
    scoredCount: 1,
    unreachableCount: 3,
    pitchCount: 1,
    truncatedQueries: ['plumber 23451'],
    failedQueries: [],
  },
  queries: [],
}

const FEATURES = [{ feature: 'reviews', label: 'Reviews & Testimonials', detail: 'Elfsight widget' }]

const runDir = async (summary: object = RUN_SUMMARY, rows: CandidateCells[] = [SCORED_ROW]): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), 'push-run-'))
  await writeFile(path.join(dir, 'candidates.csv'), candidatesCsv(rows))
  await writeFile(path.join(dir, 'run-summary.json'), JSON.stringify(summary))
  await writeFile(path.join(dir, 'inspections.json'), JSON.stringify({ 'scored-1': FEATURES }))
  await writeFile(
    path.join(dir, 'greenfield-leads.csv'),
    greenfieldLeadsToCsv([
      {
        businessName: 'No Site Bakery',
        phone: '(757) 555-0102',
        address: '2 Main St',
        city: 'Virginia Beach',
        state: 'VA',
        vertical: 'bakery',
        reviewCount: 12,
        rating: 4.2,
        placeId: 'greenfield-1',
        latitude: 36.8,
        longitude: -76,
      },
    ])
  )
  await writeFile(path.join(dir, 'unreachable.csv'), unreachableToCsv([unreachable, parked, social]))
  return dir
}

const ENV = { C0D3STER_URL: 'https://c0d3ster.example.com/', DISCOVERY_INGEST_TOKEN: 'secret' }

const respond = (status: number, body = ''): typeof fetch => vi.fn<typeof fetch>(async () => new Response(body, { status }))

describe('buildRunId', () => {
  it('joins the city slug, state, and ranAt local date and time', () => {
    expect(buildRunId('Virginia Beach', 'VA', new Date(2026, 10, 21, 9, 30).toISOString())).toBe(
      'virginia-beach-va-2026-11-21-0930'
    )
  })

  it('gives two runs on the same day different ids', () => {
    const morning = buildRunId('Virginia Beach', 'VA', new Date(2026, 10, 21, 9, 30).toISOString())
    const afternoon = buildRunId('Virginia Beach', 'VA', new Date(2026, 10, 21, 15, 5).toISOString())
    expect(afternoon).toBe('virginia-beach-va-2026-11-21-1505')
    expect(afternoon).not.toBe(morning)
  })

  it('uses the local date, so a late evening run keeps its own day', () => {
    expect(buildRunId('Austin', 'TX', new Date(2026, 10, 21, 23, 45).toISOString())).toBe('austin-tx-2026-11-21-2345')
  })
})

describe('buildRunExport', () => {
  it('builds a valid payload from every lead file in the run', async () => {
    const payload = await buildRunExport(await runDir())

    expect(discoveryRunExportSchema.safeParse(payload).success).toBe(true)
    expect(payload).toMatchObject({
      version: 1,
      runId: 'virginia-beach-va-2026-11-21-0930',
      area: { kind: 'zips', zips: ['23451'] },
      pitchThreshold: 81,
      maybeThreshold: 86,
      coverage: { maybeCount: 0, foundCount: 60, truncatedQueries: ['plumber 23451'], deadSiteCount: 0, parkedDomainCount: 1, socialPageCount: 1, blockedCount: 1 },
    })
    expect(payload.leads.map(({ kind, placeId }) => `${kind}:${placeId}`)).toEqual([
      'scored:scored-1',
      'greenfield:greenfield-1',
      'unreachable:unreachable-1',
      'parked_domain:parked-1',
      'social_page:social-1',
    ])
    expect(payload.leads[0]).toMatchObject({
      reviewCount: 42,
      rating: 4.6,
      score: 48.5,
      pitch: true,
      signals: { visual: 40, staticV2: 60, code: 55, seo: 80, accessibility: 75, bestPractices: 90, performance: 35 },
      platform: ['WordPress', 'Elementor'],
      detectedFeatures: FEATURES,
      screenshotUrl: null,
    })
    expect(payload.leads[1]).toMatchObject({ url: null, score: null, signals: null, rating: 4.2, vertical: 'bakery' })
    expect(payload.leads[2]).toMatchObject({
      url: 'https://gone.example.com',
      reviewCount: 9,
      rating: null,
      vertical: 'salon',
      notes: 'blocked: HTTP 403',
    })
    expect(payload.leads[3]).toMatchObject({ url: 'https://pitarestaurantva.com/', notes: 'parked: parked domain lander' })
  })

  it('sends each scored lead its site content and hasLogo, and null for leads with no site', async () => {
    const content = {
      capturedAt: '2026-11-21T14:30:00.000Z',
      siteName: 'Good Plumbing Co',
      logoUrl: 'https://goodplumbing.example.com/logo.png',
      heroCandidates: ['https://goodplumbing.example.com/van.jpg'],
      images: [],
      fonts: [],
      nav: [],
      socials: [{ platform: 'facebook', url: 'https://www.facebook.com/goodplumbing' }],
    }
    const { logoUrl: _logo, ...noLogo } = content
    const dir = await runDir(RUN_SUMMARY, [SCORED_ROW, { ...SCORED_ROW, place_id: 'no-logo' }, { ...SCORED_ROW, place_id: 'not-captured' }])
    await writeFile(path.join(dir, 'site-content.json'), JSON.stringify({ 'scored-1': content, 'no-logo': noLogo, 'not-captured': null }))

    const leads = (await buildRunExport(dir)).leads
    const byPlace = (placeId: string): (typeof leads)[number] | undefined => leads.find((lead) => lead.placeId === placeId)
    expect(byPlace('scored-1')).toMatchObject({ hasLogo: true, siteContent: content })
    expect(byPlace('no-logo')).toMatchObject({ hasLogo: false, siteContent: noLogo })
    expect(byPlace('not-captured')).toMatchObject({ hasLogo: null, siteContent: null })
    expect(byPlace('greenfield-1')).toMatchObject({ hasLogo: null, siteContent: null })
  })

  it('sends null site content for a run scored before it was captured', async () => {
    const [lead] = (await buildRunExport(await runDir())).leads
    expect(lead).toMatchObject({ hasLogo: null, siteContent: null })
  })

  it('counts scored leads from the pitch threshold up to the maybe threshold as maybes', async () => {
    const row = (placeId: string, score: string): CandidateCells => ({ ...SCORED_ROW, place_id: placeId, score, pitch: 'false' })
    const dir = await runDir(RUN_SUMMARY, [SCORED_ROW, row('at-pitch', '81'), row('mid', '85.9'), row('at-maybe', '86')])
    expect((await buildRunExport(dir)).coverage.maybeCount).toBe(2)
  })

  it('does not count a rounded-up pitch as a maybe', async () => {
    const dir = await runDir(RUN_SUMMARY, [{ ...SCORED_ROW, place_id: 'rounded', score: '81.0', pitch: 'true' }])
    expect((await buildRunExport(dir)).coverage.maybeCount).toBe(0)
  })

  it('sends unreachable rows from files written before site_status existed as unreachable', async () => {
    const dir = await runDir()
    await writeFile(
      path.join(dir, 'unreachable.csv'),
      'business_name,phone,address,city,state,url,review_count,place_id,latitude,longitude,vertical,rating\n' +
        'Old Row,,1 St,Virginia Beach,VA,https://old.example.com,3,old-1,,,salon,\n'
    )
    const payload = await buildRunExport(dir)
    expect(payload.leads.at(-1)).toMatchObject({ kind: 'unreachable', placeId: 'old-1', notes: '' })
    expect(payload.coverage).toMatchObject({ deadSiteCount: 0, parkedDomainCount: 0, socialPageCount: 0, blockedCount: 1 })
  })

  it('refuses a run that is still scoring or was stopped partway', async () => {
    await expect(buildRunExport(await runDir({ ...RUN_SUMMARY, scoringComplete: false }))).rejects.toThrow(/--resume/)
  })

  it('rejects a --from-candidates run, which has no area or Places counts', async () => {
    const summary = { ...RUN_SUMMARY, area: null, coverage: { ...RUN_SUMMARY.coverage, foundCount: null } }
    await expect(buildRunExport(await runDir(summary))).rejects.toThrow(/--from-candidates/)
  })

  it('rejects scored rows written before place_id was a column', async () => {
    await expect(buildRunExport(await runDir(RUN_SUMMARY, [{ ...SCORED_ROW, place_id: '' }]))).rejects.toThrow(/no place_id/)
  })
})

describe('pushRun', () => {
  it('POSTs the payload with the bearer token and reports success on 2xx', async () => {
    const fetchImpl = respond(200, '{"ok":true}')
    const report = await pushRun({ dir: await runDir(), env: ENV, fetchImpl })

    expect(report).toContain('Pushed virginia-beach-va-2026-11-21-0930: 5 lead(s)')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] ?? []
    expect(url).toBe('https://c0d3ster.example.com/api/discovery/runs')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer secret')
    expect(discoveryRunExportSchema.parse(JSON.parse(String(init?.body))).leads).toHaveLength(5)
  })

  it('fails on 401 with the status', async () => {
    await expect(pushRun({ dir: await runDir(), env: ENV, fetchImpl: respond(401, 'bad token') })).rejects.toThrow(
      /failed with 401: bad token/
    )
  })

  it('fails on 400 with the response body', async () => {
    await expect(
      pushRun({ dir: await runDir(), env: ENV, fetchImpl: respond(400, '{"error":"invalid payload"}') })
    ).rejects.toThrow(/failed with 400: {"error":"invalid payload"}/)
  })

  it('passes a timeout signal and reports a timeout clearly', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    await expect(pushRun({ dir: await runDir(), env: ENV, fetchImpl })).rejects.toThrow(/got no response within 60s/)
    expect(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('refuses to send without the URL and token', async () => {
    const fetchImpl = respond(200)
    await expect(pushRun({ dir: await runDir(), env: {}, fetchImpl })).rejects.toThrow(/C0D3STER_URL/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a run with failed queries unless --allow-partial is given', async () => {
    const summary = { ...RUN_SUMMARY, coverage: { ...RUN_SUMMARY.coverage, failedQueries: ['dentist 23451 VA'] } }
    const dir = await runDir(summary)
    const fetchImpl = respond(200)

    await expect(pushRun({ dir, env: ENV, fetchImpl })).rejects.toThrow(/1 Places query failed.*--allow-partial/)
    expect(fetchImpl).not.toHaveBeenCalled()

    await pushRun({ dir, env: ENV, fetchImpl, allowPartial: true })
    const [, init] = vi.mocked(fetchImpl).mock.calls[0] ?? []
    expect(discoveryRunExportSchema.parse(JSON.parse(String(init?.body))).coverage.failedQueries).toEqual([
      'dentist 23451 VA',
    ])
  })

  it('reads a run summary written before failed queries were recorded as having none', async () => {
    const { failedQueries: _dropped, ...coverage } = RUN_SUMMARY.coverage
    const payload = await buildRunExport(await runDir({ ...RUN_SUMMARY, coverage }))
    expect(payload.coverage.failedQueries).toEqual([])
  })

  it('uploads each scored lead\'s desktop screenshot to the run\'s assets route', async () => {
    const dir = await runDir()
    await mkdir(path.join(dir, 'shots'))
    await writeFile(shotFile(dir), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    const fetchImpl = respond(200, '{"ok":true}')
    const report = await pushRun({ dir, env: ENV, fetchImpl })

    expect(shotFile(dir)).toBe(path.join(dir, 'shots', 'good-plumbing-co-scored-1-desktop-top.jpg'))
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [url, init] = vi.mocked(fetchImpl).mock.calls[1] ?? []
    expect(url).toBe('https://c0d3ster.example.com/api/discovery/runs/virginia-beach-va-2026-11-21-0930/assets')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer secret')
    const form = init?.body
    if (!(form instanceof FormData)) throw new Error('expected a multipart body')
    expect(form.get('placeId')).toBe('scored-1')
    const file = form.get('screenshot')
    if (!(file instanceof Blob)) throw new Error('expected a screenshot file')
    expect(file.type).toBe('image/jpeg')
    expect(file.size).toBe(4)
    expect(report).toContain('Uploaded 1 screenshot(s)')
  })

  it('reports a failed or oversized screenshot without failing the push', async () => {
    const dir = await runDir()
    await mkdir(path.join(dir, 'shots'))
    await writeFile(shotFile(dir), Buffer.alloc(16))
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }))
      .mockResolvedValueOnce(new Response('{"error":"Lead not found in this run"}', { status: 404 }))
    const report = await pushRun({ dir, env: ENV, fetchImpl })
    expect(report).toContain('Pushed virginia-beach-va-2026-11-21-0930')
    expect(report).toContain('Uploaded 0 screenshot(s)')
    expect(report).toContain('Good Plumbing Co: 404: {"error":"Lead not found in this run"}')

    await writeFile(shotFile(dir), Buffer.alloc(MAX_SCREENSHOT_BYTES + 1))
    const sendRunOnly = respond(200)
    expect(await pushRun({ dir, env: ENV, fetchImpl: sendRunOnly })).toContain('is over 2MB, not sent')
    expect(sendRunOnly).toHaveBeenCalledTimes(1)
  })

  it('falls back to the name-only screenshot older runs wrote', async () => {
    const dir = await runDir()
    await mkdir(path.join(dir, 'shots'))
    await writeFile(path.join(dir, 'shots', 'good-plumbing-co-desktop-top.jpg'), Buffer.from([0xff, 0xd8]))
    const fetchImpl = respond(200)
    expect(await pushRun({ dir, env: ENV, fetchImpl })).toContain('Uploaded 1 screenshot(s)')
  })

  it('refuses a run too big for one push before sending it', async () => {
    const dir = await runDir()
    await writeFile(path.join(dir, 'inspections.json'), JSON.stringify({ 'scored-1': [{ feature: 'reviews', label: 'Reviews', detail: 'z'.repeat(MAX_RUN_BODY_BYTES) }] }))
    const fetchImpl = respond(200)
    await expect(pushRun({ dir, env: ENV, fetchImpl })).rejects.toThrow(/over the 4MB c0d3ster accepts/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('writes leads.json on a dry run without calling fetch', async () => {
    const dir = await runDir()
    const fetchImpl = respond(200)
    const report = await pushRun({ dir, dryRun: true, env: {}, fetchImpl })

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(report).toContain('Dry run')
    const written: unknown = JSON.parse(await readFile(path.join(dir, 'leads.json'), 'utf-8'))
    expect(discoveryRunExportSchema.parse(written).runId).toBe('virginia-beach-va-2026-11-21-0930')
  })
})
