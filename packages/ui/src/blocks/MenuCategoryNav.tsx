'use client'

import * as React from 'react'
import { cn } from '../lib/cn'

export interface MenuCategoryLink {
  id: string
  label: string
}

interface MenuCategoryNavProps {
  categories: MenuCategoryLink[]
}

// Desktop wraps the pills onto at most this many lines; more than that scrolls sideways instead
const MAX_DESKTOP_LINES = 2

/** How many lines `widths` (pill widths) fill when packed left to right into `available` pixels. */
export const linesNeeded = (widths: readonly number[], available: number, gap: number): number => {
  let lines = widths.length ? 1 : 0
  let used = 0
  for (const width of widths) {
    if (used > 0 && used + gap + width > available) {
      lines += 1
      used = width
      continue
    }
    used += (used > 0 ? gap : 0) + width
  }
  return lines
}

/**
 * The scroll position a section is parked at once reached (its scroll margin, e.g. under the sticky
 * header and this bar), at least as far down as the bar's bottom, plus a little slack. A section
 * at or above that line is the current one.
 */
export const currentLine = (navBottom: number, scrollMargin: number): number => Math.max(navBottom + 24, scrollMargin + 2)

/**
 * Sticky category links for a menu: two centered lines at most on desktop (a sideways-scrolling
 * row when they would need more), a sideways-scrolling row on phones, and the category in view highlighted as the page scrolls.
 */
export const MenuCategoryNav = ({ categories }: MenuCategoryNavProps): React.ReactElement => {
  const [activeId, setActiveId] = React.useState(categories[0]?.id ?? '')
  const navRef = React.useRef<HTMLElement>(null)
  const rowRef = React.useRef<HTMLUListElement>(null)
  const [scrolls, setScrolls] = React.useState(false)

  React.useEffect(() => {
    const onScroll = (): void => {
      const navBottom = navRef.current?.getBoundingClientRect().bottom ?? 0
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
      if (atBottom) {
        setActiveId(categories[categories.length - 1]?.id ?? '')
        return
      }
      const current = categories.reduce<string>((found, { id }) => {
        const section = document.getElementById(id)
        if (!section) return found
        const line = currentLine(navBottom, parseFloat(getComputedStyle(section).scrollMarginTop) || 0)
        return section.getBoundingClientRect().top <= line ? id : found
      }, categories[0]?.id ?? '')
      setActiveId(current)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [categories])

  // Wrapped pills may fill two lines on desktop; a menu with more categories scrolls sideways instead
  React.useEffect(() => {
    const measure = (): void => {
      const row = rowRef.current
      if (!row) return
      const style = getComputedStyle(row)
      const available = row.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
      const widths = Array.from(row.querySelectorAll<HTMLElement>('[data-id]'), (pill) => pill.offsetWidth)
      setScrolls(linesNeeded(widths, available, parseFloat(style.columnGap) || 8) > MAX_DESKTOP_LINES)
    }
    measure()
    window.addEventListener('resize', measure)
    void document.fonts.ready.then(measure)
    return () => window.removeEventListener('resize', measure)
  }, [categories])

  // When the row scrolls sideways: keep the active pill in view without moving the page
  React.useEffect(() => {
    const row = rowRef.current
    const pill = row?.querySelector<HTMLElement>(`[data-id="${activeId}"]`)
    if (!row || !pill || row.scrollWidth <= row.clientWidth) return
    row.scrollTo({ left: pill.offsetLeft - row.clientWidth / 2 + pill.clientWidth / 2, behavior: 'smooth' })
  }, [activeId])

  return (
    <nav
      ref={navRef}
      aria-label="Menu categories"
      className="sticky top-16 z-10 -mx-4 mb-8 border-b border-border bg-background/95 backdrop-blur sm:-mx-6 lg:top-20 lg:-mx-8"
    >
      <div className="relative">
        <ul
          ref={rowRef}
          className={cn(
            'flex gap-2 overflow-x-auto px-4 py-3 [scrollbar-width:none] sm:px-6 lg:px-8 [&::-webkit-scrollbar]:hidden',
            !scrolls && 'lg:flex-wrap lg:justify-center lg:overflow-visible'
          )}
        >
          {categories.map(({ id, label }) => {
            const active = id === activeId
            return (
              <li key={id} className="shrink-0">
                <a
                  href={`#${id}`}
                  data-id={id}
                  onClick={() => setActiveId(id)}
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'inline-block whitespace-nowrap rounded-full border px-4 py-1.5 text-sm font-medium transition-colors',
                    active ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border hover:border-primary hover:text-primary'
                  )}
                >
                  {label}
                </a>
              </li>
            )
          })}
        </ul>
        {/* Edge fade: the row scrolls on small screens */}
        <div aria-hidden="true" className={cn('pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent', !scrolls && 'lg:hidden')} />
      </div>
    </nav>
  )
}
