import type { SiteSchema, PageSchema, HeroBlock, ImageGalleryBlock } from '@modernizer/schema'
import { PageArchetype } from '@modernizer/schema'
import type { SiteAction } from './site-style.js'
import { headingFor } from './layout-generator.js'
import { HERO_LEAD_MAX_CHARS } from './hero-lead.js'
import { findHomeIndex, routePathOf } from './home-page.js'

/**
 * The sample hero image shipped with the generator — copied to public/sample-hero.jpg
 * at generation time. Used as fallback background when the site has no extracted hero image.
 */
const SAMPLE_HERO_URL = '/sample-hero.jpg'

const findFirstCtaPage = (pages: PageSchema[], rootUrl: string): string | undefined =>
  pages.find((p) => {
    try {
      const path = new URL(p.url, rootUrl).pathname.replace(/\/$/, '') || '/'
      return path !== '/' && (
        p.archetype === PageArchetype.Contact ||
        p.archetype === PageArchetype.Services
      )
    } catch { return false }
  })?.url

const toRelativePath = (url: string, rootUrl: string): string => {
  try {
    const origin = new URL(rootUrl).origin
    const parsed = new URL(url, rootUrl)
    if (parsed.origin === origin) return parsed.pathname.replace(/\/$/, '') || '/'
  } catch { /* ignore */ }
  return url
}

/**
 * Ensures every non-home page starts with a visual header (solid-color hero, no image).
 * Uses the page title as the heading and metaDescription as subheading if available.
 * Skips pages that already open with a hero block.
 */
export const synthesizePageHeaders = (schema: SiteSchema): SiteSchema => {
  if (schema.generator?.noHero) return schema

  const rootUrl = schema.rootUrl
  const homeIndex = findHomeIndex(schema.pages, rootUrl)
  // A site-wide meta description (often the ordering vendor's) says nothing about this page
  const descriptionCounts = new Map<string, number>()
  for (const p of schema.pages) if (p.metaDescription) descriptionCounts.set(p.metaDescription, (descriptionCounts.get(p.metaDescription) ?? 0) + 1)
  const sharedDescriptions = new Set([...descriptionCounts].filter(([, n]) => n > 1).map(([d]) => d))
  const pages = schema.pages.map((page, index) => {
    if (index === homeIndex) return page
    const [first, ...rest] = page.blocks
    // An inner page's own hero becomes the compact title band: the visitor picked this page from
    // the menu, so a full-screen photo there only pushes what they came for below the fold
    if (first?.type === 'hero') return first.compact ? page : { ...page, blocks: [{ ...first, compact: true }, ...rest] }

    const header: HeroBlock = {
      type: 'hero',
      heading: headingFor(page.title, routePathOf(page.url, rootUrl), schema.siteName),
      ...(page.metaDescription && !sharedDescriptions.has(page.metaDescription) ? { subheading: page.metaDescription } : {}),
      compact: true,
    }

    return { ...page, blocks: [header, ...page.blocks] }
  }).map(foldMenuPageNote)

  return { ...schema, pages }
}

// A note's heading says what it is; only these are the hours or ordering line a title band can carry
const MENU_NOTE_HEADING = /\b(hours?|open|opening|closed?|order(?:ing)?|pick-?up|delivery|call ahead)\b/i

/**
 * A menu page is a tool: people open it for items and prices. A short hours or ordering note
 * between the title band and the menu becomes the band's subtitle instead of its own full section.
 * A note about something else ("Catering") keeps its section, and a folded heading stays in the
 * text ("Hours: 7 to 4"), unless the text already says it ("Open daily 7 to 4").
 */
const foldMenuPageNote = (page: PageSchema): PageSchema => {
  const [hero, note, ...rest] = page.blocks
  if (!page.blocks.some((b) => b.type === 'menu')) return page
  if (hero?.type !== 'hero' || !hero.compact || hero.subheading) return page
  if (note?.type !== 'text_section') return page
  const heading = note.heading?.trim()
  if (heading && !MENU_NOTE_HEADING.test(heading)) return page
  const text = heading && !MENU_NOTE_HEADING.test(note.body) ? `${heading}: ${note.body}` : note.body
  if (text.length > HERO_LEAD_MAX_CHARS) return page
  return { ...page, blocks: [{ ...hero, subheading: text }, ...rest] }
}

/**
 * Ensures the homepage has a hero block at the top.
 *
 * - If the homepage already starts with a hero, does nothing.
 * - If `schema.generator.noHero` is true, does nothing.
 * - Otherwise prepends a synthesized HeroBlock built from site metadata.
 *
 * The background image comes from the first extracted hero image found anywhere
 * in the site, falling back to the bundled sample-hero.jpg.
 */
