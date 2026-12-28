import { describe, expect, it } from 'vitest'
import { PageArchetype } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'

import { NO_LABEL_RULE, buildPagePrompt } from './page-prompt.js'
import { buildShellPrompt } from './shell-prompt.js'
import { generateClaudeLayout } from '../layout.js'

const site = (overrides: Partial<SiteSchema>): SiteSchema => ({
  rootUrl: 'https://example.com/',
  siteName: 'Example',
  brandColors: { primary: '#1d4ed8' },
  nav: [{ label: 'Contact', url: '/contact' }],
  pages: [{ url: 'https://example.com/', title: 'Home', archetype: PageArchetype.Home, blocks: [] }],
  footer: { phone: '(540) 555-0100' },
  ...overrides,
})

const withPage = (path: string, title: string): SiteSchema['pages'] => [
  ...site({}).pages,
  { url: `https://example.com${path}`, title, archetype: PageArchetype.Generic, blocks: [] },
]

describe('vertical design direction in the Claude prompts', () => {
  it('gives a dental practice its own fonts, header and main action', () => {
    const { cached, task } = buildShellPrompt(site({ siteName: 'Valley Family Dentistry', nav: [{ label: 'New Patients', url: '/new-patients' }], pages: withPage('/contact', 'Contact') }))
    expect(cached).toContain('## Design Direction (Dental and orthodontic practice)')
    expect(generateClaudeLayout(site({ siteName: 'Valley Family Dentistry' }))).toContain("Playfair_Display({ subsets: ['latin'], display: 'swap', variable: '--font-display' })")
    expect(task).toContain('Do NOT generate it')
    expect(task).toContain('"Book an appointment"')
    expect(task).toContain('(540) 555-0100 as a tap-to-call')
    expect(task).toContain('At most 6 top-level links')
  })

  it('leaves the header phone out for a restaurant', () => {
    const { cached, task } = buildShellPrompt(site({ siteName: 'Antica Trattoria', nav: [{ label: 'Menu', url: '/menu' }, { label: 'Reservations', url: '/reservations' }], pages: withPage('/reservations', 'Reservations') }))
    expect(cached).toContain('Fraunces')
    expect(task).toContain('"Make a reservation"')
    expect(task).not.toContain('tap-to-call')
  })

  it('drops labels above headings for a trade but keeps them for softer verticals', () => {
    const taskFor = (vertical: 'home-services' | 'dental'): string => {
      const schema = site({ vertical, pages: withPage('/about', 'About') })
      return buildPagePrompt(schema, schema.pages[1]!, '').task
    }
    expect(taskFor('home-services')).toContain(NO_LABEL_RULE)
    expect(taskFor('dental')).not.toContain(NO_LABEL_RULE)
  })

  it('uses the vertical set on the schema over detection', () => {
    const { cached } = buildShellPrompt(site({ siteName: 'Valley Family Dentistry', vertical: 'home-services' }))
    expect(cached).toContain('Home services')
  })

  it('forbids invented facts and takes the phone from a contact block when the footer has none', () => {
    const contactPage = { url: 'https://example.com/contact', title: 'Contact', archetype: PageArchetype.Contact, blocks: [{ type: 'contact_info' as const, phone: '540-667-8287' }] }
    const schema = site({ siteName: 'Amos Family Dentistry', footer: undefined, pages: [...site({}).pages, contactPage] })
    const { cached, task } = buildShellPrompt(schema)
    expect(cached).toContain('never use placeholder numbers like 555')
    expect(cached).toContain('- Phone: 540-667-8287')
    expect(task).toContain('540-667-8287 as a tap-to-call')
  })

  it('shares one cached context between the shell and every page', () => {
    const schema = site({ siteName: 'J Hood Plumbing and Heating' })
    const page = schema.pages[0]
    if (!page) throw new Error('fixture has no page')
    expect(buildPagePrompt(schema, page, '').cached).toBe(buildShellPrompt(schema).cached)
  })
})

