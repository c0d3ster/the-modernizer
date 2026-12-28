import { htmlToText, imageKey, isGraphicUrl } from '@modernizer/schema'
import type { ContentBlock, FeatureGridBlock, PageSchema, SiteSchema, TextSectionBlock } from '@modernizer/schema'
import { routePathOf } from './home-page.js'
import { unwrapWaybackUrl } from './wayback-utils.js'

// The extractor hands over one block per piece of the old page. A template renders each as a full
// band, so pieces that belong together (steps, rows of one grid) are grouped here first.

type Feature = FeatureGridBlock['features'][number]

const MIN_RUN = 3
// Longer text reads better as its own section than in a card
const MAX_CARD_CHARS = 350
const LINK_WORDS = /^(?:(?:learn|read|see|find out|view) more|click)(?: here)?\W*$/i
const MAX_SUBHEADING_CHARS = 160

const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** One loose line right under a page title is that title's subheading. */
const withLineInHeader = (blocks: readonly ContentBlock[]): ContentBlock[] => {
  const [hero, line, ...rest] = blocks
  if (hero?.type !== 'hero' || !hero.compact || hero.subheading || line?.type !== 'text_section' || line.heading || line.body.length > MAX_SUBHEADING_CHARS) return [...blocks]
  return [{ ...hero, subheading: line.body }, ...rest]
}

/** A page has one hero; a later one is a section, or its title would be a second h1. */
const withOneHero = (blocks: readonly ContentBlock[]): ContentBlock[] =>
  blocks.map((block, i): ContentBlock => {
    if (i === 0 || block.type !== 'hero') return block
    const { heading, subheading, ctaText, ctaUrl } = block
    if (ctaText && ctaUrl) return { type: 'cta', heading, ctaText, ctaUrl, ...(subheading && { subheading }) }
    return { type: 'text_section', heading, body: subheading ?? '' }
  })

/** Sections that only say again what the page's hero says. */
const withoutHeroRepeats = (blocks: readonly ContentBlock[]): ContentBlock[] => {
  const hero = blocks[0]
  if (hero?.type !== 'hero') return [...blocks]
  const said = new Set([plain(hero.heading), plain(hero.subheading ?? '')])
  return blocks.filter((block) => {
    if (block.type !== 'text_section' && block.type !== 'generic_section') return true
    const body = plain(block.type === 'text_section' ? block.body : htmlToText(block.rawHtml))
    const parts = [plain(block.heading ?? ''), body].filter(Boolean)
    return !parts.length || !parts.every((part) => said.has(part))
  })
}

const isCardText = (block: ContentBlock | undefined): block is TextSectionBlock => block?.type === 'text_section' && block.body.trim() !== '' && block.body.length <= MAX_CARD_CHARS

/** Three or more short sections in a row become cards: all with their own heading, or one heading over a list. */
const withRunsAsCards = (blocks: readonly ContentBlock[], isGraphic: (url: string) => boolean): ContentBlock[] => {
  const result: ContentBlock[] = []
  for (let i = 0; i < blocks.length; ) {
    const first = blocks[i]
    const second = blocks[i + 1]
    if (!isCardText(first) || !isCardText(second)) {
      if (first) result.push(first)
      i++
      continue
    }
    const titled = Boolean(second.heading)
    const run: TextSectionBlock[] = [first]
    // A lone button between two items of a list goes after it instead of cutting it in two
    const buttons: ContentBlock[] = []
    let end = i + 1
    for (let block = blocks[end]; block; block = blocks[end]) {
      const after = blocks[end + 1]
      if (isCardText(block) && Boolean(block.heading) === titled) run.push(block)
      else if (!titled && block.type === 'cta' && !block.subheading && isCardText(after) && !after.heading) buttons.push(block)
      else break
      end++
    }
    if (run.length < MIN_RUN || (titled && !first.heading)) {
      result.push(first)
      i++
      continue
    }
    // One photo per step, kept in a gallery just above them
    const gallery = result.at(-1)
    const photos = titled && gallery?.type === 'image_gallery' && gallery.images.length === run.length ? gallery : undefined
    if (photos) result.pop()
    const heading = titled ? photos?.heading : first.heading
    const features = run.map(({ heading: title, body }, at): Feature => {
      const imageUrl = photos?.images[at]?.url
      return { title: titled ? (title ?? '') : '', description: body, ...(imageUrl && { imageUrl, ...(isGraphic(imageUrl) && { isGraphic: true }) }) }
    })
    const stated = /\b(\d+)[\s-]steps?\b/i.exec(heading ?? '')?.[1]
    result.push({ type: 'feature_grid', ...(heading && { heading }), features, ...(Number(stated) === run.length && { numbered: true }) }, ...buttons)
    i = end
  }
  return result
}

