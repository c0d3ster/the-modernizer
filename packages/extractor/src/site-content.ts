import * as cheerio from 'cheerio'
import type { CheerioAPI } from 'cheerio'
import { LEAD_SITE_CONTENT_LIMITS, fitSiteContent, leadSiteContentSchema } from '@modernizer/schema'
import type { BrandColors, LeadSiteContent, NavItem, SiteFooterInfo, SocialLink } from '@modernizer/schema'

import { stripChrome } from './chrome-stripper.js'
import { WP_DEFAULT_PALETTE, extractCandidateColors } from './color-extractor.js'
import { heroCandidates } from './hero-choice.js'
import { imageInventory, originalImageUrl } from './image-inventory.js'
import { extractMetadata } from './metadata-extractor.js'

// A lead's site content for the discovery export (docs/prd/lead-map.md "Site content"), built from
// the homepage plus an about and a contact page with the extractor's deterministic parts. No LLM
// calls and no downloads: images stay URLs.

export interface SitePage {
  url: string
  rawHtml: string
}

export interface SiteContentPages {
  home: SitePage
  about?: SitePage
  contact?: SitePage
}

// Loads one linked page; null when it doesn't load
export type SitePageFetcher = (url: string) => Promise<SitePage | null>

const MAX_FONTS = 6
const MIN_PARAGRAPH_CHARS = 60
const TEXT_LIMITS = { siteName: 200, tagline: 200, description: 500, headline: 300, hours: 300, navLabel: 60 } as const

const NAV_SCOPE = 'nav, [role=navigation]'
const ABOUT_LABEL = /^(about|about us|our story|who we are|our team|meet the team|our company|history)$/i
const ABOUT_PATH = /\/(about|about-us|aboutus|our-story|who-we-are|our-team|company)(\/|\.html?|$)/i
const CONTACT_LABEL = /^(contact|contact us|get in touch|locations?|find us|visit us)$/i
const CONTACT_PATH = /\/(contact|contact-us|contactus|locations?|find-us|visit-us)(\/|\.html?|$)/i

const SOCIAL_DOMAINS: Record<string, string> = {
  'facebook.com': 'facebook',
  'fb.com': 'facebook',
  'instagram.com': 'instagram',
  'twitter.com': 'x',
  'x.com': 'x',
  'linkedin.com': 'linkedin',
  'youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'tiktok.com': 'tiktok',
  'yelp.com': 'yelp',
  'pinterest.com': 'pinterest',
  'nextdoor.com': 'nextdoor',
}
// Share buttons and embeds link to the network, not to the business's profile
const SHARE_LINK = /sharer|\/share(?:article|-offsite)?\b|share\?|shareArticle|intent\/|\/plugins\/|\/dialog\/|\/pin\/create/i

// One video or post, not the business's profile or channel
const SINGLE_POST = /^\/(?:watch|shorts|embed|live|posts?|status(?:es)?|p|reels?|tv|videos?|photos?|pin|permalink\.php|story\.php|hashtag)(?:\/|$)|\/(?:posts|videos|status|reel|p)\/\d|\/(?:video|photo)\/\d/i

const GENERIC_FONTS = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  '-apple-system',
  'blinkmacsystemfont',
  'inherit',
  'initial',
  'unset',
  'revert',
  'helvetica',
  'helvetica neue',
  'arial',
  'segoe ui',
  'times new roman',
  'times',
  'courier new',
  'apple color emoji',
  'segoe ui emoji',
  'segoe ui symbol',
  'noto color emoji',
])
const ICON_FONT = /awesome|icon|dashicons|eicons|glyph|elementskit|ionicons|material symbols/i

