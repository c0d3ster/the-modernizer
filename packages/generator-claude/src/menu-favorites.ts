import type { MenuBlock, SiteSchema } from '@modernizer/schema'
import { urlToRoutePath } from './route-utils.js'

type MenuItem = MenuBlock['categories'][number]['items'][number]

export interface MenuFavorites {
  /** Local route of the page that holds the full menu */
  menuPath: string
  items: MenuItem[]
}

const FAVORITES = 6

// A "$0.00" price is the vendor's placeholder for "ask at the counter", not something to feature
const hasRealPrice = (item: MenuItem): boolean => /[1-9]/.test(item.price)

/**
 * Up to six real menu items to feature on the home page, so a cafe's or restaurant's home shows
 * what it sells (photo, name, price) instead of a grid of unlabeled photos. Items with a photo
 * and a real price only, taken round-robin across categories so drinks and food both show up.
 */
export const menuFavorites = (schema: SiteSchema): MenuFavorites | undefined => {
  for (const page of schema.pages) {
    const menu = page.blocks.find((b): b is MenuBlock => b.type === 'menu')
    if (!menu) continue
    const pools = menu.categories.map((c) => c.items.filter((i) => i.imageUrl && hasRealPrice(i)))
    const items: MenuItem[] = []
    for (let round = 0; items.length < FAVORITES && pools.some((p) => p.length > round); round++) {
      for (const pool of pools) {
        const item = pool[round]
        if (item && items.length < FAVORITES) items.push(item)
      }
    }
    if (items.length >= 3) return { menuPath: urlToRoutePath(page.url, schema.rootUrl), items }
  }
  return undefined
}
