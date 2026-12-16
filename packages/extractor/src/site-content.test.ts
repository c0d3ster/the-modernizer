import { leadSiteContentSchema } from '@modernizer/schema'
import { describe, expect, it, vi } from 'vitest'

import { buildSiteContent, captureSiteContent, contactInfo, findSubpageUrls, navItems, siteFonts, socialLinks } from './site-content.js'
import type { SitePage } from './site-content.js'

const HOME_URL = 'https://goodplumbing.example.com/'
const NOW = new Date('2026-12-13T09:30:00.000Z')

const page = (url: string, body: string, head = ''): SitePage => ({
  url,
  rawHtml: `<!doctype html><html><head>${head}</head><body>${body}</body></html>`,
})

const NAV = `<nav><ul>
  <li><a href="/">Home</a></li>
  <li><a href="/services">Services</a><ul><li><a href="/services/drains">Drains</a></li></ul></li>
  <li><a href="/our-story">Our Story</a></li>
  <li><a href="/contact-us">Contact</a></li>
</ul></nav>`

const FOOTER = `<footer>
  <p>Good Plumbing Co</p>
  <a href="tel:+17575550101">(757) 555-0101</a>
  <a href="mailto:office@goodplumbing.example.com?subject=Hi">Email us</a>
  <address>1 Good St, Virginia Beach, VA 23451</address>
  <a href="https://www.facebook.com/goodplumbingvb">Facebook</a>
  <a href="https://instagram.com/goodplumbingvb/">Instagram</a>
  <a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>
  <a href="https://twitter.com/intent/tweet?url=x">Tweet</a>
</footer>`

const HEAD = `<title>Good Plumbing Co | Virginia Beach Plumbers</title>
  <meta name="description" content="Licensed plumbers serving Virginia Beach since 1987.">
  <meta name="theme-color" content="#0a4d8c">
  <link rel="icon" href="/favicon.png">
  <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;700&family=Open+Sans&display=swap" rel="stylesheet">
  <style>body { font-family: 'Open Sans', Arial, sans-serif } .fa { font-family: FontAwesome }</style>`

const WITH_LOGO = page(
  HOME_URL,
  `<header><a href="/"><img src="/wp-content/uploads/good-plumbing.png" alt="Good Plumbing Co"></a>${NAV}</header>
  <main>
    <h1>Fast, reliable plumbing</h1>
    <p class="tagline">Family owned since 1987</p>
    <img src="/wp-content/uploads/van-1600x900.jpg" alt="Our van at a job">
    <img src="/wp-content/uploads/crew-1400x800.jpg" alt="The crew">
    <img src="/icons/star.svg" alt="">
    <p>We fix leaks, clear drains and install water heaters across Hampton Roads, with upfront pricing and same-day service.</p>
  </main>
  ${FOOTER}`,
  HEAD
)

const ABOUT = page(
  'https://goodplumbing.example.com/our-story',
  `<header>${NAV}</header><main><h1>Our story</h1>
  <p>Good Plumbing Co started in 1987 when Frank Good bought his first truck and answered every call himself.</p>
  <p>Today his grandchildren run the shop, and the same promise holds: honest prices and work that lasts.</p>
  <img src="/wp-content/uploads/frank-1200x800.jpg" alt="Frank Good in 1987">
  </main>${FOOTER}`
)

const CONTACT = page(
  'https://goodplumbing.example.com/contact-us',
  `<header>${NAV}</header><main><h1>Contact</h1><div class="hours">Hours: Mon-Fri 8am-5pm</div></main>${FOOTER}`
)

describe('findSubpageUrls', () => {
  it('finds the about page by nav label and the contact page by path', () => {
    expect(findSubpageUrls(WITH_LOGO)).toEqual({
      about: 'https://goodplumbing.example.com/our-story',
      contact: 'https://goodplumbing.example.com/contact-us',
    })
  })

  it('ignores off-site links and the homepage itself', () => {
    const home = page(HOME_URL, '<nav><a href="/">About</a><a href="https://other.example.com/about">About us</a></nav>')
    expect(findSubpageUrls(home)).toEqual({})
  })
})

