import { describe, it, expect } from 'vitest'
import type { ContentBlock } from '@modernizer/schema'

import { tidyHomeBlocks } from './tidy-home.js'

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

describe('tidyHomeBlocks without a hero', () => {
  const ABOUT: ContentBlock = {
    type: 'text_section',
    heading: '17 HANDS COFFEE',
    body: 'Serving amazing lattes, coffee, tea, lemonade, and more! Award winning baked from scratch cakes and pies.',
  }
  const GALLERY: ContentBlock = { type: 'image_gallery', images: [{ url: 'https://x.test/1.jpg' }] }

  it('builds one from a short tagline section, moving it out of the body', () => {
    const tagline: ContentBlock = { type: 'generic_section', rawHtml: '<h1 class="sr-only">More than Just Coffee</h1><p>More than Just Coffee</p>' }
    expect(tidyHomeBlocks([GALLERY, tagline, ABOUT], 'https://x.test/hero.jpg', '17 Hands Coffee')).toEqual([
      {
        type: 'hero',
        heading: 'More than Just Coffee',
        subheading: 'Serving amazing lattes, coffee, tea, lemonade, and more!',
        backgroundImageUrl: 'https://x.test/hero.jpg',
      },
      GALLERY,
      ABOUT,
    ])
  })

  it('uses the site name when there is no tagline', () => {
    const [hero] = tidyHomeBlocks([GALLERY, ABOUT], undefined, '17 Hands Coffee')
    expect(hero).toEqual({ type: 'hero', heading: '17 Hands Coffee', subheading: 'Serving amazing lattes, coffee, tea, lemonade, and more!' })
  })

  it('gives an existing hero with no subheading the description\'s first sentence', () => {
    const hero: ContentBlock = { type: 'hero', heading: 'Welcome' }
    expect(tidyHomeBlocks([hero, ABOUT], undefined, '17 Hands Coffee')).toEqual([
      { type: 'hero', heading: 'Welcome', subheading: 'Serving amazing lattes, coffee, tea, lemonade, and more!' },
      ABOUT,
    ])
  })
})

describe('tidyHomeBlocks hero edge cases', () => {
  const ABOUT: ContentBlock = {
    type: 'text_section',
    heading: 'About',
    body: 'Dr. Smith has served Winchester families since 1990 with gentle dental care. We take most insurance.',
  }
  const HOURS: ContentBlock = { type: 'text_section', heading: 'Hours', body: 'Monday 7am-3pm Tuesday 7am-3pm Wednesday 7am-3pm Thursday 7am-3pm Friday 7am-3pm' }
  const GALLERY: ContentBlock = { type: 'image_gallery', images: [{ url: 'https://x.test/1.jpg' }] }

  it('never takes hours as the tagline or the subheading', () => {
    const shortHours: ContentBlock = { type: 'text_section', body: 'Mon-Sat 7am-3pm' }
    const [hero, ...rest] = tidyHomeBlocks([GALLERY, shortHours, HOURS, ABOUT], undefined, 'Smith Dental')
    expect(hero).toEqual({ type: 'hero', heading: 'Smith Dental', subheading: 'Dr. Smith has served Winchester families since 1990 with gentle dental care.' })
    expect(rest).toEqual([GALLERY, shortHours, HOURS, ABOUT])
  })

  it('leaves a section with a link in place and decodes entities and hidden text in a tagline', () => {
    const linked: ContentBlock = { type: 'generic_section', rawHtml: '<p>More than Just Coffee</p><a href="/menu">View Menu</a>' }
    expect(tidyHomeBlocks([linked, ABOUT], undefined, 'Cafe')[0]).toMatchObject({ heading: 'Cafe' })
    const encoded: ContentBlock = { type: 'generic_section', rawHtml: '<h2 class="sr-only">Home</h2><p>Coffee &amp; Pie</p>' }
    expect(tidyHomeBlocks([encoded, ABOUT], undefined, 'Cafe')[0]).toMatchObject({ heading: 'Coffee & Pie' })
  })

  it('does not build a second hero when the classifier put one further down', () => {
    const notice: ContentBlock = { type: 'text_section', body: 'We are closed on holidays this year, sorry for any trouble.' }
    const hero: ContentBlock = { type: 'hero', heading: 'Welcome' }
    const blocks = tidyHomeBlocks([notice, notice, GALLERY, hero, ABOUT], undefined, 'Acme')
    expect(blocks.filter((b) => b.type === 'hero')).toHaveLength(1)
  })
})
