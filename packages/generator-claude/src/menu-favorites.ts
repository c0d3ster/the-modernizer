import type { MenuBlock, SiteSchema } from '@modernizer/schema'
import { urlToRoutePath } from './route-utils.js'

type MenuItem = MenuBlock['categories'][number]['items'][number]

export interface MenuFavorites {
  /** Local route of the page that holds the full menu */
  menuPath: string
  items: MenuItem[]
}

const FAVORITES = 6
const MIN_FAVORITES = 3

// A "$0.00" price is the vendor's placeholder for "ask at the counter", not something to feature
const hasRealPrice = (item: MenuItem): boolean => /[1-9]/.test(item.price)

// Priced, but nobody picks a restaurant for its tortillas and fountain drinks
const FILLER_CATEGORY = /\bsides?\b|beverage|drinks?\b|soda|add-?ons?|extras?\b/i

const roundRobin = (pools: readonly MenuItem[][]): MenuItem[] =>
  Array.from({ length: Math.max(0, ...pools.map((p) => p.length)) }, (_, round) =>
    pools.flatMap((pool) => pool[round] ?? [])
  ).flat()

/**
 * Up to six real menu items to feature on the home page, so a cafe's or restaurant's home shows
 * what it sells (name, price, photo if any) instead of a grid of unlabeled photos. Items the home
 * page already names come first, then photographed ones, taken round-robin across categories so
 * drinks and food both show up. Many menus have no photos at all; then priced dishes stand alone.
 */
export const menuFavorites = (schema: SiteSchema): MenuFavorites | undefined => {
  const home = schema.pages.find((p) => urlToRoutePath(p.url, schema.rootUrl) === '/')
  const featuredTitles = new Set(
    home?.blocks.flatMap((b) => (b.type === 'feature_grid' ? b.features.map((f) => f.title.trim().toLowerCase()) : []))
  )
  for (const page of schema.pages) {
    const menu = page.blocks.find((b): b is MenuBlock => b.type === 'menu')
    if (!menu) continue
    const priced = menu.categories.map((c) => ({ ...c, items: c.items.filter(hasRealPrice) }))
    const named = priced.flatMap((c) => c.items.filter((i) => featuredTitles.has(i.name.trim().toLowerCase())))
    const photographed = roundRobin(priced.map((c) => c.items.filter((i) => i.imageUrl)))
    const dishes = roundRobin(priced.filter((c) => !FILLER_CATEGORY.test(c.name)).map((c) => c.items))
    const items = [named, photographed, dishes].find((list) => list.length >= MIN_FAVORITES)?.slice(0, FAVORITES)
    if (items) return { menuPath: urlToRoutePath(page.url, schema.rootUrl), items }
  }
  return undefined
}
