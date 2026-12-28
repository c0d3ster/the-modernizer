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

describe('splitBlocks short text', () => {
  const box = (html: string): string => `<div>${html}</div>`
  const body = (words: string): string => box(`<p>${words} is explained here in enough words to be a section.</p>`)
  const textOf = (html: string): string => html.replace(/<[^>]+>/g, '').trim()
  const textAt = (html: string, i: number): string => textOf(splitBlocks(html)[i]?.html ?? '')

  it('keeps a short heading with the text after it, and one beside a lone wrapper', () => {
    const html = `<div><div>${box('<h2>Our Work</h2>')}<div>${body('Framing')}${box('<h4>Final Walk</h4>')}${body('The walk')}${box('Call us')}</div></div></div>`
    expect(splitBlocks(html)).toHaveLength(2)
    expect(textAt(html, 0)).toMatch(/Our Work\s+Framing/)
    expect(textAt(html, 1)).toMatch(/Final Walk\s+The walk[^]*Call us/)
  })

  it('drops step badges set apart from their steps, but keeps a lone number', () => {
    const steps = `<div>${box('<p>9</p><p>10</p><p>11</p>')}${body('Step nine')}${box('250')}${body('Homes built')}</div>`
    expect(textAt(steps, 0)).toMatch(/^Step nine/)
    expect(textAt(steps, 1)).toMatch(/^250/)
  })

  it('keeps a photo grid without text', () => {
    expect(splitBlocks(`<div>${box('<img src="a.jpg"><img src="b.jpg"><img src="c.jpg">')}${body('Remodels')}</div>`)).toHaveLength(2)
  })

  it('gives photos the first of two titles above them', () => {
    const photos = box('<img src="a.jpg"><img src="b.jpg"><img src="c.jpg">')
    const pairs = `${box('<img src="a.jpg"><img src="b.jpg">')}${box('<img src="c.jpg"><img src="d.jpg">')}`
    expect(splitBlocks(`<div>${pairs}${box('<h2>All services</h2>')}${body('Roofing')}${body('Painting')}</div>`).map((block) => textOf(block.html))).toEqual(['', expect.stringMatching(/^All services\s+Roofing/), expect.stringMatching(/^Painting/)])
    const html = `<div>${box('<h2>A Couple of Our Full Remodels Completed</h2>')}${box('<h2>All services</h2>')}${photos}${body('Roofing')}</div>`
    expect(splitBlocks(html).map((block) => [block.html.includes('<img'), textOf(block.html)])).toEqual([
      [true, 'A Couple of Our Full Remodels Completed'],
      [false, expect.stringMatching(/^All services\s+Roofing/)],
    ])
  })

  it('merges small neighbors on a long page instead of piling everything onto the first section', () => {
    const blocks = splitBlocks(`<div>${Array.from({ length: 40 }, (_, i) => body(`Step ${i}`)).join('')}</div>`)
    expect(blocks).toHaveLength(30)
    expect(Math.max(...blocks.map(({ html }) => html.match(/<p>/g)?.length ?? 0))).toBe(2)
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

  it('points Wix thumbnails at the full photo', () => {
    expect(blockHtml('<img src="https://static.wixstatic.com/media/a~mv2.jpg/v1/fill/w_120,h_120,q_70/a.jpg">')).toBe('<img src="https://static.wixstatic.com/media/a~mv2.jpg">')
  })

  it('keeps CSS background photos of a long block as images', () => {
    const filler = `<p>${'Words about the business. '.repeat(600)}</p>`
    const html = blockHtml(`<div class="banner" style="background-image:url('/uploads/banner.jpg')">${filler}</div>`)
    expect(html).toContain('<img src="/uploads/banner.jpg">')
  })
})
