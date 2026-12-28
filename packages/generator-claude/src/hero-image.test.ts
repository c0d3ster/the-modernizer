import { PageArchetype } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fillMissingHeroImages } from './hero-image.js'

const banner = 'https://plumber.test/banner.jpg'
const schemaWith = (backgroundImageUrl: string | undefined, ogImage: string | undefined): SiteSchema => ({
  rootUrl: 'https://plumber.test/',
  siteName: 'Plumber',
  brandColors: { primary: '#1890d0' },
  nav: [],
  images: [{ url: `${banner}?w=512`, kind: 'photo', isGraphic: true, pageUrl: 'https://plumber.test/', order: 0 }],
  pages: [
    {
      url: 'https://plumber.test/',
      title: 'Home',
      archetype: PageArchetype.Home,
      ...(ogImage && { ogImage }),
      blocks: [{ type: 'hero', heading: 'Plumber', ...(backgroundImageUrl && { backgroundImageUrl }) }],
    },
  ],
})
const heroOf = async (schema: SiteSchema): Promise<unknown> => (await fillMissingHeroImages(schema, 'unused')).pages[0]?.blocks[0]

describe('fillMissingHeroImages', () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', '')
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('never lets a graphic be the hero background', async () => {
    expect(await heroOf(schemaWith(`${banner}?w=1200`, undefined))).toEqual({ type: 'hero', heading: 'Plumber' })
    expect(await heroOf(schemaWith(undefined, banner))).toEqual({ type: 'hero', heading: 'Plumber' })
  })

  it('skips a share image that several pages use', async () => {
    const schema = schemaWith(undefined, 'https://plumber.test/card.png')
    const shared = { ...schema, pages: schema.pages.flatMap((page) => [page, { ...page, url: `${page.url}about` }]) }
    expect(await heroOf(shared)).toEqual({ type: 'hero', heading: 'Plumber' })
  })

  it('uses a photo as the background, from the block or the page', async () => {
    expect(await heroOf(schemaWith('https://plumber.test/van.jpg', banner))).toMatchObject({ backgroundImageUrl: 'https://plumber.test/van.jpg' })
    expect(await heroOf(schemaWith(`${banner}?w=1200`, 'https://plumber.test/van.jpg'))).toMatchObject({ backgroundImageUrl: 'https://plumber.test/van.jpg' })
  })
})
