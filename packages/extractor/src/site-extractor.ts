import { navItemSchema, brandColorsSchema, siteContactSchema } from '@modernizer/schema'
import type { NavItem, BrandColors, BrandOptions, SiteContact } from '@modernizer/schema'
import { z } from 'zod'

import { callLlmWithTool } from './llm-client.js'
import { extractSitePrompt, extractSiteTool } from './prompts/extract-site.js'
import type { ColorCandidate } from './color-extractor.js'
import { withoutNulls } from './llm-output.js'

const siteExtractionResponseSchema = z.object({
  siteName: z.string(),
  tagline: z.string().optional(),
  // An object with no primary color counts as no colors, so the candidate fallback below applies
  brandColors: z.preprocess(
    (v) => (v && typeof v === 'object' && 'primary' in v && typeof v.primary === 'string' ? v : undefined),
    brandColorsSchema.optional()
  ),
  brandSource: z.enum(['site', 'logo']).optional().catch(undefined),
  nav: z.array(navItemSchema),
  // Social links are read from the HTML instead (see assembler.ts)
  footer: siteContactSchema.omit({ socialLinks: true }).optional(),
})

export interface SiteExtractionResult {
  siteName: string
  tagline?: string
  brandColors: BrandColors
  /** The model's judgement when both the site and its logo have brand colors */
  brandSource?: 'site' | 'logo'
  nav: NavItem[]
  footer?: SiteContact
}

// The model sometimes answers with a candidate's label ("inline-style (#950e12)") instead of the hex
const HEX = /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/i
export const hexIn = (value: string | undefined): string | undefined => (value ? HEX.exec(value)?.[0]?.toLowerCase() : undefined)

const hexColors = (colors: Partial<Record<keyof BrandColors, string>>): Partial<BrandColors> =>
  Object.fromEntries(Object.entries(colors).flatMap(([key, value]) => {
    const hex = hexIn(value)
    return hex ? [[key, hex]] : []
  }))

export const extractSiteData = async (
  chromeHtml: string,
  rootUrl: string,
  colorCandidates: ColorCandidate[] = [],
  // Colors a visitor sees on the site and in its logo, for the model to judge between
  brands: BrandOptions = {}
): Promise<SiteExtractionResult> => {
  const prompt = extractSitePrompt(chromeHtml, rootUrl, colorCandidates, brands)
  const toolResult = await callLlmWithTool<unknown>(prompt, extractSiteTool)

  const result = siteExtractionResponseSchema.safeParse(withoutNulls(toolResult))
  if (!result.success) {
    console.error('site extraction: schema validation failed', result.error.flatten())
    throw result.error
  }
  const validated = result.data

  // If the LLM returned no brand colors or fell back to generic blue, use the
  // top color candidate instead. The extractor has already ranked candidates by
  // confidence so the first entry is the most reliable signal we have.
  const FALLBACK_BLUE = '#2563eb'
  const isFallbackBlue = (hex?: string): boolean => hex?.toLowerCase() === FALLBACK_BLUE
  const topCandidate = colorCandidates.find(
    (c) => !isFallbackBlue(c.hex) && (c.confidence === 'high' || c.confidence === 'medium')
  )
  const llmPrimary = validated.brandColors?.primary
  const primary = llmPrimary && !isFallbackBlue(llmPrimary) ? llmPrimary : (topCandidate?.hex ?? FALLBACK_BLUE)

  if (!brands.site && !brands.logo && topCandidate && (!llmPrimary || isFallbackBlue(llmPrimary))) {
    console.log(`  [color] LLM returned no primary color — using top candidate: ${topCandidate.label} (${topCandidate.hex})`)
  }

  return {
    siteName: validated.siteName,
    tagline: validated.tagline,
    brandColors: {
      ...hexColors(validated.brandColors ?? {}),
      primary: hexIn(primary) ?? FALLBACK_BLUE,
      background: hexIn(validated.brandColors?.background) ?? '#f4f1ec',
    },
    ...(validated.brandSource && { brandSource: validated.brandSource }),
    nav: validated.nav,
    ...(validated.footer && { footer: validated.footer }),
  }
}
