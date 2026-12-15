import { describe, expect, it } from 'vitest'
import { PageArchetype, type ContentBlock } from '@modernizer/schema'
import { resolvePrimaryAction, telHref } from './primary-action.js'
import { VERTICAL_PROFILES } from './verticals.js'

const pages = (...blocks: ContentBlock[]) => [{ url: 'https://example.com/', title: 'Home', archetype: PageArchetype.Home, blocks }]
const pageAt = (path: string, ...blocks: ContentBlock[]) => ({ url: `https://example.com${path}`, title: path, archetype: PageArchetype.Generic, blocks })
const text = (body: string): ContentBlock => ({ type: 'text_section', body })
const restaurant = { profile: VERTICAL_PROFILES.restaurant, phone: '(540) 555-0100' }

describe('resolvePrimaryAction for a restaurant', () => {
  it('offers reservations when there is a page for them', () => {
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(), paths: ['/menu', '/reservations'] })).toEqual({ text: 'Make a reservation', url: '/reservations' })
  })

  it('sends reservations to the contact page when the content mentions them', () => {
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(text('Reservations recommended.')), paths: ['/menu', '/contact'] })).toEqual({ text: 'Make a reservation', url: '/contact' })
  })

  it('never offers reservations the site does not mention or turns down', () => {
    const menu = { text: 'See the menu', url: '/menu' }
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(text('All rights reserved.')), paths: ['/menu', '/visit'] })).toEqual(menu)
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(text('We do not take reservations.')), paths: ['/menu', '/visit'] })).toEqual(menu)
  })

  it('prefers online ordering, then the menu, then a call', () => {
    const menu: ContentBlock = { type: 'menu', orderUrl: 'https://order.example.com', categories: [] }
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(menu), paths: ['/menu'] })).toEqual({ text: 'Order online', url: 'https://order.example.com' })
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(), paths: ['/visit'] })).toEqual({ text: 'Call now', url: 'tel:5405550100' })
  })
})

describe('resolvePrimaryAction for other verticals', () => {
  it('uses the contact page for a service business, and a call without one', () => {
    const profile = VERTICAL_PROFILES['home-services']
    expect(resolvePrimaryAction({ profile, pages: pages(), paths: ['/contact'] })).toEqual({ text: 'Schedule service', url: '/contact' })
    expect(resolvePrimaryAction({ profile, pages: pages(), paths: [], phone: '540-555-0100' })?.url).toBe('tel:5405550100')
    expect(resolvePrimaryAction({ profile, pages: pages(), paths: [] })).toBeNull()
  })
})

describe('reservation mentions', () => {
  const offered = { text: 'Make a reservation', url: '/contact' }
  const paths = ['/menu', '/contact']
  const resolve = (...blocks: ContentBlock[]) => resolvePrimaryAction({ ...restaurant, pages: pages(...blocks), paths })

  it('reads a negation after the word as a refusal', () => {
    expect(resolve(text('Reservations are not accepted.'))?.text).toBe('See the menu')
    expect(resolve(text("Reservations aren't taken, walk in any time."))?.text).toBe('See the menu')
  })

  it('does not take a menu item for a reservation', () => {
    const bar: ContentBlock = { type: 'menu', categories: [{ name: 'Cocktails', items: [{ name: 'Woodford Reserve Old Fashioned', price: '$12' }] }] }
    expect(resolve(bar)?.text).toBe('See the menu')
    expect(resolve(text('Reserve a table for the weekend.'))).toEqual(offered)
  })

  it('is not cancelled by an unrelated negative nearby', () => {
    expect(resolve(text("Don't wait, reserve your table today."))).toEqual(offered)
    expect(resolve(text('We do not accept checks, reservations recommended.'))).toEqual(offered)
  })

  it('judges each mention on its own', () => {
    expect(resolve(text('We do not take reservations at lunch.'), text('Reservations are recommended for dinner.'))).toEqual(offered)
  })
})

