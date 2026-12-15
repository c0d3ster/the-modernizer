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

/**
 * Sticky category links for a menu: two centered lines at most on desktop, a sideways-scrolling
 * row on phones, and the category in view highlighted as the page scrolls.
 */
export const MenuCategoryNav = ({ categories }: MenuCategoryNavProps): React.ReactElement => {
  const [activeId, setActiveId] = React.useState(categories[0]?.id ?? '')
  const navRef = React.useRef<HTMLElement>(null)
  const rowRef = React.useRef<HTMLUListElement>(null)

  React.useEffect(() => {
    const onScroll = (): void => {
      const navBottom = navRef.current?.getBoundingClientRect().bottom ?? 0
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
      if (atBottom) {
        setActiveId(categories[categories.length - 1]?.id ?? '')
        return
      }
      const current = categories.reduce<string>((found, { id }) => {
        const top = document.getElementById(id)?.getBoundingClientRect().top ?? Infinity
        return top <= navBottom + 24 ? id : found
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

  // On phones the row scrolls sideways: keep the active pill in view without moving the page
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
        <ul ref={rowRef} className="flex gap-2 overflow-x-auto px-4 py-3 [scrollbar-width:none] sm:px-6 lg:flex-wrap lg:justify-center lg:overflow-visible lg:px-8 [&::-webkit-scrollbar]:hidden">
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
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent lg:hidden" />
      </div>
    </nav>
  )
}
