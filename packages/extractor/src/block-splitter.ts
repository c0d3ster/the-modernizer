import * as cheerio from 'cheerio'

const MIN_BLOCKS = 1
const MAX_BLOCKS = 30
// A photo grid has no text of its own
const GALLERY_IMAGES = 3
const SPLIT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'hr', 'section', 'article'])

// known WordPress/generic wrapper IDs and classes that contain content but are not content themselves
const WRAPPER_SELECTORS = [
  '#wrap', '#wrapper', '#page', '#container', '#main-wrapper', '#outer-wrapper',
  '#content-wrapper', '#site', '#site-wrapper', '#body-wrapper', '#inner',
]

// preferred content area selectors — try these before falling back to body children
const CONTENT_SELECTORS = [
  'main',
  '[role="main"]',
  '#content',
  '#main',
  '#primary',
  '.main-content',
  '.entry-content',
  '.post-content',
  '.page-content',
  '.content-area',
  '#inner',
]

// Elements within the body that are chrome, not content
const RESIDUAL_CHROME_SELECTOR = [
  'nav', 'header', 'footer',
  '#header', '#footer', '#nav', '#navbar',
  '#navigation', '#main-navigation',
  '.main-navigation', '.nav-menu',
  '.site-header', '.site-footer',
  '.widget-area', '.sidebar', '#sidebar',
].join(', ')

export interface RawBlock {
  html: string
  headingText?: string
}

const textOf = (html: string): string => cheerio.load(html)('body').text().replace(/\s+/g, ' ').trim()

const hasSubstantialText = (html: string): boolean => {
  const $ = cheerio.load(html)
  return $('body').text().replace(/\s+/g, ' ').trim().length > 30 || $('img').length >= GALLERY_IMAGES
}

const startsWithHeading = ({ html, headingText }: RawBlock): boolean => {
  if (headingText) return true
  const $ = cheerio.load(html)
  const heading = $('h1, h2, h3, h4').first().text().replace(/\s+/g, ' ').trim()
  return heading !== '' && textOf(html).startsWith(heading)
}

const joined = (a: RawBlock, b: RawBlock): RawBlock => ({ html: `${a.html}\n${b.html}`, ...(a.headingText && { headingText: a.headingText }) })

// "1 2 3 4" or "123456789101112": step badges a page builder places over the steps with CSS
const isStepBadges = (digits: string): boolean =>
  [1, 2].some((length) => {
    const first = Number(digits.slice(0, length))
    let run = ''
    let count = 0
    for (; run.length < digits.length; count++) run += String(first + count)
    return run === digits && count >= 3
  })

/** Drops step badges that sit apart from their steps: attached to a neighbor they would number the wrong one. */
const withoutStepBadges = (blocks: readonly RawBlock[], page: string): RawBlock[] => {
  const digits = blocks.map(({ html }) => (/^[\d\s]+$/.test(textOf(html)) ? textOf(html).replace(/\s/g, '') : ''))
  const kept = blocks.filter((_, i) => {
    let start = i
    let end = i
    while (digits[start - 1]) start--
    while (digits[end + 1]) end++
    return !digits[i] || !isStepBadges(digits.slice(start, end + 1).join(''))
  })
  if (kept.length < blocks.length) console.warn(`  [warn] page "${page}": step numbers sit apart from their steps; check the step order against the original`)
  return kept
}

const isTitle = (block: RawBlock): boolean => startsWithHeading(block) && textOf(block.html).length <= 80 && !block.html.includes('<img')

/** Text too short to be a section ("Meet Our Team") belongs to what follows it, or to the last section at the end. */
const withShortTextAttached = (blocks: readonly RawBlock[]): RawBlock[] => {
  const result: RawBlock[] = []
  let pending: RawBlock | undefined
  for (const block of blocks) {
    // Two titles and then photos: the first is the photos', the second waits for the section after them
    const title = result.at(-1)
    if (pending && title && !textOf(block.html) && isTitle(title)) {
      result[result.length - 1] = joined(title, block)
      continue
    }
    const next = pending ? joined(pending, block) : block
    pending = hasSubstantialText(block.html) ? undefined : next
    if (!pending) result.push(next)
  }
  const last = result.pop()
  if (pending && last) return [...result, joined(last, pending)]
  return last ? [...result, last] : []
}

const stripResidualChrome = ($: cheerio.CheerioAPI): void => {
  $(RESIDUAL_CHROME_SELECTOR).remove()
}

const getContentRoot = ($: cheerio.CheerioAPI): ReturnType<cheerio.CheerioAPI> => {
  // 1. try known content selectors first
  for (const selector of CONTENT_SELECTORS) {
    const el = $(selector)
    if (el.length > 0 && hasSubstantialText(el.html() ?? '')) {
      return el
    }
  }

  // 2. unwrap known generic wrapper divs iteratively
  let root = $('body')
  let unwrapped = true
  while (unwrapped) {
    unwrapped = false
    const children = root.children()
    if (children.length === 1) {
      const child = children.first()
      const tag = (child.prop('tagName') ?? '').toLowerCase()
      const id = child.attr('id') ?? ''
      const classTokens = (child.attr('class') ?? '').split(/\s+/).filter(Boolean)
      const matchesSelector = (s: string): boolean => {
        if (s.startsWith('#')) return s === `#${id}`
        if (s.startsWith('.')) return classTokens.includes(s.slice(1))
        return false
      }
      const isWrapper =
        tag === 'div' &&
        (WRAPPER_SELECTORS.some(matchesSelector) ||
          id.includes('wrap') || id.includes('container') || id.includes('page'))
      if (isWrapper) {
        root = child
        unwrapped = true
      }
    }
  }

  return root
}

