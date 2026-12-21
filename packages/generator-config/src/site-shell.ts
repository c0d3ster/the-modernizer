import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { VerticalProfile } from '@modernizer/design-guide'
import type { SiteSchema } from '@modernizer/schema'
import type { Palette } from './config-generator.js'

export interface FontSetup {
  imports: string
  declarations: string
  // Expression for <html className={...}>
  className: string
}

/** next/font setup for the profile's heading and body fonts (one import when they match). */
export const fontSetup = ({ theme }: VerticalProfile): FontSetup => {
  const { headingFont, bodyFont } = theme
  const same = headingFont.importName === bodyFont.importName
  const names = same ? [headingFont.importName] : [headingFont.importName, bodyFont.importName]
  const declarations = same
    ? `const bodyFont = ${bodyFont.importName}({ subsets: ['latin'], display: 'swap', variable: '--font-body' })\nconst displayFont = ${headingFont.importName}({ subsets: ['latin'], display: 'swap', variable: '--font-display' })`
    : `const displayFont = ${headingFont.importName}({ subsets: ['latin'], display: 'swap', variable: '--font-display' })\nconst bodyFont = ${bodyFont.importName}({ subsets: ['latin'], display: 'swap', variable: '--font-body' })`
  return {
    imports: `import { ${names.join(', ')} } from 'next/font/google'`,
    declarations,
    className: '`${displayFont.variable} ${bodyFont.variable}`',
  }
}

const unwrapWayback = (url: string): string => url.match(/^https?:\/\/web\.archive\.org\/web\/[^/]+\/(.+)$/)?.[1] ?? url

// Share previews don't draw SVG images
const isSvg = (url: string): boolean => /\.svg(?:[?#]|$)/i.test(url)

/** A web address, or a path on the site itself, which metadataBase turns into one. */
const absoluteUrl = (url: string | undefined): string | undefined => {
  if (!url) return undefined
  if (url.startsWith('/') && !url.startsWith('//')) return url
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined
  } catch {
    return undefined
  }
}

/** The business's own origin. The rebuild replaces the site at the same domain, so share links resolve there. */
export const siteOrigin = (rootUrl: string): string => {
  try {
    return new URL(unwrapWayback(rootUrl)).origin
  } catch {
    return 'https://example.com'
  }
}

// About what a search result shows before cutting off
const MAX_DESCRIPTION = 160

const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim()

const TIME = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)/gi
const DAY = '(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\\.?'
const HOURS_LIKE = new RegExp(`^(?:our |business |opening |office |store )?hours\\b|\\b${DAY}\\s*(?:-|–|—|to|through|&|and|,)\\s*${DAY}.{0,25}\\d|\\b${DAY}:?\\s+\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)`, 'i')
// What a blog platform prints in place of a post's text, and buttons written as sentences
const FILLER = /\bvisit the post\b|\b(?:read|learn|view|see) more\b|\bcontinue reading\b/i
const CALL_TO_ACTION = /^(?:call|contact|book|click|schedule|request|email|text|order|sign up|subscribe|get (?:a|your|started|in touch)|reach out|stop by)\b/i
const MIN_WORDS = 5

/** Text fit to describe the business: not opening hours, platform filler, a call to action or a few stray words. */
const usable = (text: string | undefined): text is string => {
  if (!text) return false
  if (text.split(' ').length < MIN_WORDS) return false
  if (FILLER.test(text) || CALL_TO_ACTION.test(text)) return false
  return !HOURS_LIKE.test(text) && (text.match(TIME)?.length ?? 0) < 2
}

/** Cut at a sentence, or failing that a word, within what a search result shows. */
const clip = (body: string): string => {
  if (body.length <= MAX_DESCRIPTION) return body
  const clipped = body.slice(0, MAX_DESCRIPTION + 1)
  const sentence = /^.{40,}[.!?](?=\s)/.exec(clipped)?.[0]
  return sentence ?? `${clipped.slice(0, clipped.lastIndexOf(' ', MAX_DESCRIPTION - 1)).replace(/[\s,;:-]+$/, '')}…`
}

/** The home page's own words about itself: its meta description, else the hero's subheading, else the first prose section. */
const openingText = (pages: SiteSchema['pages'] = []): string | undefined => {
  const home = pages[0]
  if (!home) return undefined
  const meta = tidy(home.metaDescription ?? '')
  if (usable(meta)) return clip(meta)
  const subheading = home.blocks.flatMap((b) => (b.type === 'hero' ? [tidy(b.subheading ?? '')] : [])).find(usable)
  if (subheading) return clip(subheading)
  const prose = home.blocks.flatMap((b) => (b.type === 'text_section' ? [tidy(b.body)] : [])).find(usable)
  return prose ? clip(prose) : undefined
}