describe('layout lessons in the page prompts', () => {
  const menuBlock = {
    type: 'menu' as const,
    categories: [
      { name: 'Espresso', items: [{ name: 'Latte', price: '$5.04+', imageUrl: 'https://example.com/latte.png' }, { name: 'Mocha', price: '$5.50', imageUrl: 'https://example.com/mocha.png' }] },
      { name: 'Bakery', items: [{ name: 'Scone', price: '$5.69', imageUrl: 'https://example.com/scone.png' }] },
    ],
  }
  const schema = site({
    siteName: '17 Hands Coffee',
    nav: [],
    pages: [
      { url: 'https://example.com/', title: 'Home - 17 HANDS COFFEE', archetype: PageArchetype.Home, blocks: [] },
      { url: 'https://example.com/Gallery', title: 'Gallery - 17 HANDS COFFEE', archetype: PageArchetype.Generic, blocks: [] },
      { url: 'https://example.com/order', title: 'Menu', archetype: PageArchetype.Generic, blocks: [menuBlock] },
    ],
  })
  const [home, gallery, menuPage] = schema.pages
  if (!home || !gallery || !menuPage) throw new Error('fixture pages missing')

  it('lists Home, Menu and Gallery with clean labels', () => {
    const { cached, task } = buildShellPrompt(schema)
    expect(cached).toContain('Home: /\n  Gallery: /Gallery\n  Menu: /order')
    expect(task).toContain('Render every Navigation link')
  })

  it('features real menu items on the home page and orders its sections', () => {
    const { task } = buildPagePrompt(schema, home, '')
    expect(task).toContain('## Menu Favorites (real items from the menu at /order')
    expect(task).toContain('- Latte, $5.04+')
    expect(task).toContain('Never place two photo-only grids')
    expect(task).not.toContain('Open with the provided `PageHeader`')
  })

  it('keeps inner page headers compact and puts a menu on screen first', () => {
    expect(buildPagePrompt(schema, gallery, '').task).toContain('Open with the provided `PageHeader`')
    expect(buildPagePrompt(schema, gallery, '').task).not.toContain('sticky category bar')
    expect(buildPagePrompt(schema, menuPage, '').task).toContain('sticky category bar')
  })

  it('hands the menu page its category links instead of letting it write a bar', () => {
    const { task } = buildPagePrompt(schema, menuPage, '')
    expect(task).toContain('categories={[{"id":"menu-1-espresso","label":"Espresso"},{"id":"menu-2-bakery","label":"Bakery"}]}')
    expect(task).toContain('no "use client"')
  })
})

describe('lessons from a restaurant with no website', () => {
  const schema = site({
    siteName: 'Ember Tacos',
    vertical: 'restaurant',
    brandColors: { primary: '#b23c0b', secondary: '#cc9541' },
    logoUrl: 'https://example.com/logo-152x152.png',
    images: [{ url: 'https://example.com/logo-152x152.png', kind: 'logo', width: 152, height: 152, pageUrl: 'https://example.com/', order: 0 }],
    pages: withPage('/menu', 'Menu'),
  })

  it('never offers reservations the restaurant does not take', () => {
    const shell = buildShellPrompt(schema)
    expect(shell.task).toContain('"See the menu", linked to /menu')
    expect(shell.cached + shell.task).not.toContain('Make a reservation')
  })

  it('caps a small logo at its own size', () => {
    expect(buildShellPrompt(schema).cached).toContain('never show it wider than 152px')
  })

  it('says the secondary surface is light', () => {
    expect(buildShellPrompt(schema).cached).toContain('LIGHT neutrals')
  })
})

