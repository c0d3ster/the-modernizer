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

  it('outlines pages past the budget instead of growing without limit', () => {
    const brief = buildLovablePrompt(site([page('long', 'word '.repeat(5000)), page('later', 'lots '.repeat(5000)), page('short', 'Still in full.')]))
    expect(brief.length).toBeLessThan(40_000)
    expect(brief).toContain('"later heading"')
    expect(brief).toContain('copy the text from the original page')
    expect(brief).toContain('Still in full.')
  })
})
