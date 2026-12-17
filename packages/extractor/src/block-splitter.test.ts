import { describe, it, expect } from 'vitest'

import { splitBlocks } from './block-splitter.js'
import { blockHtml } from './prompts/classify-blocks.js'
import { stripChrome } from './chrome-stripper.js'

const section = (title: string): string =>
  `<div class="row"><div class="col"><div class="inner"><p>${title} has enough words in it to count as a real section of content.</p></div></div></div>`

describe('splitBlocks', () => {
  it('looks through page-builder wrappers that hold one child each', () => {
    const html = `<div class="page"><div class="wrap"><div class="sections">${section('About')}${section('Menu')}${section('Contact')}</div></div></div>`
    expect(splitBlocks(html)).toHaveLength(3)
  })
})

describe('stripChrome', () => {
  it('keeps the content of a one-page site', () => {
    const rawHtml = `<html><body><nav>Home Menu</nav><div class="main">${section('About')}${section('Menu')}</div></body></html>`
    const { contentHtml } = stripChrome([{ url: 'https://example.com/', rawHtml }])
    expect(contentHtml['https://example.com/']).toContain('About has enough words')
    expect(contentHtml['https://example.com/']).not.toContain('<nav>')
  })
})

describe('splitBlocks page-builder roots', () => {
  it('looks through main and article wrappers (Elementor pages)', () => {
    const html = `<main><article><div class="entry-content"><div class="elementor">${section('About')}${section('Results')}${section('Contact')}</div></div></article></main>`
    expect(splitBlocks(html)).toHaveLength(3)
  })
})

describe('blockHtml', () => {
  it('keeps every photo of a gallery whose markup is longer than the cap', () => {
    const photo = (i: number): string => `<figure class="wp-block-image"><img src="/p${i}.jpg" srcset="${`/p${i}.jpg?w=100 100w, `.repeat(60)}"><figcaption>Job ${i}</figcaption></figure>`
    const html = blockHtml(Array.from({ length: 17 }, (_, i) => photo(i)).join(''))
    expect(html.match(/<img/g)).toHaveLength(17)
    expect(html).toContain('Job 16')
  })

  it('keeps CSS background photos of a long block as images', () => {
    const filler = `<p>${'Words about the business. '.repeat(600)}</p>`
    const html = blockHtml(`<div class="banner" style="background-image:url('/uploads/banner.jpg')">${filler}</div>`)
    expect(html).toContain('<img src="/uploads/banner.jpg">')
  })
})
