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

export interface RenderedColorOptions {
  headless?: boolean
  // The site's logo; its colors stand in when no button or header fill shows a brand color
  logoUrl?: string
}

// esbuild (tsx) wraps functions in __name(...) calls that page.evaluate carries into the page
const NAME_SHIM = 'globalThis.__name = globalThis.__name || ((f) => f)'

// A social icon carries the network's color, not the business's
const SOCIAL_LINK = 'facebook.com|fb.com|instagram.com|twitter.com|//x.com|linkedin.com|youtube.com|youtu.be|tiktok.com|yelp.com|pinterest.com|nextdoor.com|google.com'
const SOCIAL_CLASS = '[class*=social i]'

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
const measureColors = ({ ignored, socialLink, socialClass }: { ignored: string; socialLink: string; socialClass: string }): RawSample[] => {
  const samples: RawSample[] = []
  const add = (value: string, source: 'fill' | 'link', weight: number): void => {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(value)
    if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) return
    samples.push({ r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), source, weight })
  }
  const social = new RegExp(socialLink.replace(/\./g, '\\.'), 'i')
  const visible = (el: Element): DOMRect | null => {
    if (el.closest(ignored) || el.closest(socialClass) || social.test(el.closest('a')?.href ?? '')) return null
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

const HUE_STEP = 30

/**
 * The logo's main colors, from its RGBA pixels: grouped by hue and lightness, each group averaged.
 * Strong mid-tones come first, since they work as a button color; pale or very dark ones follow.
 */
export const logoColors = (pixels: readonly number[]): ColorSample[] => {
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

/** Button and header fills first, then the logo, then link text, which is often a theme default. */
export const orderSamples = (raw: readonly RawSample[], logo: readonly ColorSample[]): ColorSample[] => {
  const fills = rankSamples(raw, 'fill').filter(({ weight }) => weight >= MIN_FILL_WEIGHT)
  const seen = new Set<string>()
  return [...fills, ...logo, ...rankSamples(raw, 'link')]
    .filter(({ hex }) => !seen.has(hex) && Boolean(seen.add(hex)))
    .slice(0, MAX_SAMPLES)
}

/**
 * The brand colors a home page shows, most trusted first. Reads computed styles in a real browser,
 * which works for site builders (Wix, Webflow, Squarespace) where the CSS text is mostly the builder's
 * own palette. Returns [] when the page cannot be loaded.
 */
export const sampleRenderedColors = async (url: string, { headless = true, logoUrl }: RenderedColorOptions = {}): Promise<ColorSample[]> => {
  const browser = await chromium.launch({ headless, executablePath: process.env.MODERNIZER_CHROMIUM_PATH })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addInitScript({ content: NAME_SHIM })
    const page = await context.newPage()
    await page.goto(url, { waitUntil: 'load', timeout: 30_000 })
    await page.waitForTimeout(1500)
    const raw = await page.evaluate(measureColors, { ignored: PLATFORM_CHROME_SELECTOR, socialLink: SOCIAL_LINK, socialClass: SOCIAL_CLASS })
    const pixels = logoUrl ? await readLogoPixels(context, page, logoUrl).catch((): number[] => []) : []
    return orderSamples(raw, logoColors(pixels))
  } catch {
    return []
  } finally {
    await browser.close()
  }
}
