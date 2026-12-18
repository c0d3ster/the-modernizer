// Dependency-free helpers for page HTML, shared by the crawler, the extractor and the generators.

/** Bars a hosting platform or consent plugin draws over the site: never the business's content or brand. */
export const PLATFORM_CHROME_SELECTOR = [
  // WordPress.com: site actions, "create your own website" and cookie bars
  '#actionbar',
  '#marketingbar',
  '#eu-cookie-law',
  '.widget_eu_cookie_law_widget',
  '#wpadminbar',
  // Jetpack's image carousel overlay ("Loading Comments...")
  '#jp-carousel-loading-overlay',
  '.jp-carousel-overlay',
  '.cookie-banner',
  '.cookie-notice',
  '#cookie-notice',
  '#cookie-law-info-bar',
  '#onetrust-consent-sdk',
  '#CybotCookiebotDialog',
].join(', ')

const DROPPED_ELEMENTS = /<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi
const TAG = /<(\/?)([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi
// What a form needs to be understood (its fields' labels and where it posts); not data-* lookalikes
const KEPT_ATTRIBUTE = /(?<![\w-])(href|src|alt|title|type|placeholder|value|aria-label|action)\s*=\s*("[^"]*"|'[^']*')/gi

const attributeValue = (attributes: string, name: string): string | undefined => {
  const quoted = new RegExp(`(?<![\\w-])${name}\\s*=\\s*("[^"]*"|'[^']*')`, 'i').exec(attributes)?.[1]
  return quoted?.slice(1, -1).trim() || undefined
}

// A background photo is set in a style attribute: url(...), quoted or not, possibly as &quot;
const BACKGROUND_URL = /background(?:-image)?\s*:[^;]*?url\(\s*(?:&quot;|&#0?39;|["'])?([^"')\s]+?)(?:&quot;|&#0?39;|["'])?\s*\)/i
const backgroundPhoto = (attributes: string): string | undefined => {
  const url = BACKGROUND_URL.exec(attributeValue(attributes, 'style') ?? '')?.[1]
  return url && !/^data:/i.test(url) ? url : undefined
}

// Lazy-loading plugins put a blank image or a tiny data: URL in src until the real one loads
const PLACEHOLDER = /(?:^|\/)[^/?#]*(?:blank|placeholder|spacer|pixel|transparent|1x1|dummy|loading|lazy)[^/?#]*\.(?:gif|png|svg|jpe?g|webp)(?:[?#].*)?$/i
const isPlaceholder = (src: string | undefined): boolean => !src || /^data:/i.test(src) || PLACEHOLDER.test(src)

/** The widest entry of a srcset ("/a.jpg 300w, /b.jpg 900w" gives /b.jpg); a lone address counts too. */
const largestSource = (srcset: string | undefined): string | undefined => {
  if (!srcset) return undefined
  const entries = [...srcset.matchAll(/(\S+)\s+(\d+(?:\.\d+)?)[wx](?:\s*,\s*|\s*$)/g)].flatMap(([, url, size]) => (url && size && !/^data:/i.test(url) ? [{ url, size: Number(size) }] : []))
  const best = entries.reduce<{ url: string; size: number } | undefined>((top, entry) => (!top || entry.size > top.size ? entry : top), undefined)
  if (best) return best.url
  const only = srcset.trim().split(/[\s,]+/)[0]
  return only && !/^data:/i.test(only) ? only : undefined
}

/** The address an image really shows: its src, unless that is missing or a placeholder, then the lazy source, then the widest srcset entry. */
const imageSource = (attributes: string): string | undefined => {
  const src = attributeValue(attributes, 'src')
  if (!isPlaceholder(src)) return src
  const lazy = ['data-src', 'data-lazy-src', 'data-original'].map((name) => attributeValue(attributes, name)).find((value) => !isPlaceholder(value))
  if (lazy) return lazy
  const set = largestSource(attributeValue(attributes, 'srcset')) ?? largestSource(attributeValue(attributes, 'data-srcset')) ?? largestSource(attributeValue(attributes, 'data-lazy-srcset'))
  if (set) return set
  return src && !/^data:/i.test(src) ? src : undefined
}

/**
 * HTML cut down to what a model needs: text, structure, links and images. Platform markup is mostly
 * attributes, wrappers and scripts, so a plain length cap on it can cut off every word on the page.
 * A photo set as a CSS background becomes an image, since the style attribute is dropped.
 */
export const compactHtml = (html: string): string =>
  html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(DROPPED_ELEMENTS, '')
    .replace(TAG, (_tag, close: string, name: string, attributes: string) => {
      const tag = name.toLowerCase()
      if (close) return tag === 'div' || tag === 'span' ? ' ' : `</${tag}>`
      const background = tag === 'img' ? undefined : backgroundPhoto(attributes)
      const backgroundImage = background ? `<img src="${background}">` : ''
      if (tag === 'div' || tag === 'span') return ` ${backgroundImage} `
      // Hidden inputs hold tokens and nonces: long, and nothing a reader sees
      if (tag === 'input' && /(?<![\w-])type\s*=\s*["']?hidden\b/i.test(attributes)) return ''
      const kept = [...attributes.matchAll(KEPT_ATTRIBUTE)].filter(([, , value]) => value && value.length > 2 && !/^["']data:/i.test(value)).map(([attribute]) => attribute)
      if (tag !== 'img') return `<${[tag, ...kept].join(' ')}>${backgroundImage}`
      const source = imageSource(attributes)
      const others = kept.filter((attribute) => !/^src\s*=/i.test(attribute))
      return `<${['img', ...(source ? [`src="${source.replace(/"/g, '&quot;')}"`] : []), ...others].join(' ')}>`
    })
    .replace(/\s+/g, ' ')
    .trim()

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…' }

export const decodeEntities = (text: string): string =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (entity, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? entity
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
  })

/** The visible text of an HTML fragment, on one line. */
export const htmlToText = (html: string): string => decodeEntities(compactHtml(html).replace(TAG, ' ')).replace(/\s+/g, ' ').trim()
