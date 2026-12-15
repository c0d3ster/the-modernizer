import { describe, expect, it } from 'vitest'
import { PageArchetype, type SiteSchema } from '@modernizer/schema'
import { resolveSiteStyle } from './site-style.js'

const restaurant = (nav: SiteSchema['nav']): SiteSchema => ({
  rootUrl: 'https://example.com/',
  siteName: 'Antica Trattoria',
  vertical: 'restaurant',
  brandColors: { primary: '#7c2d12' },
  nav,
  pages: [
    { url: 'https://example.com/', title: 'Home', archetype: PageArchetype.Home, blocks: [] },
    { url: 'https://example.com/menu', title: 'Menu', archetype: PageArchetype.Generic, blocks: [] },
  ],
})

describe('resolveSiteStyle main action', () => {
  it('uses an external booking link from the nav', () => {
    const style = resolveSiteStyle(restaurant([{ label: 'Reserve', url: 'https://www.opentable.com/r/antica' }]))
    expect(style.primaryAction).toEqual({ text: 'Make a reservation', url: 'https://www.opentable.com/r/antica' })
  })

  it('ignores same-site nav links', () => {
    const style = resolveSiteStyle(restaurant([{ label: 'Reserve', url: 'https://example.com/reserve-now' }]))
    expect(style.primaryAction).toEqual({ text: 'See the menu', url: '/menu' })
  })
})
