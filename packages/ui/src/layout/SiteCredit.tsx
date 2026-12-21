import * as React from 'react'

/** The designer's credit, at the right end of the footer's copyright line. Takes its color from the footer around it. */
export const SiteCredit = (): React.ReactElement => (
  <p className="text-xs opacity-75">
    Website design by{' '}
    <a href="https://c0d3ster.com" target="_blank" rel="noopener noreferrer" className="underline transition-opacity hover:opacity-80">
      c0d3ster
    </a>
  </p>
)
