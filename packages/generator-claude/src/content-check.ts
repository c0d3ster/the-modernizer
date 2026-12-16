import { decodeEntities, htmlToText } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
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
// and "tel:+442079460958"), so numbers compare by their digits minus leading zeros, matching on the tail
const phoneKey = (text: string): string => text.replace(/\D/g, '').replace(/^0+/, '')
const MIN_PHONE_DIGITS = 7
const MAX_PHONE_DIGITS = 15

export interface SiteFacts {
  text: string
  phones: ReadonlySet<string>
  /** Files that must be shown whole, without their query string */
  graphics: readonly string[]
}

const withoutQuery = (url: string): string => url.split('?')[0] ?? url

const hasPhone = (facts: SiteFacts, number: string): boolean => {
  const key = phoneKey(number)
  return [...facts.phones].some((known) => {
    const [shorter, longer] = key.length <= known.length ? [key, known] : [known, key]
    return shorter.length >= MIN_PHONE_DIGITS && longer.endsWith(shorter)
  })
}

// Any run of digits with phone punctuation, in any national format
const PHONE = /\+?\(?\d[\d\s().-]{5,}\d/g

const phonesIn = (text: string): string[] =>
  [...text.matchAll(PHONE)].map(([phone]) => phoneKey(phone)).filter((key) => key.length >= MIN_PHONE_DIGITS && key.length <= MAX_PHONE_DIGITS)

const contactNumbers = (schema: SiteSchema): string[] => [
  schema.footer?.phone,
  ...(schema.footer?.otherPhones ?? []).map(({ number }) => number),
  ...schema.pages.flatMap((page) => page.blocks.map((block) => (block.type === 'contact_info' ? block.phone : undefined))),
].flatMap((number) => (number ? [phoneKey(number)] : [])).filter((key) => key.length >= MIN_PHONE_DIGITS && key.length <= MAX_PHONE_DIGITS)

/** Everything the original site says, in a form generated text can be checked against. */
export const siteFacts = (schema: SiteSchema): SiteFacts => {
  const raw = stringsOf([schema.siteName, schema.tagline, schema.footer, schema.pages.map(({ title, metaDescription, blocks }) => ({ title, metaDescription, blocks }))])
  const strings = raw.map((s) => (s.includes('<') ? htmlToText(s) : s))
  return {
    text: ` ${strings.map(normalize).join(' ')} `,
    // From the raw strings, so a tel: link's number counts even when its link text is "Call sales"
    phones: new Set([...raw.flatMap(phonesIn), ...strings.flatMap(phonesIn), ...contactNumbers(schema)]),
    graphics: (schema.images ?? []).filter((i) => i.isGraphic).map((i) => withoutQuery(i.url)),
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

const literalsIn = (node: ts.Node): string[] => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text]
  const found: string[] = []
  ts.forEachChild(node, (child) => {
    found.push(...literalsIn(child))
  })
  return found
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

const quotesIn = (path: string, content: string): string[] => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const quotes: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) {
      const key = nameText(node.name)
      if (key && node.initializer && QUOTE_PROPERTY.test(key)) quotes.push(...literalsIn(node.initializer))
    }
    if (ts.isObjectLiteralExpression(node)) {
      const names = node.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? [nameText(p.name) ?? ''] : []))
      // A customer's name beside long text: that text is what they said, whatever the property is called
      if (names.some((name) => AUTHOR_PROPERTY.test(name))) {
        for (const p of node.properties) {
          if (ts.isPropertyAssignment(p) && !AUTHOR_PROPERTY.test(nameText(p.name) ?? '')) quotes.push(...literalsIn(p.initializer))
        }
      }
    }
    if (ts.isJsxText(node)) quotes.push(...[...decodeEntities(node.text).matchAll(/[“"]([^”"]+)[”"]/g)].flatMap(([, quote]) => (quote ? [quote] : [])))
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'blockquote') {
      quotes.push(htmlToText(jsxText(node, source).replace(/\{[^{}]*\}/g, ' ')))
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

/** Graphics placed with object-cover, which cuts their text off ("TACEY PLUMBING L"). */
const croppedGraphics = (path: string, content: string, graphics: readonly string[]): string[] => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const cropped = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const text = node.getText(source)
      if (/\bobject-cover\b/.test(text)) graphics.filter((url) => text.includes(url)).forEach((url) => cropped.add(url))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...cropped]
}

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
 * that aren't the business's, and call buttons with no number; plus graphics cropped by their frame. One line each, worded so it can be
 * handed straight back to the model.
 */
export const contentErrors = (files: readonly { path: string; content: string }[], facts: SiteFacts): string[] =>
  files
    .filter(({ path }) => path.endsWith('.tsx'))
    .flatMap(({ path, content }) => [
      ...telLinksIn(path, content).flatMap(({ number, empty }) => {
        if (empty) return [`${path}: a "tel:" link has no number. Use the site's real phone number, or leave the call button out`]
        return hasPhone(facts, number) ? [] : [`${path}: the phone number ${number.trim()} is not on the original site`]
      }),
      ...croppedGraphics(path, content, facts.graphics).map((url) => `${path}: ${url} is a graphic and object-cover crops it. Show all of it with object-contain and its own proportions`),
      ...quotesIn(path, content)
        .filter((quote) => !isFromSite(quote, facts))
        .map((quote) => `${path}: this quote is not on the original site, word for word: "${quote.slice(0, 120)}". Copy real quotes exactly, or leave the section out`),
    ])
