import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { PageArchetype } from '@modernizer/schema'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { generateFavicon, generateIconSvg, generateMetadataExport, installLogo, isRoundBadge, localLogoUrl, monogram, siteOrigin } from './site-shell.js'

const schema = {
  siteName: 'The Correll Firm',
  tagline: 'Injury lawyers in Winchester',
  rootUrl: 'https://web.archive.org/web/2024/https://correllfirm.com/about',
  heroImageUrl: 'https://correllfirm.com/hero.jpg',
}

describe('generateMetadataExport', () => {
  it('adds Open Graph and Twitter tags with the hero photo', () => {
    const code = generateMetadataExport(schema)
    expect(code).toContain('metadataBase: new URL("https://correllfirm.com")')
    expect(code).toContain('openGraph: {')
    expect(code).toContain('images: [{ url: "https://correllfirm.com/hero.jpg"')
    expect(code).toContain("card: 'summary_large_image'")
    expect(code).toContain('description: "Injury lawyers in Winchester"')
  })

  it('falls back to the logo, then to a text-only card', () => {
    expect(generateMetadataExport({ ...schema, heroImageUrl: undefined, logoUrl: 'https://correllfirm.com/logo.png' })).toContain('logo.png')
    const bare = generateMetadataExport({ ...schema, heroImageUrl: 'data:image/png;base64,AAAA' })
    expect(bare).not.toContain('images:')
    expect(bare).toContain("card: 'summary'")
  })

  it('accepts a path on the site, since metadataBase makes it a full address, but not an SVG logo', () => {
    expect(generateMetadataExport({ ...schema, heroImageUrl: undefined, logoUrl: '/logo.png' })).toContain('images: [{ url: "/logo.png"')
    expect(generateMetadataExport({ ...schema, heroImageUrl: '/local.jpg' })).toContain('images: [{ url: "/local.jpg"')
    const svg = generateMetadataExport({ ...schema, heroImageUrl: undefined, logoUrl: '/logo.svg' })
    expect(svg).not.toContain('images:')
    expect(svg).toContain("card: 'summary'")
  })
})

describe('description without a slogan', () => {
  const describedBy = (body: string): string =>
    generateMetadataExport({ siteName: 'Brant', rootUrl: 'https://brant.test/', pages: [{ url: 'https://brant.test/', title: 'Brant', archetype: PageArchetype.Home, blocks: [{ type: 'text_section', body }] }] })

  it('uses the home page\'s opening sentence, cut at a word when it is long', () => {
    expect(describedBy(`Brant has fixed pipes in Winchester since 2003. ${'More text. '.repeat(30)}`)).toContain('description: "Brant has fixed pipes in Winchester since 2003.')
    expect(describedBy('plumbing '.repeat(40))).toMatch(/description: "(plumbing ){5,}plumbing…"/)
    expect(generateMetadataExport({ siteName: 'Brant', rootUrl: 'https://brant.test/' })).toContain('description: "Brant"')
  })
})

describe('description sources', () => {
  const home = (blocks: NonNullable<Parameters<typeof generateMetadataExport>[0]['pages']>[number]['blocks'], metaDescription?: string): string =>
    generateMetadataExport({ siteName: 'Brant', rootUrl: 'https://brant.test/', pages: [{ url: 'https://brant.test/', title: 'Brant', archetype: PageArchetype.Home, ...(metaDescription && { metaDescription }), blocks }] })
  const prose = { type: 'text_section' as const, body: 'Brant has fixed pipes in Winchester since 2003, and we still answer every call.' }

  it('prefers the home meta description, then the hero subheading, then prose', () => {
    expect(home([prose], 'Winchester plumbers who show up on time.')).toContain('description: "Winchester plumbers who show up on time."')
    expect(home([{ type: 'hero', heading: 'Brant', subheading: 'Plumbing done right, the first time around.' }, prose])).toContain('description: "Plumbing done right, the first time around."')
    expect(home([prose])).toContain('description: "Brant has fixed pipes')
  })

  it('skips opening hours, platform filler and calls to action', () => {
    const hours = { type: 'text_section' as const, body: 'Monday - Friday 8am - 5pm, Saturday 9am - 1pm' }
    expect(home([hours, prose])).toContain('description: "Brant has fixed pipes')
    expect(home([hours, prose], 'Visit the post for more.')).toContain('description: "Brant has fixed pipes')
    expect(home([prose], 'Call us today for a free estimate!')).toContain('description: "Brant has fixed pipes')
    expect(home([hours])).toContain('description: "Brant"')
  })

  it('cuts a long meta description at a sentence', () => {
    const long = `Brant has fixed pipes in Winchester since 2003. ${'More words here. '.repeat(30)}`
    expect(home([], long)).toMatch(/description: "Brant has fixed pipes in Winchester since 2003\. [^"]{0,115}\."/)
  })
})

