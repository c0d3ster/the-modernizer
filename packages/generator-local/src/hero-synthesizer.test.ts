import { describe, it, expect } from 'vitest'
import { PageArchetype } from '@modernizer/schema'
import type { SiteImage, SiteSchema } from '@modernizer/schema'

import { HERO_LEAD_MAX_CHARS, shortenHeroLeads } from './hero-lead.js'
import { synthesizeGallery, synthesizeHero, synthesizePageHeaders } from './hero-synthesizer.js'

const rootUrl = 'https://example.com/'
const photo = (n: number): SiteImage => ({ url: `https://example.com/p${n}.jpg`, kind: 'photo', pageUrl: rootUrl, order: n })

const site = (overrides: Partial<SiteSchema> = {}): SiteSchema => ({
  siteName: 'Acme',
  rootUrl,
  brandColors: { primary: '#225588' },
  nav: [],
  pages: [
    {
      url: rootUrl,
      title: 'Home',
      archetype: PageArchetype.Home,
      blocks: [
        { type: 'hero', heading: 'Welcome', backgroundImageUrl: 'https://example.com/p0.jpg' },
        { type: 'text_section', heading: 'About', body: 'We fix things.' },
        { type: 'cta', heading: 'Call us', ctaText: 'Call', ctaUrl: 'tel:1' },
      ],
    },
  ],
  ...overrides,
})

describe('synthesizeGallery', () => {
  it('adds the site photos before the closing call to action, skipping the hero photo', () => {
    const result = synthesizeGallery(site({ images: [0, 1, 2, 3].map(photo), heroImageUrl: 'https://example.com/p0.jpg' }))
    const blocks = result.pages[0]!.blocks
    expect(blocks.map((b) => b.type)).toEqual(['hero', 'text_section', 'image_gallery', 'cta'])
    const gallery = blocks[2]
    expect(gallery?.type === 'image_gallery' && gallery.images.map((i) => i.url)).toEqual([1, 2, 3].map((n) => `https://example.com/p${n}.jpg`))
  })

  it('leaves the page alone with fewer than three spare photos', () => {
    const schema = site({ images: [0, 1, 2].map(photo) })
    expect(synthesizeGallery(schema)).toBe(schema)
  })
})

describe('synthesizeHero', () => {
  it('uses the chosen hero photo over an og:image that is the logo', () => {
    const base = site({ heroImageUrl: 'https://example.com/team.jpg', logoUrl: 'https://example.com/logo.gif' })
    const schema: SiteSchema = { ...base, pages: [{ ...base.pages[0]!, ogImage: 'https://example.com/logo.gif', blocks: [] }] }
    const hero = synthesizeHero(schema).pages[0]!.blocks[0]
    expect(hero?.type === 'hero' && hero.backgroundImageUrl).toBe('https://example.com/team.jpg')
  })
})

describe('synthesizeHero main action', () => {
  it('replaces a call-only hero button with the main action', () => {
    const base = site()
    const schema: SiteSchema = { ...base, pages: [{ ...base.pages[0]!, blocks: [{ type: 'hero', heading: 'Fast plumbing', ctaText: 'Call now! 304 268 9533', ctaUrl: 'tel:13042689533' }] }] }
    const hero = synthesizeHero(schema, { text: 'Schedule service', url: '/book-online' }).pages[0]!.blocks[0]
    expect(hero).toMatchObject({ ctaText: 'Schedule service', ctaUrl: '/book-online' })
  })
})

describe('synthesizePageHeaders', () => {
  const pages: SiteSchema['pages'] = [
    { url: rootUrl, title: 'Home - ACME', archetype: PageArchetype.Home, blocks: [], metaDescription: 'Order online from Acme.' },
    { url: `${rootUrl}Gallery`, title: 'Gallery - ACME', archetype: PageArchetype.Generic, blocks: [], metaDescription: 'Order online from Acme.' },
    { url: `${rootUrl}about`, title: 'About', archetype: PageArchetype.About, blocks: [{ type: 'hero', heading: 'About us', backgroundImageUrl: 'https://example.com/p1.jpg' }] },
  ]
  const [, gallery, about] = synthesizePageHeaders(site({ pages })).pages

  it('titles an inner page without the business name or a site-wide description', () => {
    expect(gallery?.blocks[0]).toEqual({ type: 'hero', heading: 'Gallery', compact: true })
  })

  it('turns an inner page photo hero into the compact title band', () => {
    expect(about?.blocks[0]).toEqual({ type: 'hero', heading: 'About us', backgroundImageUrl: 'https://example.com/p1.jpg', compact: true })
  })
})

