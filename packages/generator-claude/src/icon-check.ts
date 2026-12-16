import * as lucide from 'lucide-react'
import ts from 'typescript'

// This package pins the lucide-react version the generated package.json installs, so these are
// exactly the names a generated site can import.
const EXPORTED = new Set(Object.keys(lucide))
// Types lucide-react exports that aren't icons; a missing `type` keyword on these is harmless
const TYPE_NAMES = new Set(['LucideIcon', 'LucideProps', 'IconNode', 'LucideIconProps', 'IconComponentProps'])
const FALLBACK_ICON = 'CircleCheck'

export interface IconRepair {
  content: string
  replaced: string[]
}

/**
 * Swaps icon imports that lucide-react doesn't export ("ToiletIcon") for one it does, keeping the
 * local name: `import { CircleCheck as ToiletIcon }`. One missing icon otherwise crashes the page.
 */
export const repairIcons = (path: string, content: string): IconRepair => {
  if (!content.includes('lucide-react')) return { content, replaced: [] }
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const missing = source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== 'lucide-react') return []
    const clause = statement.importClause
    const bindings = clause?.namedBindings
    if (!clause || clause.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) return []
    return bindings.elements.filter((e) => !e.isTypeOnly && !TYPE_NAMES.has((e.propertyName ?? e.name).text) && !EXPORTED.has((e.propertyName ?? e.name).text))
  })
  // Back to front, so earlier positions stay valid
  const repaired = [...missing].reverse().reduce(
    (text, e) => `${text.slice(0, e.getStart(source))}${FALLBACK_ICON} as ${e.name.text}${text.slice(e.getEnd())}`,
    content
  )
  return { content: repaired, replaced: missing.map((e) => (e.propertyName ?? e.name).text) }
}
