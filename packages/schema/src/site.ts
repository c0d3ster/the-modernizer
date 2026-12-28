import type { PageSchema } from './page.js'
import type { VerticalId } from './vertical.js'

export interface NavItem {
  label: string
  url: string
  children?: NavItem[]
}

export interface BrandColors {
  primary: string
  secondary?: string
  accent?: string
  background?: string
  text?: string
}

export type BrandPair = Pick<BrandColors, 'primary' | 'secondary'>

/** Where the brand colors could come from; `brandColors` holds the pick. */
export interface BrandOptions {
  /** Colors the old site uses on its buttons and header */
  site?: BrandPair
  /** Main colors of the logo */
  logo?: BrandPair
}

/** Contact / location shown in the global footer (from site chrome extraction). */
export interface SiteFooterInfo {
  phone?: string
  email?: string
  address?: string
}

/** Everything the site's chrome says about reaching the business. */
export interface SiteContact extends SiteFooterInfo {
  /** Further numbers with the site's own label ("Sales"); `phone` is the main one */
  otherPhones?: { label?: string; number: string }[]
  /** Opening hours as the site lists them */
  hours?: string
  /** License and insurance line, as written ("License# 123", "Licensed & insured Class A contractor") */
  license?: string
  socialLinks?: { platform: string; url: string }[]
}

/**
 * Optional knobs for `generateSite` output. Omitted keys use built-in defaults.
 * Add fields here as new layout or copy rules are generalized.
 */
export interface SiteGeneratorPreferences {
  /** Cap nav items in Navbar + Footer (default 7). */
  navMaxItems?: number
  /** Skip synthesizing a hero on the homepage even when none was extracted (default: false). */
  noHero?: boolean
}

/** What an image on the original site is: the logo, a small icon or graphic, or a content photo. */
export type SiteImageKind = 'logo' | 'icon' | 'photo'

/** One image found on the original site, so generators can reuse real photos and the logo. */
export interface SiteImage {
  url: string
  alt?: string
  // Intrinsic or rendered size when the page or URL states it
  width?: number
  height?: number
  kind: SiteImageKind
  // What a model saw in the image; more reliable than the old site's alt text
  description?: string
  // A banner, sign, scan or illustration: shown whole, never cropped into a photo frame
  isGraphic?: boolean
  pageUrl: string
  // Order on its page, from the top
  order: number
}

/** Something on the old site that the new one does not rebuild, so a person can decide what to do about it. */
export interface SkippedItem {
  kind: 'form' | 'embed'
  /** What it is, e.g. "Form with Name, Email, Phone Number, Description" */
  summary: string
  /** Where a form sends its entries, or what an embed shows, when that is another site */
  target?: string
  /** Paths of the pages it was on */
  pages: string[]
  /** It was on every crawled page (usually the header or footer) */
  everyPage?: boolean
}

export interface SiteSchema {
  rootUrl: string
  siteName: string
  tagline?: string
  brandColors: BrandColors
  /** The site's own colors and the logo's, so the pick can be changed without another crawl. */
  brandOptions?: BrandOptions
  faviconUrl?: string
  logoUrl?: string
  /** Photo picked for the home hero from the site's own images. */
  heroImageUrl?: string
  /** Images found across the crawled pages, logo and icons included, deduplicated. */
  images?: SiteImage[]
  nav: NavItem[]
  pages: PageSchema[]
  /** Site-wide footer contact block; drives `Footer` props in generated layout. */
  footer?: SiteContact
  /** Codegen preferences (does not affect crawl/extract). */
  generator?: SiteGeneratorPreferences
  /** What the business does; picks the generators' design profile. Detected when not set. */
  vertical?: VerticalId
  /** Forms and embeds on the old site that the schema does not carry, for the run's skipped report. */
  skipped?: SkippedItem[]
}