/** Goes down through wrappers with one substantial child, keeping the short text beside it (a title above the content). */
const unwrap = ($: cheerio.CheerioAPI, start: ReturnType<cheerio.CheerioAPI>, tags: string, maxDepth: number): { container: ReturnType<cheerio.CheerioAPI>; before: RawBlock[]; after: RawBlock[] } => {
  let container = start
  const before: RawBlock[] = []
  const after: RawBlock[] = []
  for (let depth = 0; depth < maxDepth; depth++) {
    const substantial = container.children(tags).filter((_, child) => hasSubstantialText($.html(child) ?? ''))
    if (substantial.length !== 1) break
    const child = substantial.first()
    const shortText = (nodes: ReturnType<cheerio.CheerioAPI>): RawBlock[] =>
      nodes.toArray().map((node) => ({ html: $.html(node) ?? '' })).filter(({ html }) => textOf(html))
    before.push(...shortText(child.prevAll()).reverse())
    after.unshift(...shortText(child.nextAll()))
    container = child
  }
  return { container, before, after }
}

// Collect blocks from an element, recursing into substantial divs that
// themselves contain multiple substantial children (e.g. WordPress widget columns).
const collectBlocks = ($: cheerio.CheerioAPI, root: ReturnType<cheerio.CheerioAPI>, blocks: RawBlock[]): void => {
  const current: string[] = []

  const flushCurrent = (): void => {
    // Photos and then a title: the title belongs to what comes next, not to the photos
    const firstText = current.findIndex((html) => textOf(html))
    const photos = current.slice(0, Math.max(firstText, 0)).join('\n').trim()
    const split = hasSubstantialText(photos)
    if (split) blocks.push({ html: photos })
    const html = (split ? current.slice(firstText) : current).join('\n').trim()
    if (textOf(html) || hasSubstantialText(html)) blocks.push({ html })
    current.length = 0
  }

  root.children().each((_, el) => {
    const tag = ('tagName' in el ? el.tagName : '').toLowerCase()
    const elHtml = $.html(el) ?? ''

    if (SPLIT_TAGS.has(tag)) {
      flushCurrent()
      const headingText = ['h1', 'h2', 'h3', 'h4'].includes(tag)
        ? $(el).text().trim()
        : undefined

      if (headingText) {
        current.push(elHtml)
      } else {
        // section/article/hr — push inner content as its own block
        const inner = $(el).html() ?? ''
        if (textOf(inner) || hasSubstantialText(inner)) blocks.push({ html: inner })
      }
    } else if (tag === 'div' && hasSubstantialText(elHtml)) {
      // Check whether this div is itself a multi-section container (e.g. a
      // widget column or page-builder row). If it has multiple substantial
      // child divs, recurse rather than treating it as one opaque block.
      // Page builders (Brizy, Wix, Elementor) nest each section in several single-child wrappers,
      // so look through those before deciding.
      const { container, before, after } = unwrap($, $(el), 'div, section, article', 8)
      const substantialChildren = container.children('div, section, article').filter((_, child) => hasSubstantialText($.html(child) ?? ''))

      if (substantialChildren.length >= 2) {
        flushCurrent()
        blocks.push(...before)
        collectBlocks($, container, blocks)
        blocks.push(...after)
      } else if (!textOf($.html(container) ?? '')) {
        // A photo grid with a title right under it: that title belongs to the next section
        flushCurrent()
        blocks.push(...before, { html: $.html(container) ?? '' }, ...after)
      } else {
        flushCurrent()
        blocks.push({ html: elHtml })
      }
    } else {
      current.push(elHtml)
    }
  })

  flushCurrent()
}

export const splitBlocks = (contentHtml: string, page = 'untitled'): RawBlock[] => {
  const $ = cheerio.load(contentHtml)

  stripResidualChrome($)
  // Inline styles and scripts are text to cheerio and would pass as content
  $('style, script, noscript, template').remove()

  // Look through single-child wrappers of any kind (main > article > div.entry-content > div.elementor
  // on Elementor sites), or the whole page lands in one block
  const { container: root, before, after } = unwrap($, getContentRoot($), 'div, main, article, section', 10)
  const found: RawBlock[] = [...before]
  collectBlocks($, root, found)
  found.push(...after)
  const blocks = withShortTextAttached(withoutStepBadges(found, page))

  // Merge down to MAX_BLOCKS, smallest neighbors first so no section swallows the rest, and never across a heading
  while (blocks.length > MAX_BLOCKS) {
    const sizes = blocks.map(({ html }) => textOf(html).length)
    const candidates = blocks.flatMap((block, i) => (i > 0 && !startsWithHeading(block) ? [i] : []))
    const pairSize = (i: number): number => (sizes[i - 1] ?? 0) + (sizes[i] ?? 0)
    const at = candidates.reduce<number | undefined>((best, i) => (best === undefined || pairSize(i) < pairSize(best) ? i : best), undefined)
    const a = at === undefined ? undefined : blocks[at - 1]
    const b = at === undefined ? undefined : blocks[at]
    if (at === undefined || !a || !b) break
    blocks.splice(at - 1, 2, joined(a, b))
  }

  return blocks.length >= MIN_BLOCKS ? blocks : []
}
