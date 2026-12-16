import { PLATFORM_CHROME_SELECTOR } from '@modernizer/schema'
import { chromium } from 'playwright'
import type { BrowserContext, Page } from 'playwright'

// Where a color was seen: a button, call to action or header fill; the logo; or link text
export type ColorSource = 'fill' | 'logo' | 'link'

export interface ColorSample {
  hex: string
  source: ColorSource
  // Relative weight among samples of the same source
  weight: number
}

export interface RenderedBrandOptions {
  headless?: boolean
  // The logo found in the HTML; the rendered header's is used instead when this isn't named like one
  logoUrl?: string
}

export interface RenderedBrand {
  colors: ColorSample[]
  // The logo image in the rendered header; script-built sites don't have it in their HTML
  headerLogoUrl?: string
}

// esbuild (tsx) wraps functions in __name(...) calls that page.evaluate carries into the page
const NAME_SHIM = 'globalThis.__name = globalThis.__name || ((f) => f)'

// A social icon carries the network's color, not the business's
const SOCIAL_LINK = 'facebook.com|fb.com|instagram.com|twitter.com|//x.com|linkedin.com|youtube.com|youtu.be|tiktok.com|yelp.com|pinterest.com|nextdoor.com|google.com'
const SOCIAL_CLASS = '[class*=social i]'
const NETWORK_NAME = 'facebook|instagram|twitter|linkedin|youtube|tiktok|yelp|pinterest|nextdoor'
// A social wrapper is a small row of icons; page-sized wrappers (body.has-social-icons) would exclude everything
const SOCIAL_WRAPPER_MAX_AREA = 60_000
const PAGE_LEVEL = 'html, body, header, nav, main, [role=banner]'

// A button's worth of area: less fill than this is an icon or a badge, not the brand's main color
const MIN_FILL_WEIGHT = 1500
const MAX_SAMPLES = 6

/** #rrggbb with each channel rounded to a multiple of 8, so near-identical shades count together. */
export const roundedHex = (r: number, g: number, b: number): string =>
  // 252-255 round up to 256, which is not a byte ("100"): cap it
  `#${[r, g, b].map((c) => Math.min(255, Math.round(c / 8) * 8).toString(16).padStart(2, '0')).join('')}`

interface Rgb {
  r: number
  g: number
  b: number
}

const saturationAndLightness = ({ r, g, b }: Rgb): { sat: number; light: number } => {
  const max = Math.max(r, g, b) / 255
  const min = Math.min(r, g, b) / 255
  const light = (max + min) / 2
  return { light, sat: max === min ? 0 : (max - min) / (1 - Math.abs(2 * light - 1)) }
}

/** A color, as opposed to a grey, near-white or near-black. */
const isSaturated = (color: Rgb): boolean => {
  const { sat, light } = saturationAndLightness(color)
  return sat >= 0.25 && light >= 0.15 && light <= 0.85
}

const hueOf = ({ r, g, b }: Rgb): number => {
  const max = Math.max(r, g, b)
  const span = max - Math.min(r, g, b)
  if (span === 0) return 0
  const sector = max === r ? ((g - b) / span + 6) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4
  return sector * 60
}

interface RawSample extends Rgb {
  source: 'fill' | 'link'
  weight: number
}

/**
 * Runs in the page: every color on buttons, calls to action, the header and links, weighed by area.
 * Self-contained for page.evaluate.
 */
const measureColors = ({ ignored, socialLink, socialClass, pageLevel, socialMaxArea }: { ignored: string; socialLink: string; socialClass: string; pageLevel: string; socialMaxArea: number }): RawSample[] => {
  const samples: RawSample[] = []
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  // Painted rather than parsed: computed styles keep oklch(), lab() and color() as written
  const add = (value: string, source: 'fill' | 'link', weight: number): void => {
    if (!ctx) return
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = 'transparent'
    ctx.fillStyle = value
    ctx.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0, alpha = 0] = ctx.getImageData(0, 0, 1, 1).data
    if (alpha >= 128) samples.push({ r, g, b, source, weight })
  }
  const social = new RegExp(socialLink.replace(/\./g, '\\.'), 'i')
  const visible = (el: Element): DOMRect | null => {
    const wrapper = el.closest(socialClass)
    const inSocialRow = (): boolean => {
      if (!wrapper || wrapper.matches(pageLevel)) return false
      const box = wrapper.getBoundingClientRect()
      return box.width * box.height <= socialMaxArea
    }
    if (el.closest(ignored) || inSocialRow() || social.test(el.closest('a')?.href ?? '')) return null
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && r.top < window.innerHeight * 3 ? r : null
  }

  for (const el of document.querySelectorAll('button, a, [role=button], input[type=submit], [class*=btn i], [class*=button i]')) {
    const r = visible(el)
    if (!r) continue
    const style = getComputedStyle(el)
    add(style.backgroundColor, 'fill', Math.min(r.width * r.height, 40_000))
    if (el.tagName === 'A') add(style.color, 'link', 400)
  }
  for (const el of document.querySelectorAll('header, nav, [role=banner]')) {
    const r = visible(el)
    if (r) add(getComputedStyle(el).backgroundColor, 'fill', Math.min(r.width * r.height, 200_000) * 0.5)
  }
  return samples
}

