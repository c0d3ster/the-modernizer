import { decodeEntities, htmlToText, imageKey } from '@modernizer/schema'
import type { NavItem, PageSchema, SiteSchema } from '@modernizer/schema'
import ts from 'typescript'

const stringsOf = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringsOf)
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsOf)
  return []
}

// Letters and digits only, so punctuation, case and curly quotes never decide a match
const normalize = (text: string): string => decodeEntities(text).toLowerCase().replace(/['’‘]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

// Country code and trunk zero vary between how a site writes a number and how a link does ("020 7946 0958"
// and "tel:+442079460958"), so numbers compare by their digits minus leading zeros
const phoneKey = (text: string): string => text.replace(/\D/g, '').replace(/^0+/, '')
const MIN_PHONE_DIGITS = 7
// A country code is up to three digits; what is left must still look like a whole national number
const MAX_COUNTRY_CODE = 3
const MIN_NATIONAL_DIGITS = 9

export interface SiteFacts {
  text: string
  /** Digits of every number-like run on the site (a run may hold several numbers: "(540) 555-1111 (540) 555-2222") */
  phones: ReadonlySet<string>
  /** Emergency and service numbers (911, 988), which are matched exactly */
  shortNumbers: ReadonlySet<string>
  /** Files that must be shown whole, resize parameters aside */
  graphics: readonly string[]
  /** Graphics that sit in an image_gallery block: the page must show them, so a grid of them is no stack */
  galleryGraphics: readonly string[]
}

const hasPhone = (facts: SiteFacts, number: string): boolean => {
  const digits = number.replace(/\D/g, '')
  if (digits.length < MIN_PHONE_DIGITS) return facts.shortNumbers.has(digits)
  const key = phoneKey(number)
  const runs = [...facts.phones]
  for (let codeLength = 0; codeLength <= MAX_COUNTRY_CODE; codeLength++) {
    const national = key.slice(codeLength)
    if (national.length < (codeLength ? MIN_NATIONAL_DIGITS : MIN_PHONE_DIGITS)) break
    if (runs.some((run) => run.includes(national))) return true
  }
  return false
}

// Any run of digits with phone punctuation, in any national format. Spaces and brackets can join two numbers into one run.
const PHONE = /\+?\(?\d[\d\s().-]{5,}\d/g
// "1-800-GOT-JUNK": letters stand for keypad digits
const VANITY = /(?<![\w])(?:\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*[a-z\d]{3}[\s.-]*[a-z\d]{4}(?![a-z\d])/gi
const KEYPAD: Readonly<Record<string, string>> = { a: '2', b: '2', c: '2', d: '3', e: '3', f: '3', g: '4', h: '4', i: '4', j: '5', k: '5', l: '5', m: '6', n: '6', o: '6', p: '7', q: '7', r: '7', s: '7', t: '8', u: '8', v: '8', w: '9', x: '9', y: '9', z: '9' }

const phonesIn = (text: string): string[] => [
  ...[...text.matchAll(PHONE)].map(([phone]) => phoneKey(phone)),
  ...[...text.matchAll(VANITY)]
    .map(([vanity]) => vanity)
    .filter((vanity) => /[a-z]/i.test(vanity))
    .map((vanity) => phoneKey(vanity.replace(/[a-z]/gi, (letter) => KEYPAD[letter.toLowerCase()] ?? ''))),
].filter((key) => key.length >= MIN_PHONE_DIGITS)

// 911, 988: standalone short numbers, and any short tel: link the site has
const SHORT_NUMBER = /(?<![\d+\-.$])\d{3,6}(?![\d-])/g
const shortNumbersIn = (text: string): string[] => [
  ...[...text.matchAll(SHORT_NUMBER)].map(([digits]) => digits),
  ...[...text.matchAll(/tel:\s*\+?(\d{3,6})(?![\d\s().-])/gi)].flatMap(([, digits]) => (digits ? [digits] : [])),
]

const contactNumbers = (schema: SiteSchema): string[] => [
  schema.footer?.phone,
  ...(schema.footer?.otherPhones ?? []).map(({ number }) => number),
  ...schema.pages.flatMap((page) => page.blocks.map((block) => (block.type === 'contact_info' ? block.phone : undefined))),
].flatMap((number) => (number ? [phoneKey(number)] : [])).filter((key) => key.length >= MIN_PHONE_DIGITS)

const navLabels = (items: readonly NavItem[]): string[] => items.flatMap(({ label, children }) => [label, ...navLabels(children ?? [])])

/** Everything the original site says, in a form generated text can be checked against. */
export const siteFacts = (schema: SiteSchema): SiteFacts => {
  // The navbar must show every nav label, and alt text is part of the site's own words
  const raw = stringsOf([schema.siteName, schema.tagline, navLabels(schema.nav), schema.footer, /\d/.test(schema.footer?.license ?? '') && 'licensed', (schema.images ?? []).map((i) => [i.description, i.alt]), schema.pages.map(({ title, metaDescription, blocks }) => ({ title, metaDescription, blocks }))])
  const strings = raw.map((s) => (s.includes('<') ? htmlToText(s) : s))
  return {
    text: ` ${strings.map(normalize).join(' ')} `,
    // From the raw strings, so a tel: link's number counts even when its link text is "Call sales"
    phones: new Set([...raw.flatMap(phonesIn), ...strings.flatMap(phonesIn), ...contactNumbers(schema)]),
    shortNumbers: new Set([...raw.flatMap(shortNumbersIn), ...strings.flatMap(shortNumbersIn)]),
    // The logo is placed on purpose, usually in a round or padded frame, so it is never reported as cropped
    graphics: (schema.images ?? []).filter((i) => i.isGraphic && !(schema.logoUrl && imageKey(i.url) === imageKey(schema.logoUrl))).map((i) => imageKey(i.url)),
    galleryGraphics: schema.pages.flatMap((page) => page.blocks.flatMap((block) => (block.type === 'image_gallery' ? block.images.map((i) => imageKey(i.url)) : []))),
  }
}

// Shorter runs in quotation marks are usually a name or a label, not a customer's words
const MIN_QUOTE_WORDS = 6
// The property and variable names testimonial data uses
const QUOTE_PROPERTY = /^(quote|quotes|testimonial|testimonials|review|reviews)$/i
// Siblings that mark an object as a customer's words. name and role are left out: services and team members have them too
const AUTHOR_PROPERTY = /^(author|reviewer|customer|client|attribution)$/i

const isFromSite = (quote: string, facts: SiteFacts): boolean =>
  // An ellipsis marks words cut from the original, so each part is checked on its own
  quote.split(/…|\.{3}|&hellip;/).map(normalize).filter((part) => part.split(' ').length >= 3).every((part) => facts.text.includes(` ${part} `))

// Properties of a testimonial object that hold pictures, links or styling, never the words
const NON_TEXT_PROPERTY = /^(class|classname|id|key|image|img|src|href|url|link|avatar|photo|icon|style)$/i

/**
 * The strings in literal data: arrays and objects of text. Components, JSX attributes and functions are code, not what
 * a customer said, and a quote is never one word with no spaces (a URL or class name).
 */
const dataStrings = (node: ts.Node): string[] => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return /\s/.test(node.text.trim()) ? [node.text] : []
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return dataStrings(node.expression)
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(dataStrings)
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap((p) => (ts.isPropertyAssignment(p) && !NON_TEXT_PROPERTY.test(nameText(p.name) ?? '') ? dataStrings(p.initializer) : []))
  }
  return []
}

const nameText = (name: ts.PropertyName | ts.BindingName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name) ? name.text : undefined

// Where a customer's name goes: not part of what they said
const ATTRIBUTION_TAGS = new Set(['footer', 'cite', 'figcaption'])

const jsxText = (node: ts.Node, source: ts.SourceFile): string => {
  if (ts.isJsxText(node)) return node.text
  if (ts.isJsxElement(node)) {
    if (ATTRIBUTION_TAGS.has(node.openingElement.tagName.getText(source).toLowerCase())) return ' '
    return node.children.map((child) => jsxText(child, source)).join(' ')
  }
  if (ts.isJsxFragment(node)) return node.children.map((child) => jsxText(child, source)).join(' ')
  return ' '
}

/** What a blockquote says, one entry per paragraph, so a name line beside the quote ("Jane D., Google review") isn't joined to it. */
const blockquoteParts = (node: ts.JsxElement, source: ts.SourceFile): string[] => {
  const loose: string[] = []
  const parts: string[] = []
  for (const child of node.children) {
    if (ts.isJsxElement(child) || ts.isJsxFragment(child)) parts.push(jsxText(child, source))
    else loose.push(jsxText(child, source))
  }
  return [loose.join(' '), ...parts]
}

const quotesIn = (path: string, content: string): string[] => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const quotes: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) {
      const key = nameText(node.name)
      if (key && node.initializer && QUOTE_PROPERTY.test(key)) quotes.push(...dataStrings(node.initializer))
    }
    if (ts.isObjectLiteralExpression(node)) {
      const names = node.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? [nameText(p.name) ?? ''] : []))
      // A customer's name beside long text: that text is what they said, whatever the property is called
      if (names.some((name) => AUTHOR_PROPERTY.test(name))) {
        for (const p of node.properties) {
          if (ts.isPropertyAssignment(p) && !AUTHOR_PROPERTY.test(nameText(p.name) ?? '') && !NON_TEXT_PROPERTY.test(nameText(p.name) ?? '')) quotes.push(...dataStrings(p.initializer))
        }
      }
    }
    if (ts.isJsxText(node)) quotes.push(...[...decodeEntities(node.text).matchAll(/[“"]([^”"]+)[”"]/g)].flatMap(([, quote]) => (quote ? [quote] : [])))
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'blockquote') {
      quotes.push(...blockquoteParts(node, source).map((part) => htmlToText(part.replace(/\{[^{}]*\}/g, ' '))))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...new Set(quotes)].filter((q) => normalize(q).split(' ').length >= MIN_QUOTE_WORDS)
}

interface TelLink {
  number: string
  // The link has no number at all, as in href="tel:"
  empty: boolean
}

const isHrefValue = (node: ts.Node): boolean => {
  const holder = ts.isJsxExpression(node.parent) ? node.parent.parent : node.parent
  if (ts.isJsxAttribute(holder)) return holder.name.getText() === 'href'
  return ts.isPropertyAssignment(holder) && nameText(holder.name) === 'href'
}

/** The literal tel: links in the code. A number built at run time ('tel:' + phone, `tel:+1${digits}`) can't be checked, and a lone 'tel:' in a comparison is no link. */
const telLinksIn = (path: string, content: string): TelLink[] => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const links: TelLink[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const [, rest = ''] = /^\s*tel:(.*)$/is.exec(node.text) ?? []
      const number = /^\s*([+\d][\d\s().-]*)/.exec(rest)?.[1]
      if (number) links.push({ number, empty: false })
      else if (!rest.trim() && /^\s*tel:/i.test(node.text) && isHrefValue(node)) links.push({ number: '', empty: true })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return links
}

/**
 * The addresses a string literal may hold: the whole literal (a Wix or Cloudinary URL has commas of its own), and
 * the parts of a srcset or a list of files, split at whitespace or at a comma and whitespace.
 */
const urlTokens = (text: string): string[] => {
  const whole = text.trim()
  return [...new Set([whole, ...whole.split(/\s+|,\s+/), ...whole.split(/[\s,]+/)])].filter(Boolean)
}

/** Every string literal under a node, such as the URLs in an image's attributes. */
const literalsIn = (node: ts.Node): string[] => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text]
  const found: string[] = []
  ts.forEachChild(node, (child) => {
    found.push(...literalsIn(child))
  })
  return found
}

