import { beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeBrowser {
  close: () => Promise<void>
  isConnected: () => boolean
}

const { inspectSite, scoreSiteVisually, close, launchInspectionBrowser } = vi.hoisted(() => {
  const closeBrowser = vi.fn(async (): Promise<void> => undefined)
  return {
    inspectSite: vi.fn(),
    scoreSiteVisually: vi.fn(),
    close: closeBrowser,
    launchInspectionBrowser: vi.fn(async (): Promise<FakeBrowser> => ({ close: closeBrowser, isConnected: () => true })),
  }
})

vi.mock('../inspect/inspect-site.js', () => ({ inspectSite, launchInspectionBrowser }))
vi.mock('./visual-score.js', () => ({
  scoreSiteVisually,
  visualScoreInputFromInspection: (inspection: { images: string[] }): { images: string[] } => ({ images: inspection.images }),
}))

import { createVisualScorer } from './visual-scorer.js'

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, estimatedCostUsd: 0.03 }
const feature = { feature: 'reviews', label: 'Reviews & Testimonials', detail: 'Elfsight widget' }
const site = (images: string[], blocked = false): object => ({
  blocked,
  images,
  views: [{ features: { platform: ['WordPress', 'Elementor'] } }, { features: null }, { features: { platform: ['WordPress'] } }],
  projectFeatures: [feature],
})
const found = { platform: ['WordPress', 'Elementor'], detectedFeatures: [feature] }

describe('createVisualScorer', () => {
  beforeEach(() => vi.clearAllMocks())

  it('scores a site, keeps what the inspection found, and tracks spend', async () => {
    inspectSite.mockResolvedValue(site(['a.jpg']))
    scoreSiteVisually.mockResolvedValue({ score: { unassessable: false, points: 64 }, usage })
    const scorer = createVisualScorer({ screenshotDir: 'shots' })
    expect(await scorer.score('https://a.test', 'a')).toEqual({ points: 64, costUsd: 0.03, ...found })
    expect(scorer.costUsd()).toBeCloseTo(0.03)
    await scorer.close()
    expect(close).toHaveBeenCalledOnce()
  })

  it('returns null for blocked or failed inspections without throwing', async () => {
    const onError = vi.fn()
    const scorer = createVisualScorer({ screenshotDir: 'shots', onError })
    inspectSite.mockResolvedValueOnce(site(['a.jpg'], true))
    expect(await scorer.score('https://blocked.test', 'b')).toBeNull()
    inspectSite.mockRejectedValueOnce(new Error('net::ERR_NAME_NOT_RESOLVED\nstack'))
    expect(await scorer.score('https://gone.test', 'e')).toBeNull()
    expect(onError).toHaveBeenCalledWith('https://gone.test', 'net::ERR_NAME_NOT_RESOLVED')
  })

  it('keeps platform and features when the visual score is empty or fails', async () => {
    const onError = vi.fn()
    const scorer = createVisualScorer({ screenshotDir: 'shots', onError })
    inspectSite.mockResolvedValueOnce(site([]))
    expect(await scorer.score('https://blank.test', 'c')).toEqual({ points: null, costUsd: 0, ...found })
    inspectSite.mockResolvedValueOnce(site(['a.jpg']))
    scoreSiteVisually.mockRejectedValueOnce(new Error('overloaded'))
    expect(await scorer.score('https://busy.test', 'f')).toEqual({ points: null, costUsd: 0, ...found })
    expect(onError).toHaveBeenCalledWith('https://busy.test', 'overloaded')
  })

  it('drops platform and features when the screenshots are unassessable, likely a bot check', async () => {
    const scorer = createVisualScorer({ screenshotDir: 'shots' })
    inspectSite.mockResolvedValueOnce(site(['a.jpg']))
    scoreSiteVisually.mockResolvedValueOnce({ score: { unassessable: true, points: null }, usage })
    expect(await scorer.score('https://bot.test', 'd')).toEqual({
      points: null,
      costUsd: 0.03,
      platform: [],
      detectedFeatures: [],
    })
  })

  it('never runs more inspections at once than the limit', async () => {
    let running = 0
    let peak = 0
    inspectSite.mockImplementation(async () => {
      running++
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running--
      return site(['a.jpg'])
    })
    scoreSiteVisually.mockResolvedValue({ score: { unassessable: false, points: 90 }, usage })
    const scorer = createVisualScorer({ screenshotDir: 'shots', concurrency: 2 })
    await Promise.all(['a', 'b', 'c', 'd', 'e'].map((s) => scorer.score(`https://${s}.test`, s)))
    expect(peak).toBe(2)
  })

  it('relaunches the browser after it crashes or is closed, instead of failing every later site', async () => {
    let connected = true
    launchInspectionBrowser.mockImplementationOnce(async () => ({ close, isConnected: () => connected }))
    inspectSite.mockResolvedValue(site(['a.jpg']))
    scoreSiteVisually.mockResolvedValue({ score: { unassessable: false, points: 70 }, usage })
    const scorer = createVisualScorer({ screenshotDir: 'shots' })

    await scorer.score('https://a.test', 'a')
    connected = false
    expect(await scorer.score('https://b.test', 'b')).toMatchObject({ points: 70 })
    expect(launchInspectionBrowser).toHaveBeenCalledTimes(2)
  })
})