/**
 * The root layout's `metadata` export: title, description and the Open Graph / Twitter tags that
 * make shared links show a title, summary and photo instead of a bare URL.
 */
export const generateMetadataExport = (schema: Pick<SiteSchema, 'siteName' | 'tagline' | 'rootUrl' | 'heroImageUrl' | 'logoUrl'> & Partial<Pick<SiteSchema, 'pages'>>): string => {
  const { siteName, tagline, rootUrl } = schema
  const description = tagline?.trim() || openingText(schema.pages) || siteName
  const image = absoluteUrl(schema.heroImageUrl) ?? absoluteUrl(schema.logoUrl && !isSvg(schema.logoUrl) ? schema.logoUrl : undefined)
  const images = image ? `\n    images: [{ url: ${JSON.stringify(image)}, alt: ${JSON.stringify(siteName)} }],` : ''
  return `export const metadata: Metadata = {
  metadataBase: new URL(${JSON.stringify(siteOrigin(rootUrl))}),
  title: ${JSON.stringify(siteName)},
  description: ${JSON.stringify(description)},
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: '/',
    siteName: ${JSON.stringify(siteName)},
    title: ${JSON.stringify(siteName)},
    description: ${JSON.stringify(description)},${images}
  },
  twitter: {
    card: ${image ? "'summary_large_image'" : "'summary'"},
    title: ${JSON.stringify(siteName)},
    description: ${JSON.stringify(description)},
  },
}`
}

const escapeXml = (s: string): string => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c] ?? c)

/** First letter of the business name, skipping a leading "The". */
export const monogram = (siteName: string): string => {
  const words = siteName.trim().split(/\s+/).filter(Boolean)
  const word = words.length > 1 && /^the$/i.test(words[0] ?? '') ? words[1] : words[0]
  return (word?.match(/[a-z0-9]/i)?.[0] ?? 'S').toUpperCase()
}

const LOGO_TIMEOUT_MS = 15_000
// The icon loads on every page, so a huge original is not worth carrying
const MAX_ICON_LOGO_BYTES = 1_000_000

