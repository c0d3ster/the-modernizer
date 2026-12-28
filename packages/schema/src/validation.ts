import { z } from 'zod'

import { PageArchetype } from './page.js'
import type { NavItem } from './site.js'
import { VERTICAL_IDS } from './vertical.js'

// --- Block schemas ---

export const heroBlockSchema = z.object({
  type: z.literal('hero'),
  heading: z.string(),
  subheading: z.string().optional(),
  ctaText: z.string().optional(),
  ctaUrl: z.string().optional(),
  backgroundImageUrl: z.string().optional(),
  compact: z.boolean().optional(),
})

export const textSectionBlockSchema = z.object({
  type: z.literal('text_section'),
  heading: z.string().optional(),
  body: z.string(),
})

export const featureGridBlockSchema = z.object({
  type: z.literal('feature_grid'),
  heading: z.string().optional(),
  features: z.array(
    z.object({
      title: z.string(),
      description: z.string(),
      iconUrl: z.string().optional(),
      imageUrl: z.string().optional(),
      isGraphic: z.boolean().optional(),
      url: z.string().optional(),
    })
  ),
  numbered: z.boolean().optional(),
})

export const testimonialBlockSchema = z.object({
  type: z.literal('testimonial'),
  heading: z.string().optional(),
  testimonials: z.array(
    z.object({
      quote: z.string(),
      author: z.string(),
      role: z.string().optional(),
      avatarUrl: z.string().optional(),
    })
  ),
})

export const teamGridBlockSchema = z.object({
  type: z.literal('team_grid'),
  heading: z.string().optional(),
  members: z.array(
    z.object({
      name: z.string(),
      role: z.string().optional(),
      bio: z.string().optional(),
      photoUrl: z.string().optional(),
    })
  ),
})

export const ctaBlockSchema = z.object({
  type: z.literal('cta'),
  heading: z.string(),
  subheading: z.string().optional(),
  ctaText: z.string(),
  ctaUrl: z.string(),
})

export const contactInfoBlockSchema = z.object({
  type: z.literal('contact_info'),
  heading: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  address: z.string().optional(),
  mapEmbedUrl: z.string().optional(),
})

export const faqBlockSchema = z.object({
  type: z.literal('faq'),
  heading: z.string().optional(),
  items: z.array(
    z.object({
      question: z.string(),
      answer: z.string(),
    })
  ),
})

export const statsBlockSchema = z.object({
  type: z.literal('stats'),
  heading: z.string().optional(),
  stats: z.array(
    z.object({
      value: z.string(),
      label: z.string(),
    })
  ),
})

export const imageGalleryBlockSchema = z.object({
  type: z.literal('image_gallery'),
  heading: z.string().optional(),
  images: z.array(
    z.object({
      url: z.string(),
      alt: z.string().optional(),
      caption: z.string().optional(),
      group: z.number().optional(),
    })
  ),
})

export const pricingTableBlockSchema = z.object({
  type: z.literal('pricing_table'),
  heading: z.string().optional(),
  tiers: z.array(
    z.object({
      name: z.string(),
      price: z.string(),
      description: z.string().optional(),
      features: z.array(z.string()),
      ctaText: z.string().optional(),
      ctaUrl: z.string().optional(),
    })
  ),
})

export const logoCloudBlockSchema = z.object({
  type: z.literal('logo_cloud'),
  heading: z.string().optional(),
  logos: z.array(
    z.object({
      name: z.string(),
      imageUrl: z.string(),
      url: z.string().optional(),
    })
  ),
})

export const embedBlockSchema = z.object({
  type: z.literal('embed'),
  heading: z.string().optional(),
  embedHtml: z.string(),
})

export const menuBlockSchema = z.object({
  type: z.literal('menu'),
  heading: z.string().optional(),
  orderUrl: z.string().optional(),
  categories: z.array(
    z.object({
      name: z.string(),
      description: z.string().optional(),
      items: z.array(
        z.object({
          name: z.string(),
          description: z.string().optional(),
          price: z.string(),
          imageUrl: z.string().optional(),
          modifiersNote: z.string().optional(),
        })
      ),
    })
  ),
})

export const genericSectionBlockSchema = z.object({
  type: z.literal('generic_section'),
  heading: z.string().optional(),
  rawHtml: z.string(),
})

export const contentBlockSchema = z.discriminatedUnion('type', [
  heroBlockSchema,
  textSectionBlockSchema,
  featureGridBlockSchema,
  testimonialBlockSchema,
  teamGridBlockSchema,
  ctaBlockSchema,
  contactInfoBlockSchema,
  faqBlockSchema,
  statsBlockSchema,
  imageGalleryBlockSchema,
  pricingTableBlockSchema,
  logoCloudBlockSchema,
  embedBlockSchema,
  menuBlockSchema,
  genericSectionBlockSchema,
])

// --- Page schema ---

export const pageArchetypeSchema = z.nativeEnum(PageArchetype)

export const pageSchemaSchema = z.object({
  url: z.string(),
  title: z.string(),
  archetype: pageArchetypeSchema,
  metaDescription: z.string().optional(),
  ogImage: z.string().optional(),
  blocks: z.array(contentBlockSchema),
})

// --- Site schema ---

export const brandColorsSchema = z.object({
  primary: z.string(),
  secondary: z.string().optional(),
  accent: z.string().optional(),
  background: z.string().optional(),
  text: z.string().optional(),
})

export const navItemSchema: z.ZodType<NavItem> = z.object({
  label: z.string(),
  url: z.string(),
  children: z.array(z.lazy(() => navItemSchema)).optional(),
})

export const siteFooterInfoSchema = z.object({
  phone: z.string().optional(),
  email: z.string().optional(),
  address: z.string().optional(),
})

export const siteContactSchema = siteFooterInfoSchema.extend({
  otherPhones: z.array(z.object({ label: z.string().optional(), number: z.string() })).optional(),
  hours: z.string().optional(),
  license: z.string().optional(),
  socialLinks: z.array(z.object({ platform: z.string(), url: z.string() })).optional(),
})

export const siteGeneratorPreferencesSchema = z.object({
  navMaxItems: z.number().int().min(1).max(50).optional(),
})

export const verticalIdSchema = z.enum(VERTICAL_IDS)

export const siteImageSchema = z.object({
  url: z.string(),
  alt: z.string().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  kind: z.enum(['logo', 'icon', 'photo']),
  pageUrl: z.string(),
  order: z.number().int().nonnegative(),
})

export const skippedItemSchema = z.object({
  kind: z.enum(['form', 'embed']),
  summary: z.string(),
  target: z.string().optional(),
  pages: z.array(z.string()),
  everyPage: z.boolean().optional(),
})

const brandPairSchema = z.object({ primary: z.string(), secondary: z.string().optional() })

export const siteSchemaSchema = z.object({
  rootUrl: z.string(),
  siteName: z.string(),
  tagline: z.string().optional(),
  brandColors: brandColorsSchema,
  brandOptions: z.object({ site: brandPairSchema.optional(), logo: brandPairSchema.optional() }).optional(),
  faviconUrl: z.string().optional(),
  logoUrl: z.string().optional(),
  heroImageUrl: z.string().optional(),
  images: z.array(siteImageSchema.extend({ description: z.string().optional(), isGraphic: z.boolean().optional() })).optional(),
  nav: z.array(navItemSchema),
  pages: z.array(pageSchemaSchema),
  footer: siteContactSchema.optional(),
  generator: siteGeneratorPreferencesSchema.optional(),
  vertical: verticalIdSchema.optional(),
  skipped: z.array(skippedItemSchema).optional(),
})
