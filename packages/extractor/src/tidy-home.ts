import type { ContentBlock, HeroBlock } from '@modernizer/schema'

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

const textOf = (block: ContentBlock): string => {
  if (block.type === 'generic_section') return block.rawHtml.replace(/<[^>]+>/g, ' ')
  if (block.type === 'text_section') return `${block.heading ?? ''} ${block.body}`
  return ''
}

/** A section near the top that is only a short tagline ("More than Just Coffee"), said once or twice. */
const taglineOf = (block: ContentBlock): string | undefined => {
  if (block.type === 'generic_section' && /<(img|video|iframe|form)\b/i.test(block.rawHtml)) return undefined
  const text = textOf(block).replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  const half = text.slice(0, Math.floor(text.length / 2)).trim()
  const once = half && text === `${half} ${half}` ? half : text
  return once.split(' ').length <= 8 ? once : undefined
}

/** The first sentence of the site's own description, for a built hero's subheading. */
const firstSentence = (blocks: readonly ContentBlock[]): string | undefined => {
  const body = blocks.find((b) => b.type === 'text_section' && b.body.length >= 60)
  if (body?.type !== 'text_section') return undefined
  const text = body.body.replace(/\s+/g, ' ').trim()
  const sentence = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text
  return sentence.length <= 160 ? sentence : `${sentence.slice(0, 157).replace(/\s+\S*$/, '')}...`
}

/**
 * The classifier doesn't always call a page's opening band a hero. A home page with none near the
 * top gets one: a short tagline section there as the heading (moved, not repeated), else the
 * site name, with the first sentence of the site's description under it.
 */
const withBuiltHero = (blocks: readonly ContentBlock[], siteName: string): ContentBlock[] => {
  const taglineAt = blocks.slice(0, 3).findIndex((b) => taglineOf(b) !== undefined)
  const tagline = taglineAt === -1 ? undefined : taglineOf(blocks[taglineAt]!)
  const rest = taglineAt === -1 ? blocks : blocks.filter((_, i) => i !== taglineAt)
  const subheading = firstSentence(rest)
  const hero: HeroBlock = { type: 'hero', heading: tagline ?? siteName, ...(subheading && { subheading }) }
  return [hero, ...rest]
}

export const tidyHomeBlocks = (input: readonly ContentBlock[], heroImageUrl?: string, siteName?: string): ContentBlock[] => {
  const tidied = withoutSeoHeadings(input)
  const hasHero = tidied.slice(0, 3).some((b) => b.type === 'hero')
  const blocks = !hasHero && siteName ? withBuiltHero(tidied, siteName) : tidied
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
  // A hero with only a tagline says nothing about the business: add the description's first sentence
  if (!hero.subheading) {
    const subheading = firstSentence([...before, ...rest])
    if (subheading) hero = { ...hero, subheading }
  }
  return [hero, ...before, ...rest]
}
