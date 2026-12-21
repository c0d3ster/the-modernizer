import { PageArchetype } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
import { describe, expect, it } from 'vitest'

import { contentErrors, galleryErrors, headerErrors, linkErrors, siteFacts } from './content-check.js'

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

describe('linkErrors', () => {
  const run = (link: string): string[] => linkErrors([{ path: 'Navbar.tsx', content: `const a = ${link}` }], new Set(['/', '/services', '/contact']))

  it('reports a link to a missing page and an action that leads nowhere', () => {
    expect(run('<Link href="/schedule">Schedule service</Link>')).toEqual([expect.stringContaining('not a page on this site')])
    expect(run('<Link href="/services"><Calendar className="size-4" />Schedule Service</Link>')).toEqual([expect.stringContaining("can't do that")])
  })

  it('accepts real pages, fitting actions, files and outside links', () => {
    for (const link of ['<Link href="/services/">See our services</Link>', '<Link href="/contact#form">Request a quote</Link>', '<a href="/menu.pdf">Menu</a>', '<a href="https://x.test/book">Book now</a>', '<a href="tel:5">Call</a>']) expect(run(link)).toEqual([])
  })
})

describe('galleryErrors', () => {
  it('names the gallery photos a page left out', () => {
    const page = { ...schema.pages[0]!, blocks: [{ type: 'image_gallery' as const, images: [{ url: 'https://plumber.test/a.jpg?w=9' }, { url: 'https://plumber.test/b.jpg' }] }] }
    expect(galleryErrors([{ path: 'src/app/gallery/page.tsx', content: '<Image src="https://plumber.test/a.jpg" />' }], page)).toEqual([expect.stringContaining('1 of 2 photos. Add: https://plumber.test/b.jpg')])
    expect(galleryErrors([{ path: 'src/app/gallery/page.tsx', content: "const files = 'a.jpg b.jpg'" }], page)).toEqual([])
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

describe('galleryErrors by whole URL', () => {
  const gallery = (...urls: string[]) => ({ ...schema.pages[0]!, blocks: [{ type: 'image_gallery' as const, images: urls.map((url) => ({ url })) }] })
  const run = (content: string, page: ReturnType<typeof gallery>): string[] => galleryErrors([{ path: 'src/app/gallery/page.tsx', content }], page)

  it('does not find 1.jpg inside 11.jpg, or one image.php id in another', () => {
    expect(run('<Image src="https://plumber.test/11.jpg" />', gallery('https://plumber.test/1.jpg'))).toHaveLength(1)
    expect(run('<Image src="https://plumber.test/image.php?id=12" />', gallery('https://plumber.test/image.php?id=1'))).toHaveLength(1)
    expect(run('<Image src="https://plumber.test/image.php?id=1" />', gallery('https://plumber.test/image.php?id=1'))).toEqual([])
  })

  it('does not match a URL ending in a slash against anything', () => {
    expect(run('<Image src="https://plumber.test/a.jpg" />', gallery('https://plumber.test/photos/'))).toHaveLength(1)
  })

  it('accepts URLs built from a base constant and a file name', () => {
    expect(run('const a = <Image src={`${BASE}/job1.jpg`} />', gallery('https://plumber.test/uploads/job1.jpg'))).toEqual([])
    expect(run('const a = <Image src={`${BASE}/job11.jpg`} />', gallery('https://plumber.test/uploads/job1.jpg'))).toHaveLength(1)
  })
})

describe('claims in code', () => {
  it('ignores image URLs, links and class names', () => {
    expect(check('const a = <img src="/uploads/emergency-repair.jpg" alt="Van" className="emergency-service" />')).toEqual([])
    expect(check('const a = <a href="/guaranteed-lowest-price">Prices</a>')).toEqual([])
    expect(check("import x from '@/components/emergency-service'\nconst a = <p>Hi</p>")).toEqual([])
    expect(check("const a = { src: '/images/licensed-and-insured.png' }")).toEqual([])
  })

  it('counts alt, title and aria-label text, and the fixed text of templates', () => {
    expect(check('const a = <img src="/a.jpg" alt="Licensed plumber at work" />')).toHaveLength(1)
    expect(check('const a = <a href="/x" aria-label="Fully bonded team">x</a>')).toHaveLength(1)
    expect(check('const a = <p>{`Licensed and insured in ${city}`}</p>')).toHaveLength(2)
  })

  it('accepts a claim that a nav label or an image alt text on the site makes', () => {
    const withNav: SiteSchema = { ...schema, nav: [{ label: 'Home', url: '/', children: [{ label: '24/7 Service', url: '/s' }, { label: 'Warranty', url: '/w' }] }] }
    const run = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(withNav))
    expect(run('const a = <p>24/7 service and a warranty</p>')).toEqual([])
    const withAlt: SiteSchema = { ...schema, images: [{ url: 'https://plumber.test/s.jpg', alt: 'Certified technician', kind: 'photo', pageUrl: 'https://plumber.test/', order: 1 }] }
    expect(contentErrors([{ path: 'page.tsx', content: 'const a = <p>Certified technicians</p>' }], siteFacts(withAlt))).toEqual([])
  })

  it('does not take loose words for the claim', () => {
    const facts = (text: string): ReturnType<typeof siteFacts> =>
      siteFacts({ ...schema, pages: [{ ...schema.pages[0]!, blocks: [{ type: 'generic_section', rawHtml: `<p>${text}</p>` }] }] })
    const run = (content: string, text: string): string[] => contentErrors([{ path: 'page.tsx', content }], facts(text))
    expect(run('const a = <p>Fully insured</p>', 'We work with all insurance companies')).toHaveLength(1)
    expect(run('const a = <p>Bonded</p>', 'Bonding and permits handled')).toHaveLength(1)
    expect(run('const a = <p>Certified</p>', 'Gift certificates available')).toHaveLength(1)
    expect(run('const a = <p>Fully insured</p>', 'We are fully insured')).toEqual([])
    expect(run('const a = <p>Certified</p>', 'Our certification is current')).toEqual([])
    expect(run('const a = <p>Emergency service</p>', 'In an emergency call 911')).toHaveLength(1)
  })
})

describe('rounded frames', () => {
  const logoSchema: SiteSchema = { ...schema, logoUrl: 'https://plumber.test/mascot.png', images: [{ url: 'https://plumber.test/mascot.png', kind: 'logo', isGraphic: true, pageUrl: 'https://plumber.test/', order: 0 }, ...(schema.images ?? [])] }
  const run = (content: string): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(logoSchema))

  it('accepts rounded-full with object-contain and padding on a graphic, and still reports it without padding', () => {
    expect(run('const a = <Image src="https://plumber.test/banner.jpg" className="h-12 w-12 rounded-full object-contain p-1" />')).toEqual([])
    expect(run('const a = <Image src="https://plumber.test/banner.jpg" className="h-12 w-12 rounded-full object-contain" />')).toHaveLength(1)
    expect(run('const a = <Image src="https://plumber.test/banner.jpg" className="h-12 w-12 rounded-full object-contain p-0" />')).toHaveLength(1)
    expect(run('const a = <Image src="https://plumber.test/banner.jpg" className="rounded-full object-cover p-2" />')).toHaveLength(1)
  })

  it('never reports the logo', () => {
    expect(run('const a = <Image src="https://plumber.test/mascot.png" className="rounded-full object-cover" />')).toEqual([])
  })
})


describe('stacked graphics', () => {
  const twoGraphics: SiteSchema = {
    ...schema,
    images: [...(schema.images ?? []), { url: 'https://plumber.test/mascot.jpg', kind: 'photo', isGraphic: true, pageUrl: 'https://plumber.test/', order: 1 }],
  }
  const run = (wrapper: string): string[] =>
    contentErrors(
      [{ path: 'page.tsx', content: `const a = <div className="${wrapper}">\n  <Image src="https://plumber.test/banner.jpg?w=512" alt="" width={512} height={298} />\n  <Image src="https://plumber.test/mascot.jpg" alt="" width={683} height={1024} />\n</div>` }],
      siteFacts(twoGraphics)
    )

  it('sends back two graphics sharing one spot, stacked or side by side', () => {
    expect(run('flex flex-col items-center gap-8')).toHaveLength(1)
    expect(run('mx-auto')[0]).toContain('share one spot')
    expect(run('flex flex-col sm:flex-row gap-8')).toHaveLength(1)
  })

  it('sees through a wrapper around each image', () => {
    const wrapped = '<div className="flex flex-col gap-8">\n  <div className="max-w-md"><Image src="https://plumber.test/banner.jpg?w=512" alt="" /></div>\n  <div><Image src="https://plumber.test/mascot.jpg" alt="" /></div>\n</div>'
    expect(contentErrors([{ path: 'page.tsx', content: `const a = ${wrapped}` }], siteFacts(twoGraphics))).toHaveLength(1)
  })

  it('lets a gallery grid show graphics in a row', () => {
    expect(run('grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6')).toEqual([])
  })
})

describe('review fixes', () => {
  const withBlocks = (blocks: SiteSchema['pages'][number]['blocks'], extra: Partial<SiteSchema> = {}): SiteSchema => ({ ...schema, ...extra, pages: [{ ...schema.pages[0]!, blocks }] })
  const claims = (content: string, facts: SiteSchema = schema): string[] => contentErrors([{ path: 'page.tsx', content }], siteFacts(facts))
  const galleryOf = (...urls: string[]) => ({ ...schema.pages[0]!, blocks: [{ type: 'image_gallery' as const, images: urls.map((url) => ({ url })) }] })
  const wix = 'https://static.wixstatic.com/media/a~mv2.jpg/v1/fill/w_600,h_400,al_c,q_80/a~mv2.jpg'

  it('keeps a URL with commas whole', () => {
    expect(galleryErrors([{ path: 'src/app/g/page.tsx', content: `const a = <Image src="${wix}" />` }], galleryOf(wix))).toEqual([])
  })

  it('treats a thumbnail and its original as one photo', () => {
    expect(galleryErrors([{ path: 'src/app/g/page.tsx', content: 'const a = <Image src="https://plumber.test/up/job.jpg" />' }], galleryOf('https://plumber.test/up/job-300x200.jpg'))).toEqual([])
    expect(galleryErrors([{ path: 'src/app/g/page.tsx', content: 'const a = <Image src="https://plumber.test/up/job-2.jpg" />' }], galleryOf('https://plumber.test/up/job.jpg'))).toHaveLength(1)
    expect(galleryErrors([{ path: 'src/app/g/page.tsx', content: 'const a = <Image src="https://static.wixstatic.com/media/a~mv2.jpg" />' }], galleryOf(wix))).toEqual([])
  })

  it('does not ask an inner page to repeat the home hero', () => {
    const page = galleryOf('https://plumber.test/hero.jpg', 'https://plumber.test/b.jpg')
    const file = [{ path: 'src/app/g/page.tsx', content: 'const a = <Image src="https://plumber.test/b.jpg" />' }]
    expect(galleryErrors(file, page)).toHaveLength(1)
    expect(galleryErrors(file, page, ['https://plumber.test/hero.jpg'])).toEqual([])
  })

  it('accepts the main action and nav labels on any path, but not other actions', () => {
    const run = (link: string, allowed = {}): string[] => linkErrors([{ path: 'Navbar.tsx', content: `const a = ${link}` }], new Set(['/', '/case-review', '/classes']), allowed)
    const main = { mainAction: { text: 'Request a consultation', url: '/case-review' } }
    expect(run('<Link href="/case-review">Request a consultation</Link>')).toHaveLength(1)
    expect(run('<Link href="/case-review">Request a consultation</Link>', main)).toEqual([])
    expect(run('<Link href="/classes">Schedule</Link>')).toHaveLength(1)
    expect(run('<Link href="/classes">Schedule</Link>', { nav: [{ label: 'Schedule', url: '/classes' }] })).toEqual([])
    expect(run('<Link href="/classes">Book a class</Link>', { nav: [{ label: 'Schedule', url: '/classes' }] })).toHaveLength(1)
  })

  it('does not call "emergency, call 911" an emergency service, but still catches an invented one', () => {
    const text = 'const a = <p>If this is an emergency, call 911.</p>'
    expect(claims(text)).toEqual([])
    expect(claims('const a = <p>We offer emergency service</p>')).toHaveLength(1)
    expect(claims('const a = <p>We take emergency calls</p>')).toHaveLength(1)
    expect(claims('const a = <p>We take emergency calls</p>', withBlocks([{ type: 'generic_section', rawHtml: '<p>Emergency calls answered</p>' }]))).toEqual([])
    expect(claims('const a = <p>We take emergency calls</p>', withBlocks([{ type: 'generic_section', rawHtml: '<p>In an emergency call 911</p>' }]))).toHaveLength(1)
  })

  it('reads "24-Hr." and "Lic. #" as backing', () => {
    expect(claims('const a = <p>24-hour towing</p>', withBlocks([{ type: 'generic_section', rawHtml: '<p>24-Hr. Towing</p>' }]))).toEqual([])
    expect(claims('const a = <p>Licensed and ready</p>', withBlocks([{ type: 'generic_section', rawHtml: '<p>VA Lic. #2705012345</p>' }]))).toEqual([])
  })

  it('sees object-cover and rounded-full behind a variant prefix', () => {
    expect(claims('const a = <Image src="https://plumber.test/banner.jpg" className="md:object-cover" />')).toHaveLength(1)
    expect(claims('const a = <Image src="https://plumber.test/banner.jpg" className="lg:rounded-full" />')).toHaveLength(1)
  })

  it('does not call a gallery of graphics a stack', () => {
    const graphics: SiteSchema = {
      ...schema,
      images: [...(schema.images ?? []), { url: 'https://plumber.test/mascot.jpg', kind: 'photo', isGraphic: true, pageUrl: 'https://plumber.test/', order: 1 }],
      pages: [{ ...schema.pages[0]!, blocks: [{ type: 'image_gallery', images: [{ url: 'https://plumber.test/banner.jpg' }, { url: 'https://plumber.test/mascot.jpg' }] }] }],
    }
    const content = 'const a = <div className="grid sm:grid-cols-2">\n  <Image src="https://plumber.test/banner.jpg" alt="" />\n  <Image src="https://plumber.test/mascot.jpg" alt="" />\n</div>'
    expect(claims(content, graphics)).toEqual([])
  })
})
