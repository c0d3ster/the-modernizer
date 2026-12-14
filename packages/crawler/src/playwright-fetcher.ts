import { type Browser, type Page, chromium } from 'playwright'

import type { DiscoveryFetchResult } from './discovery-fetcher.js'

let browser: Browser | null = null
let launching: Promise<Browser> | null = null
let launchedHeadless: boolean | null = null

/** Parses typical shell boolean env values (true/false, 1/0, yes/no, on/off). */
const envBool = (raw: string | undefined): boolean | undefined => {
  if (raw === undefined || raw === '') return undefined
  const s = raw.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(s)) return true
  if (['0', 'false', 'no', 'off'].includes(s)) return false
  return undefined
}

/** Headful by default (better Cloudflare bypass); set MODERNIZER_HEADLESS or pass explicit true for CI. */
export const resolvePlaywrightHeadless = (explicit?: boolean): boolean => {
  if (explicit !== undefined) return explicit
  return envBool(process.env.MODERNIZER_HEADLESS) ?? false
}

const getBrowser = async (headless: boolean): Promise<Browser> => {
  if (browser?.isConnected() && launchedHeadless === headless) {
    return browser
  }

  if (browser) {
    await browser.close()
    browser = null
    launchedHeadless = null
  }

  if (launching) {
    const previous = await launching
    if (previous.isConnected() && launchedHeadless === headless) {
      return previous
    }
    await previous.close()
    browser = null
    launchedHeadless = null
  }

  // MODERNIZER_CHROMIUM_PATH points at a Chromium build when the one Playwright expects isn't installed
  launching = chromium.launch({ headless, executablePath: process.env.MODERNIZER_CHROMIUM_PATH }).then(
    (b) => {
      browser = b
      launchedHeadless = headless
      launching = null
      return b
    },
    (err: unknown) => {
      // Forget a failed launch so the next call tries again and closeBrowser doesn't rethrow it
      launching = null
      throw err
    }
  )

  return launching
}

// Discovery's own browser: full Chromium in new headless mode (channel 'chromium'). The default
// headless shell is fingerprinted by some hosts, which drop its connection with an HTTP/2
// protocol error while a regular browser loads the page.
let discoveryBrowser: Promise<Browser> | null = null

// Relaunches when the browser has crashed or been closed, so one lost browser doesn't fail every
// later fetch in a long run. Only the first caller to notice replaces it.
const getDiscoveryBrowser = async (): Promise<Browser> => {
  const current = discoveryBrowser
  if (current) {
    const launched = await current.catch(() => null)
    if (launched?.isConnected()) return launched
    if (discoveryBrowser === current) discoveryBrowser = null
  }
  const executablePath = process.env.MODERNIZER_CHROMIUM_PATH
  discoveryBrowser ??= chromium.launch(executablePath ? { headless: true, executablePath } : { headless: true, channel: 'chromium' })
  return discoveryBrowser
}

export const closeBrowser = async (): Promise<void> => {
  if (discoveryBrowser) {
    const launched = await discoveryBrowser.catch(() => null)
    discoveryBrowser = null
    await launched?.close().catch(() => undefined)
  }
  if (launching) await launching.catch(() => undefined)
  if (browser) {
    await browser.close()
    browser = null
    launchedHeadless = null
  }
}

export interface PlaywrightFetchResult {
  html: string
  statusCode: number
  finalUrl: string
}

export const playwrightFetch = async (
  url: string,
  options: { headless: boolean }
): Promise<PlaywrightFetchResult | null> => {
  const b = await getBrowser(options.headless)
  const page = await b.newPage()
  try {
    const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 })
    const html = await page.content()
    const finalUrl = page.url()
    const statusCode = response?.status() ?? 200
    return { html, statusCode, finalUrl }
  } catch {
    return null
  } finally {
    await page.close()
  }
}

/**
 * Renders a page and waits for `readySelector` to appear, for content a script draws after load
 * (an ordering vendor's menu). Null when the page fails to load or the element never shows up.
 */
export const playwrightRenderUntil = async (
  url: string,
  options: { headless: boolean; readySelector: string; timeoutMs?: number }
): Promise<PlaywrightFetchResult | null> => {
  let page: Page | undefined
  try {
    // Inside the try: a browser that won't launch is a failed render, not a failed crawl
    page = await (await getBrowser(options.headless)).newPage()
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    // Attached, not visible: a custom element can be in the page before it has any size
    await page.waitForSelector(options.readySelector, { state: 'attached', timeout: options.timeoutMs ?? 30000 })
    await waitForSteadyCount(page, options.readySelector)
    return { html: await page.content(), statusCode: response?.status() ?? 200, finalUrl: page.url() }
  } catch {
    return null
  } finally {
    await page?.close().catch(() => undefined)
  }
}

// The menu keeps growing after its first item appears (more categories load from the vendor's
// API): wait until the item count holds still across two reads, up to STEADY_MAX_MS
const STEADY_POLL_MS = 750
const STEADY_MAX_MS = 15000
const waitForSteadyCount = async (page: Page, selector: string): Promise<void> => {
  let last = -1
  for (let waited = 0; waited < STEADY_MAX_MS; waited += STEADY_POLL_MS) {
    const count = await page.locator(selector).count()
    if (count === last) return
    last = count
    await page.waitForTimeout(STEADY_POLL_MS)
  }
}

// Lead discovery's second try for a homepage the plain fetch couldn't get: some hosts drop or
// refuse any client that doesn't look like a browser. Always headless (it runs inside a scoring
// batch), in new headless mode. Reports failures like discoveryFetch, so the caller can tell a
// bot check from a dead site.
export const browserDiscoveryFetch = async (url: string): Promise<DiscoveryFetchResult> => {
  // Launch and newPage errors are thrown, not reported as a site failure, so the caller can
  // leave the candidate for --resume instead of recording a live site as dead.
  // No user agent override: a UA that disagrees with the real browser build is itself a bot signal
  const browser = await getDiscoveryBrowser()
  const page = await browser.newPage()
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    // Script-built pages fill in after DOMContentLoaded; give them a moment, but don't wait
    // for every analytics beacon the way networkidle would
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined)
    const html = await page.content()
    const status = response?.status() ?? 200
    if (status >= 400) return { failure: 'status', status, detail: html.slice(0, 2000) }
    return { html, statusCode: status, finalUrl: page.url() }
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).split('\n')[0] ?? ''
    // The browser died or was closed mid-fetch: that's ours, not the site's
    if (!browser.isConnected() || /has been closed|Target closed|browser.*disconnected/i.test(message)) throw err
    if (/Timeout/i.test(message)) return { failure: 'timeout', status: null, detail: 'browser: no load within 30s' }
    return { failure: /ERR_CERT|SSL/i.test(message) ? 'tls' : 'network', status: null, detail: `browser: ${message}` }
  } finally {
    // The browser may already be gone; nothing to clean up then
    await page.close().catch(() => undefined)
  }
}
