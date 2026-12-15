import { describe, expect, it } from 'vitest'
import { PageArchetype, type ContentBlock } from '@modernizer/schema'
import { resolvePrimaryAction } from './primary-action.js'
import { VERTICAL_PROFILES } from './verticals.js'

const pages = (...blocks: ContentBlock[]) => [{ url: 'https://example.com/', title: 'Home', archetype: PageArchetype.Home, blocks }]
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