describe('buildSiteContent', () => {
  it('captures a header logo and the homepage basics', () => {
    const content = buildSiteContent({ home: WITH_LOGO }, NOW)

    expect(leadSiteContentSchema.safeParse(content).success).toBe(true)
    expect(content).toMatchObject({
      capturedAt: NOW.toISOString(),
      siteName: 'Good Plumbing Co',
      tagline: 'Family owned since 1987',
      description: 'Licensed plumbers serving Virginia Beach since 1987.',
      headline: 'Fast, reliable plumbing',
      logoUrl: 'https://goodplumbing.example.com/wp-content/uploads/good-plumbing.png',
      faviconUrl: 'https://goodplumbing.example.com/favicon.png',
      brandColors: { primary: '#0a4d8c' },
      fonts: ['Montserrat', 'Open Sans'],
      footer: { phone: '(757) 555-0101', email: 'office@goodplumbing.example.com', address: '1 Good St, Virginia Beach, VA 23451' },
    })
    expect(content.about).toMatch(/^We fix leaks/)
    expect(content.heroCandidates).toEqual([
      'https://goodplumbing.example.com/wp-content/uploads/van-1600x900.jpg',
      'https://goodplumbing.example.com/wp-content/uploads/crew-1400x800.jpg',
    ])
    // The logo and photos, no icons
    expect(content.images.map(({ kind }) => kind)).toEqual(['logo', 'photo', 'photo'])
    // Top level only
    expect(content.nav.map(({ label }) => label)).toEqual(['Home', 'Services', 'Our Story', 'Contact'])
  })

  it('falls back to og:image for the hero when the page has no usable photo', () => {
    const home = page(HOME_URL, '<main><h1>Welcome</h1></main>', '<meta property="og:image" content="/media/storefront.jpg">')
    expect(buildSiteContent({ home }, NOW).heroCandidates).toEqual(['https://goodplumbing.example.com/media/storefront.jpg'])
  })

  it('leaves logoUrl out when the site has no logo', () => {
    const home = page(HOME_URL, '<header><nav><a href="/">Home</a><a href="/about">About</a></nav></header><main><h1>Hi</h1></main>')
    const content = buildSiteContent({ home }, NOW)
    expect(content.logoUrl).toBeUndefined()
    expect(content.images).toEqual([])
  })

  it('uses a schema.org declared logo, name and opening hours', () => {
    const ld = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebSite', name: 'Site title' },
        {
          '@type': 'Plumber',
          name: 'Good Plumbing Co',
          logo: { '@type': 'ImageObject', url: 'https://cdn.example.com/brand.png' },
          openingHoursSpecification: [{ dayOfWeek: ['Monday', 'Friday'], opens: '08:00', closes: '17:00' }],
        },
      ],
    })
    const home = page(HOME_URL, `<script type="application/ld+json">${ld}</script><h1>Hi</h1>`)
    expect(buildSiteContent({ home }, NOW)).toMatchObject({
      siteName: 'Good Plumbing Co',
      logoUrl: 'https://cdn.example.com/brand.png',
      hours: 'Monday, Friday 08:00-17:00',
    })
  })

  it('keeps one profile link per social network and skips share links', () => {
    expect(buildSiteContent({ home: WITH_LOGO }, NOW).socials).toEqual([
      { platform: 'facebook', url: 'https://www.facebook.com/goodplumbingvb' },
      { platform: 'instagram', url: 'https://instagram.com/goodplumbingvb/' },
    ])
  })

  it('takes about from the about page and hours from the contact page', () => {
    const content = buildSiteContent({ home: WITH_LOGO, about: ABOUT, contact: CONTACT }, NOW)
    expect(content.about).toMatch(/^Good Plumbing Co started in 1987/)
    expect(content.about).toContain('\n\nToday his grandchildren')
    expect(content.hours).toBe('Hours: Mon-Fri 8am-5pm')
    expect(content.images.map(({ url }) => url)).toContain('https://goodplumbing.example.com/wp-content/uploads/frank-1200x800.jpg')
  })

  it('caps about at 1,500 characters', () => {
    const long = `<p>${'Plumbing done right. '.repeat(120)}</p>`
    expect(buildSiteContent({ home: page(HOME_URL, long) }, NOW).about?.length).toBeLessThanOrEqual(1_500)
  })
})

