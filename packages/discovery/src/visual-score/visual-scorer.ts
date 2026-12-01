import type { Browser } from 'playwright'
import type { DetectedProjectFeature, SiteInspection } from '@modernizer/schema'
import { inspectSite, launchInspectionBrowser } from '../inspect/inspect-site.js'
import { scoreSiteVisually, visualScoreInputFromInspection } from './visual-score.js'
import type { VisualScoreOptions } from './visual-score.js'

export interface VisualOutcome {
  // null when the site was inspected but couldn't be scored: no screenshots, unassessable, or a scoring error
  points: number | null
  costUsd: number
  // Detected in the browser inspection, kept whether or not the score came back
  platform: string[]
  detectedFeatures: DetectedProjectFeature[]
}

export interface VisualScorer {
  // null when the site couldn't be inspected at all: blocked, or the inspection threw
  score: (url: string, slug: string) => Promise<VisualOutcome | null>
  close: () => Promise<void>
  // Running total of model spend, for the end-of-run summary
  costUsd: () => number
}

export interface VisualScorerOptions {
  screenshotDir: string
  // Browser inspections at once; each holds a Chromium page, so keep this small
  concurrency?: number
  scoreOptions?: VisualScoreOptions
  onError?: (url: string, message: string) => void
}

// Every viewport's platforms, deduped in first-seen order
const inspectedPlatforms = ({ views }: SiteInspection): string[] => [...new Set(views.flatMap((v) => v.features?.platform ?? []))]

/**
 * Inspects and scores sites in a batch with one shared headless browser, launched on first use.
 * Never throws for a single site: a failure is reported through `onError` and scored as null, so
 * the composite falls back to the other signals.
 */
export const createVisualScorer = ({ screenshotDir, concurrency = 2, scoreOptions, onError }: VisualScorerOptions): VisualScorer => {
  let browser: Promise<Browser> | null = null
  let active = 0
  let spent = 0
  const waiting: Array<() => void> = []

  const acquire = async (): Promise<void> => {
    if (active < concurrency) {
      active++
      return
    }
    await new Promise<void>((resolve) => waiting.push(resolve))
  }
  const release = (): void => {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
  // Relaunches when the browser has crashed or been closed, so one lost browser doesn't fail every
  // later site in a long run. Only the first caller to notice replaces it.
  const getBrowser = async (): Promise<Browser> => {
    const current = browser
    if (current) {
      const launched = await current.catch(() => null)
      if (launched?.isConnected()) return launched
      if (browser === current) browser = null
    }
    browser ??= launchInspectionBrowser()
    return browser
  }

  const reportError = (url: string, err: unknown): void =>
    onError?.(url, (err instanceof Error ? err.message : String(err)).split('\n')[0] ?? '')

  const scoreInspection = async (url: string, inspection: SiteInspection): Promise<VisualOutcome> => {
    const unscored: VisualOutcome = { points: null, costUsd: 0, platform: inspectedPlatforms(inspection), detectedFeatures: inspection.projectFeatures }
    const input = visualScoreInputFromInspection(inspection)
    if (!input.images.length) return unscored
    try {
      const { score: visual, usage } = await scoreSiteVisually(input, scoreOptions)
      spent += usage.estimatedCostUsd
      // Unassessable usually means a bot check or interstitial inspectSite didn't flag as
      // blocked, so its platform and features aren't the site's either. An empty platform
      // makes the caller fall back to the static HTML.
      if (visual.unassessable) {
        return { points: null, costUsd: usage.estimatedCostUsd, platform: [], detectedFeatures: [] }
      }
      return { ...unscored, points: visual.points, costUsd: usage.estimatedCostUsd }
    } catch (err) {
      reportError(url, err)
      return unscored
    }
  }

  const score = async (url: string, slug: string): Promise<VisualOutcome | null> => {
    await acquire()
    try {
      const inspection = await inspectSite(url, { browser: await getBrowser(), screenshotDir, slug })
      // A block page's features are the bot check's, not the site's
      if (inspection.blocked) return null
      return await scoreInspection(url, inspection)
    } catch (err) {
      reportError(url, err)
      return null
    } finally {
      release()
    }
  }

  const close = async (): Promise<void> => {
    const launched = browser ? await browser.catch(() => null) : null
    browser = null
    // Already gone after a crash: nothing to close
    await launched?.close().catch(() => undefined)
  }

  return { score, close, costUsd: () => spent }
}