describe('favicon', () => {
  it('uses the first real word of the name', () => {
    expect(monogram('The Correll Firm')).toBe('C')
    expect(monogram('  doppio bunny')).toBe('D')
    expect(monogram('!!!')).toBe('S')
  })

  it('draws the initial in the brand colors and escapes them', () => {
    const svg = generateIconSvg('Brant & Sons', { primary: '#1e3a8a', primaryForeground: '#ffffff' })
    expect(svg).toContain('fill="#1e3a8a"')
    expect(svg).toContain('>B</text>')
  })

  it('is the header logo when there is one, and the initial when its file is unusable', async () => {
    const palette = { primary: '#1e3a8a', primaryForeground: '#ffffff' }
    const site = { siteName: 'Brant & Sons', logoUrl: 'https://brant.test/logo.png' }
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      fetchMock.mockResolvedValueOnce(new Response('png', { headers: { 'content-type': 'image/png' } }))
      expect(await generateFavicon(site, palette)).toContain(`href="data:image/png;base64,${Buffer.from('png').toString('base64')}"`)
      fetchMock.mockResolvedValueOnce(new Response('gone', { status: 404 }))
      expect(await generateFavicon(site, palette)).toContain('>B</text>')
      fetchMock.mockResolvedValueOnce(new Response('<html>', { headers: { 'content-type': 'text/html' } }))
      expect(await generateFavicon(site, palette)).toContain('>B</text>')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('uses a replacement logo file for the site and the favicon, and refuses other files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'logo-'))
    try {
      const file = join(dir, 'New Logo.PNG')
      await writeFile(file, 'png')
      expect(localLogoUrl(file)).toBe('/logo.png')
      await installLogo(dir, file)
      expect(await readFile(join(dir, 'public/logo.png'), 'utf8')).toBe('png')
      expect(await generateFavicon({ siteName: 'Brant', logoUrl: '/logo.png' }, { primary: '#000000', primaryForeground: '#ffffff' }, file)).toContain('data:image/png;base64,')
      expect(() => localLogoUrl('logo.pdf')).toThrow('not a logo image')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reads the origin through a Wayback URL', () => {
    expect(siteOrigin('http://web.archive.org/web/2020id_/http://drbobbyamos.com/')).toBe('http://drbobbyamos.com')
  })
})

describe('isRoundBadge', () => {
  it('knows a logo drawn on a disc that fills its square canvas', () => {
    expect(isRoundBadge('<svg viewBox="-7.4 -8.3 526 526"><circle cx="255.6" cy="254.7" r="263" fill="#0b2239"/><path d="M0 0"/></svg>')).toBe(true)
  })

  it('does not take a wide logo, an outline, or a small dot for one', () => {
    expect(isRoundBadge('<svg viewBox="0 0 512 298"><circle cx="256" cy="149" r="140"/></svg>')).toBe(false)
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="none" stroke="#000"/></svg>')).toBe(false)
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><path d="M0 0"/><circle cx="50" cy="50" r="50"/></svg>')).toBe(false)
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><circle cx="80" cy="80" r="10"/></svg>')).toBe(false)
  })

  it('reads the fill from a style attribute or a class rule, not only a fill attribute', () => {
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" style="fill:none;stroke:#000"/></svg>')).toBe(false)
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><style>.st0{fill:none;stroke:#000}</style><circle class="st0" cx="50" cy="50" r="50"/></svg>')).toBe(false)
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><style>.st0{fill:#0b2239}</style><circle class="st0" cx="50" cy="50" r="50"/></svg>')).toBe(true)
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" style="fill:#0b2239"/></svg>')).toBe(true)
    // A class whose rule is not in the file: undeterminable, so not taken for a disc
    expect(isRoundBadge('<svg viewBox="0 0 100 100"><circle class="st0" cx="50" cy="50" r="50"/></svg>')).toBe(false)
  })
})
