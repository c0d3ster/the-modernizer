import type { BrandOptions, BrandPair, SiteSchema } from '@modernizer/schema'

export const COLOR_SOURCES = ['auto', 'site', 'logo'] as const
/** Which colors lead the new site: the old site's, its logo's, or whichever suits the business (auto). */
export type ColorSourceChoice = (typeof COLOR_SOURCES)[number]

export interface RenderedColor {
  hex: string
  weight: number
  // 'fill' (buttons and header), 'logo' or 'link'
  source?: string
}

// A second site color counts when it is used widely, not on one stray badge
const MIN_SECONDARY_SHARE = 0.25

const pairOf = (colors: readonly RenderedColor[]): BrandPair | undefined => {
  const [first, second] = colors
  if (!first) return undefined
  return { primary: first.hex, ...(second && second.weight >= first.weight * MIN_SECONDARY_SHARE && { secondary: second.hex }) }
}

/** The colors the site itself uses on buttons and its header, and the ones in its logo. */
export const brandOptions = (colors: readonly RenderedColor[] = []): BrandOptions => {
  const site = pairOf(colors.filter(({ source }) => source !== 'logo' && source !== 'link'))
  const logo = pairOf(colors.filter(({ source }) => source === 'logo'))
  return { ...(site && { site }), ...(logo && { logo }) }
}

/**
 * The colors to lead with. An explicit choice wins when that source has any; on auto, `judged` (the
 * model's pick) decides between the two, and a source without colors gives way to the other.
 */
export const chooseBrand = ({ site, logo }: BrandOptions, choice: ColorSourceChoice = 'auto', judged: 'site' | 'logo' = 'site'): BrandPair | undefined =>
  (choice === 'auto' ? judged : choice) === 'logo' ? (logo ?? site) : (site ?? logo)

/** Re-picks the colors of an already extracted site; auto keeps the pick made at extraction. */
export const withColorSource = (schema: SiteSchema, choice: ColorSourceChoice): SiteSchema => {
  const pair = choice === 'auto' ? undefined : schema.brandOptions?.[choice]
  if (!pair) return schema
  const { secondary: _secondary, accent: _accent, ...others } = schema.brandColors
  return { ...schema, brandColors: { ...others, ...pair } }
}
