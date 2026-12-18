import { describe, expect, it } from 'vitest'

import { FOOTER_PATH, addSiteCredit, footerErrors } from './site-credit.js'
import { syntaxErrors } from './syntax-check.js'

const footer = (head = ''): { path: string; content: string } => ({
  path: FOOTER_PATH,
  content: `${head}import Link from 'next/link'\n\nexport default function Footer() {\n  return (\n    <footer>\n      <Link href="/">Home</Link>\n    </footer>\n  )\n}\n`,
})

describe('addSiteCredit', () => {
  it('puts the credit last in the footer, once, and leaves other files alone', () => {
    const navbar = { path: 'src/components/layout/Navbar.tsx', content: '<footer></footer>' }
    const [credited, untouched] = addSiteCredit([footer(), navbar])
    expect(credited?.content).toMatch(/<SiteCredit \/>\s*<\/footer>/)
    expect(credited?.content.startsWith('import { SiteCredit }')).toBe(true)
    expect(syntaxErrors(credited ? [credited] : [])).toEqual([])
    expect(untouched).toEqual(navbar)
    expect(addSiteCredit(credited ? [credited] : [])).toEqual([credited])
  })

  it('keeps "use client" first', () => {
    expect(addSiteCredit([footer('"use client";\n')])[0]?.content.startsWith('"use client";\nimport { SiteCredit }')).toBe(true)
  })
})

describe('footerErrors', () => {
  it('asks for a footer element when there is none to put the credit in', () => {
    expect(footerErrors([{ path: FOOTER_PATH, content: '<div />' }])).toHaveLength(1)
    expect(footerErrors([footer()])).toEqual([])
  })

  it('asks for every profile the old site linked, tracking parameters or not', () => {
    const yelp = { platform: 'yelp', url: 'https://www.yelp.com/biz/stacey-plumbing?osq=Stacey' }
    const facebook = { platform: 'facebook', url: 'https://www.facebook.com/stacey/' }
    const linked = footer().content.replace('</footer>', '<a href="https://www.facebook.com/stacey">f</a></footer>')
    const errors = footerErrors([{ path: FOOTER_PATH, content: linked }], [yelp, facebook])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('yelp profile')
    const both = linked.replace('</footer>', '<a href="https://www.yelp.com/biz/stacey-plumbing">Yelp</a></footer>')
    expect(footerErrors([{ path: FOOTER_PATH, content: both }], [yelp, facebook])).toEqual([])
  })
})