export const synthesizeHero = (schema: SiteSchema, action?: SiteAction | null): SiteSchema => {
  if (schema.generator?.noHero) return schema

  const rootUrl = schema.rootUrl
  const homeIndex = findHomeIndex(schema.pages, rootUrl)

  if (homeIndex === -1) return schema
  const home = schema.pages[homeIndex]!

  // Preference order for background image:
  // 1. The photo extraction chose as the hero (compared against the site's other photos)
  // 2. An already-extracted hero block with a real image URL (from another page)
  // 3. The homepage's og:image (curated representative image the site provides), unless it is the logo
  // 4. Any page's og:image
  // 5. Sample fallback
  const notLogo = (url: string | undefined): string | undefined => (url && url !== schema.logoUrl ? url : undefined)
  const extractedBg =
    schema.heroImageUrl ??
    schema.pages
      .flatMap((p) => p.blocks)
      .find((b): b is HeroBlock => b.type === 'hero' && !!b.backgroundImageUrl)
      ?.backgroundImageUrl ??
    notLogo(home.ogImage) ??
    notLogo(schema.pages.find((p) => notLogo(p.ogImage))?.ogImage) ??
    SAMPLE_HERO_URL

  const ctaPage = findFirstCtaPage(schema.pages, rootUrl)

  const first = home.blocks[0]
  if (first?.type === 'hero') {
    // An extracted hero keeps its content but gets a photo and the site's main action when it has none
    const filled: HeroBlock = {
      ...first,
      backgroundImageUrl: first.backgroundImageUrl ?? extractedBg,
      // A hero whose only button dials the phone gets the main action instead; the call button is
      // added beside it, so the hero never shows the same number twice
      ...((!first.ctaText || first.ctaUrl?.startsWith('tel:')) && action && !action.url.startsWith('tel:') ? { ctaText: action.text, ctaUrl: action.url } : {}),
    }
    const pages = [...schema.pages]
    pages[homeIndex] = { ...home, blocks: [filled, ...home.blocks.slice(1)] }
    return { ...schema, pages }
  }

  const hero: HeroBlock = {
    type: 'hero',
    heading: schema.siteName,
    subheading: schema.tagline ?? schema.footer?.license,
    ctaText: action?.text ?? (ctaPage ? 'Get in touch' : undefined),
    ctaUrl: action?.url ?? (ctaPage ? toRelativePath(ctaPage, schema.rootUrl) : undefined),
    backgroundImageUrl: extractedBg,
  }

  const updatedHome: PageSchema = {
    ...home,
    blocks: [hero, ...home.blocks],
  }

  const pages = [...schema.pages]
  pages[homeIndex] = updatedHome

  return { ...schema, pages }
}

const GALLERY_MIN = 3
const GALLERY_MAX = 6

/**
 * Gives the home page a gallery of the site's own photos when it has none, so the real place, team
 * and food show up instead of a page of text. Skips the hero photo and anything already on the page,
 * and goes in before the closing call to action or contact block.
 */
export const synthesizeGallery = (schema: SiteSchema): SiteSchema => {
  const homeIndex = findHomeIndex(schema.pages, schema.rootUrl)
  const home = schema.pages[homeIndex]
  if (!home || home.blocks.some((b) => b.type === 'image_gallery')) return schema

  const used = new Set(
    home.blocks.flatMap((b) => (b.type === 'hero' && b.backgroundImageUrl ? [b.backgroundImageUrl] : []))
  )
  const photos = (schema.images ?? [])
    .filter((i) => i.kind === 'photo' && !i.isGraphic && !used.has(i.url) && i.url !== schema.heroImageUrl && i.url !== schema.logoUrl)
    .filter((i) => !i.width || Math.max(i.width, i.height ?? 0) >= 400)
    .slice(0, GALLERY_MAX)
  if (photos.length < GALLERY_MIN) return schema

  const gallery: ImageGalleryBlock = {
    type: 'image_gallery',
    heading: 'A look around',
    images: photos.map((p) => ({ url: p.url, ...((p.description ?? p.alt) && { alt: p.description ?? p.alt }) })),
  }
  const closing = home.blocks.findIndex((b, i) => i > 0 && (b.type === 'cta' || b.type === 'contact_info'))
  const at = closing === -1 ? home.blocks.length : closing
  const pages = [...schema.pages]
  pages[homeIndex] = { ...home, blocks: [...home.blocks.slice(0, at), gallery, ...home.blocks.slice(at)] }
  return { ...schema, pages }
}
