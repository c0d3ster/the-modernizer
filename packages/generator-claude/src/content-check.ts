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

const digitsOf = (text: string): string => text.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '')

export interface SiteFacts {
  text: string
  phones: ReadonlySet<string>
}

const PHONE = /(?:\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}/g

/** Everything the original site says, in a form generated text can be checked against. */
export const siteFacts = (schema: SiteSchema): SiteFacts => {
  const strings = stringsOf([schema.siteName, schema.tagline, schema.footer, schema.pages.map(({ title, metaDescription, blocks }) => ({ title, metaDescription, blocks }))]).map((s) => (s.includes('<') ? htmlToText(s) : s))
  return {
    text: ` ${strings.map(normalize).join(' ')} `,
    phones: new Set(strings.flatMap((s) => [...s.matchAll(PHONE)].map(([phone]) => digitsOf(phone)))),
  }
}

// Shorter runs in quotation marks are usually a name or a label, not a customer's words
const MIN_QUOTE_WORDS = 6
// The property names testimonial data uses
const QUOTE_PROPERTY = /^(quote|quotes|testimonial|review|paragraphs)$/i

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

const quotesIn = (path: string, content: string): string[] => {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const quotes: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && QUOTE_PROPERTY.test(node.name.getText(source))) quotes.push(...literalsIn(node.initializer))
    if (ts.isJsxText(node)) quotes.push(...[...decodeEntities(node.text).matchAll(/[“"]([^”"]+)[”"]/g)].flatMap(([, quote]) => (quote ? [quote] : [])))
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'blockquote') {
      const text = node.children.map((c) => (ts.isJsxExpression(c) ? ' ' : c.getText(source))).join(' ')
      quotes.push(htmlToText(text.replace(/\{[^{}]*\}/g, ' ')))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...new Set(quotes)].filter((q) => normalize(q).split(' ').length >= MIN_QUOTE_WORDS)
}

/**
 * Invented facts that would embarrass a client: customer quotes the site never had, phone numbers
 * that aren't the business's, and call buttons with no number. One line each, worded so it can be
 * handed straight back to the model.
 */
export const contentErrors = (files: readonly { path: string; content: string }[], facts: SiteFacts): string[] =>
  files
    .filter(({ path }) => path.endsWith('.tsx'))
    .flatMap(({ path, content }) => [
      ...(/tel:\s*["'`]/.test(content) ? [`${path}: a "tel:" link has no number. Use the site's real phone number, or leave the call button out`] : []),
      ...[...content.matchAll(/tel:([+\d][\d\s().-]*)/g)].flatMap(([, number = '']) =>
        facts.phones.has(digitsOf(number)) ? [] : [`${path}: the phone number ${number.trim()} is not on the original site`]
      ),
      ...quotesIn(path, content)
        .filter((quote) => !isFromSite(quote, facts))
        .map((quote) => `${path}: this quote is not on the original site, word for word: "${quote.slice(0, 120)}". Copy real quotes exactly, or leave the section out`),
    ])
