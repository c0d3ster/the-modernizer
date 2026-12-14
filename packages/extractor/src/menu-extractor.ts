import * as cheerio from 'cheerio'
import type { MenuBlock } from '@modernizer/schema'

type MenuCategory = MenuBlock['categories'][number]
type MenuItem = MenuCategory['items'][number]

export interface MenuExtractOptions {
  /** Ordering vendor from discovery's inspection (`features.ordering`), which picks the extractor */
  vendor: string
  /** Order button target. The vendor's own page isn't used: it often lives on the client's domain. */
  orderUrl?: string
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
const menufyCategories = (rawHtml: string): MenuCategory[] => {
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
      const imageUrl = clean(card.attr('item-image-url'))
      return [{ name: itemName, price, ...(description && { description }), ...(imageUrl && { imageUrl }) }]
    })
    if (items.length === 0) return []
    const description = clean(category.find('.category-description').first().text())
    return [{ name, ...(description && { description }), items }]
  })
}

// One deterministic extractor per ordering vendor. Other sources (schema.org Menu, the LLM pass) come later.
const MENU_EXTRACTORS: Readonly<Record<string, (rawHtml: string) => MenuCategory[]>> = {
  Menufy: menufyCategories,
}

/** A menu block from a page's rendered HTML, or null when the vendor has no extractor or the page has no menu. */
export const extractMenu = (rawHtml: string, { vendor, orderUrl }: MenuExtractOptions): MenuBlock | null => {
  const extractor = MENU_EXTRACTORS[vendor]
  if (!extractor) return null
  const categories = extractor(rawHtml)
  if (categories.length === 0) return null
  return { type: 'menu', ...(orderUrl && { orderUrl }), categories }
}
