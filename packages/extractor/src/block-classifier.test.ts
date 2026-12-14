import { beforeEach, describe, expect, it, vi } from 'vitest'

import { classifyBlocks } from './block-classifier.js'
import { callLlmWithTool } from './llm-client.js'
import { extractMetadata } from './metadata-extractor.js'
import { withoutHiddenText } from './prompts/classify-blocks.js'

vi.mock('./llm-client.js', () => ({ callLlmWithTool: vi.fn() }))

const RAW = [
  { html: '<h2>Welcome</h2><p>Hello there.</p>' },
  { html: '<div>Serving amazing lattes.</div><a>1830 Kempsville Rd</a><a>(757) 648-1777</a>' },
]

describe('classifyBlocks', () => {
  beforeEach(() => vi.mocked(callLlmWithTool).mockReset())

  it('keeps several output blocks from one input block, in input order', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [
        { index: 1, type: 'text_section', body: 'Serving amazing lattes.' },
        { index: 0, type: 'text_section', heading: 'Welcome', body: 'Hello there.' },
        { index: 1, type: 'contact_info', phone: '(757) 648-1777', address: '1830 Kempsville Rd' },
      ],
    })
    const { blocks } = await classifyBlocks('Home', RAW)
    expect(blocks.map((b) => b.type)).toEqual(['text_section', 'text_section', 'contact_info'])
    expect(blocks[1]).toEqual({ type: 'text_section', body: 'Serving amazing lattes.' })
  })

  it('keeps a skipped input block as a generic section instead of dropping the page', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [{ index: 0, type: 'text_section', heading: 'Welcome', body: 'Hello there.' }],
    })
    const { archetype, blocks } = await classifyBlocks('Home', RAW)
    expect(archetype).toBe('home')
    expect(blocks).toEqual([
      { type: 'text_section', heading: 'Welcome', body: 'Hello there.' },
      { type: 'generic_section', rawHtml: RAW[1]?.html },
    ])
  })
})

describe('extractMetadata title', () => {
  it('skips headings hidden for screen readers', () => {
    const html = '<title>Home - 17 HANDS COFFEE</title><h1 class="sr-only">Photo Gallery Slideshow</h1><p>x</p>'
    expect(extractMetadata(html, 'https://17handscoffee.com/').title).toBe('Home - 17 HANDS COFFEE')
    expect(extractMetadata('<h1 class="sr-only">Hidden</h1><h1>Visible</h1>', 'https://x.test/').title).toBe('Visible')
  })
})

describe('withoutHiddenText', () => {
  it('drops screen-reader-only text from what the classifier sees', () => {
    expect(withoutHiddenText('<h1 class="sr-only">Photo Gallery Slideshow</h1><img src="a.jpg">')).toBe('<img src="a.jpg">')
    expect(withoutHiddenText('<p>Plain</p>')).toBe('<p>Plain</p>')
  })
})
