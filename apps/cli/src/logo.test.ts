import { PageArchetype } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { checkLogo, withLogo } from './logo.js'

const OLD = 'https://shop.test/old-logo.png'
const photo = (url: string, order: number): NonNullable<SiteSchema['images']>[number] => ({ url, kind: 'photo', pageUrl: 'https://shop.test/', order })

const schema: SiteSchema = {
  rootUrl: 'https://shop.test/',
  siteName: 'Shop',
  brandColors: { primary: '#123456' },
  nav: [],
  logoUrl: OLD,
  heroImageUrl: `${OLD}?w=300`,
  images: [{ ...photo(OLD, 0), kind: 'logo' }, photo('https://shop.test/a.jpg', 1)],
  pages: [
    {
      url: 'https://shop.test/',
      title: 'Home',
      archetype: PageArchetype.Home,
      ogImage: OLD,
      blocks: [
        { type: 'hero', heading: 'Hi', backgroundImageUrl: OLD },
        { type: 'image_gallery', images: [{ url: OLD }, { url: 'https://shop.test/a.jpg' }] },
      ],
    },
  ],
}

describe('withLogo', () => {
  it('takes the old logo out of the images, hero and gallery when a web address replaces it', () => {
    const { schema: out, forLovable } = withLogo(schema, 'https://cdn.test/new.png')
    for (const result of [out, forLovable]) {
      expect(result.logoUrl).toBe('https://cdn.test/new.png')
      expect(result.heroImageUrl).toBeUndefined()
      expect(result.images?.map((i) => i.url)).toEqual(['https://shop.test/a.jpg'])
      expect(result.pages[0]?.ogImage).toBeUndefined()
      expect(result.pages[0]?.blocks[0]).toMatchObject({ type: 'hero', backgroundImageUrl: undefined })
      expect(result.pages[0]?.blocks[1]).toMatchObject({ images: [{ url: 'https://shop.test/a.jpg' }] })
    }
  })

  it('also takes it out of logo clouds, feature icons, team photos and <img> tags in loose sections', () => {
    const more: SiteSchema = {
      ...schema,
      pages: [
        {
          ...schema.pages[0]!,
          blocks: [
            { type: 'logo_cloud', logos: [{ name: 'Old', imageUrl: `${OLD}?w=90` }, { name: 'Partner', imageUrl: 'https://shop.test/p.png' }] },
            { type: 'feature_grid', features: [{ title: 'A', description: 'a', iconUrl: OLD }] },
            { type: 'team_grid', members: [{ name: 'Sam', photoUrl: OLD }] },
            { type: 'generic_section', rawHtml: `<p>Hi</p><img class="x" src="${OLD}" alt="logo"><img src="https://shop.test/a.jpg">` },
          ],
        },
      ],
    }
    const blocks = withLogo(more, 'https://cdn.test/new.png').schema.pages[0]?.blocks
    expect(blocks?.[0]).toMatchObject({ logos: [{ name: 'Partner' }] })
    expect(blocks?.[1]).toMatchObject({ features: [{ iconUrl: undefined }] })
    expect(blocks?.[2]).toMatchObject({ members: [{ photoUrl: undefined }] })
    expect(blocks?.[3]).toMatchObject({ rawHtml: '<p>Hi</p><img src="https://shop.test/a.jpg">' })
  })

  it('does the same for a logo file, and leaves the Lovable schema alone', () => {
    const { schema: out, forLovable, logoFile } = withLogo(schema, 'new-logo.png')
    expect(out.logoUrl).toBe('/logo.png')
    expect(logoFile).toBeDefined()
    expect(out.images?.map((i) => i.url)).toEqual(['https://shop.test/a.jpg'])
    expect(forLovable).toBe(schema)
  })

  it('describes a round SVG logo as one, so no generator draws a second circle around it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'logo-'))
    const round = join(dir, 'round.svg')
    writeFileSync(round, '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="#0b2239"/></svg>')
    const wide = join(dir, 'wide.svg')
    writeFileSync(wide, '<svg viewBox="0 0 300 100"><path d="M0 0"/></svg>')
    expect(withLogo(schema, round).schema.images?.[0]).toMatchObject({ url: '/logo.svg', kind: 'logo', description: expect.stringContaining('round badge') })
    expect(withLogo(schema, wide).schema.images?.map((i) => i.url)).toEqual(['https://shop.test/a.jpg'])
  })

  it('returns the schema as it is without --logo', () => {
    expect(withLogo(schema, undefined).schema).toBe(schema)
  })
})

describe('checkLogo', () => {
  afterEach(() => vi.restoreAllMocks())
  const answer = (status: number, type: string): void => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x', { status, headers: { 'content-type': type } }))
  }

  it('accepts a web address that serves an image', async () => {
    answer(200, 'image/png')
    await expect(checkLogo('https://cdn.test/logo.png')).resolves.toBeUndefined()
  })

  it('rejects a dead link, an HTML page and an unreachable host', async () => {
    answer(404, 'image/png')
    await expect(checkLogo('https://cdn.test/gone.png')).rejects.toThrow('404')
    answer(200, 'text/html; charset=utf-8')
    await expect(checkLogo('https://cdn.test/page')).rejects.toThrow('not an image')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('getaddrinfo ENOTFOUND'))
    await expect(checkLogo('https://nowhere.test/logo.png')).rejects.toThrow('could not be fetched')
  })
})
