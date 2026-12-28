export interface HeroBlock {
  type: 'hero'
  heading: string
  subheading?: string
  ctaText?: string
  ctaUrl?: string
  backgroundImageUrl?: string
  /** When true, renders as a compact page-title banner instead of a full-height hero section. */
  compact?: boolean
}

export interface TextSectionBlock {
  type: 'text_section'
  heading?: string
  body: string
}

export interface FeatureGridBlock {
  type: 'feature_grid'
  heading?: string
  features: Array<{
    title: string
    description: string
    iconUrl?: string
    /** Photo shown across the top of the card */
    imageUrl?: string
    /** The photo is a graphic: shown whole, never cropped */
    isGraphic?: boolean
    /** Where the card leads */
    url?: string
  }>
  /** The cards are steps in order */
  numbered?: boolean
}

export interface TestimonialBlock {
  type: 'testimonial'
  heading?: string
  testimonials: Array<{
    quote: string
    author: string
    role?: string
    avatarUrl?: string
  }>
}

export interface TeamGridBlock {
  type: 'team_grid'
  heading?: string
  members: Array<{
    name: string
    role?: string
    bio?: string
    photoUrl?: string
  }>
}

export interface CTABlock {
  type: 'cta'
  heading: string
  subheading?: string
  ctaText: string
  ctaUrl: string
}

export interface ContactInfoBlock {
  type: 'contact_info'
  heading?: string
  phone?: string
  email?: string
  address?: string
  mapEmbedUrl?: string
}

export interface FAQBlock {
  type: 'faq'
  heading?: string
  items: Array<{
    question: string
    answer: string
  }>
}

export interface StatsBlock {
  type: 'stats'
  heading?: string
  stats: Array<{
    value: string
    label: string
  }>
}

export interface ImageGalleryBlock {
  type: 'image_gallery'
  heading?: string
  images: Array<{
    url: string
    alt?: string
    caption?: string
    /** Photos with the same number shared one slideshow on the old site (one project, one event) and stay together */
    group?: number
  }>
}

export interface PricingTableBlock {
  type: 'pricing_table'
  heading?: string
  tiers: Array<{
    name: string
    price: string
    description?: string
    features: string[]
    ctaText?: string
    ctaUrl?: string
  }>
}

export interface LogoCloudBlock {
  type: 'logo_cloud'
  heading?: string
  logos: Array<{
    name: string
    imageUrl: string
    url?: string
  }>
}

export interface EmbedBlock {
  type: 'embed'
  heading?: string
  embedHtml: string
}

/**
 * A restaurant menu. The shape doesn't say where the data came from (an ordering vendor's page today,
 * a POS inventory API later), so any source can fill it.
 */
export interface MenuBlock {
  type: 'menu'
  heading?: string
  /** Where the order button goes; no button without it */
  orderUrl?: string
  categories: Array<{
    name: string
    description?: string
    items: Array<{
      name: string
      description?: string
      /** Display price as the source shows it, e.g. "$5.04" or "$5.04+" when options change it */
      price: string
      imageUrl?: string
      /** Short note on options, e.g. "Choice of milk and syrup" */
      modifiersNote?: string
    }>
  }>
}

export interface GenericSectionBlock {
  type: 'generic_section'
  heading?: string
  rawHtml: string
}

export type ContentBlock =
  | HeroBlock
  | TextSectionBlock
  | FeatureGridBlock
  | TestimonialBlock
  | TeamGridBlock
  | CTABlock
  | ContactInfoBlock
  | FAQBlock
  | StatsBlock
  | ImageGalleryBlock
  | PricingTableBlock
  | LogoCloudBlock
  | EmbedBlock
  | MenuBlock
  | GenericSectionBlock
