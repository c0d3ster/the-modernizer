import { PageArchetype } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
import { describe, expect, it } from 'vitest'

import { contentErrors, galleryErrors, headerErrors, siteFacts } from './content-check.js'

const schema: SiteSchema = {
  rootUrl: 'https://plumber.test/',
  siteName: 'Plumber',
  brandColors: { primary: '#1890d0' },
  nav: [],
  footer: { phone: '(540)-555-4348' },
  images: [{ url: 'https://plumber.test/banner.jpg?w=512', kind: 'photo', isGraphic: true, pageUrl: 'https://plumber.test/', order: 0 }],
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

describe('galleryErrors', () => {
  it('names the gallery photos a page left out', () => {
    const page = { ...schema.pages[0]!, blocks: [{ type: 'image_gallery' as const, images: [{ url: 'https://plumber.test/a.jpg?w=9' }, { url: 'https://plumber.test/b.jpg' }] }] }
    expect(galleryErrors([{ path: 'src/app/gallery/page.tsx', content: '<Image src="https://plumber.test/a.jpg" />' }], page)).toEqual([expect.stringContaining('1 of 2 photos. Add: https://plumber.test/b.jpg')])
    expect(galleryErrors([{ path: 'src/app/gallery/page.tsx', content: 'a.jpg b.jpg' }], page)).toEqual([])
  })
})

describe('invented claims', () => {
  it('reports a legal or safety claim the site never made, and accepts one it did', () => {
    expect(check('const a = <p>Licensed &amp; insured</p>')).toHaveLength(2)
    expect(contentErrors([{ path: 'page.tsx', content: 'const a = <p>Licensed plumbers</p>' }], siteFacts({ ...schema, footer: { license: '2705' } }))).toEqual([])
    expect(check('const a = <p>Call us for repairs</p>')).toEqual([])
  })
})

describe('headerErrors', () => {
  it('reports an inner page that writes its own title band', () => {
    expect(headerErrors([{ path: 'src/app/services/page.tsx', content: '<section className="bg-primary"><h1>Services</h1></section>' }])).toHaveLength(1)
    expect(headerErrors([{ path: 'src/app/about/page.tsx', content: '<PageHeader title="About" />' }])).toEqual([])
    expect(headerErrors([{ path: 'src/app/about/page.tsx', content: '<PageHeader title="About"><Button /></PageHeader>' }])).toHaveLength(1)
  })
})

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

  it('reports a graphic whose frame crops it', () => {
    expect(check('const a = <Image src="https://plumber.test/banner.jpg?w=900" fill className="object-cover" />')).toHaveLength(1)
    expect(check('const a = <Image src="https://plumber.test/banner.jpg" className="h-auto w-full object-contain" />')).toEqual([])
    expect(check('const a = <Image src="https://plumber.test/van.jpg" fill className="object-cover" />')).toEqual([])
  })

  it('reports empty call links and numbers that are not the business\'s', () => {
    expect(check('const a = <a href="tel:">Call</a>')).toHaveLength(1)
    expect(check('const a = <a href="tel:5405550000">Call</a>')).toHaveLength(1)
  })

  it('accepts a tel: link whose number only appears in the original markup, and international numbers', () => {
    const uk: SiteSchema = {
      ...schema,
      footer: { phone: '020 7946 0958' },
      pages: [{ ...schema.pages[0]!, blocks: [{ type: 'generic_section', rawHtml: '<a href="tel:5405559999">Call sales</a>' }] }],
    }
    const run = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(uk))
    expect(run('const a = <a href="tel:5405559999">Call</a>')).toEqual([])
    expect(run('const a = <a href="tel:02079460958">Call</a>')).toEqual([])
    expect(run('const a = <a href="tel:+442079460958">Call</a>')).toEqual([])
    expect(run('const a = <a href="tel:5405550000">Call</a>')).toHaveLength(1)
  })

  it('ignores tel: prefixes that are built at run time or compared', () => {
    expect(check("const a = <a href={'tel:' + phone}>Call</a>")).toEqual([])
    expect(check('const a = <a href={`tel:+1${digits}`}>Call</a>')).toEqual([])
    expect(check("const a = links.filter((href) => href.startsWith('tel:'))")).toEqual([])
    expect(check("const a = <a href={'tel:'}>Call</a>")).toHaveLength(1)
  })

  it('leaves the author line of a blockquote out of the quote', () => {
    const real = '<blockquote><p>Top notch service, fast, and very skilled.</p><footer>Jane D., Google review</footer></blockquote>'
    expect(check(`const a = ${real}`)).toEqual([])
  })

  it('catches invented testimonials under any key, and keeps services and team members clear', () => {
    const fake = 'Stacey did an amazing job and I would recommend them to anyone'
    expect(check(`const testimonials = [{ text: '${fake}', author: 'Bob' }]`)).toHaveLength(1)
    expect(check(`const a = { 'quote': '${fake}' }`)).toHaveLength(1)
    expect(check(`const reviews = ['${fake}']`)).toHaveLength(1)
    expect(check(`const services = [{ name: 'Drains', description: '${fake}' }]`)).toEqual([])
    expect(check(`const a = { paragraphs: ['${fake}'] }`)).toEqual([])
  })

  it('does not read class names or image URLs in testimonial code as quotes', () => {
    expect(check('const Testimonials = () => (<section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8"><h2>Kind words</h2></section>)')).toEqual([])
    expect(check(`const reviews = [{ quote: "Top notch service, fast, and very skilled.", image: "https://plumber.test/people/jane-doe-portrait-large.jpg", className: "mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8" }]`)).toEqual([])
    const fake = 'Stacey did an amazing job and I would recommend them to anyone'
    expect(check(`const reviews = [{ quote: "${fake}", image: "/a.jpg" }]`)).toHaveLength(1)
  })

  it('accepts short service numbers the site shows, and reports invented ones', () => {
    const crisis: SiteSchema = { ...schema, pages: [{ ...schema.pages[0]!, blocks: [{ type: 'generic_section', rawHtml: '<p>In a crisis call <a href="tel:988">988</a> or 911.</p>' }] }] }
    const run = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(crisis))
    expect(run('const a = <a href="tel:988">Call</a>')).toEqual([])
    expect(run('const a = <a href="tel:911">Call</a>')).toEqual([])
    expect(run('const a = <a href="tel:5551">Call</a>')).toHaveLength(1)
    expect(run('const a = <a href="tel:411">Call</a>')).toHaveLength(1)
  })

  it('finds each number when a text holds several', () => {
    const many: SiteSchema = { ...schema, footer: undefined, pages: [{ ...schema.pages[0]!, blocks: [{ type: 'generic_section', rawHtml: '<p>Office (540) 555-1111 (540) 555-2222. Open 540-555-3333 24/7</p>' }] }] }
    const run = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(many))
    for (const number of ['5405551111', '5405552222', '5405553333']) expect(run(`const a = <a href="tel:${number}">Call</a>`)).toEqual([])
    expect(run('const a = <a href="tel:5405554444">Call</a>')).toHaveLength(1)
    expect(run('const a = <a href="tel:9995551111">Call</a>')).toHaveLength(1)
  })

  it('matches vanity numbers by their keypad digits', () => {
    const vanity: SiteSchema = { ...schema, footer: undefined, pages: [{ ...schema.pages[0]!, blocks: [{ type: 'generic_section', rawHtml: '<p>Call 1-800-GOT-JUNK today</p>' }] }] }
    const run = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(vanity))
    expect(run('const a = <a href="tel:18004685865">Call</a>')).toEqual([])
    expect(run('const a = <a href="tel:18004685866">Call</a>')).toHaveLength(1)
  })

  it('checks each paragraph of a blockquote apart, so the name line is not part of the quote', () => {
    expect(check('const a = <blockquote><p>Top notch service, fast, and very skilled.</p><p>Jane D., Google review</p></blockquote>')).toEqual([])
    expect(check('const a = <blockquote><p>Top notch service, fast, and very skilled.</p><p>Stacey did an amazing job and I would recommend them</p></blockquote>')).toHaveLength(1)
  })

  it('tells script-served photos apart but ignores resize parameters', () => {
    const scripted: SiteSchema = { ...schema, images: [{ url: 'https://plumber.test/image.php?id=1', kind: 'photo', isGraphic: true, pageUrl: 'https://plumber.test/', order: 0 }] }
    const run = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(scripted))
    expect(run('const a = <Image src="https://plumber.test/image.php?id=2" className="object-cover" />')).toEqual([])
    expect(run('const a = <Image src="https://plumber.test/image.php?id=1&w=800" className="object-cover" />')).toHaveLength(1)
  })
})
