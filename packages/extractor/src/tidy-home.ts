import { isGraphicUrl } from '@modernizer/schema'
import type { ContentBlock, HeroBlock, SiteImage } from '@modernizer/schema'

// Page builders often leave the home page with leftovers around the hero: a stray block that
// repeats the hero's own text, or two hero bands in a row (an SEO title band, then the real one).
// These rules make the hero the first block and give it the chosen photo.

const words = (text: string): string[] =>
  text
    .replace(/<[^>]+>/g, ' ')
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter((w) => w.length > 1)

/** A block before the hero whose words all appear in the hero (a duplicate title band). */
const repeatsHero = (block: ContentBlock, hero: HeroBlock): boolean => {
  if (block.type !== 'generic_section' && block.type !== 'text_section') return false
  const heroWords = new Set(words(`${hero.heading} ${hero.subheading ?? ''}`))
  const own = words(block.type === 'generic_section' ? block.rawHtml : `${block.heading ?? ''} ${block.body}`)
  return own.length > 0 && own.every((w) => heroWords.has(w))
}

/** Two heroes in a row: keep the one with more to say, and whichever photo they have. */
const mergeHeroes = (a: HeroBlock, b: HeroBlock): HeroBlock => {
  const score = (h: HeroBlock): number => (h.subheading ? 2 : 0) + (h.ctaText ? 2 : 0) + (h.heading.length <= 90 ? 1 : 0)
  const [main, other] = score(b) > score(a) ? [b, a] : [a, b]
  const backgroundImageUrl = main.backgroundImageUrl ?? other.backgroundImageUrl
  return { ...main, ...(backgroundImageUrl && { backgroundImageUrl }) }
}

/** "Brand - Certified Master Plumber - Winchester, VA - Berryville, VA": a page title, not a heading. */
const SEO_SEPARATOR = /\s[-–|]\s/
export const isSeoTitle = (heading: string): boolean => heading.split(SEO_SEPARATOR).length >= 3

/** A section heading that is really the page's SEO title is cut to its first part (usually the name). */
const withoutSeoHeadings = (blocks: readonly ContentBlock[]): ContentBlock[] =>
  blocks.map((b) => {
    if (b.type === 'hero' || !('heading' in b) || typeof b.heading !== 'string' || !isSeoTitle(b.heading)) return b
    return { ...b, heading: b.heading.split(SEO_SEPARATOR)[0]?.trim() ?? b.heading }
  })

export const tidyHomeBlocks = (input: readonly ContentBlock[], heroImageUrl?: string): ContentBlock[] => {
  const blocks = withoutSeoHeadings(input)
  const heroAt = blocks.findIndex((b) => b.type === 'hero')
  if (heroAt === -1 || heroAt > 2) return [...blocks]
  const firstHero = blocks[heroAt]
  if (firstHero?.type !== 'hero') return [...blocks]

  // Drop leftovers ahead of the hero that only repeat it; anything else moves just below the hero
  const before = blocks.slice(0, heroAt).filter((b) => !repeatsHero(b, firstHero))
  let hero = firstHero
  let rest = blocks.slice(heroAt + 1)
  const next = rest[0]
  if (next?.type === 'hero') {
    hero = mergeHeroes(hero, next)
    rest = rest.slice(1)
  }
  if (heroImageUrl) hero = { ...hero, backgroundImageUrl: heroImageUrl }
  return [hero, ...before, ...rest]
}

/** A hero background that is really a graphic (a name banner) would be cropped to fill the band, so the hero goes without it. */
export const withoutGraphicBackgrounds = (blocks: readonly ContentBlock[], images: readonly SiteImage[] | undefined): ContentBlock[] =>
  blocks.map((block) => {
    if (block.type !== 'hero' || !block.backgroundImageUrl || !isGraphicUrl(block.backgroundImageUrl, images)) return block
    const { backgroundImageUrl: _graphic, ...hero } = block
    return hero
  })
