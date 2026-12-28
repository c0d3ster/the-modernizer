import { describe, expect, it } from 'vitest'

import { PageArchetype } from './page.js'
import { rootedSchema } from './rooted-schema.js'
import type { SiteSchema } from './site.js'

const site = (rootUrl: string, urls: string[]): SiteSchema => ({
  rootUrl,
  siteName: 'Shop',
  brandColors: { primary: '#112233' },
  nav: urls.map((url) => ({ label: 'Page', url })),
  images: [{ url: 'https://me.github.io/shop/van.jpg', kind: 'photo', pageUrl: urls[0] ?? rootUrl, order: 0 }],
  pages: urls.map((url) => ({ url, title: 'Page', archetype: PageArchetype.Generic, blocks: [{ type: 'cta', heading: 'Hi', ctaText: 'About', ctaUrl: '/shop/about#team' }] })),
})

describe('rootedSchema', () => {
  it('moves a site in a folder to the root, links and all, but not its images', () => {
    const rooted = rootedSchema(site('https://me.github.io/shop', ['https://me.github.io/shop', 'https://me.github.io/shop/about/']))
    expect(rooted.rootUrl).toBe('https://me.github.io/')
    expect(rooted.pages.map((p) => p.url)).toEqual(['https://me.github.io/', 'https://me.github.io/about'])
    expect(rooted.nav[1]?.url).toBe('https://me.github.io/about')
    expect(rooted.pages[0]?.blocks[0]).toMatchObject({ ctaUrl: 'https://me.github.io/about#team' })
    expect(rooted.images?.[0]).toMatchObject({ url: 'https://me.github.io/shop/van.jpg', pageUrl: 'https://me.github.io/' })
  })

  it('leaves a site alone when its root only redirects to a page', () => {
    const redirected = site('https://a.test/home', ['https://a.test/home', 'https://a.test/about'])
    expect(rootedSchema(redirected)).toBe(redirected)
  })
})