// Tailwind padding utilities, with any variant prefix ("md:p-2", "px-3"); p-0 is none
const PADDING = /^(?:[\w-]+:)*-?p[xytrblse]?-(?:[1-9]|0\.|\[|px$)/

/** object-cover crops. rounded-full clips the corners, unless object-contain with padding keeps the whole image inside the circle. */
const cropsImage = (elementText: string): boolean => {
  // A variant prefix ("md:object-cover") still crops at that size
  const classes = elementText.split(/[\s"'`{}(),]+/).map((token) => token.replace(/^(?:[\w-]+:)+/, ''))
  if (classes.includes('object-cover')) return true
  if (!classes.includes('rounded-full')) return false
  return !(classes.includes('object-contain') && classes.some((token) => PADDING.test(token)))
}

const IMAGE_TAGS = new Set(['Image', 'img'])

const classesOf = (element: ts.JsxElement, source: ts.SourceFile): string[] => {
  const attribute = element.openingElement.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(source) === 'className')
  return attribute ? attribute.getText(source).split(/[\s"'`{}(),=]+/) : []
}

// A grid of three or more columns is a gallery of graphics, where sharing a row is the point
const isGalleryGrid = (classes: readonly string[]): boolean => classes.some((c) => /(?:^|:)grid-cols-(?:[3-9]|1\d)$/.test(c))

const isBlankText = (node: ts.Node): boolean => ts.isJsxText(node) && node.containsOnlyTriviaWhiteSpaces

/**
 * Two graphics sharing one spot (a logo over a mascot, or squeezed side by side into half a
 * section), which reads as a pile and shrinks both: each belongs beside text of its own.
 */
const stackedGraphics = (path: string, content: string, graphics: readonly string[], galleryGraphics: readonly string[]): string[][] => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const stacks: string[][] = []
  // An image, or a wrapper that holds nothing but one
  const graphicIn = (node: ts.Node): string | undefined => {
    if (ts.isJsxElement(node)) {
      const inner = node.children.filter((child) => !isBlankText(child))
      return inner.length === 1 && inner[0] ? graphicIn(inner[0]) : undefined
    }
    if (!ts.isJsxSelfClosingElement(node) || !IMAGE_TAGS.has(node.tagName.getText(source))) return undefined
    const shown = new Set(literalsIn(node).flatMap(urlTokens).map(imageKey))
    return graphics.find((url) => shown.has(url) && !galleryGraphics.includes(url))
  }
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && !isGalleryGrid(classesOf(node, source))) {
      const shown = node.children.flatMap((child) => graphicIn(child) ?? [])
      if (shown.length > 1) stacks.push(shown)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return stacks
}

/** Graphics placed with object-cover, which cuts their text off ("TACEY PLUMBING L"). */
const croppedGraphics = (path: string, content: string, graphics: readonly string[]): string[] => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const cropped = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      if (cropsImage(node.getText(source))) {
        const shown = new Set(literalsIn(node).flatMap(urlTokens).map(imageKey))
        graphics.filter((url) => shown.has(url)).forEach((url) => cropped.add(url))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...cropped]
}

// Claims with legal or safety weight, and the words on the original site that back each one up
const CLAIMS: readonly { said: RegExp; backedBy: RegExp; label: string; /** Wording that merely looks like the claim and is dropped before checking */ ignore?: RegExp }[] = [
  // "All insurance companies" is about claims, not about the business being insured
  { said: /\binsured\b/, backedBy: /\binsured\b|\bliability insurance\b|\binsurance coverage\b/, label: 'insured' },
  { said: /\bbonded\b/, backedBy: /\bbonded\b|\b(?:surety|fidelity|license) bond\b/, label: 'bonded' },
  // A license number the site gives counts ('licensed' is added to the facts for footer.license)
  { said: /\blicensed\b/, backedBy: /\blicensed\b|\blicen[sc]e (?:number|no|nr|\d)|\blic (?:no |number )?\d|\blicensure\b/, label: 'licensed' },
  // Not "certificate": a gift certificate certifies nothing
  { said: /\bcertified\b/, backedBy: /\bcertified\b|\bcertifications?\b/, label: 'certified' },
  { said: /\baward winning\b/, backedBy: /\baward winning\b|\bawards\b|\ban award\b|\bvoted best\b|\bbest of\b|\bwinner of\b/, label: 'award-winning' },
  { said: /\bguaranteed?\b/, backedBy: /\bguarant(?:ee|eed|ees|y|ies)\b/, label: 'a guarantee' },
  { said: /\bwarrant(?:y|ies)\b/, backedBy: /\bwarrant(?:y|ies)\b/, label: 'a warranty' },
  { said: /\b24 7\b|\b24 hours?\b/, backedBy: /\b24 7\b|\b24 ?hours?\b|\b24 ?hrs?\b/, label: '24-hour service' },
  // A bare "in an emergency, call 911" doesn't make the business an emergency service
  // ...nor does "emergency call 911" (call is the verb there), which the original may say too
  {
    said: /\bemergency (?:service|plumb|repair|call|response)/,
    ignore: /\bemergency calls? (?:911|988)\b/g,
    backedBy: /\bemergency (?:services?|plumb|repairs?|response|work|dispatch|assistance|support|help)|\bemergency calls?\b(?! (?:911|988))|\b(?:24 7|24 hours?) emergenc/,
    label: 'emergency service',
  },
  { said: /\bup ?front pric/, backedBy: /\bup ?front\b|\btransparent pric/, label: 'upfront pricing' },
  { said: /\bsame day\b/, backedBy: /\bsame day\b/, label: 'same-day service' },
  { said: /\bin house\b/, backedBy: /\bin house\b/, label: 'in-house work' },
  { said: /\bfinancing\b/, backedBy: /\bfinanc/, label: 'financing' },
]

// Attributes and properties that hold addresses and styling, never words a visitor reads
const NON_VISIBLE_NAME = /^(src|href|classname|class|srcset)$/i
// A scheme, a path, an anchor or a file name with no spaces: an address, not a claim
const URL_LIKE = /^(?:[a-z][a-z\d+.-]*:\S+|[/#]\S*|\.\.?\/\S*|\S+\.(?:jpe?g|png|gif|webp|avif|svg|ico|pdf|css|m?js|json)(?:[?#]\S*)?)$/i

const visibleText = (path: string, content: string): string => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return
    if (ts.isJsxAttribute(node) && NON_VISIBLE_NAME.test(node.name.getText(source))) return
    if (ts.isPropertyAssignment(node) && NON_VISIBLE_NAME.test(nameText(node.name) ?? '')) return
    if (ts.isJsxText(node)) found.push(node.text)
    // Fixed text of a template counts too: `Licensed and insured in ${city}`
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      if (!URL_LIKE.test(node.text.trim())) found.push(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return normalize(found.join(' '))
}

const inventedClaims = (path: string, content: string, facts: SiteFacts): string[] => {
  const text = visibleText(path, content)
  return CLAIMS.filter(({ said, backedBy, ignore }) => said.test(ignore ? text.replace(ignore, ' ') : text) && !backedBy.test(facts.text)).map(({ label }) => label)
}

// Scheme-less, so http and https compare equal; resize parameters are dropped by imageKey
const urlKey = (url: string): string => imageKey(decodeEntities(url.trim())).replace(/^https?:/, '')
const pathOf = (key: string): string => key.replace(/^\/\/[^/]+/, '')
// From the last slash on ("/a.jpg", "/image.php?id=3"), the part a page may write after a base constant
const tailOf = (key: string): string => key.slice(key.split('?')[0]?.lastIndexOf('/') ?? 0)

interface PageUrls {
  /** Whole URLs, file names and addresses from plain string literals */
  literals: Set<string>
  /** Fixed text of templates with substitutions: `${BASE}/job1.jpg` leaves "/job1.jpg" */
  pieces: Set<string>
}

const urlsIn = (path: string, content: string): PageUrls => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const urls: PageUrls = { literals: new Set(), pieces: new Set() }
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) urlTokens(node.text).forEach((t) => urls.literals.add(urlKey(t)))
    if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) urlTokens(node.text).forEach((t) => urls.pieces.add(urlKey(t)))
    ts.forEachChild(node, visit)
  }
  visit(source)
  return urls
}

