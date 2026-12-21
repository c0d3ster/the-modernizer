import { describe, expect, it } from 'vitest'

import { FOOTER_PATH, addSiteCredit, footerErrors } from './site-credit.js'
import { syntaxErrors } from './syntax-check.js'

const footer = (head = ''): { path: string; content: string } => ({
  path: FOOTER_PATH,
  content: `${head}import Link from 'next/link'\n\nexport default function Footer() {\n  return (\n    <footer>\n      <Link href="/">Home</Link>\n    </footer>\n  )\n}\n`,
})

describe('addSiteCredit', () => {
  it('without a credit in the footer, puts one centered at the end, once, and leaves other files alone', () => {
    const navbar = { path: 'src/components/layout/Navbar.tsx', content: '<footer></footer>' }
    const [credited, untouched] = addSiteCredit([footer(), navbar])
    expect(credited?.content).toMatch(/<div className="px-4 pb-6 text-center"><SiteCredit \/><\/div>\s*<\/footer>/)
    expect(credited?.content.startsWith('import { SiteCredit }')).toBe(true)
    expect(syntaxErrors(credited ? [credited] : [])).toEqual([])
    expect(untouched).toEqual(navbar)
    expect(addSiteCredit(credited ? [credited] : [])).toEqual([credited])
  })

  it('keeps a credit the model placed on the copyright line, adding its import only when missing', () => {
    const placed = footer().content.replace('</footer>', '<div className="flex"><p>© 2026</p><SiteCredit /></div>\n    </footer>')
    const [added] = addSiteCredit([{ path: FOOTER_PATH, content: placed }])
    expect(added?.content.match(/<SiteCredit/g)).toHaveLength(1)
    expect(added?.content.startsWith('import { SiteCredit }')).toBe(true)
    const imported = `import { SiteCredit } from "@/components/site/site-credit";\n${placed}`
    expect(addSiteCredit([{ path: FOOTER_PATH, content: imported }])[0]?.content).toBe(imported)
  })

  it('keeps "use client" first', () => {
    expect(addSiteCredit([footer('"use client";\n')])[0]?.content.startsWith('"use client";\nimport { SiteCredit }')).toBe(true)
  })
})

describe('footerErrors', () => {
  it('asks for a footer element when there is none to put the credit in', () => {
    expect(footerErrors([{ path: FOOTER_PATH, content: '<div />' }])).toContain(`${FOOTER_PATH}: wrap the whole footer in one <footer> element`)
    expect(footerErrors([{ path: FOOTER_PATH, content: footer().content.replace('</footer>', '<SiteCredit /></footer>') }])).toEqual([])
  })

  it('asks for the credit on the copyright line when the footer leaves it out', () => {
    expect(footerErrors([footer()])[0]).toContain('right end of the copyright line')
  })

  it('asks for every profile the old site linked, tracking parameters or not', () => {
    const yelp = { platform: 'yelp', url: 'https://www.yelp.com/biz/stacey-plumbing?osq=Stacey' }
    const facebook = { platform: 'facebook', url: 'https://www.facebook.com/stacey/' }
    const linked = footer().content.replace('</footer>', '<a href="https://www.facebook.com/stacey">f</a><SiteCredit /></footer>')
    const errors = footerErrors([{ path: FOOTER_PATH, content: linked }], [yelp, facebook])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('yelp profile')
    const both = linked.replace('</footer>', '<a href="https://www.yelp.com/biz/stacey-plumbing">Yelp</a></footer>')
    expect(footerErrors([{ path: FOOTER_PATH, content: both }], [yelp, facebook])).toEqual([])
  })
})
