export type { FetchMethod, CrawlResult } from '@modernizer/schema'
import type { CrawlResult } from '@modernizer/schema'
import type { CrawlOptions as BaseCrawlOptions } from '@modernizer/schema'

export interface CrawlOptions extends BaseCrawlOptions {
  onPageCrawled?: (result: CrawlResult, total: number) => void
  /** Ordering vendor from discovery (e.g. 'Menufy'): its menu page is rendered in a browser (vendor-pages.ts) */
  orderingVendor?: string
}
