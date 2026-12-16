import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const UI_SRC = join(dirname(fileURLToPath(import.meta.url)), '../../ui/src')

// Deterministic shadcn/ui primitives — copied verbatim rather than left to the LLM, since these
// are standardized, non-ambiguous components. Keeps every generated site's Button/Card/etc. correct
// (e.g. Button's asChild -> Slot wiring) instead of re-deriving them from scratch on every run.
const SHADCN_FILES = ['button.tsx', 'badge.tsx', 'card.tsx', 'accordion.tsx', 'avatar.tsx', 'separator.tsx']

// Parts every page must share exactly. Pages are separate Claude calls, so left to the model each
// one restyled its labels, and the category bar's scroll logic came out broken.
const SITE_FILES = [
  { from: 'blocks/Eyebrow.tsx', to: 'src/components/site/eyebrow.tsx' },
  { from: 'blocks/PageHeader.tsx', to: 'src/components/site/page-header.tsx' },
  { from: 'layout/SiteCredit.tsx', to: 'src/components/site/site-credit.tsx' },
  { from: 'blocks/MenuCategoryNav.tsx', to: 'src/components/site/menu-category-nav.tsx' },
]

export interface CopiedFile {
  path: string
  content: string
}

const rewriteCnImport = (source: string): string => source.replace(/from '\.\.\/lib\/cn'/g, "from '@/lib/utils'").replace(/from '\.\/Eyebrow'/g, "from './eyebrow'")

// Some business types set every heading in capitals; the shared title band has to match
const withHeadingCase = (source: string, uppercase: boolean): string => (uppercase ? source.replace('<h1 className="font-heading ', '<h1 className="font-heading uppercase ') : source)

export const copyDeterministicComponents = async ({ uppercaseHeadings = false }: { uppercaseHeadings?: boolean } = {}): Promise<CopiedFile[]> => {
  const shadcnFiles = await Promise.all(
    SHADCN_FILES.map(async (name) => {
      const raw = await readFile(join(UI_SRC, 'shadcn', name), 'utf8')
      return { path: `src/components/ui/${name}`, content: rewriteCnImport(raw) }
    })
  )

  const siteFiles = await Promise.all(
    SITE_FILES.map(async ({ from, to }) => ({ path: to, content: withHeadingCase(rewriteCnImport(await readFile(join(UI_SRC, from), 'utf8')), uppercaseHeadings) }))
  )

  const cnHelper = await readFile(join(UI_SRC, 'lib/cn.ts'), 'utf8')

  return [...shadcnFiles, ...siteFiles, { path: 'src/lib/utils.ts', content: cnHelper }]
}
