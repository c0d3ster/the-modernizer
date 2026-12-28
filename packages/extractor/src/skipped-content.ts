import * as cheerio from 'cheerio'
import type { CheerioAPI } from 'cheerio'
import { PLATFORM_CHROME_SELECTOR } from '@modernizer/schema'
import type { ContentBlock, SkippedItem } from '@modernizer/schema'

export interface SkippedPage {
  url: string
  rawHtml: string
}

// Not the business's: site search, log-in, and a platform's comment boxes
const NOT_THE_BUSINESS = ['[role="search"]', 'form.search-form', 'form[action*="wp-login"]', '#jp-carousel-comment-form', '#commentform', '.comment-form'].join(', ')
const FIELDS = 'input, select, textarea'
const NOT_A_FIELD = new Set(['hidden', 'submit', 'button', 'image', 'reset'])
// A widget's own inputs, like the search box in a phone field's country picker
const INSIDE_A_WIDGET = '[class*="combobox" i], [role="combobox"], [role="listbox"], [hidden], [aria-hidden="true"]'
// Trackers, bot checks and a platform's like buttons draw frames no visitor reads
const NOT_CONTENT_HOST = /(^|\.)(googletagmanager\.com|doubleclick\.net|widgets\.wp\.com|wordpress\.com|recaptcha\.net)$|^www\.google\.com\/recaptcha/
const EMBED_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|\.)google\.[a-z.]+\/maps|maps\.google\./, 'Google Map'],
  [/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)\//, 'YouTube video'],
  [/(^|\.)vimeo\.com\//, 'Vimeo video'],
  [/(^|\.)calendly\.com\//, 'Calendly booking'],
  [/(^|\.)facebook\.com\//, 'Facebook feed'],
  [/(^|\.)instagram\.com\//, 'Instagram feed'],
]

const clean = (text: string): string => text.replace(/\s+/g, ' ').replace(/\(required\)|\*/gi, '').trim()

const resolve = (href: string | undefined, base: string): URL | undefined => {
  if (!href) return undefined
  try {
    return new URL(href, base)
  } catch {
    return undefined
  }
}

const pathOf = (url: string): string => resolve(url, url)?.pathname ?? url

// A honeypot's label is a symbol, and a bare name like "g12-name" isn't one a person wrote
const isLabel = (label: string): boolean => /\p{L}{2}/u.test(label) && !/^[\w-]*\d[\w-]*$/.test(label)

/** Another site the form posts to (a form service, a mailing list); a form that posts to its own site has none. */
const externalTarget = (action: string | undefined, pageUrl: string): string | undefined => {
  const url = resolve(action, pageUrl)
  return url && url.host !== new URL(pageUrl).host ? url.host : undefined
}

const embedName = (src: URL): string => {
  const where = `${src.host}${src.pathname}`
  return EMBED_NAMES.find(([pattern]) => pattern.test(where))?.[1] ?? `Embedded page from ${src.host}`
}

const isHidden = (width: string | undefined, height: string | undefined, style: string | undefined): boolean =>
  ['0', '1'].includes(width ?? '') || ['0', '1'].includes(height ?? '') || /display\s*:\s*none/i.test(style ?? '')

interface Found {
  item: Omit<SkippedItem, 'pages' | 'everyPage'>
  page: string
  /** What tells two embeds apart: the target with its query, since one map or plugin differs from another only there */
  identity?: string
}

const formsOn = ($: CheerioAPI, pageUrl: string): Found[] =>
  $('form')
    .toArray()
    .filter((form) => !$(form).is(NOT_THE_BUSINESS))
    .flatMap((form): Found[] => {
      const fields = $(form)
        .find(FIELDS)
        .toArray()
        .filter((field) => !NOT_A_FIELD.has(($(field).attr('type') ?? '').toLowerCase()) && !$(field).closest(INSIDE_A_WIDGET).length)
      // A site search box is the site's navigation, not something to rebuild
      if (fields.every((field) => $(field).attr('type') === 'search')) return []
      // What a visitor is asked for: each field's label, else its aria-label, placeholder or name
      const asked = fields
        .map((field) => {
          const id = $(field).attr('id')
          // Compared as text: an id with a quote or backslash would break a selector
          const forId = id ? $(form).find('label').filter((_, label) => $(label).attr('for') === id).first().text() : ''
          return clean(forId || $(field).closest('label').text() || $(field).attr('aria-label') || $(field).attr('placeholder') || $(field).attr('name') || '')
        })
      const labels = [...new Set(asked.filter(isLabel))]
      // Fields a visitor fills in, though nothing names them: still a form the new site doesn't have
      if (!labels.length && !fields.length) return []
      const summary = labels.length ? `Form with ${labels.join(', ')}` : `Form with ${fields.length} unlabeled field${fields.length === 1 ? '' : 's'}`
      const target = externalTarget($(form).attr('action'), pageUrl)
      return [{ item: { kind: 'form', summary, ...(target && { target }) }, page: pathOf(pageUrl) }]
    })

const embedsOn = ($: CheerioAPI, pageUrl: string): Found[] =>
  $('iframe, embed[src], object[data], video')
    .toArray()
    .filter((node) => !isHidden($(node).attr('width'), $(node).attr('height'), $(node).attr('style')))
    .flatMap((node): Found[] => {
      // A lazy-loaded frame keeps its address in a data attribute until it scrolls into view
      const raw = [$(node).attr('src'), $(node).attr('data-src'), $(node).attr('data-lazy-src'), $(node).attr('data'), $(node).find('source[src]').attr('src')].find((value) => value && value.trim() && value.trim() !== 'about:blank')
      const src = resolve(raw, pageUrl)
      // A chat widget's frame often gets its address from a script, so its title is all the HTML says
      if (/\bchat\b/i.test($(node).attr('title') ?? '')) return [{ item: { kind: 'embed', summary: 'Live chat' }, page: pathOf(pageUrl), identity: 'chat' }]
      if (!src || !/^https?:$/.test(src.protocol) || NOT_CONTENT_HOST.test(src.host) || NOT_CONTENT_HOST.test(`${src.host}${src.pathname}`)) return []
      const summary = $(node).is('video') ? 'Video' : embedName(src)
      return [{ item: { kind: 'embed', summary, target: `${src.host}${src.pathname}` }, page: pathOf(pageUrl), identity: `${src.host}${src.pathname}${src.search}` }]
    })

const ADDRESS = /https?:\/\/[^\s"'<>]+/g

/** The addresses the kept embeds and contact blocks show (a map kept as contact_info.mapEmbedUrl counts), query included. */
const embedSources = (blocks: readonly ContentBlock[]): Set<string> =>
  new Set(
    blocks
      .flatMap((block) => {
        if (block.type === 'embed') return [block.embedHtml]
        return block.type === 'contact_info' && block.mapEmbedUrl ? [block.mapEmbedUrl] : []
      })
      .flatMap((html) => [...html.replace(/&amp;/g, '&').matchAll(ADDRESS)])
      .flatMap(([address]) => {
        const url = resolve(address, address)
        return url ? [`${url.host}${url.pathname}${url.search}`] : []
      })
  )

/**
 * Forms and embeds on the old pages that the schema doesn't carry, one entry each however many
 * pages repeat it. No generator rebuilds a form (it would need somewhere to send entries), so every
 * form lands here; an embed only when no embed block kept it.
 */
export const skippedContent = (pages: readonly SkippedPage[], blocks: readonly ContentBlock[]): SkippedItem[] => {
  const kept = embedSources(blocks)
  const items = new Map<string, SkippedItem>()
  for (const { url, rawHtml } of pages) {
    const $ = cheerio.load(rawHtml)
    $(`${PLATFORM_CHROME_SELECTOR}, noscript, script, template`).remove()
    for (const { item, page, identity } of [...formsOn($, url), ...embedsOn($, url)]) {
      if (item.kind === 'embed' && identity && kept.has(identity)) continue
      const key = `${item.kind}|${item.summary}|${identity ?? item.target ?? ''}`
      const entry = items.get(key) ?? { ...item, pages: [] }
      if (!entry.pages.includes(page)) entry.pages.push(page)
      items.set(key, entry)
    }
  }
  const pageCount = new Set(pages.map(({ url }) => pathOf(url))).size
  return [...items.values()].map((item) => (pageCount > 1 && item.pages.length === pageCount ? { ...item, everyPage: true } : item))
}
