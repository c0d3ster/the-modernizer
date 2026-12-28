import { PageArchetype } from '@modernizer/schema'
import type { ContentBlock, SiteSchema } from '@modernizer/schema'
import { describe, expect, it } from 'vitest'

import { tidyBlocks } from './tidy-blocks.js'

const tidy = (blocks: ContentBlock[], extra: Partial<SiteSchema> = {}): ContentBlock[] =>
  tidyBlocks({
    rootUrl: 'https://a.test/',
    siteName: 'Builder',
    brandColors: { primary: '#104080' },
    nav: [],
    pages: ['', 'process'].map((path) => ({ url: `https://a.test/${path}`, title: 'Page', archetype: PageArchetype.Services, blocks })),
    ...extra,
  }).pages[0]?.blocks ?? []

const text = (body: string, heading?: string): ContentBlock => ({ type: 'text_section', body, ...(heading && { heading }) })

describe('tidyBlocks', () => {
  it('pairs steps with the photos above them, and numbers them when the heading states the count', () => {
    const gallery: ContentBlock = { type: 'image_gallery', heading: 'Our 3-Step Process', images: ['a', 'b', 'c'].map((name) => ({ url: `https://a.test/${name}.jpg` })) }
    const [grid, ...rest] = tidy([gallery, text('We meet.', 'Meet'), text('We build.', 'Build'), text('You move in.', 'Keys')])
    expect(rest).toEqual([])
    expect(grid).toMatchObject({ type: 'feature_grid', heading: 'Our 3-Step Process', numbered: true, features: [{ title: 'Meet', imageUrl: 'https://a.test/a.jpg' }, { title: 'Build' }, { title: 'Keys', imageUrl: 'https://a.test/c.jpg' }] })
  })

  it('turns loose sentences under one heading into a list, with a button between them after it', () => {
    const button: ContentBlock = { type: 'cta', heading: 'Process', ctaText: 'Our process', ctaUrl: 'https://a.test/process' }
    const blocks = tidy([text('First.', 'How it works'), text('Then.'), button, text('Last.')])
    expect(blocks).toMatchObject([{ type: 'feature_grid', heading: 'How it works', features: [{ description: 'First.' }, { description: 'Then.' }, { description: 'Last.' }] }, { type: 'cta', ctaUrl: '/process' }])
    expect(blocks[0]).not.toHaveProperty('numbered')
  })

  it('names a "Click here" button after the page it opens', () => {
    const button: ContentBlock = { type: 'cta', heading: 'Build', ctaText: 'Click Here', ctaUrl: 'https://a.test/process' }
    expect(tidy([button], { nav: [{ label: 'New homes', url: 'https://a.test/', children: [{ label: 'Our Process', url: 'https://a.test/process' }] }] })).toMatchObject([{ ctaText: 'Our Process', ctaUrl: '/process' }])
  })

  it('joins a button with the text it repeats the heading of, and drops one that links to its own page', () => {
    const button = (ctaUrl: string): ContentBlock => ({ type: 'cta', heading: 'Build', ctaText: 'Our process', ctaUrl })
    expect(tidy([text('We build it.', 'Build'), button('https://a.test/process')])).toEqual([{ ...button('/process'), subheading: 'We build it.' }])
    expect(tidy([{ type: 'hero', heading: 'Home', ctaText: 'Home', ctaUrl: 'https://a.test/' }])).toEqual([{ type: 'hero', heading: 'Home' }])
  })

  it('moves a lone line under a page title into the title band', () => {
    const hero: ContentBlock = { type: 'hero', heading: 'Build & Sell', compact: true }
    expect(tidy([hero, text('Your builder is a REALTOR.')])).toEqual([{ ...hero, subheading: 'Your builder is a REALTOR.' }])
  })

  it('leaves two sections, and long ones, as they are', () => {
    const long = 'Words. '.repeat(80)
    expect(tidy([text('One.', 'A'), text('Two.', 'B')])).toHaveLength(2)
    expect(tidy([text(long, 'A'), text(long, 'B'), text(long, 'C')])).toHaveLength(3)
  })

  it('joins the rows of one grid, and shows a photo used as an icon as a photo', () => {
    const van = 'https://a.test/van.jpg'
    const row = (title: string, iconUrl?: string): ContentBlock => ({ type: 'feature_grid', features: [{ title, description: 'LEARN MORE', ...(iconUrl && { iconUrl }) }] })
    const blocks = tidy([row('Roof', van), row('Tile')], { images: [{ url: van, kind: 'photo', pageUrl: 'https://a.test/', order: 0 }] })
    expect(blocks).toEqual([{ type: 'feature_grid', features: [{ title: 'Roof', description: '', imageUrl: van }, { title: 'Tile', description: '' }] }])
  })

  it('drops a section that only repeats the hero, and keeps links to files and other sites', () => {
    const hero: ContentBlock = { type: 'hero', heading: 'Build & Sell', subheading: 'A licensed REALTOR', ctaText: 'Brochure', ctaUrl: 'https://a.test/brochure.pdf' }
    expect(tidy([hero, { type: 'generic_section', heading: 'A licensed REALTOR', rawHtml: '<h4>A licensed REALTOR</h4>' }])).toEqual([hero])
    expect(tidy([hero, { type: 'hero', heading: 'A licensed REALTOR' }, { type: 'hero', heading: 'Our lots', subheading: 'Build on yours.' }])).toEqual([hero, text('Build on yours.', 'Our lots')])
  })
})
