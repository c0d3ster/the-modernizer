import type { MenuBlock, SiteSchema } from '@modernizer/schema'
import { verticalOf } from '@modernizer/design-guide'
import { homePageOf, urlToRoutePath } from './route-utils.js'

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

// Priced, but nobody picks a restaurant for its tortillas and fountain drinks. Matched on the whole
// category name, so "Dinner Plates (with two sides)" and "Espresso Drinks" are not filler.
const SIDE_CATEGORY = /^(?:(?:kids?|extra|side)\s+)?(?:sides?|side dishes|add-?ons?|extras?)$/
const DRINK_CATEGORY = /^(?:(?:soft|fountain|cold|hot|bottled|canned)\s+)?(?:drinks?|beverages?|sodas?)$/

const categoryKey = (name: string): string => name.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()

const isFiller = (name: string, vertical: string): boolean => {
  const key = categoryKey(name)
  return SIDE_CATEGORY.test(key) || (vertical !== 'cafe' && DRINK_CATEGORY.test(key))
}

// "Latte (Hot)" and "Latte (Iced)" are one favorite
const itemKey = (name: string): string =>
  name.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\b(?:hot|iced)\b/g, ' ').replace(/\s+/g, ' ').trim()

const roundRobin = (pools: readonly MenuItem[][]): MenuItem[] =>
  Array.from({ length: Math.max(0, ...pools.map((p) => p.length)) }, (_, round) =>
    pools.flatMap((pool) => pool[round] ?? [])
  ).flat()

const topUp = (lists: readonly MenuItem[][]): MenuItem[] => {
  const seen = new Set<string>()
  return lists.flat().filter((i) => {
    const key = itemKey(i.name)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Up to six real menu items to feature on the home page, so a cafe's or restaurant's home shows
 * what it sells (name, price, photo if any) instead of a grid of unlabeled photos. Items the home
 * page already names come first, then photographed ones, then the other dishes, each taken
 * round-robin across categories so drinks and food both show up, and no item twice. Many menus have
 * no photos at all; then priced dishes stand alone. The menu must be on an inner page: a menu that
 * only lives on the home page has nowhere to link "See the full menu" to.
 */
export const menuFavorites = (schema: SiteSchema): MenuFavorites | undefined => {
  const home = homePageOf(schema)
  const vertical = verticalOf(schema)
  const featuredTitles = new Set(
    home?.blocks.flatMap((b) => (b.type === 'feature_grid' ? b.features.map((f) => f.title.trim().toLowerCase()) : []))
  )
  for (const page of schema.pages) {
    if (page === home || urlToRoutePath(page.url, schema.rootUrl) === '/') continue
    const menu = page.blocks.find((b): b is MenuBlock => b.type === 'menu')
    if (!menu) continue
    const priced = menu.categories.map((c) => ({ ...c, items: c.items.filter(hasRealPrice) }))
    const named = priced.flatMap((c) => c.items.filter((i) => featuredTitles.has(i.name.trim().toLowerCase())))
    const photographed = roundRobin(priced.map((c) => c.items.filter((i) => i.imageUrl)))
    const dishes = roundRobin(priced.filter((c) => !isFiller(c.name, vertical)).map((c) => c.items))
    const picked = topUp([named, photographed, dishes])
    // Filtering can leave a menu of nothing but "sides" and drinks: feature those over nothing
    const items = (picked.length >= MIN_FAVORITES ? picked : topUp([named, photographed, roundRobin(priced.map((c) => c.items))])).slice(0, FAVORITES)
    if (items.length >= MIN_FAVORITES) return { menuPath: urlToRoutePath(page.url, schema.rootUrl), items }
  }
  return undefined
}