/** Adds up the samples per rounded color, one source at a time, heaviest first. */
export const rankSamples = (samples: readonly RawSample[], source: 'fill' | 'link'): ColorSample[] => {
  const weights = new Map<string, number>()
  for (const sample of samples) {
    if (sample.source !== source || !isSaturated(sample)) continue
    const hex = roundedHex(sample.r, sample.g, sample.b)
    weights.set(hex, (weights.get(hex) ?? 0) + sample.weight)
  }
  return [...weights].map(([hex, weight]) => ({ hex, source, weight })).sort((a, b) => b.weight - a.weight)
}

const NAMED_LOGO = /logo|brand-?mark/i
const HUE_STEP = 30

// Share of pixels in the four most common colors. Measured on real sites: logos 0.65 and up, photos 0.53 and down
const MIN_LOGO_FLATNESS = 0.58

/** Whether the image is drawn in a few flat colors. Some sites declare a building photo as their logo, and its sky is no brand color. */
const isFlatArt = (pixels: readonly number[]): boolean => {
  const counts = new Map<number, number>()
  let opaque = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [r = 0, g = 0, b = 0, alpha = 0] = pixels.slice(i, i + 4)
    if (alpha < 128) continue
    opaque += 1
    const color = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5)
    counts.set(color, (counts.get(color) ?? 0) + 1)
  }
  const top = [...counts.values()].sort((a, b) => b - a).slice(0, 4)
  return opaque > 0 && top.reduce((sum, n) => sum + n, 0) / opaque >= MIN_LOGO_FLATNESS
}

/**
 * The logo's main colors, from its RGBA pixels: grouped by hue and lightness, each group averaged.
 * Strong mid-tones come first, since they work as a button color; pale or very dark ones follow.
 * Returns [] for a photo.
 */
export const logoColors = (pixels: readonly number[]): ColorSample[] => {
  if (!isFlatArt(pixels)) return []
  const groups = new Map<string, Rgb & { count: number }>()
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [r = 0, g = 0, b = 0, alpha = 0] = pixels.slice(i, i + 4)
    if (alpha < 128 || !isSaturated({ r, g, b })) continue
    const { light } = saturationAndLightness({ r, g, b })
    const key = `${Math.round(hueOf({ r, g, b }) / HUE_STEP) % (360 / HUE_STEP)}-${light < 0.3 ? 'dark' : light < 0.6 ? 'mid' : 'light'}`
    const group = groups.get(key) ?? { r: 0, g: 0, b: 0, count: 0 }
    groups.set(key, { r: group.r + r, g: group.g + g, b: group.b + b, count: group.count + 1 })
  }
  const total = [...groups.values()].reduce((sum, { count }) => sum + count, 0)
  return [...groups.entries()]
    // Specks are compression noise or edge blending
    .filter(([, { count }]) => count / total >= 0.05)
    .map(([key, { r, g, b, count }]): ColorSample => {
      const color = { r: r / count, g: g / count, b: b / count }
      return { hex: roundedHex(color.r, color.g, color.b), source: 'logo', weight: count * saturationAndLightness(color).sat * (key.endsWith('mid') ? 2 : 1) }
    })
    .sort((a, b) => b.weight - a.weight)
}

interface HeaderLogo {
  src: string
  srcset: string
}

/** The file the browser loaded, or the largest one its srcset offers: currentSrc is often a thumbnail of the same logo. */
export const largestLogoFile = ({ src, srcset }: HeaderLogo): string => {
  const largest = srcset
    .split(/,\s+(?=\S)/)
    .map((part) => {
      const [url = '', descriptor = '1x'] = part.trim().split(/\s+/)
      return { url, size: Number.parseFloat(descriptor) || 1 }
    })
    .filter(({ url }) => url)
    .sort((a, b) => b.size - a.size)[0]
  if (!largest) return src
  try {
    return new URL(largest.url, src).toString()
  } catch {
    return src
  }
}

