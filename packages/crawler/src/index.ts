// Site crawler: discovers and fetches all pages on a target site

export { crawl } from './crawler.js'
export { browserDiscoveryFetch, closeBrowser, resolvePlaywrightHeadless } from './playwright-fetcher.js'
export { sampleRenderedBrand } from './rendered-colors.js'
export type { ColorSample, RenderedBrand } from './rendered-colors.js'
export { staticFetch } from './static-fetcher.js'
export type { StaticFetchResult } from './static-fetcher.js'
export { discoveryFetch, classifyFetchError } from './discovery-fetcher.js'
export type { DiscoveryFetchResult, PageFetchFailure, PageFetchFailureReason } from './discovery-fetcher.js'
export {
  normalizeUrl,
  isSameDomain,
  isAssetUrl,
  isInfrastructureUrl,
  isNavigableUrl,
  deduplicateUrls,
  unwrapWaybackUrl,
} from './url-utils.js'
export { extractLinks, extractImages, extractTitle } from './link-extractor.js'
export type { CrawlResult, CrawlOptions, FetchMethod } from './types.js'
