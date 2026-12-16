import { PageArchetype } from '@modernizer/schema'
import type { PageSchema, SiteSchema } from '@modernizer/schema'
import { describe, expect, it } from 'vitest'

import { buildLovablePrompt } from './brief.js'

const page = (name: string, body: string): PageSchema => ({
  url: `https://plumber.test/${name}`,
  title: name,
  archetype: PageArchetype.Generic,
  blocks: [{ type: 'text_section', heading: `${name} heading`, body }],
})
const site = (pages: PageSchema[]): SiteSchema => ({
  rootUrl: 'https://plumber.test/',
  siteName: 'Plumber',
  brandColors: { primary: '#1890d0' },
  nav: [],
  footer: { phone: '(540)-555-4348', otherPhones: [{ label: 'Sales', number: '(540)-555-8613' }], hours: 'Mon-Fri 8-3:30', license: 'License# 1' },
  pages,
})

describe('buildLovablePrompt', () => {
  it('carries the copy and contact details, not just headings', () => {
    const generic: PageSchema = { ...page('reviews', ''), blocks: [{ type: 'generic_section', rawHtml: '<blockquote class="x"><p>Top notch &amp; fast</p></blockquote>' }] }
    const brief = buildLovablePrompt(site([page('about', 'Family owned since 2003.'), generic]))
    for (const text of ['Family owned since 2003.', 'Top notch & fast', '(540)-555-4348', 'Sales phone: (540)-555-8613', 'Mon-Fri 8-3:30', 'License# 1']) expect(brief).toContain(text)
  })

  it('asks for the design credit', () => {
    expect(buildLovablePrompt(site([]))).toContain('"Website design by c0d3ster"')
  })

  it('asks for the header logo as the favicon, when there is a logo', () => {
    expect(buildLovablePrompt({ ...site([]), logoUrl: 'https://plumber.test/logo.png' })).toContain('same logo as the favicon')
    expect(buildLovablePrompt(site([]))).not.toContain('favicon')
  })

  it('outlines pages past the budget instead of growing without limit', () => {
    const brief = buildLovablePrompt(site([page('long', 'word '.repeat(5000)), page('later', 'lots '.repeat(5000)), page('short', 'Still in full.')]))
    expect(brief.length).toBeLessThan(40_000)
    expect(brief).toContain('"later heading"')
    expect(brief).toContain('copy the text from the original page')
    expect(brief).toContain('Still in full.')
  })

  it('lists photos the brief does not print, such as img tags in a generic section', () => {
    const generic: PageSchema = { ...page('gallery', ''), blocks: [{ type: 'generic_section', rawHtml: '<img src="https://plumber.test/a.jpg"><img src="https://plumber.test/b.jpg">' }] }
    const images = ['a', 'b'].map((n, order) => ({ url: `https://plumber.test/${n}.jpg`, kind: 'photo' as const, pageUrl: generic.url, order }))
    const brief = buildLovablePrompt({ ...site([generic]), images })
    expect(brief).toContain('https://plumber.test/a.jpg')
    expect(brief).toContain('https://plumber.test/b.jpg')
  })

  it('keeps a menu-heavy site under the prompt limit by dropping other copy, never cutting a menu', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({ name: `Item ${i} ${'x'.repeat(40)}`, price: '$9' }))
    const menuPage = (name: string): PageSchema => ({ ...page(name, ''), blocks: [{ type: 'menu', categories: [{ name: 'All', items }] }] })
    const brief = buildLovablePrompt(site([page('about', 'word '.repeat(5000)), menuPage('menu')]))
    expect(brief.length).toBeLessThan(50_000)
    expect(brief).toContain('Item 399 ')
  })

  it('fails with a clear error when menus alone are too long', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({ name: `Item ${i} ${'x'.repeat(40)}`, price: '$9' }))
    const menuPage = (name: string): PageSchema => ({ ...page(name, ''), blocks: [{ type: 'menu', categories: [{ name: 'All', items }] }] })
    expect(() => buildLovablePrompt(site([menuPage('menu'), menuPage('lunch')]))).toThrow('Prompt too long')
  })

  it('lists a script-served photo whose sibling (same script, other id) is already printed', () => {
    const generic: PageSchema = { ...page('gallery', ''), blocks: [{ type: 'image_gallery', images: [{ url: 'https://plumber.test/image.php?id=1&w=300' }] }] }
    const images = [1, 2].map((n, order) => ({ url: `https://plumber.test/image.php?id=${n}`, kind: 'photo' as const, pageUrl: generic.url, order }))
    const brief = buildLovablePrompt({ ...site([generic]), images })
    expect(brief).toContain('image.php?id=2')
    expect(brief.split('photos on this page')[1]).not.toContain('id=1')
  })
})
