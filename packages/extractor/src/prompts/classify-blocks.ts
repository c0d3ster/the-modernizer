import { compactHtml } from '@modernizer/schema'
import * as cheerio from 'cheerio'

import type { LlmTool } from '../llm-client.js'
import type { RawBlock } from '../block-splitter.js'

// Text hidden for screen readers labels widgets ("Photo Gallery Slideshow"); the classifier would
// take it as a heading. The splitter still uses it to find section boundaries, so it's only
// removed from what the model sees.
const HIDDEN_TEXT = '.sr-only, .visually-hidden, .screen-reader-text'
export const withoutHiddenText = (html: string): string => {
  if (!/sr-only|visually-hidden|screen-reader-text/.test(html)) return html
  const $ = cheerio.load(html, null, false)
  $(HIDDEN_TEXT).remove()
  return $.html()
}

/** Per-block HTML cap keeps prompts within model context. */
const MAX_BLOCK_HTML_CHARS = 12_000

// Wix serves thumbnails and blurred placeholders; the address without its /v1/ transform is the full photo
const WIX_TRANSFORM = /(https:\/\/static\.wixstatic\.com\/media\/[^\s"'/]+)\/v1\/[^\s"']*/g

// A gallery's srcset lists alone can pass the cap, which cut off a third of one site's photos. Only a
// long block is compacted, which turns the background photos in inline styles into images.
export const blockHtml = (html: string): string => {
  const visible = withoutHiddenText(html).replace(WIX_TRANSFORM, '$1')
  return (visible.length > MAX_BLOCK_HTML_CHARS ? compactHtml(visible) : visible).slice(0, MAX_BLOCK_HTML_CHARS)
}

export const classifyBlocksPrompt = (pageTitle: string, blocks: RawBlock[]): string => `
You are extracting structured content from a web page for a site modernization tool.

Page title: ${pageTitle}

You will receive an array of HTML content blocks from this page. For each block, classify it into one of the following types and extract the structured fields.

BLOCK TYPES AND THEIR REQUIRED FIELDS:
- hero: { heading: string, subheading?: string, ctaText?: string, ctaUrl?: string, backgroundImageUrl?: string }
- text_section: { heading?: string, body: string }
- feature_grid: { heading?: string, features: [{ title, description, iconUrl?, imageUrl?, url? }] }
- testimonial: { heading?: string, testimonials: [{ quote, author, role?, avatarUrl? }] }
- team_grid: { heading?: string, members: [{ name, role?, bio?, photoUrl? }] }
- cta: { heading: string, subheading?: string, ctaText: string, ctaUrl: string }
- contact_info: { heading?: string, phone?, email?, address?, mapEmbedUrl? }
- faq: { heading?: string, items: [{ question, answer }] }
- stats: { heading?: string, stats: [{ value, label }] }
- image_gallery: { heading?: string, images: [{ url, alt?, caption? }] }
- pricing_table: { heading?: string, tiers: [{ name, price, description?, features: string[], ctaText?, ctaUrl? }] }
- logo_cloud: { heading?: string, logos: [{ name, imageUrl, url? }] }
- embed: { heading?: string, embedHtml: string }
- generic_section: { heading?: string }

RULES:
- Each input block's HTML may be truncated for length limits. Preserve all visible text exactly — do not summarize, rewrite, omit, or invent text.
- Use generic_section as a fallback when no other type fits.
- For body fields in text_section, preserve the full text content as a plain string (no HTML tags).
- Each output block MUST include the "index" field of the input block it came from.
- Do NOT include a "rawHtml" field — the original HTML is already stored and will be injected automatically.
- Return at least one output block for every input block, in input order. Do not drop, merge across inputs, or reorder.
- When one input block holds distinct kinds of content (for example a paragraph describing the business, then opening hours, then an address and phone), return one output block for each kind, all with that input's index, in the order they appear. Short headings that each have their own text are the features of one feature_grid; never run them together in one body. Never drop prose to fit one type: a paragraph describing the business is a text_section even when it sits next to contact details.
- A block of several images with little or no visible text (a slideshow, carousel or photo grid) is an image_gallery with every image, never a hero. A hero needs a visible headline on the page; never invent one.
- Keep every button and its link: as a card's url, a hero's ctaText, or, for a text with a button, a cta (heading, text as subheading). Name it for where it goes ("Our building process"), never "Click here", and leave out text that only points at it ("Click the button below").
- Opening hours always get their own text_section (heading "Hours" or the site's own label, body with every day and time). contact_info has no hours field, so hours put there are lost.
- Ignore headings that are hidden for screen readers only (classes like sr-only, visually-hidden, screen-reader-text): never use their text as a heading.

Also classify the page archetype from this list:
home | about | services | contact | blog | blog_post | team | pricing | faq | gallery | generic

INPUT BLOCKS (${blocks.length} total):
${JSON.stringify(blocks.map((b, i) => ({ index: i, html: blockHtml(b.html) })), null, 2)}

EXAMPLES:
Block with a large headline and a button → hero
Block with "What Our Clients Say" heading and quotes → testimonial
Block with a heading and paragraphs of prose → text_section
Block with "Call us at 555-1234" or an address → contact_info
Block with a business description, then hours, then an address → text_section (the description), text_section (the hours), contact_info (the address and phone), all with the same index
`.trim()

export const classifyBlocksTool: LlmTool = {
  name: 'classify_blocks',
  description: 'Classify HTML content blocks into typed schema blocks and detect the page archetype.',
  input_schema: {
    type: 'object',
    required: ['archetype', 'blocks'],
    properties: {
      archetype: {
        type: 'string',
        enum: ['home', 'about', 'services', 'contact', 'blog', 'blog_post', 'team', 'pricing', 'faq', 'gallery', 'generic'],
      },
      blocks: {
        type: 'array',
        items: {
          type: 'object',
          required: ['index', 'type'],
          properties: {
            index: { type: 'number', description: 'The index of the corresponding input block.' },
            type: { type: 'string' },
          },
          additionalProperties: true,
        },
      },
    },
  },
}
