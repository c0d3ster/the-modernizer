import * as React from 'react'

/**
 * The small label above a heading. One component with one look, so labels match across pages that
 * are generated separately. Uses the logo's second color when the brand has one.
 */
export const Eyebrow = ({ children }: { children: React.ReactNode }): React.ReactElement => (
  // The outer line takes the stretch of a flex or grid parent, so the pill keeps the width of its text
  <span className="mb-3 block">
    <span className="inline-flex items-center rounded-full bg-highlight px-3 py-1 text-xs font-semibold uppercase tracking-wide text-highlight-foreground">
      {children}
    </span>
  </span>
)
