import { describe, expect, it } from 'vitest'
import { PageArchetype, type MenuBlock, type SiteSchema } from '@modernizer/schema'
import { menuFavorites } from './menu-favorites.js'

const item = (name: string, price: string, imageUrl?: string): MenuBlock['categories'][number]['items'][number] => ({ name, price, imageUrl })

const menu: MenuBlock = {
  type: 'menu',
  categories: [
    { name: 'Espresso', items: [item('Latte', '$5.04+', 'latte.png'), item('Breve', '$6.18+'), item('Mocha', '$5.50', 'mocha.png')] },
    { name: 'Baked Goods', items: [item('Quick Breads', '$0.00', 'bread.png'), item('Cookies', '$3.24+', 'cookies.png')] },
    { name: 'Biscuits', items: [item('Sweet Potato Biscuit', '$4.10+', 'biscuit.png')] },
  ],
}

const site = (blocks: SiteSchema['pages'][number]['blocks']): SiteSchema => ({
  rootUrl: 'https://example.com/',
  siteName: 'Example Cafe',
  brandColors: { primary: '#680818' },
  nav: [],
  pages: [
    { url: 'https://example.com/', title: 'Home', archetype: PageArchetype.Home, blocks: [] },
    { url: 'https://example.com/order', title: 'Menu', archetype: PageArchetype.Generic, blocks },
  ],
})

describe('menuFavorites', () => {
  it('takes photographed, priced items across categories', () => {
    const favorites = menuFavorites(site([menu]))
    expect(favorites?.menuPath).toBe('/order')
    expect(favorites?.items.map((i) => i.name)).toEqual(['Latte', 'Cookies', 'Sweet Potato Biscuit', 'Mocha'])
  })

  it('returns nothing without a menu', () => {
    expect(menuFavorites(site([]))).toBeUndefined()
  })
})