// A thumbnail and its original are one photo: WordPress adds "-300x200" before the extension, Wix a "/v1/fill/..." transform
const sizeless = (key: string): string => key.replace(/\/v1\/(?:fill|fit|crop|resize)\/.*$/, '').replace(/-\d{2,5}x\d{2,5}(?=\.[a-z\d]{2,5}(?:$|\?))/i, '')

const showsPhoto = (urls: PageUrls, url: string): boolean => {
  const key = urlKey(url)
  const tail = tailOf(key)
  if (urls.literals.has(key)) return true
  const plain = sizeless(key)
  if ([...urls.literals].some((literal) => sizeless(literal) === plain)) return true
  // The same file written as a path on the site, or as a bare file name
  if (urls.literals.has(pathOf(key)) && pathOf(key).startsWith('/')) return true
  if (tail !== '/' && urls.literals.has(tail.slice(1))) return true
  return tail !== '/' && [...urls.pieces].some((piece) => piece.endsWith(tail))
}

/** Photos of the page's galleries that the generated page left out. */
export const galleryErrors = (files: readonly { path: string; content: string }[], page: PageSchema, exempt: readonly string[] = []): string[] => {
  const skipped = new Set(exempt.map(imageKey))
  const photos = page.blocks.flatMap((b) => (b.type === 'image_gallery' ? b.images.map((i) => i.url) : [])).filter((url) => !skipped.has(imageKey(url)))
  return files
    .filter(({ path }) => path.endsWith('page.tsx'))
    .flatMap(({ path, content }) => {
      const urls = urlsIn(path, content)
      const missing = photos.filter((url) => !showsPhoto(urls, url))
      return missing.length ? [`${path}: the gallery leaves out ${missing.length} of ${photos.length} photos. Add: ${missing.join(', ')}`] : []
    })
}