/** The image, whole and centered, on a square transparent canvas. */
const wrapAsIcon = (dataUrl: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <image width="64" height="64" preserveAspectRatio="xMidYMid meet" href="${dataUrl}"/>
</svg>
`

const fetchLogoDataUrl = async (logoUrl: string): Promise<string> => {
  const response = await fetch(logoUrl, { signal: AbortSignal.timeout(LOGO_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const type = response.headers.get('content-type')?.split(';')[0]?.trim() ?? ''
  if (!/^image\/[\w.+-]+$/.test(type)) throw new Error(`not an image (${type || 'no content type'})`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > MAX_ICON_LOGO_BYTES) throw new Error(`${Math.round(bytes.length / 1000)} KB is too large`)
  return `data:${type};base64,${bytes.toString('base64')}`
}

const LOGO_TYPES: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** Where a replacement logo file is served from on the new site. Throws for a file that isn't a web image. */
export const localLogoUrl = (logoFile: string): string => {
  const extension = extname(logoFile).toLowerCase()
  if (!LOGO_TYPES[extension]) throw new Error(`${logoFile} is not a logo image (use ${Object.keys(LOGO_TYPES).join(', ')})`)
  return `/logo${extension}`
}

const VIEW_BOX = /viewBox\s*=\s*["']\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i
const FIRST_SHAPE = /<(circle|ellipse|rect|path|polygon|polyline|line|image|text|use)\b([^>]*)>/i
const numberAttribute = (attributes: string, name: string): number => Number(new RegExp(`(?<![\\w-])${name}\\s*=\\s*["']\\s*(-?[\\d.]+)`, 'i').exec(attributes)?.[1] ?? NaN)

const attributeValue = (attributes: string, name: string): string | undefined => new RegExp(`(?<![\\w-])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attributes)?.slice(1).find((value) => value !== undefined)

/**
 * The fill a shape ends up with: an inline style first, then a class's rule from a <style> block, then the
 * fill attribute (Illustrator and Inkscape write all three). Undefined when it can't be told, such as a class
 * with no rule in the file.
 */
const fillOf = (attributes: string, svg: string): string | undefined => {
  const inline = /(?<![\w-])fill\s*:\s*([^;"']+)/i.exec(attributeValue(attributes, 'style') ?? '')?.[1]
  if (inline) return inline.trim().toLowerCase()
  const classes = (attributeValue(attributes, 'class') ?? '').split(/\s+/).filter(Boolean)
  const styles = [...svg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(([, css]) => css ?? '').join('\n')
  for (const name of classes) {
    const rule = new RegExp(`\\.${name.replace(/[^\w-]/g, '')}\\b[^{}]*\\{[^}]*?(?<![\\w-])fill\\s*:\\s*([^;}]+)`, 'i').exec(styles)?.[1]
    if (rule) return rule.trim().toLowerCase()
  }
  const attribute = attributeValue(attributes, 'fill')
  if (attribute) return attribute.trim().toLowerCase()
  return classes.length ? undefined : 'black'
}

/**
 * An SVG logo drawn on its own disc: square, with a circle under everything that fills the canvas.
 * Such a logo is its own badge, so a light circle around it would only add a ring.
 */
export const isRoundBadge = (svg: string): boolean => {
  const box = VIEW_BOX.exec(svg)?.slice(1).map(Number)
  const shape = FIRST_SHAPE.exec(svg)
  if (!box || !shape || !['circle', 'ellipse'].includes(shape[1]?.toLowerCase() ?? '')) return false
  const [x = 0, y = 0, width = 0, height = 0] = box
  if (!width || Math.abs(width - height) > width * 0.05) return false
  const attributes = shape[2] ?? ''
  // No fill at all means black; one that can't be told (a class with no rule here) is not assumed to be a disc
  const fill = fillOf(attributes, svg)
  if (!fill || fill === 'none' || fill === 'transparent') return false
  const rx = numberAttribute(attributes, shape[1]?.toLowerCase() === 'circle' ? 'r' : 'rx')
  const ry = shape[1]?.toLowerCase() === 'circle' ? rx : numberAttribute(attributes, 'ry')
  const offCenter = Math.hypot(numberAttribute(attributes, 'cx') - (x + width / 2), numberAttribute(attributes, 'cy') - (y + height / 2))
  return Math.min(rx, ry) >= width * 0.45 && offCenter <= width * 0.05
}

/** Puts a replacement logo file in the new site's public folder. */
export const installLogo = async (outDir: string, logoFile: string): Promise<void> => {
  const publicDir = join(outDir, 'public')
  await mkdir(publicDir, { recursive: true })
  await copyFile(logoFile, join(publicDir, localLogoUrl(logoFile)))
}

const readLogoDataUrl = async (logoFile: string): Promise<string> => {
  const bytes = await readFile(logoFile)
  if (bytes.length > MAX_ICON_LOGO_BYTES) throw new Error(`${Math.round(bytes.length / 1000)} KB is too large`)
  return `data:${LOGO_TYPES[extname(logoFile).toLowerCase()] ?? 'image/png'};base64,${bytes.toString('base64')}`
}

/**
 * The favicon for src/app/icon.svg: always the logo the header shows, from `logoFile` when the site
 * was given a replacement. Only a site with no logo, or one whose file can't be used, gets the monogram.
 */
export const generateFavicon = async (
  { siteName, logoUrl }: Pick<SiteSchema, 'siteName' | 'logoUrl'>,
  palette: Pick<Palette, 'primary' | 'primaryForeground'>,
  logoFile?: string
): Promise<string> => {
  if (!logoUrl) return generateIconSvg(siteName, palette)
  try {
    return wrapAsIcon(await (logoFile ? readLogoDataUrl(logoFile) : fetchLogoDataUrl(logoUrl)))
  } catch (err) {
    process.stderr.write(`  Couldn't use the logo as the favicon (${err instanceof Error ? err.message : String(err)}); using the business initial\n`)
    return generateIconSvg(siteName, palette)
  }
}

/**
 * The stand-in favicon when there is no logo (Next.js links it automatically): the business initial
 * on its brand color. Without one, browsers request /favicon.ico, get a 404 and log a console error.
 */
export const generateIconSvg = (siteName: string, { primary, primaryForeground }: Pick<Palette, 'primary' | 'primaryForeground'>): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="${escapeXml(primary)}"/>
  <text x="32" y="44" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, Arial, sans-serif" font-size="36" font-weight="700" fill="${escapeXml(primaryForeground)}">${escapeXml(monogram(siteName))}</text>
</svg>
`
