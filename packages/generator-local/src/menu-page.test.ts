import { access, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PageArchetype, type SiteSchema } from '@modernizer/schema'

import { generateSite } from './index.js'

const IMAGE = 'https://static.hungerrush.com/menufy/width=300,height=300,fit=scale-down,format=auto/latte.png'

// Synthetic cafe with the menu page the extractor builds from an ordering vendor's page
const fixture: SiteSchema = {
  rootUrl: 'https://example-cafe.com/',
  siteName: 'Harbor Cafe',
  brandColors: { primary: '#7c2d12' },
  vertical: 'cafe',
  footer: { phone: '+1 (555) 010-2000' },
  nav: [{ label: 'Order', url: '/order' }],
  pages: [
    { url: 'https://example-cafe.com/', title: 'Home', archetype: PageArchetype.Home, blocks: [{ type: 'hero', heading: 'Coffee by the harbor' }] },
    {
      url: 'https://example-cafe.com/order',
      title: 'Menu',
      archetype: PageArchetype.Generic,
      blocks: [
        { type: 'hero', heading: 'Menu', compact: true },
        {
          type: 'menu',
          orderUrl: 'https://order.example.net/harbor-cafe',
          categories: [
            { name: 'Espresso', items: [{ name: 'Latte', price: '$5.04+', imageUrl: IMAGE }, { name: 'Americano', price: '$3.91+' }] },
            { name: 'Bars', items: [{ name: 'S\'mores Bar', price: '$8.32', description: 'Graham, chocolate, toasted marshmallow' }] },
          ],
        },
      ],
    },
  ],
}

const outputDir = join(tmpdir(), `modernizer-menu-test-${Date.now()}`)
const read = (relPath: string): Promise<string> => readFile(join(outputDir, relPath), 'utf8')

describe('generateSite with a menu page', () => {
  beforeAll(async () => {
    await generateSite(fixture, outputDir)
  })

  afterAll(async () => {
    await rm(outputDir, { recursive: true, force: true })
  })

  it('renders the menu block on its page, with the order button target', async () => {
    const page = await read('src/app/order/page.tsx')
    expect(page).toContain("import { MenuBlock } from '@/components/blocks/MenuBlock'")
    expect(page).toMatch(/<MenuBlock block=\{[\s\S]*orderUrl: 'https:\/\/order\.example\.net\/harbor-cafe'[\s\S]*\} \/>/)
    expect(page).toContain("name: 'S\\'mores Bar'")
    expect(page).toContain("price: '$5.04+'")
  })

  it('ships the component and allows the menu images', async () => {
    await expect(access(join(outputDir, 'src/components/blocks/MenuBlock.tsx'))).resolves.toBeUndefined()
    expect(await read('next.config.ts')).toContain('static.hungerrush.com')
  })

  it('points the cafe\'s main action at the known ordering link, not the menu page', async () => {
    const layout = await read('src/app/layout.tsx')
    expect(layout).toContain('ctaUrl={"https://order.example.net/harbor-cafe"}')
    expect(layout).toContain('ctaText={"Order online"}')
  })
})
