import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as cheerio from 'cheerio'
import { describe, expect, it } from 'vitest'
import { PageArchetype, menuBlockSchema } from '@modernizer/schema'
import type { CrawlResult } from '@modernizer/schema'

import { extractMenu, withMenu, withoutMenuMarkup } from './menu-extractor.js'

// Hand-written copy of the markup Menufy renders, trimmed to what the extractor reads
const card = (attrs: string, shownPrice: string, description = ''): string => `
  <new-menufy-item-card class="col-12" ${attrs}><div slot="item-card-slot" class="item-wrapper">
    <h3 class="item-name"><a class="item-action"><span>ignored</span></a></h3>
    <div class="item-description">${description}</div>
    <div class="item-price"><span>${shownPrice}</span></div>
  </div></new-menufy-item-card>`

const SYNTHETIC = `<new-menufy-menu><div id="categories">
  <new-menufy-category><div slot="slot-id">
    <div class="categoryHeading"><h2 class="category-name">Espresso </h2><div class="category-description"></div></div>
    <div class="category-items-container">
      ${card('item-name="Latte" item-image-url="https://static.hungerrush.com/menufy/latte.png" item-price="5.04" item-price-upgrades="true"', '$5.04+')}
      ${card('item-name="Macchiato" item-image-url="" item-price="5.5" item-price-upgrades="false"', 'Out of Stock', 'Apple (out of stock)')}
    </div>
  </div></new-menufy-category>
  <new-menufy-category><div slot="slot-id">
    <div class="categoryHeading"><h2 class="category-name">Pies</h2><div class="category-description">Baked daily</div></div>
    <div class="category-items-container">${card('item-name="Key Lime Pie 3&quot;" item-price="5.2"', '$5.20')}</div>
  </div></new-menufy-category>
  <new-menufy-category><div slot="slot-id">
    <div class="categoryHeading"><h2 class="category-name">Empty</h2></div>
    <div class="category-items-container"></div>
  </div></new-menufy-category>
</div></new-menufy-menu>`

describe('extractMenu (Menufy markup)', () => {
  it('reads categories, items, prices, descriptions and images', () => {
    expect(extractMenu(SYNTHETIC, { vendor: 'Menufy' })).toEqual({
      type: 'menu',
      categories: [
        {
          name: 'Espresso',
          items: [
            { name: 'Latte', price: '$5.04+', imageUrl: 'https://static.hungerrush.com/menufy/latte.png' },
            // Out of stock today, but still on the menu at its usual price
            { name: 'Macchiato', price: '$5.50', description: 'Apple (out of stock)' },
          ],
        },
        { name: 'Pies', description: 'Baked daily', items: [{ name: 'Key Lime Pie 3"', price: '$5.20' }] },
      ],
    })
  })

  it('carries the order URL it was given', () => {
    expect(extractMenu(SYNTHETIC, { vendor: 'Menufy', orderUrl: 'https://order.example.com' })?.orderUrl).toBe('https://order.example.com')
  })

  it('returns null for a vendor without an extractor or a page without a menu', () => {
    expect(extractMenu(SYNTHETIC, { vendor: 'Toast' })).toBeNull()
    expect(extractMenu('<html><body><h1>Hi</h1></body></html>', { vendor: 'Menufy' })).toBeNull()
  })
})

// Playwright-rendered https://17handscoffee.com/order, captured 2026-12-14. Menufy renders the menu
// in the browser, so the static HTML has none of it. Local only, like the Edgehill fixture.
const FIXTURE = join(import.meta.dirname, '../fixtures/17hands-order.json')
const fixtureHtml = (): string => {
  const [page] = JSON.parse(readFileSync(FIXTURE, 'utf8')) as CrawlResult[]
  return page?.rawHtml ?? ''
}

const CATEGORIES = [
  'Espresso',
  'Beyond Coffee',
  'Cheesecakes',
  'Cakes',
  'Pies',
  'Bars',
  'Protein Coffees 16oz Iced Only',
  'Coffee',
  'Lotus Plant Energy & Bottled Beverages',
  'Baked Goods',
  'Biscuits, Sandwiches & Sides',
  'Retail Coffee & Teas',
  'Quiche Slices (Online Ordering)',
  'Scones (Online Ordering)',
]

