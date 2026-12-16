import type { GeneratedFile } from './llm-client.js'

export const FOOTER_PATH = 'src/components/layout/Footer.tsx'
const CREDIT_IMPORT = "import { SiteCredit } from '@/components/site/site-credit'"
const FOOTER_END = '</footer>'

const isFooter = ({ path }: GeneratedFile): boolean => path === FOOTER_PATH

/** The credit goes in front of the closing tag, so a footer without one has to be written again. */
export const footerErrors = (files: readonly GeneratedFile[]): string[] =>
  files.filter((f) => isFooter(f) && !f.content.includes(FOOTER_END)).map(({ path }) => `${path}: wrap the whole footer in one <footer> element`)

const withCredit = (source: string): string => {
  const end = source.lastIndexOf(FOOTER_END)
  if (end === -1 || source.includes('<SiteCredit')) return source
  const marked = `${source.slice(0, end)}  <SiteCredit />\n    ${source.slice(end)}`
  // A "use client" directive has to stay the first statement
  const directive = /^\s*(['"])use client\1;?[^\S\n]*\n/.exec(marked)?.[0] ?? ''
  return `${directive}${CREDIT_IMPORT}\n${marked.slice(directive.length)}`
}

/** Adds the designer's credit as the last line of the generated footer. Done in code, so no site ships without it. */
export const addSiteCredit = (files: readonly GeneratedFile[]): GeneratedFile[] => files.map((f) => (isFooter(f) ? { ...f, content: withCredit(f.content) } : f))