/** Runs in the page: the header image named like a logo, else the one linking home. */
const findHeaderLogo = ({ socialLink, networkName }: { socialLink: string; networkName: string }): HeaderLogo | null => {
  const social = new RegExp(socialLink.replace(/\./g, '\\.'), 'i')
  const network = new RegExp(networkName, 'i')
  const images = [...document.querySelectorAll<HTMLImageElement>('header img, nav img, [role=banner] img')].filter((img) => {
    const r = img.getBoundingClientRect()
    if (social.test(img.closest('a')?.href ?? '') || network.test(`${img.src} ${img.alt} ${img.className}`)) return false
    return r.width > 0 && r.height > 0 && /^https?:/.test(img.currentSrc || img.src)
  })
  const named = images.find((img) => /logo|brand-?mark/i.test(`${img.src} ${img.alt} ${img.className}`))
  const linksHome = images.find((img) => {
    const anchor = img.closest('a')
    return anchor !== null && anchor.origin === location.origin && anchor.pathname === '/'
  })
  const logo = named ?? linksHome
  return logo ? { src: logo.currentSrc || logo.src, srcset: logo.getAttribute('srcset') ?? '' } : null
}

/** The logo's pixels at a small size. Passed in as a data URL, since a cross-origin image taints the canvas. */
const readLogoPixels = async (context: BrowserContext, page: Page, logoUrl: string): Promise<number[]> => {
  const response = await context.request.get(logoUrl, { timeout: 15_000 })
  if (!response.ok()) return []
  const type = response.headers()['content-type']?.split(';')[0] ?? 'image/png'
  const dataUrl = `data:${type};base64,${(await response.body()).toString('base64')}`
  // A blank page: the site's own content security policy can refuse data: images
  await page.goto('about:blank')
  return page.evaluate(async (src) => {
    const image = new Image()
    image.src = src
    await image.decode()
    const scale = Math.min(1, 96 / Math.max(image.naturalWidth || 96, image.naturalHeight || 96))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round((image.naturalWidth || 96) * scale))
    canvas.height = Math.max(1, Math.round((image.naturalHeight || 96) * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return []
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return [...ctx.getImageData(0, 0, canvas.width, canvas.height).data]
  }, dataUrl)
}

/**
 * Button and header fills first, then the logo, then link text, which is often a theme default.
 * Colors are deduped and capped within each source, not across them: the logo keeps its main color
 * when buttons use the same one, since the logo's pair is read from its own samples.
 */
export const orderSamples = (raw: readonly RawSample[], logo: readonly ColorSample[]): ColorSample[] => {
  const firstOfEach = (samples: readonly ColorSample[]): ColorSample[] => {
    const seen = new Set<string>()
    return samples.filter(({ hex }) => !seen.has(hex) && Boolean(seen.add(hex))).slice(0, MAX_SAMPLES)
  }
  const fills = rankSamples(raw, 'fill').filter(({ weight }) => weight >= MIN_FILL_WEIGHT)
  return [...firstOfEach(fills), ...firstOfEach(logo), ...firstOfEach(rankSamples(raw, 'link'))]
}

/**
 * The brand colors a home page shows, most trusted first, and the logo in its header. Reads computed styles in a real browser,
 * which works for site builders (Wix, Webflow, Squarespace) where the CSS text is mostly the builder's
 * own palette. Returns no colors when the page cannot be loaded.
 */
export const sampleRenderedBrand = async (url: string, { headless = true, logoUrl }: RenderedBrandOptions = {}): Promise<RenderedBrand> => {
  const browser = await chromium.launch({ headless, executablePath: process.env.MODERNIZER_CHROMIUM_PATH })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addInitScript({ content: NAME_SHIM })
    const page = await context.newPage()
    await page.goto(url, { waitUntil: 'load', timeout: 30_000 })
    await page.waitForTimeout(1500)
    const raw = await page.evaluate(measureColors, { ignored: PLATFORM_CHROME_SELECTOR, socialLink: SOCIAL_LINK, socialClass: SOCIAL_CLASS, pageLevel: PAGE_LEVEL, socialMaxArea: SOCIAL_WRAPPER_MAX_AREA })
    const headerLogo = await page.evaluate(findHeaderLogo, { socialLink: SOCIAL_LINK, networkName: NETWORK_NAME })
    const headerLogoUrl = headerLogo ? largestLogoFile(headerLogo) : null
    // The HTML's logo is the largest file it offers; the header may show a thumbnail with blended edges
    const source = logoUrl && NAMED_LOGO.test(logoUrl) ? logoUrl : (headerLogoUrl ?? logoUrl)
    const pixels = source ? await readLogoPixels(context, page, source).catch((): number[] => []) : []
    return { colors: orderSamples(raw, logoColors(pixels)), ...(headerLogoUrl && { headerLogoUrl }) }
  } catch {
    return { colors: [] }
  } finally {
    await browser.close()
  }
}
