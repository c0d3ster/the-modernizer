import ts from 'typescript'

const ESCAPE = /\\u([\da-f]{4})/gi

// JSX text and quoted attributes still read these as markup or expression syntax, so they stay entities
const ENTITIES: Readonly<Record<string, string>> = { '<': '&lt;', '>': '&gt;', '{': '&#123;', '}': '&#125;', '"': '&quot;', "'": '&apos;', '&': '&amp;' }

const decode = (_escape: string, hex: string): string => {
  const char = String.fromCharCode(Number.parseInt(hex, 16))
  return ENTITIES[char] ?? char
}

/**
 * Decodes "\u2013" where JSX shows it literally. In a JavaScript string it is a dash, but JSX text and
 * quoted JSX attributes have no escapes, so a visitor would read the code itself. Characters JSX treats as
 * syntax (< > { } " ' &) become entities instead, so the file still builds.
 */
export const repairEscapes = (path: string, content: string): string => {
  if (!/\\u[\da-f]{4}/i.test(content)) return content
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const spans: { start: number; end: number }[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node) || (ts.isStringLiteral(node) && ts.isJsxAttribute(node.parent))) spans.push({ start: node.getStart(source, false), end: node.getEnd() })
    ts.forEachChild(node, visit)
  }
  visit(source)
  // Back to front, so earlier positions stay valid
  return spans.reverse().reduce(
    (text, { start, end }) => text.slice(0, start) + text.slice(start, end).replace(ESCAPE, decode) + text.slice(end),
    content
  )
}
