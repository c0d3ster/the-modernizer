import * as React from 'react'
import { Eyebrow } from './Eyebrow'

interface PageHeaderProps {
  eyebrow?: string
  title: string
  subtitle?: string
}

/**
 * The compact title band that opens every inner page. One component with one look: pages are
 * generated separately, and left to each of them one band got a gradient the others didn't have.
 * Text only: a primary button would vanish on the band, and the site header already has the main action.
 */
export const PageHeader = ({ eyebrow, title, subtitle }: PageHeaderProps): React.ReactElement => (
  <section className="bg-primary py-10 text-primary-foreground sm:py-12">
    <div className="mx-auto flex max-w-7xl flex-col items-center px-4 text-center sm:px-6 lg:px-8">
      {eyebrow && eyebrow.toLowerCase() !== title.toLowerCase() && <Eyebrow>{eyebrow}</Eyebrow>}
      <h1 className="font-heading text-3xl leading-tight tracking-tight sm:text-4xl">{title}</h1>
      <div aria-hidden="true" className="mt-4 h-1 w-16 bg-primary-foreground" />
      {subtitle && <p className="mt-4 max-w-2xl text-base sm:text-lg">{subtitle}</p>}
    </div>
  </section>
)