describe('captureSiteContent', () => {
  it('loads the about page found from the nav and the contact page', async () => {
    const pages: Record<string, SitePage> = { [ABOUT.url]: ABOUT, [CONTACT.url]: CONTACT }
    const fetchPage = vi.fn(async (url: string) => pages[url] ?? null)
    const content = await captureSiteContent(WITH_LOGO, fetchPage, NOW)

    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(content.about).toMatch(/^Good Plumbing Co started in 1987/)
    expect(content.hours).toBe('Hours: Mon-Fri 8am-5pm')
  })

  it('falls back to the homepage when a linked page fails to load', async () => {
    const content = await captureSiteContent(WITH_LOGO, async () => {
      throw new Error('ECONNRESET')
    }, NOW)
    expect(content.about).toMatch(/^We fix leaks/)
  })
})

describe('real-world markup', () => {
  it('finds about and contact pages behind WordPress plain permalinks', () => {
    const home = page(HOME_URL, '<nav><a href="/?page_id=2">About</a><a href="/?page_id=7">Contact</a></nav>')
    expect(findSubpageUrls(home)).toEqual({ about: `${HOME_URL}?page_id=2`, contact: `${HOME_URL}?page_id=7` })
  })

  it('takes the nav with the most same-site links, and its longest list', () => {
    const home = page(
      HOME_URL,
      `<nav class="top-bar"><a href="tel:+17575550101">Call</a><a href="https://facebook.com/goodplumbing">FB</a></nav>
      <nav><ul><li><a href="/x">X</a></li></ul><ul><li><a href="/">Home</a></li><li><a href="/services">Services</a></li><li><a href="/about">About</a></li></ul></nav>`
    )
    expect(navItems(home).map(({ label }) => label)).toEqual(['Home', 'Services', 'About'])
  })

  it('reads the number from a click-to-call link labeled "Call Now"', () => {
    expect(contactInfo('<footer><a href="tel:+17575550101">Call Now</a></footer>').phone).toBe('+17575550101')
    expect(contactInfo('<footer><a href="tel:+17575550101">(757) 555-0101</a></footer>').phone).toBe('(757) 555-0101')
  })

  it('keeps earlier footer text out of the address', () => {
    expect(contactInfo('<footer>Open 7 days a week. Visit us at 1 Good St, Virginia Beach, VA 23451</footer>').address).toBe(
      '1 Good St, Virginia Beach, VA 23451'
    )
  })

  it('reads double-quoted font families', () => {
    expect(siteFonts([page(HOME_URL, '<style>body { font-family: "Roboto", Sans-serif; }</style>')])).toEqual(['Roboto'])
  })

  it('skips LinkedIn and Pinterest share buttons in favor of the real profile', () => {
    const home = page(
      HOME_URL,
      `<a href="https://www.linkedin.com/shareArticle?mini=true&url=x">Share</a>
      <a href="https://www.pinterest.com/pin/create/button/?url=x">Pin</a>
      <a href="https://www.linkedin.com/company/good-plumbing">LinkedIn</a>`
    )
    expect(socialLinks([home])).toEqual([{ platform: 'linkedin', url: 'https://www.linkedin.com/company/good-plumbing' }])
  })

  it('takes the channel in the footer over a single video in the content', () => {
    const home = page(
      HOME_URL,
      `<p><a href="https://www.youtube.com/watch?v=abc123">Watch</a> <a href="https://youtu.be/xyz">Short link</a> <a href="https://www.youtube.com/shorts/q">Short</a></p>
      <footer><a href="https://www.youtube.com/@goodplumbing">YouTube</a></footer>`
    )
    expect(socialLinks([home])).toEqual([{ platform: 'youtube', url: 'https://www.youtube.com/@goodplumbing' }])
  })

  it('does not report the WordPress default palette as brand colors', () => {
    const presets = ['black: #000000', 'vivid-red: #cf2e2e', 'luminous-vivid-orange: #ff6900', 'vivid-cyan-blue: #0693e3']
      .map((p) => `--wp--preset--color--${p.replace(': ', ':')};`)
      .join(' ')
    const home = page(HOME_URL, `<style>body { ${presets} }</style><p>Hello</p>`)
    expect(buildSiteContent({ home }, NOW).brandColors).toBeUndefined()
  })
})