/** A button that repeats the heading of the text above it is that text's button. */
const withButtonsJoined = (blocks: readonly ContentBlock[]): ContentBlock[] =>
  blocks.reduce<ContentBlock[]>((result, block) => {
    const text = result.at(-1)
    if (block.type !== 'cta' || block.subheading || text?.type !== 'text_section' || text.heading !== block.heading) return [...result, block]
    return [...result.slice(0, -1), { ...block, subheading: text.body }]
  }, [])

/** A grid with no heading right after another grid is its next row. */
const withGridRowsJoined = (blocks: readonly ContentBlock[]): ContentBlock[] =>
  blocks.reduce<ContentBlock[]>((result, block) => {
    const previous = result.at(-1)
    if (previous?.type !== 'feature_grid' || block.type !== 'feature_grid' || block.heading || previous.numbered) return [...result, block]
    return [...result.slice(0, -1), { ...previous, features: [...previous.features, ...block.features] }]
  }, [])

export const tidyBlocks = (schema: SiteSchema): SiteSchema => {
  const root = unwrapWaybackUrl(schema.rootUrl)
  const photos = new Set((schema.images ?? []).filter((image) => image.kind === 'photo').map((image) => imageKey(image.url)))
  const routes = new Set(schema.pages.map((page) => routePathOf(page.url, root)))
  const heroKey = schema.heroImageUrl && imageKey(schema.heroImageUrl)

  /** Links to the old site's pages become this site's routes; files and other sites keep their address. */
  const localLink = (url: string): string => {
    const target = unwrapWaybackUrl(url)
    if (!URL.canParse(target, root) || new URL(target, root).origin !== new URL(root).origin) return target
    const route = routePathOf(target, root)
    return routes.has(route) ? `${route}${new URL(target, root).hash}` : target
  }
  const navLabels = new Map(schema.nav.flatMap((item) => [item, ...(item.children ?? [])]).map(({ label, url }) => [localLink(url), label]))
  const card = ({ iconUrl, url, description, ...feature }: Feature): Feature => ({
    ...feature,
    description: LINK_WORDS.test(description.trim()) ? '' : description,
    ...(url && { url: localLink(url) }),
    // Old sites put a photo where an icon goes; at 32px it says nothing
    ...(iconUrl && (photos.has(imageKey(iconUrl)) ? { imageUrl: iconUrl } : { iconUrl })),
  })
  const tidyBlock = (block: ContentBlock, pageRoute: string): ContentBlock => {
    if (block.type === 'hero' || block.type === 'cta') {
      if (block.ctaUrl === undefined) return block
      const ctaUrl = localLink(block.ctaUrl)
      // A title band's button to its own page, or home, goes nowhere useful
      if (block.type === 'hero' && (ctaUrl === pageRoute || (block.compact && ctaUrl === '/'))) return { ...block, ctaText: undefined, ctaUrl: undefined }
      // "Click here" takes the menu's name for the page it opens
      const label = LINK_WORDS.test(block.ctaText?.trim() ?? '') ? navLabels.get(ctaUrl) : undefined
      return { ...block, ctaUrl, ...(label && { ctaText: label }) }
    }
    if (block.type === 'feature_grid') return { ...block, features: block.features.map(card) }
    if (block.type !== 'image_gallery') return block
    // The hero already shows its photo
    const images = block.images.filter((image) => imageKey(image.url) !== heroKey)
    return images.length >= 2 ? { ...block, images } : block
  }
  const tidyPage = (page: PageSchema): PageSchema => ({
    ...page,
    blocks: withGridRowsJoined(withButtonsJoined(withRunsAsCards(withLineInHeader(withoutHeroRepeats(withOneHero(page.blocks))), (url) => isGraphicUrl(url, schema.images)))).map((block) => tidyBlock(block, routePathOf(page.url, root))),
  })
  return { ...schema, pages: schema.pages.map(tidyPage) }
}