// A button that names an action, and the words in a page's path that show it can happen there
const ACTION_LABEL = /^(?:schedule|book|reserve|request|get an? (?:free )?(?:quote|estimate))\b/
const ACTION_PATH = /schedul|book|reserv|request|quote|estimate|appointment|contact|consult|order/i
const FILE_PATH = /\.[a-z\d]{2,5}$/i

export interface AllowedLinks {
  /** The site's main action: the page picked for it is where that action happens, whatever the path says */
  mainAction?: { text: string; url: string } | null
  /** The nav's label and local route pairs: a nav link says what the site's own nav says ("Schedule" to /classes) */
  nav?: readonly { label: string; url: string }[]
}

const routeOfHref = (href: string): string => href.split(/[?#]/)[0]?.replace(/\/$/, '') || '/'

/** Every label and URL pair in a nav, children included. */
export const navLinksOf = (items: readonly NavItem[]): { label: string; url: string }[] =>
  items.flatMap(({ label, url, children }) => [{ label, url }, ...navLinksOf(children ?? [])])

/**
 * Links that don't do what they say: to a page this site doesn't have, or a "Schedule service" button
 * that only opens the services list.
 */
export const linkErrors = (files: readonly { path: string; content: string }[], routes: ReadonlySet<string>, allowed: AllowedLinks = {}): string[] =>
  files
    .filter(({ path }) => path.endsWith('.tsx'))
    .flatMap(({ path, content }) => {
      const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
      const errors: string[] = []
      const visit = (node: ts.Node): void => {
        if (ts.isJsxElement(node)) {
          const href = node.openingElement.attributes.properties.flatMap((p) =>
            ts.isJsxAttribute(p) && p.name.getText(source) === 'href' && p.initializer && ts.isStringLiteral(p.initializer) ? [p.initializer.text] : []
          )[0]
          if (href?.startsWith('/') && !href.startsWith('//')) {
            const route = routeOfHref(href)
            const label = jsxText(node, source).replace(/\s+/g, ' ').trim()
            const approved = (allowed.mainAction && routeOfHref(allowed.mainAction.url) === route) || (allowed.nav ?? []).some((item) => routeOfHref(item.url) === route && normalize(item.label) === normalize(label))
            if (!routes.has(route) && !FILE_PATH.test(route)) errors.push(`${path}: "${label}" links to ${href}, which is not a page on this site`)
            else if (!approved && ACTION_LABEL.test(normalize(label)) && !ACTION_PATH.test(href)) errors.push(`${path}: "${label}" links to ${href}, where a visitor can't do that. Use the site's main action or leave the button out`)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
      return errors
    })

/** Inner pages that don't open with the shared title band, so one page's header never looks different from the rest. */
export const headerErrors = (files: readonly { path: string; content: string }[]): string[] =>
  files
    .filter(({ path }) => path.endsWith('page.tsx'))
    .flatMap(({ path, content }) => {
      if (!/<PageHeader\b/.test(content)) return [`${path}: open the page with the provided <PageHeader> from '@/components/site/page-header' instead of your own title band`]
      // It has no children prop, so this would fail the production build
      return content.includes('</PageHeader>') ? [`${path}: <PageHeader /> takes text props only. Close it without children and move any button to a section below`] : []
    })

/**
 * Invented facts that would embarrass a client: customer quotes the site never had, phone numbers
 * that aren't the business's, claims like "insured" it never made, and call buttons with no number;
 * plus graphics cropped by their frame. One line each, worded so it can be handed straight back to the model.
 */
export const contentErrors = (files: readonly { path: string; content: string }[], facts: SiteFacts): string[] =>
  files
    .filter(({ path }) => path.endsWith('.tsx'))
    .flatMap(({ path, content }) => [
      ...telLinksIn(path, content).flatMap(({ number, empty }) => {
        if (empty) return [`${path}: a "tel:" link has no number. Use the site's real phone number, or leave the call button out`]
        return hasPhone(facts, number) ? [] : [`${path}: the phone number ${number.trim()} is not on the original site`]
      }),
      ...inventedClaims(path, content, facts).map((claim) => `${path}: the original site never says the business is or offers "${claim}". Remove that claim`),
      ...croppedGraphics(path, content, facts.graphics).map((url) => `${path}: ${url} is a graphic and object-cover or rounded-full crops it. Show all of it with object-contain and its own proportions`),
      ...stackedGraphics(path, content, facts.graphics, facts.galleryGraphics).map(
        (urls) => `${path}: ${urls.join(' and ')} share one spot, stacked or squeezed side by side. Keep one here and move the other beside the text of a different section (never into a section by itself), or leave it out`
      ),
      ...quotesIn(path, content)
        .filter((quote) => !isFromSite(quote, facts))
        .map((quote) => `${path}: this quote is not on the original site, word for word: "${quote.slice(0, 120)}". Copy real quotes exactly, or leave the section out`),
    ])
