import { readFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isRoundBadge, localLogoUrl } from '@modernizer/generator-config'
import { imageKey } from '@modernizer/schema'
import type { ContentBlock, PageSchema, SiteImage, SiteSchema } from '@modernizer/schema'

const LOGO_FETCH_TIMEOUT_MS = 10_000

export const ROUND_LOGO_DESCRIPTION = 'A round badge: the logo is drawn on its own solid disc'

export const isWebUrl = (value: string): boolean => /^https?:\/\//i.test(value)

export interface ReplacementLogo {
  // The schema for generators that write files, and the file they copy in
  schema: SiteSchema
  logoFile?: string
  // Lovable builds online, so it can only use a logo with a web address
  forLovable: SiteSchema
}

const isSame = (a: string | undefined, b: string): boolean => a !== undefined && imageKey(a) === imageKey(b)

const IMG_TAG = /<img\b[^>]*>/gi
const IMG_SOURCE = /\b(?:data-lazy-src|data-src|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi

/** Raw HTML without the <img> tags that show this file. */
const withoutImgTags = (html: string, url: string): string =>
  html.replace(IMG_TAG, (tag) => ([...tag.matchAll(IMG_SOURCE)].some(([, double, single]) => isSame(double ?? single, url)) ? '' : tag))

// A field that names this file loses it, so a block that shows an image of its own never brings the old logo back
const unlessSame = (value: string | undefined, url: string): string | undefined => (isSame(value, url) ? undefined : value)

const withoutBlockImage = (block: ContentBlock, url: string): ContentBlock => {
  switch (block.type) {
    case 'hero':
      return isSame(block.backgroundImageUrl, url) ? { ...block, backgroundImageUrl: undefined } : block
    case 'image_gallery':
      return { ...block, images: block.images.filter((image) => !isSame(image.url, url)) }
    case 'logo_cloud':
      return { ...block, logos: block.logos.filter((logo) => !isSame(logo.imageUrl, url)) }
    case 'feature_grid':
      return { ...block, features: block.features.map((feature) => ({ ...feature, iconUrl: unlessSame(feature.iconUrl, url) })) }
    case 'team_grid':
      return { ...block, members: block.members.map((member) => ({ ...member, photoUrl: unlessSame(member.photoUrl, url) })) }
    case 'testimonial':
      return { ...block, testimonials: block.testimonials.map((testimonial) => ({ ...testimonial, avatarUrl: unlessSame(testimonial.avatarUrl, url) })) }
    case 'generic_section':
      return { ...block, rawHtml: withoutImgTags(block.rawHtml, url) }
    default:
      return block
  }
}

const withoutImage = (page: PageSchema, url: string): PageSchema => ({
  ...page,
  ...(isSame(page.ogImage, url) && { ogImage: undefined }),
  blocks: page.blocks.map((block) => withoutBlockImage(block, url)),
})

/**
 * The schema with the old logo taken out of every place a generator picks photos from, so it can't come back
 * as the hero background or a gallery photo once schema.logoUrl no longer names it.
 */
const withoutOldLogo = (schema: SiteSchema): SiteSchema => {
  const old = schema.logoUrl
  if (!old) return schema
  return {
    ...schema,
    ...(isSame(schema.heroImageUrl, old) && { heroImageUrl: undefined }),
    ...(schema.images && { images: schema.images.filter((image) => !isSame(image.url, old)) }),
    pages: schema.pages.map((page) => withoutImage(page, old)),
  }
}

export const withLogo = (schema: SiteSchema, logo: string | undefined): ReplacementLogo => {
  if (!logo) return { schema, forLovable: schema }
  const cleaned = withoutOldLogo(schema)
  if (isWebUrl(logo)) return { schema: { ...cleaned, logoUrl: logo }, forLovable: { ...cleaned, logoUrl: logo } }
  const logoFile = resolve(logo)
  const logoUrl = localLogoUrl(logoFile)
  // A logo drawn on its own disc is described as one, so no generator puts a second circle around it
  const round = /\.svg$/i.test(logoFile) && isRoundBadge(readFileSync(logoFile, 'utf8'))
  const images: SiteImage[] | undefined = round
    ? [{ url: logoUrl, kind: 'logo', isGraphic: true, description: ROUND_LOGO_DESCRIPTION, pageUrl: schema.rootUrl, order: 0 }, ...(cleaned.images ?? [])]
    : cleaned.images
  // Lovable can't read the file, so it keeps the original logo and everything that goes with it
  return { schema: { ...cleaned, logoUrl, ...(images && { images }) }, logoFile, forLovable: schema }
}

/** Fails before any paid work when the --logo file is missing or not an image, or the web address doesn't serve one. */
export const checkLogo = async (logo: string | undefined): Promise<void> => {
  if (!logo) return
  if (!isWebUrl(logo)) {
    localLogoUrl(logo)
    await access(resolve(logo)).catch(() => {
      throw new Error(`--logo file not found: ${resolve(logo)}`)
    })
    return
  }
  const response = await fetch(logo, { signal: AbortSignal.timeout(LOGO_FETCH_TIMEOUT_MS) }).catch((error: unknown) => {
    throw new Error(`--logo ${logo} could not be fetched: ${error instanceof Error ? error.message : String(error)}`)
  })
  // Only the headers matter; drop the body unread
  await response.body?.cancel()
  if (!response.ok) throw new Error(`--logo ${logo} answered ${response.status}`)
  const type = response.headers.get('content-type') ?? ''
  if (!/^image\//i.test(type.trim())) throw new Error(`--logo ${logo} is not an image (content type: ${type || 'none'})`)
}
