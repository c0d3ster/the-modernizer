import { PageArchetype } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
import { describe, expect, it } from 'vitest'

import { contentErrors, siteFacts } from './content-check.js'

const schema: SiteSchema = {
  rootUrl: 'https://plumber.test/',
  siteName: 'Plumber',
  brandColors: { primary: '#1890d0' },
  nav: [],
  footer: { phone: '(540)-555-4348' },
  pages: [
    {
      url: 'https://plumber.test/reviews',
      title: 'Reviews',
      archetype: PageArchetype.Generic,
      blocks: [{ type: 'generic_section', rawHtml: '<p>I can&#8217;t thank the team enough. They were onsite within 90 min. Top notch service, fast, and very skilled.</p>' }],
    },
  ],
}
const check = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(schema))

describe('contentErrors', () => {
  it('accepts real quotes, shortened ones and the real phone number', () => {
    expect(check(`const a = { quote: "I can't thank the team enough. They were onsite within 90 min." }`)).toEqual([])
    expect(check(`const a = <p>&ldquo;I can&apos;t thank the team enough&hellip; Top notch service, fast, and very skilled.&rdquo;</p>`)).toEqual([])
    expect(check(`const a = <a href="tel:+15405554348">Call</a>`)).toEqual([])
    expect(check('const a = <blockquote>{t.quote}</blockquote>')).toEqual([])
  })

  it('reports an invented quote however it is written', () => {
    const fake = 'Stacey did an amazing job and I would recommend them to anyone'
    expect(check(`const a = { quote: "${fake}" }`)).toHaveLength(1)
    expect(check(`const a = <p>&ldquo;${fake}&rdquo;</p>`)).toHaveLength(1)
    expect(check(`const a = <blockquote><p>${fake}</p></blockquote>`)).toHaveLength(1)
  })

  it('reports empty call links and numbers that are not the business\'s', () => {
    expect(check('const a = <a href="tel:">Call</a>')).toHaveLength(1)
    expect(check('const a = <a href="tel:5405550000">Call</a>')).toHaveLength(1)
  })
})
