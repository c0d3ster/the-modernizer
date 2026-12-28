import { beforeEach, describe, expect, it, vi } from 'vitest'

import { classifyBlocks, withHeadingsJoined } from './block-classifier.js'
import { LlmTruncatedError, callLlmWithTool } from './llm-client.js'
import type * as LlmClient from './llm-client.js'
import { extractMetadata } from './metadata-extractor.js'
import { extractSiteData } from './site-extractor.js'
import { withoutHiddenText } from './prompts/classify-blocks.js'

vi.mock('./llm-client.js', async (importOriginal) => ({ ...(await importOriginal<typeof LlmClient>()), callLlmWithTool: vi.fn() }))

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

  it('joins a heading with the text that came back as its own section', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'services',
      blocks: [
        { index: 0, type: 'text_section', heading: 'Keys to Your Home', body: '' },
        { index: 1, type: 'text_section', body: 'The final step!' },
      ],
    })
    const { blocks } = await classifyBlocks('Process', RAW)
    expect(blocks).toEqual([{ type: 'text_section', heading: 'Keys to Your Home', body: 'The final step!' }])
    const photos = { type: 'image_gallery' as const, images: [{ url: 'https://a.test/a.jpg' }] }
    expect(withHeadingsJoined([{ type: 'text_section', heading: 'Our Remodels', body: '' }, photos])).toEqual([{ ...photos, heading: 'Our Remodels' }])
  })

  it('drops directions to a button but keeps what the business says', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [
        { index: 0, type: 'cta', heading: 'Build', subheading: 'Our process is simple. Click the button below to learn more.', ctaText: 'Our process', ctaUrl: '/process' },
        { index: 1, type: 'cta', heading: 'Process', subheading: 'Click the link below to read how it works', ctaText: 'Our process', ctaUrl: '/process' },
      ],
    })
    const { blocks } = await classifyBlocks('Home', RAW)
    expect(blocks).toEqual([
      { type: 'cta', heading: 'Build', subheading: 'Our process is simple.', ctaText: 'Our process', ctaUrl: '/process' },
      { type: 'cta', heading: 'Process', ctaText: 'Our process', ctaUrl: '/process' },
    ])
  })

  it('drops a body that repeats its heading and the marks around a quote', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [
        { index: 0, type: 'generic_section', heading: 'Welcome Hello there.' },
        { index: 1, type: 'testimonial', testimonials: [{ quote: '" So "easy" to build!"', author: 'Nick' }] },
      ],
    })
    const { blocks } = await classifyBlocks('Home', RAW)
    expect(blocks).toEqual([{ type: 'text_section', heading: 'Welcome Hello there.', body: '' }, { type: 'testimonial', testimonials: [{ quote: 'So "easy" to build!', author: 'Nick' }] }])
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

describe('classifyBlocks robustness', () => {
  beforeEach(() => vi.mocked(callLlmWithTool).mockReset())

  it('lines outputs up by position when the model leaves out the index', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [
        { type: 'text_section', heading: 'Welcome', body: 'Hello there.' },
        { type: 'contact_info', phone: '(757) 648-1777' },
      ],
    })
    expect((await classifyBlocks('Home', RAW)).blocks.map((b) => b.type)).toEqual(['text_section', 'contact_info'])
  })

  it('drops an invalid output instead of repeating its input next to the valid ones', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [
        { index: 0, type: 'text_section', heading: 'Welcome', body: 'Hello there.' },
        { index: 1, type: 'text_section', body: 'Serving amazing lattes.' },
        { index: 1, type: 'contact_info', phone: 42 },
      ],
    })
    expect((await classifyBlocks('Home', RAW)).blocks).toEqual([
      { type: 'text_section', heading: 'Welcome', body: 'Hello there.' },
      { type: 'text_section', body: 'Serving amazing lattes.' },
    ])
  })

  it('classifies a page in halves when the output runs past the token limit', async () => {
    vi.mocked(callLlmWithTool)
      .mockRejectedValueOnce(new LlmTruncatedError(16_000))
      .mockResolvedValueOnce({ archetype: 'home', blocks: [{ index: 0, type: 'text_section', body: 'Hello there.' }] })
      .mockResolvedValueOnce({ archetype: 'generic', blocks: [{ index: 0, type: 'contact_info', phone: '(757) 648-1777' }] })
    const result = await classifyBlocks('Home', RAW)
    expect(result.archetype).toBe('home')
    expect(result.blocks.map((b) => b.type)).toEqual(['text_section', 'contact_info'])
  })
})

describe('classifyBlocks review follow-ups', () => {
  beforeEach(() => vi.mocked(callLlmWithTool).mockReset())

  it('drops a generic_section that sits next to typed outputs from the same input', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [
        { index: 0, type: 'generic_section' },
        { index: 1, type: 'text_section', body: 'Serving amazing lattes.' },
        { index: 1, type: 'generic_section' },
      ],
    })
    expect((await classifyBlocks('Home', RAW)).blocks).toEqual([
      { type: 'generic_section', rawHtml: RAW[0]?.html },
      { type: 'text_section', body: 'Serving amazing lattes.' },
    ])
  })

  it('takes the page type from the half that classified when the other fell back to generic', async () => {
    vi.mocked(callLlmWithTool)
      .mockRejectedValueOnce(new LlmTruncatedError(16_000))
      .mockRejectedValueOnce(new LlmTruncatedError(16_000))
      .mockResolvedValueOnce({ archetype: 'contact', blocks: [{ index: 0, type: 'contact_info', phone: '(757) 648-1777' }] })
    const result = await classifyBlocks('Contact', RAW)
    expect(result.archetype).toBe('contact')
    expect(result.blocks.map((b) => b.type)).toEqual(['generic_section', 'contact_info'])
  })
})

describe('classifyBlocks null fields', () => {
  beforeEach(() => vi.mocked(callLlmWithTool).mockReset())

  it('reads a null optional field as absent instead of rejecting the block', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({
      archetype: 'home',
      blocks: [
        { index: 0, type: 'image_gallery', heading: null, images: [{ url: 'https://x.test/1.jpg', alt: null }] },
        { index: 1, type: 'contact_info', heading: null, phone: '(757) 648-1777' },
      ],
    })
    expect((await classifyBlocks('Home', RAW)).blocks).toEqual([
      { type: 'image_gallery', images: [{ url: 'https://x.test/1.jpg' }] },
      { type: 'contact_info', phone: '(757) 648-1777' },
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

describe('extractSiteData brand colors', () => {
  beforeEach(() => vi.mocked(callLlmWithTool).mockReset())

  it('falls back to the top color candidate when the model returns colors with no primary', async () => {
    vi.mocked(callLlmWithTool).mockResolvedValue({ siteName: 'Edgehill', brandColors: { secondary: null }, nav: [], footer: null })
    const site = await extractSiteData('<footer></footer>', 'https://edgehill.test/', [{ label: 'theme-color', hex: '#336699', confidence: 'high' }])
    expect(site.siteName).toBe('Edgehill')
    expect(site.brandColors.primary).toBe('#336699')
  })
})
