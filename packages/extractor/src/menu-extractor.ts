import * as cheerio from 'cheerio'
import { PageArchetype } from '@modernizer/schema'
import type { ContentBlock, MenuBlock } from '@modernizer/schema'

type MenuCategory = MenuBlock['categories'][number]
type MenuItem = MenuCategory['items'][number]

export interface MenuExtractOptions {
  /** Ordering vendor from discovery's inspection (`features.ordering`), which picks the extractor */
  vendor: string
  /** Order button target. The vendor's own page isn't used: it often lives on the client's domain. */
  orderUrl?: string
  /** The page's URL, to resolve relative and protocol-relative image URLs */
  pageUrl?: string
}

const absoluteUrl = (src: string | undefined, pageUrl: string | undefined): string | undefined => {
  if (!src) return undefined
  try {
    const url = pageUrl ? new URL(src, pageUrl) : new URL(src)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

const clean = (value: string | undefined): string | undefined => value?.replace(/\s+/g, ' ').trim() || undefined

// Menufy keeps the real price in an attribute even when the card reads "Out of Stock";
// `item-price-upgrades` is what adds the "+" for options that change the price.
const menufyPrice = (price: string | undefined, upgrades: boolean, shown: string | undefined): string | undefined => {
  const amount = Number(price)
  if (price && Number.isFinite(amount)) return `$${amount.toFixed(2)}${upgrades ? '+' : ''}`
  return shown?.startsWith('$') ? shown : undefined
}

// Reads the browser-rendered Menufy menu (`<new-menufy-category>` / `<new-menufy-item-card>`).
// Static HTML has none of it: Menufy fills the page from its API after load.
const menufyCategories = (rawHtml: string, pageUrl?: string): MenuCategory[] => {
  const $ = cheerio.load(rawHtml)
  return $('new-menufy-category').toArray().flatMap((categoryEl): MenuCategory[] => {
    const category = $(categoryEl)
    const name = clean(category.find('.category-name').first().text())
    if (!name) return []
    const items = category.find('new-menufy-item-card').toArray().flatMap((cardEl): MenuItem[] => {
      const card = $(cardEl)
      const itemName = clean(card.attr('item-name')) ?? clean(card.find('.item-name').first().text())
      const price = menufyPrice(card.attr('item-price'), card.attr('item-price-upgrades') === 'true', clean(card.find('.item-price').first().text()))
      if (!itemName || !price) return []
      const description = clean(card.attr('item-description')) ?? clean(card.find('.item-description').first().text())
      const imageUrl = absoluteUrl(clean(card.attr('item-image-url')), pageUrl)
      return [{ name: itemName, price, ...(description && { description }), ...(imageUrl && { imageUrl }) }]
    })
    if (items.length === 0) return []
    const description = clean(category.find('.category-description').first().text())
    return [{ name, ...(description && { description }), items }]
  })
}

// One deterministic extractor per ordering vendor. Other sources (schema.org Menu, the LLM pass) come later.
const MENU_EXTRACTORS: Readonly<Record<string, (rawHtml: string, pageUrl?: string) => MenuCategory[]>> = {
  Menufy: menufyCategories,
}

// Each vendor's menu markup, removed before the page's other content is classified so the menu
// isn't classified a second time as generic sections
// The vendor's ordering controls go with the menu: otherwise its cart, order-type picker and
// announcement bar come through as raw-HTML sections. Only named controls are removed, never
// containers: on a rendered Menufy page `cart-context` and `main#ordering-main-content` wrap the
// whole page, and `new-menufy-hero` / `new-menufy-location-info` hold the name and the hours.
const MENU_MARKUP: Readonly<Record<string, string>> = {
  Menufy: [
    'new-menufy-menu',
    'new-menufy-category',
    'new-menufy-item-card',
    'new-menufy-header',
    'new-menufy-footer',
    'new-menufy-icon-legend',
    'menufy-announcement',
    'menufy-order-type-and-time',
    'menufy-coupon-carousel',
    'menufy-cart',
    '#menufy-cart',
    '#ordering-skip-link',
    '#ordering-cart-status',
    '#expand-all-btn',
    'cart-context > .fixed-bottom',
    'cart-context > .modal',
  ].join(', '),
}

/** The page's HTML without the vendor's menu and ordering controls (unchanged for a vendor with no extractor). */
export const withoutMenuMarkup = (html: string, vendor: string): string => {
  const selector = MENU_MARKUP[vendor]
  if (!selector) return html
  const $ = cheerio.load(html)
  $(selector).remove()
  return $.html()
}

/**
 * A page that carries a vendor menu. The site's Menu page (one per site, never the home page)
 * gets a compact "Menu" hero in place of a leading hero of its own, keeps the rest of its content
 * (hours, a catering band) and then the menu. Any other page keeps its title, type and content
 * with the menu added at the end.
 */
export const withMenu = (
  classified: { archetype: PageArchetype; blocks: ContentBlock[] },
  menu: MenuBlock,
  asMenuPage: boolean
): { archetype: PageArchetype; blocks: ContentBlock[]; menuPage: boolean } => {
  if (!asMenuPage) return { ...classified, blocks: [...classified.blocks, menu], menuPage: false }
  const content = classified.blocks[0]?.type === 'hero' ? classified.blocks.slice(1) : classified.blocks
  return { archetype: PageArchetype.Generic, blocks: [{ type: 'hero', heading: 'Menu', compact: true }, ...content, menu], menuPage: true }
}

/** A menu block from a page's rendered HTML, or null when the vendor has no extractor or the page has no menu. */
export const extractMenu = (rawHtml: string, { vendor, orderUrl, pageUrl }: MenuExtractOptions): MenuBlock | null => {
  const extractor = MENU_EXTRACTORS[vendor]
  if (!extractor) return null
  const categories = extractor(rawHtml, pageUrl)
  if (categories.length === 0) return null
  return { type: 'menu', ...(orderUrl && { orderUrl }), categories }
}
