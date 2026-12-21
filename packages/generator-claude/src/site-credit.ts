import type { SocialLink } from '@modernizer/schema'
import type { GeneratedFile } from './llm-client.js'

export const FOOTER_PATH = 'src/components/layout/Footer.tsx'
const CREDIT_IMPORT = "import { SiteCredit } from '@/components/site/site-credit'"
const FOOTER_END = '</footer>'
// Without the bottom row the prompt asks for, the credit still goes in, centered on a line of its own
const CREDIT_FALLBACK = '<div className="px-4 pb-6 text-center"><SiteCredit /></div>'

const isFooter = ({ path }: GeneratedFile): boolean => path === FOOTER_PATH

// A profile counts as linked by its host and path: tracking parameters on the old link can go
const profileKey = (url: string): string => {
  try {
    const { host, pathname } = new URL(url)
    return `${host}${pathname.replace(/\/+$/, '')}`
  } catch {
    return url
  }
}

/**
 * The credit goes in front of the closing tag, so a footer without one has to be written again.
 * Every profile the old site linked stays linked: a network without an icon is no reason to drop it.
 */
export const footerErrors = (files: readonly GeneratedFile[], socialLinks: readonly SocialLink[] = []): string[] =>
  files.filter(isFooter).flatMap(({ path, content }) => [
    ...(content.includes(FOOTER_END) ? [] : [`${path}: wrap the whole footer in one <footer> element`]),
    ...(content.includes('<SiteCredit') ? [] : [`${path}: put <SiteCredit /> at the right end of the copyright line, in one bottom row`]),
    ...socialLinks
      .filter(({ url }) => !content.includes(profileKey(url)))
      .map(({ platform, url }) => `${path}: link the ${platform} profile (${url}) with <SocialIcon platform="${platform}" />`),
  ])

const IMPORTS_CREDIT = /import\s*\{[^}]*\bSiteCredit\b[^}]*\}\s*from/

const withCreditImport = (source: string): string => {
  if (IMPORTS_CREDIT.test(source)) return source
  // A "use client" directive has to stay the first statement
  const directive = /^\s*(['"])use client\1;?[^\S\n]*\n/.exec(source)?.[0] ?? ''
  return `${directive}${CREDIT_IMPORT}\n${source.slice(directive.length)}`
}

const withCredit = (source: string): string => {
  const end = source.lastIndexOf(FOOTER_END)
  if (end === -1) return source
  if (source.includes('<SiteCredit')) return withCreditImport(source)
  return withCreditImport(`${source.slice(0, end)}  ${CREDIT_FALLBACK}\n    ${source.slice(end)}`)
}

/** Adds the designer's credit as the last line of the generated footer. Done in code, so no site ships without it. */
export const addSiteCredit = (files: readonly GeneratedFile[]): GeneratedFile[] => files.map((f) => (isFooter(f) ? { ...f, content: withCredit(f.content) } : f))