describe.skipIf(!existsSync(FIXTURE))('extractMenu (17 Hands fixture)', () => {
  const html = existsSync(FIXTURE) ? fixtureHtml() : ''
  const menu = extractMenu(html, { vendor: 'Menufy' })

  it('reads every category in order, with every item', () => {
    expect(menu).not.toBeNull()
    expect(menu!.categories.map((c) => c.name)).toEqual(CATEGORIES)
    expect(menu!.categories.map((c) => c.items.length)).toEqual([10, 11, 3, 1, 1, 3, 4, 4, 5, 10, 7, 22, 2, 3])
    expect(menuBlockSchema.parse(menu)).toEqual(menu)
  })

  it('prices each item, with "+" where options change the price', () => {
    const find = (name: string): { price: string; description?: string; imageUrl?: string } | undefined =>
      menu!.categories.flatMap((c) => c.items).find((i) => i.name === name)
    expect(find('Latte')).toMatchObject({ price: '$5.04+', imageUrl: expect.stringContaining('static.hungerrush.com/menufy/') })
    expect(find('Puppuccino Dog')).toMatchObject({ price: '$0.93', description: 'Whipped Cream for your furry friend!' })
    expect(find('NY Cheesecake 3" - Classic')?.price).toBe('$6.60')
    expect(find('Crossway Church 5# Coffee')?.price).toBe('$65.00')
    // Out of stock today, but still on the menu at its usual price
    expect(find('Polar Seltzer')?.price).toBe('$1.56')
  })

  it('matches every price the page shows', () => {
    const $ = cheerio.load(html)
    const shown = $('new-menufy-item-card').toArray().map((el) => ({
      name: $(el).attr('item-name'),
      price: $(el).find('.item-price').first().text().trim(),
    })).filter((s) => s.price.startsWith('$'))
    const extracted = new Map(menu!.categories.flatMap((c) => c.items).map((i) => [i.name, i.price]))
    expect(shown.length).toBeGreaterThan(70)
    for (const { name, price } of shown) expect(extracted.get(name!), name).toBe(price)
  })
})

describe('menu pages', () => {
  const MENU = { type: 'menu' as const, categories: [{ name: 'Coffee', items: [{ name: 'Latte', price: '$4.50' }] }] }
  const ABOUT = { type: 'text_section' as const, heading: 'Visit us', body: 'Open daily 7 to 3.' }

  it('resolves relative and protocol-relative item images against the page', () => {
    const html = `<new-menufy-category><div class="category-name">Coffee</div>
      <new-menufy-item-card item-name="Latte" item-price="4.5" item-image-url="//static.hungerrush.com/menufy/latte.png"></new-menufy-item-card>
      <new-menufy-item-card item-name="Mocha" item-price="5" item-image-url="/img/mocha.png"></new-menufy-item-card></new-menufy-category>`
    const items = extractMenu(html, { vendor: 'Menufy', pageUrl: 'https://17handscoffee.com/order' })?.categories[0]?.items
    expect(items?.map((i) => i.imageUrl)).toEqual(['https://static.hungerrush.com/menufy/latte.png', 'https://17handscoffee.com/img/mocha.png'])
  })

  it('removes Menufy\'s ordering controls (cart, order type picker, skip link) with the menu', () => {
    const html = withoutMenuMarkup(
      '<main><h2>Visit us</h2><div id="menufy-cart">Cart $0.00</div><menufy-order-type-and-time>Pickup ASAP</menufy-order-type-and-time><a id="ordering-skip-link">Skip to menu content</a><cart-context><div class="fixed-bottom"><button>View Cart</button></div></cart-context><button id="expand-all-btn">Collapse Menu</button></main>',
      'Menufy'
    )
    expect(html).toContain('Visit us')
    for (const control of ['Cart $0.00', 'Pickup', 'Skip to menu content', 'View Cart', 'Collapse Menu']) expect(html).not.toContain(control)
  })

  it('keeps the page content the ordering app wraps: name, hours and the main container', () => {
    const html = withoutMenuMarkup(
      `<cart-context><main id="ordering-main-content"><new-menufy-hero>17 HANDS COFFEE</new-menufy-hero>
        <new-menufy-location-info>Business Hours Monday - Sunday 7:00 AM - 4:00 PM</new-menufy-location-info>
        <new-menufy-menu><new-menufy-category>Coffee</new-menufy-category></new-menufy-menu></main>
        <div class="fixed-bottom">View Cart</div></cart-context>`,
      'Menufy'
    )
    for (const kept of ['17 HANDS COFFEE', 'Business Hours', 'ordering-main-content']) expect(html).toContain(kept)
    for (const gone of ['Coffee</new-menufy-category>', 'View Cart']) expect(html).not.toContain(gone)
  })

  it('removes the menu markup before the rest of the page is classified', () => {
    const html = withoutMenuMarkup('<main><h2>Visit us</h2><new-menufy-category><b>Coffee</b></new-menufy-category></main>', 'Menufy')
    expect(html).toContain('Visit us')
    expect(html).not.toContain('Coffee')
  })

  it('adds the menu to the end of a page that is not the Menu page, keeping its title and type', () => {
    expect(withMenu({ archetype: PageArchetype.Contact, blocks: [ABOUT] }, MENU, false)).toEqual({ archetype: PageArchetype.Contact, blocks: [ABOUT, MENU], menuPage: false })
  })

  it('gives the Menu page a "Menu" hero in place of its leading hero only, keeping later bands', () => {
    const ownHero = { type: 'hero' as const, heading: '17 HANDS COFFEE' }
    const catering = { type: 'hero' as const, heading: 'Catering available', ctaText: 'Call us', ctaUrl: 'tel:+17576481777' }
    expect(withMenu({ archetype: PageArchetype.Contact, blocks: [ownHero, ABOUT, catering] }, MENU, true)).toEqual({
      archetype: PageArchetype.Generic,
      blocks: [{ type: 'hero', heading: 'Menu', compact: true }, ABOUT, catering, MENU],
      menuPage: true,
    })
    expect(withMenu({ archetype: PageArchetype.Generic, blocks: [] }, MENU, true).blocks).toEqual([{ type: 'hero', heading: 'Menu', compact: true }, MENU])
  })
})