describe('synthesizePageHeaders on a menu page', () => {
  it('moves a short hours note into the title band', () => {
    const menuPage: SiteSchema['pages'][number] = {
      url: `${rootUrl}order`,
      title: 'Menu',
      archetype: PageArchetype.Generic,
      blocks: [
        { type: 'hero', heading: 'Menu', compact: true },
        { type: 'text_section', heading: 'Hours', body: 'Open daily 7:00 AM - 4:00 PM.' },
        { type: 'menu', categories: [{ name: 'Coffee', items: [{ name: 'Latte', price: '$5' }] }] },
      ],
    }
    const [, page] = synthesizePageHeaders(site({ pages: [...site().pages, menuPage] })).pages
    expect(page?.blocks.map((b) => b.type)).toEqual(['hero', 'menu'])
    expect(page?.blocks[0]).toMatchObject({ subheading: 'Open daily 7:00 AM - 4:00 PM.' })
  })
})

describe('home detection', () => {
  const homeAt = (url: string, siteRoot: string): SiteSchema =>
    site({
      rootUrl: siteRoot,
      pages: [
        { url, title: 'Home', archetype: PageArchetype.Home, blocks: [{ type: 'text_section', body: 'Welcome' }] },
        { url: `${siteRoot.replace(/\/home$/, '')}/about`, title: 'About', archetype: PageArchetype.About, blocks: [{ type: 'text_section', body: 'Us' }] },
      ],
    })

  it('does not compact the hero of a home page that the root redirects to', () => {
    const schema = homeAt('https://example.com/home', 'https://example.com/home')
    const [home, about] = synthesizePageHeaders(schema).pages
    expect(home?.blocks[0]?.type).toBe('text_section')
    expect(about?.blocks[0]).toMatchObject({ type: 'hero', compact: true })
    expect(synthesizeHero(schema).pages[0]?.blocks[0]).toMatchObject({ type: 'hero', heading: 'Acme' })
  })

  it('finds a Wayback home page', () => {
    const wayback = 'https://web.archive.org/web/20200101000000/https://example.com/'
    const schema = homeAt(wayback, wayback)
    expect(synthesizePageHeaders(schema).pages[0]?.blocks[0]?.type).toBe('text_section')
  })

  it('finds a home page by archetype when no URL matches', () => {
    const schema = homeAt('https://example.com/welcome', 'https://example.com/')
    expect(synthesizePageHeaders(schema).pages[0]?.blocks[0]?.type).toBe('text_section')
  })
})

describe('page headings', () => {
  it('keeps a long page title whole', () => {
    const inner = { url: `${rootUrl}blog/post-12.html`, title: 'How to Prepare Your Dog for Surgery', archetype: PageArchetype.Generic, blocks: [] }
    const [, page] = synthesizePageHeaders(site({ pages: [...site().pages, inner] })).pages
    expect(page?.blocks[0]).toMatchObject({ heading: 'How to Prepare Your Dog for Surgery' })
  })
})

describe('menu page note folding', () => {
  const withNote = (note: { heading?: string; body: string }): SiteSchema['pages'][number] => ({
    url: `${rootUrl}order`,
    title: 'Menu',
    archetype: PageArchetype.Generic,
    blocks: [
      { type: 'hero', heading: 'Menu', compact: true },
      { type: 'text_section', ...note },
      { type: 'menu', categories: [{ name: 'Coffee', items: [{ name: 'Latte', price: '$5' }] }] },
    ],
  })
  const fold = (note: { heading?: string; body: string }): SiteSchema['pages'][number] | undefined =>
    synthesizePageHeaders(site({ pages: [...site().pages, withNote(note)] })).pages[1]

  it('keeps a note about something else as its own section', () => {
    const page = fold({ heading: 'Catering', body: 'We cater events of any size.' })
    expect(page?.blocks.map((b) => b.type)).toEqual(['hero', 'text_section', 'menu'])
  })

  it('keeps the heading when it folds an hours note', () => {
    expect(fold({ heading: 'Hours', body: 'Daily 7 to 4.' })?.blocks[0]).toMatchObject({ subheading: 'Hours: Daily 7 to 4.' })
  })

  it('folds up to the hero lead limit, so no stray section is split off', () => {
    const body = 'x'.repeat(HERO_LEAD_MAX_CHARS)
    const page = shortenHeroLeads(synthesizePageHeaders(site({ pages: [...site().pages, withNote({ body })] }))).pages[1]
    expect(page?.blocks.map((b) => b.type)).toEqual(['hero', 'menu'])
    expect(fold({ body: 'x'.repeat(HERO_LEAD_MAX_CHARS + 1) })?.blocks.map((b) => b.type)).toEqual(['hero', 'text_section', 'menu'])
  })
})