describe('home and menu page rules', () => {
  const menuBlock = {
    type: 'menu' as const,
    categories: [
      { name: '6 Inch Subs', items: [{ name: 'Italian', price: '$8' }] },
      { name: '12 Inch Subs', items: [{ name: 'Italian', price: '$14' }] },
    ],
  }
  const pageOf = (url: string, archetype: PageArchetype, blocks: SiteSchema['pages'][number]['blocks'] = []): SiteSchema['pages'][number] => ({ url, title: url, archetype, blocks })

  it('gives a menu page padding for the category bar that bleeds past its container', () => {
    const menuPage = pageOf('https://example.com/menu', PageArchetype.Generic, [menuBlock])
    const task = buildPagePrompt(site({ pages: [pageOf('https://example.com/', PageArchetype.Home), menuPage] }), menuPage, '').task
    expect(task).toContain('px-4 sm:px-6 lg:px-8')
    expect(task).toContain('scroll sideways')
  })

  it('keeps full names for categories that shorten to the same label', () => {
    const menuPage = pageOf('https://example.com/menu', PageArchetype.Generic, [menuBlock])
    const task = buildPagePrompt(site({ pages: [pageOf('https://example.com/', PageArchetype.Home), menuPage] }), menuPage, '').task
    expect(task).toContain('"label":"6 Inch Subs"')
    expect(task).toContain('"label":"12 Inch Subs"')
  })

  it('does not hand a home page that holds the menu the menu-page rules', () => {
    const home = pageOf('https://example.com/', PageArchetype.Home, [menuBlock])
    const { task } = buildPagePrompt(site({ pages: [home] }), home, '')
    expect(task).not.toContain('sticky category bar')
    expect(task).toContain('also holds the full menu')
    expect(task).toContain('"id":"menu-1-6-inch-subs"')
  })

  it('treats the page at the root URL\'s own route as the home page', () => {
    const home = pageOf('https://example.com/home', PageArchetype.Home)
    const { task } = buildPagePrompt(site({ rootUrl: 'https://example.com/home', pages: [home, pageOf('https://example.com/about', PageArchetype.About)] }), home, '')
    expect(task).not.toContain('Open with the provided `PageHeader`')
    expect(task).toContain('Order the home page sections')
  })

  it('treats the Home archetype as home when no page is at the root route', () => {
    const home = pageOf('https://example.com/welcome', PageArchetype.Home)
    const { task } = buildPagePrompt(site({ pages: [home] }), home, '')
    expect(task).not.toContain('Open with the provided `PageHeader`')
  })

  it('orders a cafe home with its menu favorites and any other vertical by its own profile', () => {
    const dentist = site({ siteName: 'Valley Family Dentistry' })
    const dentistHome = dentist.pages[0]
    if (!dentistHome) throw new Error('fixture has no page')
    const dentalTask = buildPagePrompt(dentist, dentistHome, '').task
    expect(dentalTask).toContain('as "Home page, in this order" in the Design Direction says')
    expect(dentalTask).toContain('Never place two photo-only grids')
    expect(dentalTask).not.toContain('what the business offers')
    const cafe = site({ siteName: 'Bean Cafe', vertical: 'cafe' })
    const cafeHome = cafe.pages[0]
    if (!cafeHome) throw new Error('fixture has no page')
    expect(buildPagePrompt(cafe, cafeHome, '').task).toContain('what the business offers')
  })

  it('caps a logo only at the file\'s own width, never for a vector or a display size', () => {
    const logo = (url: string, width: number): SiteSchema => site({ logoUrl: url, images: [{ url, kind: 'logo', width, height: width, pageUrl: 'https://example.com/', order: 0 }] })
    expect(buildShellPrompt(logo('https://example.com/logo-152x152.png', 152)).cached).toContain('never show it wider than 152px')
    expect(buildShellPrompt(logo('https://example.com/logo.png', 152)).cached).not.toContain('never show it wider')
    expect(buildShellPrompt(logo('https://example.com/logo-152x152.svg', 152)).cached).not.toContain('never show it wider')
  })

  it('links the main action to an external booking page in the nav', () => {
    const schema = site({ siteName: 'Antica Trattoria', vertical: 'restaurant', nav: [{ label: 'Reserve', url: 'https://www.opentable.com/r/antica' }] })
    expect(buildShellPrompt(schema).task).toContain('linked to https://www.opentable.com/r/antica')
  })
})

