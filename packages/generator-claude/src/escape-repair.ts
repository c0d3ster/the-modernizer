import ts from 'typescript'

const ESCAPE = /\\u([\da-f]{4})/gi

/**
 * Decodes "\u2013" where JSX shows it literally. In a JavaScript string it is a dash, but JSX text and
 * quoted JSX attributes have no escapes, so a visitor would read the code itself.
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
    (text, { start, end }) => text.slice(0, start) + text.slice(start, end).replace(ESCAPE, (_escape, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))) + text.slice(end),
    content
  )
}
