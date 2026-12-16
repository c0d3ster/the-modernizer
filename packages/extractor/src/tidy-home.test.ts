import { describe, it, expect } from 'vitest'
import type { ContentBlock } from '@modernizer/schema'

import { tidyHomeBlocks, withoutGraphicBackgrounds } from './tidy-home.js'

const about: ContentBlock = { type: 'text_section', heading: 'About', body: 'We have cooked here since the old days.' }

describe('tidyHomeBlocks', () => {
  it('drops a band that repeats the hero and puts the chosen photo on it', () => {
    const blocks: ContentBlock[] = [
      { type: 'generic_section', rawHtml: '<h1>Mangia Cucina</h1><p>Italian restaurant in Winchester</p>' },
      { type: 'hero', heading: 'Mangia Cucina', subheading: 'Italian restaurant in Winchester', backgroundImageUrl: 'sign.jpg' },
      about,
    ]
    expect(tidyHomeBlocks(blocks, 'food.jpg')).toEqual([
      { type: 'hero', heading: 'Mangia Cucina', subheading: 'Italian restaurant in Winchester', backgroundImageUrl: 'food.jpg' },
      about,
    ])
  })

  it('merges two heroes in a row, keeping the one with a subheading and action', () => {
    const blocks: ContentBlock[] = [
      { type: 'hero', heading: 'Acme Plumbing - Certified Master Plumber - Winchester, VA - Berryville, VA - Martinsburg, WV', backgroundImageUrl: 'pipes.jpg' },
      { type: 'hero', heading: 'Fast, reliable plumbing', subheading: 'Open 24/7', ctaText: 'Call now', ctaUrl: 'tel:1' },
      about,
    ]
    const [hero, ...rest] = tidyHomeBlocks(blocks)
    expect(hero).toMatchObject({ heading: 'Fast, reliable plumbing', ctaText: 'Call now', backgroundImageUrl: 'pipes.jpg' })
    expect(rest).toEqual([about])
  })

  it('keeps a real section that comes before the hero, after it', () => {
    const notice: ContentBlock = { type: 'text_section', body: 'Closed on Thanksgiving day this year.' }
    const hero: ContentBlock = { type: 'hero', heading: 'Welcome' }
    expect(tidyHomeBlocks([notice, hero])).toEqual([hero, notice])
  })
})

describe('tidyHomeBlocks SEO headings', () => {
  it('cuts a section heading that is the page SEO title down to its first part', () => {
    const blocks: ContentBlock[] = [
      { type: 'hero', heading: 'Fast plumbing' },
      { type: 'image_gallery', heading: 'Brant Plumbing - Certified Master Plumber - Winchester, VA - Berryville, VA', images: [] },
      { type: 'text_section', heading: 'Areas - we serve', body: 'Two parts is a normal heading.' },
    ]
    const [, gallery, text] = tidyHomeBlocks(blocks)
    expect(gallery).toMatchObject({ heading: 'Brant Plumbing' })
    expect(text).toMatchObject({ heading: 'Areas - we serve' })
  })
})

describe('withoutGraphicBackgrounds', () => {
  it('drops a hero background that is a graphic and keeps a photo', () => {
    const images = [{ url: 'https://x.test/banner.jpg?w=512', kind: 'photo' as const, isGraphic: true, pageUrl: 'https://x.test/', order: 0 }]
    const [banner, photo] = withoutGraphicBackgrounds(
      [
        { type: 'hero', heading: 'A', backgroundImageUrl: 'https://x.test/banner.jpg?w=1200' },
        { type: 'hero', heading: 'B', backgroundImageUrl: 'https://x.test/van.jpg' },
      ],
      images
    )
    expect(banner).toEqual({ type: 'hero', heading: 'A' })
    expect(photo).toMatchObject({ backgroundImageUrl: 'https://x.test/van.jpg' })
  })
})
