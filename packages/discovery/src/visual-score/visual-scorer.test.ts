import { beforeEach, describe, expect, it, vi } from 'vitest'

const { inspectSite, scoreSiteVisually, close } = vi.hoisted(() => ({
  inspectSite: vi.fn(),
  scoreSiteVisually: vi.fn(),
  close: vi.fn(),
}))

vi.mock('../inspect/inspect-site.js', () => ({
  inspectSite,
  launchInspectionBrowser: async (): Promise<{ close: typeof close }> => ({ close }),
}))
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
})