describe('reservation and order links', () => {
  it('uses an external booking link from the nav', () => {
    const nav = [{ label: 'Book', url: 'https://www.opentable.com/r/antica' }]
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(text('Reservations recommended.')), paths: ['/menu', '/contact'], nav })).toEqual({ text: 'Make a reservation', url: 'https://www.opentable.com/r/antica' })
  })

  it('uses a reservation link from a hero or call-to-action block', () => {
    const cta: ContentBlock = { type: 'cta', heading: 'Join us', ctaText: 'Reserve a table', ctaUrl: 'https://resy.com/cities/ric/antica' }
    expect(resolvePrimaryAction({ ...restaurant, pages: pages(cta), paths: ['/menu'] })?.url).toBe('https://resy.com/cities/ric/antica')
  })

  it('sends a cafe to a known ordering link, then an order page, then the menu', () => {
    const cafe = { profile: VERTICAL_PROFILES.cafe }
    const nav = [{ label: 'Order online', url: 'https://order.toasttab.com/online/cafe' }]
    expect(resolvePrimaryAction({ ...cafe, pages: pages(), paths: ['/menu', '/order'], nav })).toEqual({ text: 'Order online', url: 'https://order.toasttab.com/online/cafe' })
    expect(resolvePrimaryAction({ ...cafe, pages: pages(), paths: ['/menu', '/order-online'] })).toEqual({ text: 'Order online', url: '/order-online' })
    expect(resolvePrimaryAction({ ...cafe, pages: pages(), paths: ['/menu'] })).toEqual({ text: 'See the menu', url: '/menu' })
  })

  it('finds the menu by its blocks, not its URL', () => {
    const cafe = { profile: VERTICAL_PROFILES.cafe }
    const menu: ContentBlock = { type: 'menu', categories: [{ name: 'Coffee', items: [{ name: 'Latte', price: '$4' }] }] }
    expect(resolvePrimaryAction({ ...cafe, pages: [...pages(), pageAt('/food', menu)], paths: ['/food', '/about'] })).toEqual({ text: 'See the menu', url: '/food' })
  })

  it('calls an order page that only lists items a menu', () => {
    const cafe = { profile: VERTICAL_PROFILES.cafe }
    const menu: ContentBlock = { type: 'menu', categories: [{ name: 'Coffee', items: [{ name: 'Latte', price: '$4' }] }] }
    expect(resolvePrimaryAction({ ...cafe, pages: [...pages(), pageAt('/order', menu)], paths: ['/order'] })).toEqual({ text: 'See the menu', url: '/order' })
  })

  it('does not link to the home page for a menu that lives there', () => {
    const cafe = { profile: VERTICAL_PROFILES.cafe, phone: '540-555-0100' }
    const menu: ContentBlock = { type: 'menu', categories: [{ name: 'Coffee', items: [{ name: 'Latte', price: '$4' }] }] }
    expect(resolvePrimaryAction({ ...cafe, pages: pages(menu), paths: ['/about'] })?.text).toBe('Call now')
  })
})

describe('page matching', () => {
  const dental = VERTICAL_PROFILES.dental
  it('matches whole words and skips blog posts', () => {
    expect(resolvePrimaryAction({ profile: dental, pages: pages(), paths: ['/blog/best-kids-books', '/books'] })).toBeNull()
    expect(resolvePrimaryAction({ profile: dental, pages: pages(), paths: ['/blog/book-your-cleaning', '/contact'] })?.url).toBe('/contact')
  })

  it('prefers a short top-level path over a deeper earlier one', () => {
    expect(resolvePrimaryAction({ profile: dental, pages: pages(), paths: ['/patients/forms/appointment-prep', '/appointments'] })?.url).toBe('/appointments')
  })
})

describe('telHref', () => {
  it('takes the first number and keeps an extension', () => {
    expect(telHref('(540) 555-0100 ext. 12')).toBe('tel:5405550100;ext=12')
    expect(telHref('540-555-0100 / 540-555-0199')).toBe('tel:5405550100')
    expect(telHref('540.555.0100 or 540.555.0199')).toBe('tel:5405550100')
    expect(telHref('+1 (540) 555-0100')).toBe('tel:+15405550100')
    expect(telHref('(540) 555-0100')).toBe('tel:5405550100')
  })
})
