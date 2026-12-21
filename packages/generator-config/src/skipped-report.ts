import type { SkippedItem } from '@modernizer/schema'

const MAX_PAGES_LISTED = 5

const whereOf = ({ pages, everyPage }: SkippedItem): string => {
  if (everyPage) return 'every page'
  const listed = pages.slice(0, MAX_PAGES_LISTED).join(', ')
  return pages.length > MAX_PAGES_LISTED ? `${listed} and ${pages.length - MAX_PAGES_LISTED} more` : listed
}

/** One line per thing the new site leaves out, e.g. "Form with Name, Email (every page)". */
export const skippedLines = (items: readonly SkippedItem[] = []): string[] =>
  items.map((item) => `${item.summary}${item.kind === 'form' && item.target ? `, sent to ${item.target}` : ''} (${whereOf(item)})`)

/**
 * What a person has to look at before the site goes out: the old site's forms and embeds the
 * new one doesn't have, and the generator's checks that still failed after every retry.
 */
// A schema extracted before the check existed has no `skipped` at all, which is not the same as an empty list
export const skippedReport = (items?: readonly SkippedItem[], unresolved: readonly string[] = []): string => {
  const sections = [
    '# Not carried over\n\n',
    !items
      ? 'Not checked: this schema was extracted before forms and embeds were tracked. Extract the site again to see what the new one leaves out.\n'
      : items.length
      ? `The old site had these and the new one does not. Forms need somewhere to send entries, so none are rebuilt.\n\n${skippedLines(items).map((line) => `- ${line}`).join('\n')}\n`
      : 'Nothing: the old site had no forms or embeds the new one leaves out.\n',
    ...(unresolved.length
      ? [`\n## Problems the generator could not fix\n\nStill there after every retry. Fix them by hand before showing the site.\n\n${unresolved.map((line) => `- ${line}`).join('\n')}\n`]
      : []),
  ]
  return sections.join('')
}
