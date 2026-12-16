import * as cheerio from 'cheerio'
import { createHash } from 'node:crypto'
import { PLATFORM_CHROME_SELECTOR } from '@modernizer/schema'

const CHROME_THRESHOLD = 0.6

const CHROME_SELECTORS = [
  'nav',
  'header',
  'footer',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  // common WordPress IDs
  '#header',
  '#footer',
  '#navbar',
  '#navigation',
  '#main-navigation',
  '#site-navigation',
  // common WordPress classes
  '.cookie-banner',
  '.cookie-notice',
  '.popup',
  '.modal',
  '.widget-area',
  '.sidebar',
  '#sidebar',
  '.site-header',
  '.site-footer',
  '.nav-menu',
  '.wp-block-navigation',
  '.main-navigation',
]

const hashHtml = (html: string): string =>
  createHash('md5').update(html).digest('hex')

export interface StrippedPages {
  // page rawHtml with chrome removed
  contentHtml: Record<string, string>
  // preserved chrome HTML (nav + footer from the first page that had it)
  chromeHtml: string
}

// Dropped before anything else: these belong to the hosting platform, so they are neither the
// site's chrome (the contact details come from there) nor its content
const withoutPlatformChrome = (html: string): string => {
  const $ = cheerio.load(html)
  $(PLATFORM_CHROME_SELECTOR).remove()
  return $.html()
}

export const stripChrome = (sourcePages: Array<{ url: string; rawHtml: string }>): StrippedPages => {
  if (sourcePages.length === 0) return { contentHtml: {}, chromeHtml: '' }
  const pages = sourcePages.map(({ url, rawHtml }) => ({ url, rawHtml: withoutPlatformChrome(rawHtml) }))

  // Step 1: count how often each top-level element hash appears across pages
  const hashCounts = new Map<string, number>()

  for (const page of pages) {
    const $ = cheerio.load(page.rawHtml)
    $('body').children().each((_, el) => {
      const h = hashHtml($.html(el) ?? '')
      hashCounts.set(h, (hashCounts.get(h) ?? 0) + 1)
    })
  }

  // "Shared across pages" means nothing for a one-page site: every element would count
  const chromeHashes = new Set<string>()
  for (const [hash, count] of hashCounts) {
    if (count >= 2 && count / pages.length >= CHROME_THRESHOLD) {
      chromeHashes.add(hash)
    }
  }

  // Step 2: strip chrome from each page, collect first-occurrence chrome HTML
  const contentHtml: Record<string, string> = {}
  let chromeHtml = ''

  for (const page of pages) {
    const $ = cheerio.load(page.rawHtml)
    const chromeFragments: string[] = []

    // remove by hash (shared elements)
    $('body').children().each((_, el) => {
      const elHtml = $.html(el) ?? ''
      const h = hashHtml(elHtml)
      if (chromeHashes.has(h)) {
        if (!chromeHtml) { chromeFragments.push(elHtml) }
        $(el).remove()
      }
    })

    // remove by semantic selectors
    for (const selector of CHROME_SELECTORS) {
      if (!chromeHtml) {
        $(selector).each((_, el) => { chromeFragments.push($.html(el) ?? '') })
      }
      $(selector).remove()
    }

    if (!chromeHtml && chromeFragments.length > 0) {
      chromeHtml = chromeFragments.join('\n')
    }

    contentHtml[page.url] = $('body').html() ?? ''
  }

  return { contentHtml, chromeHtml }
}
