import { playwrightFetch, playwrightRenderUntil, closeBrowser, resolvePlaywrightHeadless } from './playwright-fetcher.js'
import { staticFetch } from './static-fetcher.js'
import { extractImages, extractLinks, extractTitle } from './link-extractor.js'
import { fetchDisallowedPaths, isAllowed } from './robots.js'
import { movedSiteRoot, normalizeUrl, rehostUrl, unwrapWaybackUrl } from './url-utils.js'
import type { CrawlOptions } from './types.js'
import { VENDOR_MENU_PAGES } from './vendor-pages.js'
import type { CrawlResult } from '@modernizer/schema'

const DEFAULT_OPTIONS: Required<Omit<CrawlOptions, 'onPageCrawled' | 'playwrightHeadless' | 'orderingVendor'>> = {
  maxPages: 100,
  maxDepth: 3,
  concurrency: 3,
  delayMs: 200,
  respectRobotsTxt: true,
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export const crawl = async (
  seedUrl: string,
  options: CrawlOptions = {}
): Promise<CrawlResult[]> => {
  const opts = {
    ...DEFAULT_OPTIONS,
    ...options,
    concurrency: Math.max(1, options.concurrency ?? DEFAULT_OPTIONS.concurrency),
  }
  const playwrightHeadless = resolvePlaywrightHeadless(options.playwrightHeadless)

  const fetchPage = async (url: string): Promise<{ html: string; statusCode: number; finalUrl: string; fetchMethod: 'static' | 'playwright' } | null> => {
    const staticResult = await staticFetch(url)
    if (staticResult) return { ...staticResult, fetchMethod: 'static' }

    const playwrightResult = await playwrightFetch(url, { headless: playwrightHeadless })
    if (playwrightResult) return { ...playwrightResult, fetchMethod: 'playwright' }

    return null
  }

  // Both follow the seed when it redirects to another host (see below)
  let rootUrl = normalizeUrl(seedUrl)
  // Hosts the seed was reached by before it moved: links to them still belong to the site
  const formerRoots: string[] = []
  let disallowedPaths = opts.respectRobotsTxt
    ? await fetchDisallowedPaths(rootUrl)
    : []

  const visited = new Set<string>()
  const results: CrawlResult[] = []

  // queue entries: [url, depth]
  const queue: Array<[string, number]> = [[rootUrl, 0]]

  try {
    while (queue.length > 0 && results.length < opts.maxPages) {
      const batch = queue.splice(0, opts.concurrency)

      await Promise.all(
        batch.map(async ([url, depth]) => {
          if (visited.has(url)) return
          if (!isAllowed(url, disallowedPaths)) return
          visited.add(url)

          const result = await fetchPage(url)
          if (!result) return

          const { html, statusCode, finalUrl, fetchMethod } = result
          // A dead link's error page is not part of the site
          if (depth > 0 && (statusCode === 404 || statusCode === 410)) return

          // mark the canonical (post-redirect) URL visited too
          const normalizedFinal = normalizeUrl(finalUrl)
          visited.add(normalizedFinal)

          // A domain that forwards to where the site really lives (example.com to www.example.com, or to
          // example.wordpress.com): that host is the site, or every link on it would look external
          const movedTo = depth === 0 ? movedSiteRoot(rootUrl, normalizedFinal) : null
          if (movedTo) {
            formerRoots.push(rootUrl)
            rootUrl = movedTo
            if (opts.respectRobotsTxt) disallowedPaths = await fetchDisallowedPaths(rootUrl)
          }

          // Links that still use a former host are the same pages on the new one
          const internalLinks = depth < opts.maxDepth
            ? [...new Set([
                ...extractLinks(html, finalUrl, rootUrl),
                ...formerRoots.flatMap((former) => extractLinks(html, finalUrl, former).map((link) => rehostUrl(link, rootUrl))),
              ])]
            : []

          if (results.length >= opts.maxPages) return

          const crawlResult: CrawlResult = {
            url,
            finalUrl,
            title: extractTitle(html),
            rawHtml: html,
            statusCode,
            fetchMethod,
            images: extractImages(html, finalUrl),
            assets: [],
            internalLinks,
            crawledAt: new Date().toISOString(),
          }
          results.push(crawlResult)
          opts.onPageCrawled?.(crawlResult, results.length)

          for (const link of internalLinks) {
            if (!visited.has(link)) {
              queue.push([link, depth + 1])
            }
          }
        })
      )

      if (queue.length > 0 && opts.delayMs > 0) {
        await delay(opts.delayMs)
      }
    }

    // The vendor's menu page is drawn by script: render it and wait for the menu, replacing the
    // empty shell a static fetch got (or adding it when the crawl never reached it)
    // Not for a Wayback seed: the archive can't run the vendor's live menu script
    const vendorPages = options.orderingVendor && unwrapWaybackUrl(rootUrl) === rootUrl ? VENDOR_MENU_PAGES[options.orderingVendor] : undefined
    for (const path of vendorPages?.paths ?? []) {
      const url = normalizeUrl(new URL(path, rootUrl).toString())
      if (!isAllowed(url, disallowedPaths)) continue
      const rendered = await playwrightRenderUntil(url, { headless: playwrightHeadless, readySelector: vendorPages!.readySelector })
      if (!rendered) {
        console.warn(`  ${options.orderingVendor} menu didn't render at ${url}; the site will have no menu`)
        continue
      }
      const crawlResult: CrawlResult = {
        url,
        finalUrl: rendered.finalUrl,
        title: extractTitle(rendered.html),
        rawHtml: rendered.html,
        statusCode: rendered.statusCode,
        fetchMethod: 'playwright',
        images: extractImages(rendered.html, rendered.finalUrl),
        assets: [],
        internalLinks: [],
        crawledAt: new Date().toISOString(),
      }
      const existing = results.findIndex((r) => r.url === url || normalizeUrl(r.finalUrl) === normalizeUrl(rendered.finalUrl))
      if (existing >= 0) results[existing] = { ...crawlResult, internalLinks: results[existing]!.internalLinks }
      // At the page cap, the menu page takes the last crawled page's place
      else if (results.length >= opts.maxPages) results[results.length - 1] = crawlResult
      else results.push(crawlResult)
    }
  } finally {
    await closeBrowser()
  }

  return results
}
