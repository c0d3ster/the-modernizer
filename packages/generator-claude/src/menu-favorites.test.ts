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
    expect(favorites?.items.map((i) => i.name)).toEqual(['Latte', 'Cookies', 'Sweet Potato Biscuit', 'Mocha', 'Breve'])
  })

  it('falls back to priced dishes when the menu has no photos, skipping sides and drinks', () => {
    const plain: MenuBlock = { type: 'menu', categories: [
      { name: 'Tacos', items: [item('Al Pastor', '$5'), item('Carnitas', '$5')] },
      { name: 'Sides', items: [item('Rice', '$6')] },
      { name: 'Plates', items: [item('Arrachera', '$24')] },
      { name: 'Beverages', items: [item('Jarritos', '$4')] },
    ] }
    expect(menuFavorites({ ...site([plain]), vertical: 'restaurant' })?.items.map((i) => i.name)).toEqual(['Al Pastor', 'Arrachera', 'Carnitas'])
  })

  it('puts the dishes the home page already features first and tops up with the rest', () => {
    const schema = site([menu])
    const features = ['Breve', 'Cookies', 'Sweet Potato Biscuit'].map((title) => ({ title, description: '' }))
    schema.pages[0]?.blocks.push({ type: 'feature_grid', features })
    expect(menuFavorites(schema)?.items.map((i) => i.name)).toEqual(['Breve', 'Cookies', 'Sweet Potato Biscuit', 'Latte', 'Mocha'])
  })

  it('returns nothing without a menu', () => {
    expect(menuFavorites(site([]))).toBeUndefined()
  })

  it('lists an item once even when it is under Popular and its own category', () => {
    const popular: MenuBlock = { type: 'menu', categories: [
      { name: 'Popular', items: [item('Latte', '$5', 'latte.png'), item('Mocha', '$5', 'mocha.png')] },
      { name: 'Espresso', items: [item('Latte', '$5', 'latte.png'), item('Mocha', '$5', 'mocha.png'), item('Cortado', '$4')] },
      { name: 'Tea', items: [item('Latte (Hot)', '$5'), item('Latte (Iced)', '$5')] },
    ] }
    expect(menuFavorites(site([popular]))?.items.map((i) => i.name)).toEqual(['Latte', 'Mocha', 'Cortado'])
  })

  it('keeps a cafe\'s espresso drinks and a restaurant\'s dinner plates, whose names only contain a filler word', () => {
    const espresso: MenuBlock = { type: 'menu', categories: [{ name: 'Espresso Drinks', items: [item('Latte', '$5'), item('Mocha', '$5'), item('Cortado', '$4')] }] }
    expect(menuFavorites(site([espresso]))?.items).toHaveLength(3)
    const plates: MenuBlock = { type: 'menu', categories: [{ name: 'Dinner Plates (with two sides)', items: [item('Ribeye', '$30'), item('Salmon', '$26'), item('Pork Chop', '$24')] }] }
    expect(menuFavorites({ ...site([plates]), vertical: 'restaurant' })?.items).toHaveLength(3)
  })

  it('features drinks for a cafe whose category is just "Drinks"', () => {
    const drinks: MenuBlock = { type: 'menu', categories: [{ name: 'Drinks', items: [item('Latte', '$5'), item('Mocha', '$5'), item('Cortado', '$4')] }] }
    expect(menuFavorites({ ...site([drinks]), vertical: 'cafe' })?.items).toHaveLength(3)
  })

  it('falls back to every priced item when filtering leaves fewer than three', () => {
    const mostlyFiller: MenuBlock = { type: 'menu', categories: [
      { name: 'Plates', items: [item('Arrachera', '$24')] },
      { name: 'Sides', items: [item('Rice', '$6'), item('Beans', '$6')] },
      { name: 'Beverages', items: [item('Jarritos', '$4')] },
    ] }
    expect(menuFavorites({ ...site([mostlyFiller]), vertical: 'restaurant' })?.items.map((i) => i.name)).toEqual(['Arrachera', 'Rice', 'Jarritos', 'Beans'])
  })

  it('prefers an inner page and offers nothing when the only menu is on the home page', () => {
    const schema = site([])
    schema.pages[0]?.blocks.push(menu)
    expect(menuFavorites(schema)).toBeUndefined()
    schema.pages.push({ url: 'https://example.com/menu', title: 'Menu', archetype: PageArchetype.Generic, blocks: [menu] })
    expect(menuFavorites(schema)?.menuPath).toBe('/menu')
  })

  it('treats the page at the root URL\'s own route as home', () => {
    const schema: SiteSchema = { ...site([]), rootUrl: 'https://example.com/home', pages: [{ url: 'https://example.com/home', title: 'Home', archetype: PageArchetype.Home, blocks: [menu] }] }
    expect(menuFavorites(schema)).toBeUndefined()
  })
})
