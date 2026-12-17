import ts from 'typescript'

// Variants with a light fill of their own
const LIGHT_VARIANTS = new Set(['outline', 'secondary'])
const LIGHT_TEXT = /^text-(?:white|background|primary-foreground)(?:\/\d+)?$/
const FILL = /^bg-/

const stringAttribute = (node: ts.JsxOpeningLikeElement, name: string): ts.StringLiteral | undefined => {
  const attribute = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.name.text === name)
  return attribute?.initializer && ts.isStringLiteral(attribute.initializer) ? attribute.initializer : undefined
}

/**
 * Makes a light-text outline button see-through. The outline variant fills with the page background, so
 * a button meant for a dark photo, with only its text turned white, came out as a blank white box.
 */
export const repairButtons = (path: string, content: string): string => {
  if (!content.includes('<Button')) return content
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const inserts: number[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'Button') {
      const classes = stringAttribute(node, 'className')
      const list = classes?.text.split(/\s+/) ?? []
      if (classes && LIGHT_VARIANTS.has(stringAttribute(node, 'variant')?.text ?? '') && list.some((c) => LIGHT_TEXT.test(c)) && !list.some((c) => FILL.test(c))) {
        inserts.push(classes.getStart(source) + 1)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return inserts.reverse().reduce((text, at) => `${text.slice(0, at)}bg-transparent ${text.slice(at)}`, content)
}