describe('the logo in the home hero', () => {
  const withHero = (shows: string): SiteSchema =>
    site({
      siteName: 'Stacey Plumbing LLC',
      logoUrl: 'https://example.com/logo.png',
      heroImageUrl: 'https://example.com/van.jpg?w=2048',
      images: [
        { url: 'https://example.com/logo.png', kind: 'logo', pageUrl: 'https://example.com/', order: 0 },
        { url: 'https://example.com/van.jpg?w=1024', kind: 'photo', description: shows, pageUrl: 'https://example.com/', order: 1 },
      ],
    })

  it('features an emblem beside a plain photo', () => {
    const { cached } = buildShellPrompt(withHero('Two workers digging a trench in a yard'))
    expect(cached).toContain('feature it large in the home hero')
    expect(cached).toContain('(shows: Two workers digging a trench in a yard)')
  })

  it('leaves it to the header when the photo already shows the name', () => {
    for (const shows of ['White work van lettered with Stacey Plumbing branding', 'Truck door reading Stacey Plumbing']) {
      const { cached } = buildShellPrompt(withHero(shows))
      expect(cached).not.toContain('feature it large in the home hero')
      expect(cached).toContain('already shows the business\'s name or logo')
      expect(cached).toContain('solid light badge')
    }
  })
})

describe('text over the hero photo', () => {
  it('asks for a scrim strongest behind the words, across on desktop and bottom-up on phones', () => {
    const { cached } = buildShellPrompt(site({ heroImageUrl: 'https://example.com/van.jpg' }))
    expect(cached).toContain('lg:bg-gradient-to-r lg:from-black/90')
    expect(cached).toContain('bg-gradient-to-t from-black/90')
  })
})

describe('image sizes in the prompt', () => {
  it('gives each image its shape, so a tall mascot and a wide logo can be sized alike', () => {
    const { task } = buildPagePrompt(
      site({ images: [{ url: 'https://example.com/mascot.jpg', kind: 'photo', width: 683, height: 1024, isGraphic: true, pageUrl: 'https://example.com/', order: 1 }] }),
      site({}).pages[0]!,
      ''
    )
    expect(task).toContain('https://example.com/mascot.jpg [shape 0.7:1, file size unknown]')
  })

  it('lists a size only when it is the file\'s own', () => {
    const { task } = buildPagePrompt(
      site({ images: [{ url: 'https://example.com/banner-2048x600.png', kind: 'photo', width: 300, height: 88, isGraphic: true, pageUrl: 'https://example.com/', order: 1 }] }),
      site({}).pages[0]!,
      ''
    )
    expect(task).toContain('https://example.com/banner-2048x600.png [2048x601]')
    expect(task).not.toContain('[300x88]')
  })

  it('has a graphic beside text grow to the height of that text, capped at its own width', () => {
    const { cached } = buildShellPrompt(site({}))
    expect(cached).toContain('`items-stretch`, not `items-center`')
    expect(cached).toContain('never turns blurry')
  })
})

describe('a round logo and the hero photo across pages', () => {
  const logo = (description?: string): SiteSchema =>
    site({ logoUrl: '/logo.svg', images: [{ url: '/logo.svg', kind: 'logo', isGraphic: true, ...(description && { description }), pageUrl: 'https://example.com/', order: 0 }] })

  it('shows a round logo as it is, with no second circle around it', () => {
    expect(buildShellPrompt(logo('A round badge: the logo is drawn on its own solid disc')).cached).toContain('never inside a second circle')
    expect(buildShellPrompt(logo()).cached).toContain('solid light badge')
  })

  it('keeps the home hero photo off the page it came from', () => {
    const van = 'https://example.com/van.jpg?w=1024'
    const schema = site({
      heroImageUrl: 'https://example.com/van.jpg?w=2048',
      images: [
        { url: van, kind: 'photo', pageUrl: 'https://example.com/about', order: 0 },
        { url: 'https://example.com/crew.jpg', kind: 'photo', pageUrl: 'https://example.com/about', order: 1 },
      ],
      pages: withPage('/about', 'About'),
    })
    const { task } = buildPagePrompt(schema, schema.pages[1]!, '')
    expect(task).toContain('https://example.com/crew.jpg')
    expect(task).not.toContain(van)
  })
})
