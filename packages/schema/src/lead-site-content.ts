import { z } from 'zod'

import { brandColorsSchema, navItemSchema, siteFooterInfoSchema, siteImageSchema } from './validation.js'

// What a lead's site already has, captured during inspection so a converted lead's project request
// starts from it (docs/prd/lead-map.md "Site content"). Image URLs are stored as found; c0d3ster
// copies the ones picked into R2 at conversion.

export const LEAD_SITE_CONTENT_LIMITS = {
  aboutChars: 1_500,
  heroCandidates: 3,
  images: 24,
  nav: 12,
  // Serialized JSON, per lead
  bytes: 32 * 1024,
} as const

export const socialLinkSchema = z.object({
  platform: z.string().min(1),
  url: z.string().min(1),
})

const optionalText = z.string().min(1).optional()

const leadSiteContentShape = z.object({
  capturedAt: z.string().datetime(),
  siteName: z.string(),
  tagline: optionalText,
  // Meta description
  description: optionalText,
  // First h1
  headline: optionalText,
  // First substantial paragraphs of the homepage or about page
  about: z.string().min(1).max(LEAD_SITE_CONTENT_LIMITS.aboutChars).optional(),
  logoUrl: optionalText,
  faviconUrl: optionalText,
  // Best first
  heroCandidates: z.array(z.string().min(1)).max(LEAD_SITE_CONTENT_LIMITS.heroCandidates),
  // Photos and the logo; icons dropped
  images: z.array(siteImageSchema).max(LEAD_SITE_CONTENT_LIMITS.images),
  brandColors: brandColorsSchema.optional(),
  fonts: z.array(z.string().min(1)),
  // Top level only
  nav: z.array(navItemSchema).max(LEAD_SITE_CONTENT_LIMITS.nav),
  footer: siteFooterInfoSchema.optional(),
  socials: z.array(socialLinkSchema),
  // schema.org openingHours or a matched hours block
  hours: optionalText,
})

export type LeadSiteContent = z.infer<typeof leadSiteContentShape>
export type SocialLink = z.infer<typeof socialLinkSchema>

const encoder = new TextEncoder()

export const siteContentBytes = (content: LeadSiteContent): number => encoder.encode(JSON.stringify(content)).length

export const leadSiteContentSchema = leadSiteContentShape.refine(
  (content) => siteContentBytes(content) <= LEAD_SITE_CONTENT_LIMITS.bytes,
  { message: `site content must serialize to ${LEAD_SITE_CONTENT_LIMITS.bytes} bytes or less` }
)

/**
 * Shrinks content to the serialized size cap: drops images from the end first, then trims `about`.
 * Content already under the cap comes back unchanged.
 */
export const fitSiteContent = (content: LeadSiteContent, maxBytes: number = LEAD_SITE_CONTENT_LIMITS.bytes): LeadSiteContent => {
  if (siteContentBytes(content) <= maxBytes) return content
  const images = [...content.images]
  while (images.length) {
    images.pop()
    const fitted = { ...content, images }
    if (siteContentBytes(fitted) <= maxBytes) return fitted
  }
  const { about, ...rest } = { ...content, images }
  if (!about) return { ...rest }
  const over = siteContentBytes({ ...rest, about }) - maxBytes
  // Bytes over the cap is an upper bound on the characters to cut (a character is at least a byte)
  const trimmed = about.slice(0, Math.max(0, about.length - over)).trimEnd()
  const fitted = { ...rest, about: trimmed }
  return trimmed && siteContentBytes(fitted) <= maxBytes ? fitted : { ...rest }
}