const PHONE = /\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/
// Street: a number then at most six words, so earlier footer text isn't swept in
const US_ADDRESS = /\b\d{1,6}(?:\s+[\w.'#-]+){1,6},\s*[\w .'-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?/

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

const clip = (text: string | undefined, max: number): string | undefined => {
  const value = text ? collapse(text) : ''
  if (!value) return undefined
  return value.length <= max ? value : value.slice(0, max).trimEnd()
}

const resolveUrl = (href: string | undefined, pageUrl: string): string | null => {
  if (!href || href.startsWith('data:')) return null
  try {
    const url = new URL(href.trim(), pageUrl)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

const hostOf = (url: string): string => new URL(url).hostname.toLowerCase().replace(/^www\./, '')

const sameSite = (url: string, pageUrl: string): boolean => hostOf(url) === hostOf(pageUrl)

const samePage = (a: string, b: string): boolean => {
  const strip = (url: string): string => {
    // The query counts: WordPress plain permalinks (/?page_id=12) are different pages
    const { hostname, pathname, search } = new URL(url)
    return `${hostname.replace(/^www\./, '')}${pathname.replace(/\/+$/, '')}${search}`
  }
  return strip(a) === strip(b)
}

// ---------------------------------------------------------------------------
// schema.org JSON-LD
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

const asStrings = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  return []
}

const asObjects = (value: unknown): JsonObject[] => {
  if (isObject(value)) return [value]
  if (Array.isArray(value)) return value.filter(isObject)
  return []
}

/** Every JSON-LD node on the page, @graph entries flattened. Unparsable scripts are skipped. */
const jsonLdNodes = ($: CheerioAPI): JsonObject[] =>
  $('script[type="application/ld+json"]')
    .toArray()
    .flatMap((node) => {
      try {
        const parsed: unknown = JSON.parse($(node).text())
        return asObjects(parsed).flatMap((item) => [item, ...asObjects(item['@graph'])])
      } catch {
        return []
      }
    })

// A node describing the business rather than the page or site
const isBusinessNode = (node: JsonObject): boolean =>
  'address' in node || 'telephone' in node || 'openingHours' in node || 'openingHoursSpecification' in node || 'logo' in node

const dayName = (day: string): string => day.replace(/^https?:\/\/schema\.org\//i, '')

const hoursFromJsonLd = (nodes: JsonObject[]): string | undefined => {
  for (const node of nodes) {
    const plain = asStrings(node['openingHours'])
    if (plain.length) return plain.join('; ')
    const specs = asObjects(node['openingHoursSpecification']).flatMap((spec) => {
      const days = asStrings(spec['dayOfWeek']).map(dayName)
      const opens = typeof spec['opens'] === 'string' ? spec['opens'] : ''
      const closes = typeof spec['closes'] === 'string' ? spec['closes'] : ''
      return days.length && opens && closes ? [`${days.join(', ')} ${opens}-${closes}`] : []
    })
    if (specs.length) return specs.join('; ')
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Page parts
// ---------------------------------------------------------------------------

const TITLE_SEPARATOR = /\s+[|\-–—:·•]\s+/

const siteNameOf = ($: CheerioAPI, nodes: JsonObject[], homeUrl: string): string => {
  const ogSiteName = $('meta[property="og:site_name"]').attr('content')
  const business = nodes.find((node) => isBusinessNode(node) && typeof node['name'] === 'string')
  const businessName = typeof business?.['name'] === 'string' ? business['name'] : undefined
  const titleName = $('title').first().text().split(TITLE_SEPARATOR)[0]
  return clip(ogSiteName, TEXT_LIMITS.siteName) ?? clip(businessName, TEXT_LIMITS.siteName) ?? clip(titleName, TEXT_LIMITS.siteName) ?? hostOf(homeUrl)
}

const taglineOf = ($: CheerioAPI): string | undefined =>
  clip($('.site-description, [class*="tagline" i], [class*="slogan" i]').first().text(), TEXT_LIMITS.tagline)

const faviconOf = ($: CheerioAPI, pageUrl: string): string | undefined =>
  resolveUrl($('link[rel~="icon"], link[rel="apple-touch-icon"]').first().attr('href'), pageUrl) ?? undefined

/** Top-level links of the main navigation, in order. */
export const navItems = ({ url: pageUrl, rawHtml }: SitePage): NavItem[] => {
  const $ = cheerio.load(rawHtml)
  // The main menu is the nav with the most same-site links, not just the first one (top bars,
  // skip links and breadcrumbs often come first)
  const siteLinks = (nav: ReturnType<typeof $>): number =>
    nav.find('a[href]').filter((_, a) => {
      const url = resolveUrl($(a).attr('href'), pageUrl)
      return url !== null && sameSite(url, pageUrl)
    }).length
  const root = $(NAV_SCOPE)
    .toArray()
    .map((node) => $(node))
    .filter((nav) => nav.find('a[href]').length >= 2)
    .reduce<ReturnType<typeof $> | undefined>((best, nav) => (!best || siteLinks(nav) > siteLinks(best) ? nav : best), undefined)
  if (!root) return []
  const list = root
    .find('ul')
    .toArray()
    .map((ul) => $(ul))
    .reduce<ReturnType<typeof $> | undefined>((best, ul) => (!best || ul.children('li').length > best.children('li').length ? ul : best), undefined) ?? root.find('ul').first()
  const anchors = list.length
    ? list
        .children('li')
        .toArray()
        .map((li) => $(li).find('a[href]').first())
    : root.find('a[href]').toArray().map((a) => $(a))

  const seen = new Set<string>()
  const items: NavItem[] = []
  for (const anchor of anchors) {
    const label = clip(anchor.text(), TEXT_LIMITS.navLabel)
    const url = resolveUrl(anchor.attr('href'), pageUrl)
    if (!label || !url || seen.has(url)) continue
    seen.add(url)
    items.push({ label, url })
  }
  return items.slice(0, LEAD_SITE_CONTENT_LIMITS.nav)
}

/** The about and contact pages the homepage links to, by nav label or path. Nav links are tried first. */
export const findSubpageUrls = ({ url: homeUrl, rawHtml }: SitePage): { about?: string; contact?: string } => {
  const $ = cheerio.load(rawHtml)
  const links = [...$(NAV_SCOPE).find('a[href]').toArray(), ...$('a[href]').toArray()].flatMap((node) => {
    const url = resolveUrl($(node).attr('href'), homeUrl)
    if (!url || !sameSite(url, homeUrl) || samePage(url, homeUrl)) return []
    return [{ url: url.split('#')[0] ?? url, label: collapse($(node).text()), path: new URL(url).pathname }]
  })
  const match = (label: RegExp, path: RegExp): string | undefined =>
    (links.find((link) => label.test(link.label)) ?? links.find((link) => path.test(link.path)))?.url
  const about = match(ABOUT_LABEL, ABOUT_PATH)
  const contact = match(CONTACT_LABEL, CONTACT_PATH)
  return { ...(about && { about }), ...(contact && contact !== about && { contact }) }
}

/** Links to the business's profiles on known social networks, one per network. */
export const socialLinks = (pages: readonly SitePage[]): SocialLink[] => {
  const found = new Map<string, string>()
  for (const { url: pageUrl, rawHtml } of pages) {
    const $ = cheerio.load(rawHtml)
    for (const node of $('a[href]').toArray()) {
      const url = resolveUrl($(node).attr('href'), pageUrl)
      if (!url || SHARE_LINK.test(url)) continue
      const host = hostOf(url)
      const domain = Object.keys(SOCIAL_DOMAINS).find((d) => host === d || host.endsWith(`.${d}`))
      const platform = domain ? SOCIAL_DOMAINS[domain] : undefined
      // A bare network homepage isn't a profile
      if (!platform || found.has(platform) || new URL(url).pathname.replace(/\/+$/, '') === '') continue
      // youtu.be only ever links a single video
      if (host === 'youtu.be' || SINGLE_POST.test(new URL(url).pathname)) continue
      found.set(platform, url)
    }
  }
  return [...found].map(([platform, url]) => ({ platform, url }))
}

/** Phone, email and address from a chunk of HTML: links first, then text patterns. */
export const contactInfo = (html: string): SiteFooterInfo => {
  const $ = cheerio.load(html)
  const footer = $('footer, [role="contentinfo"], [id*="footer" i], [class*="footer" i]')
  // cheerio.load wraps a fragment in <body>
  const scope = footer.length ? footer : $('body')
  const text = collapse(scope.text())
  const telHref = scope.find('a[href^="tel:"]').first()
  // Click-to-call text is often "Call Now": use it only when it reads as a number
  const telText = clip(telHref.text(), 40)
  const phone = (telText && PHONE.test(telText) ? telText : undefined) ?? clip(telHref.attr('href')?.replace(/^tel:/, ''), 40) ?? PHONE.exec(text)?.[0]
  const mailto = scope.find('a[href^="mailto:"]').first().attr('href')?.replace(/^mailto:/, '').split('?')[0]
  const email = clip(mailto, 120) ?? EMAIL.exec(text)?.[0]
  const address = clip(scope.find('address, [itemprop="address"]').first().text(), 200) ?? US_ADDRESS.exec(text)?.[0]
  return { ...(phone && { phone }), ...(email && { email }), ...(address && { address }) }
}

/** The first substantial paragraphs of a page's content (chrome already removed), up to the about cap. */
const aboutText = (contentHtml: string): string | undefined => {
  const $ = cheerio.load(contentHtml)
  const paragraphs = $('p')
    .toArray()
    .map((p) => collapse($(p).text()))
    .filter((text) => text.length >= MIN_PARAGRAPH_CHARS && !/cookie/i.test(text))
  const max = LEAD_SITE_CONTENT_LIMITS.aboutChars
  let about = ''
  for (const paragraph of paragraphs) {
    const next = about ? `${about}\n\n${paragraph}` : paragraph
    if (next.length > max) {
      if (!about) about = `${paragraph.slice(0, max).replace(/\s+\S*$/, '')}`
      break
    }
    about = next
  }
  return about || undefined
}

const hoursBlock = ($: CheerioAPI): string | undefined => {
  const text = collapse($('[class*="hours" i], [id*="hours" i]').first().text())
  return /\d/.test(text) && text.length >= 8 ? clip(text, TEXT_LIMITS.hours) : undefined
}

const firstFamily = (declaration: string): string | undefined => {
  const family = declaration.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '').trim()
  if (!family || family.startsWith('var(') || GENERIC_FONTS.has(family.toLowerCase()) || ICON_FONT.test(family)) return undefined
  return family
}

/** Font families the site loads from Google Fonts or names first in its CSS. */
export const siteFonts = (pages: readonly SitePage[]): string[] => {
  const google: string[] = []
  const declared = new Map<string, number>()
  for (const { rawHtml } of pages) {
    const $ = cheerio.load(rawHtml)
    const css = [...$('style').toArray().map((node) => $(node).text()), ...$('[style]').toArray().map((node) => $(node).attr('style') ?? '')].join('\n')
    const fontUrls = [
      ...$('link[href*="fonts.googleapis.com"]').toArray().map((node) => $(node).attr('href') ?? ''),
      ...[...css.matchAll(/fonts\.googleapis\.com\/css2?\?[^'")\s]+/g)].map((m) => `https://${m[0]}`),
    ]
    for (const href of fontUrls) {
      const params = new URL(href, 'https://fonts.googleapis.com').searchParams.getAll('family')
      for (const param of params.flatMap((p) => p.split('|'))) {
        const family = param.split(':')[0]?.replace(/\+/g, ' ').trim()
        if (family) google.push(family)
      }
    }
    for (const match of css.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
      const family = match[1] ? firstFamily(match[1]) : undefined
      if (family) declared.set(family, (declared.get(family) ?? 0) + 1)
    }
  }
  const byUse = [...declared].sort((a, b) => b[1] - a[1]).map(([family]) => family)
  const seen = new Set<string>()
  return [...google, ...byUse]
    .filter((family) => {
      const key = family.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, MAX_FONTS)
}

/** Primary and secondary from the color extractor's high and medium confidence candidates. */
const brandColorsOf = (pages: readonly SitePage[]): BrandColors | undefined => {
  const inlineCss = pages.flatMap(({ rawHtml }) => {
    const $ = cheerio.load(rawHtml)
    return $('style').toArray().map((node) => $(node).text())
  })
  // Gutenberg's default palette is on every WordPress site, so it says nothing about the brand
  const [primary, secondary] = extractCandidateColors([...pages], inlineCss).filter(
    ({ confidence, hex }) => confidence !== 'low' && !WP_DEFAULT_PALETTE.has(hex.toLowerCase())
  )
  if (!primary) return undefined
  return { primary: primary.hex, ...(secondary && { secondary: secondary.hex }) }
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

/** Builds a lead's site content from pages already loaded. Fitted to the 32KB cap and validated. */
export const buildSiteContent = ({ home, about, contact }: SiteContentPages, capturedAt: Date = new Date()): LeadSiteContent => {
  const pages = [home, ...(about ? [about] : []), ...(contact ? [contact] : [])]
  const $ = cheerio.load(home.rawHtml)
  const nodes = pages.flatMap((page) => jsonLdNodes(cheerio.load(page.rawHtml)))
  const metadata = extractMetadata(home.rawHtml, home.url)

  const { images, logoUrl } = imageInventory(pages)
  const heroes = heroCandidates(images, home.url).map(({ url }) => url)
  const ogImage = resolveUrl(metadata.ogImage, home.url)
  const hero = heroes.length ? heroes : ogImage ? [originalImageUrl(ogImage)] : []

  const { contentHtml, chromeHtml } = stripChrome(pages)
  const aboutSource = about ? aboutText(contentHtml[about.url] ?? '') : undefined
  const chromeContact = contactInfo(chromeHtml)
  const contactPage = contact ? contactInfo(contentHtml[contact.url] ?? '') : {}
  const footer = { ...contactPage, ...chromeContact }

  const tagline = taglineOf($)
  const description = clip(metadata.metaDescription, TEXT_LIMITS.description)
  const headline = clip($('h1').first().text(), TEXT_LIMITS.headline)
  const aboutCopy = aboutSource ?? aboutText(contentHtml[home.url] ?? '')
  const faviconUrl = faviconOf($, home.url)
  const brandColors = brandColorsOf(pages)
  const hours = clip(hoursFromJsonLd(nodes), TEXT_LIMITS.hours) ?? pages.map((page) => hoursBlock(cheerio.load(page.rawHtml))).find(Boolean)

  const content: LeadSiteContent = {
    capturedAt: capturedAt.toISOString(),
    siteName: siteNameOf($, nodes, home.url),
    ...(tagline && { tagline }),
    ...(description && { description }),
    ...(headline && { headline }),
    ...(aboutCopy && { about: aboutCopy }),
    ...(logoUrl && { logoUrl }),
    ...(faviconUrl && { faviconUrl }),
    heroCandidates: hero.slice(0, LEAD_SITE_CONTENT_LIMITS.heroCandidates),
    images: images.slice(0, LEAD_SITE_CONTENT_LIMITS.images),
    ...(brandColors && { brandColors }),
    fonts: siteFonts(pages),
    nav: navItems(home),
    ...(Object.keys(footer).length > 0 ? { footer } : {}),
    socials: socialLinks(pages),
    ...(hours && { hours }),
  }
  return leadSiteContentSchema.parse(fitSiteContent(content))
}

/**
 * Captures a lead's site content: finds the about and contact pages from the homepage, loads them
 * with `fetchPage` (a page that fails is skipped), and builds the content.
 */
export const captureSiteContent = async (home: SitePage, fetchPage: SitePageFetcher, capturedAt: Date = new Date()): Promise<LeadSiteContent> => {
  const urls = findSubpageUrls(home)
  const load = async (url: string | undefined): Promise<SitePage | undefined> => (url ? ((await fetchPage(url).catch(() => null)) ?? undefined) : undefined)
  const [about, contact] = await Promise.all([load(urls.about), load(urls.contact)])
  return buildSiteContent({ home, ...(about && { about }), ...(contact && { contact }) }, capturedAt)
}
