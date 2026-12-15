import type { ContentBlock, SiteSchema } from '@modernizer/schema'
import type { PrimaryActionKind, VerticalProfile } from './verticals.js'

export interface SiteAction {
  text: string
  url: string
}

interface PrimaryActionInput {
  profile: VerticalProfile
  pages: SiteSchema['pages']
  /** Local route paths of the site's inner pages */
  paths: readonly string[]
  phone?: string
}

// Page paths that fulfil each kind of main action, best match first
const ACTION_PATHS: Readonly<Record<Exclude<PrimaryActionKind, 'reserve'>, readonly RegExp[]>> = {
  book: [/book|appointment|schedul/, /request/, /contact/],
  schedule: [/schedul|book|service-request/, /request|estimate|quote/, /contact/],
  order: [/order/, /menu/],
  estimate: [/estimate|quote/, /appointment|schedul/, /contact/],
  consult: [/consult|case-review|evaluation/, /contact/],
  call: [/contact/],
  contact: [/contact/],
}

export const telHref = (phone: string): string => `tel:${phone.replace(/[^\d+]/g, '')}`

const firstPath = (paths: readonly string[], patterns: readonly RegExp[]): string | undefined =>
  patterns.map((pattern) => paths.find((p) => pattern.test(p.toLowerCase()))).find((p) => p !== undefined)

// "All rights reserved" is not a reservation, and "we don't take reservations" is the opposite of one
const mentionsReservations = (blocks: readonly ContentBlock[]): boolean => {
  const text = JSON.stringify(blocks).toLowerCase()
  return /\breservations?\b|\breserve\b/.test(text) && !/(\bno\b|\bnot\b|n['’]t\b|\bwithout\b)[^.]{0,30}\breserv/.test(text)
}

/**
 * The site's main action: the vertical's own when the site can fulfil it, otherwise the closest
 * thing it can. Plenty of restaurants take no reservations, so "Make a reservation" needs a
 * reservations page or a mention of them; without one the button orders, shows the menu or calls.
 */
export const resolvePrimaryAction = ({ profile, pages, paths, phone }: PrimaryActionInput): SiteAction | null => {
  const { kind, label } = profile.primaryAction
  const blocks = pages.flatMap((p) => p.blocks)
  const call = phone ? { text: 'Call now', url: telHref(phone) } : null

  if (kind === 'reserve') {
    const reservations = firstPath(paths, [/reserv|booking/])
    if (reservations) return { text: label, url: reservations }
    if (mentionsReservations(blocks)) {
      const contact = firstPath(paths, [/contact|visit/])
      if (contact) return { text: label, url: contact }
    }
  }

  const page = kind === 'reserve' ? undefined : firstPath(paths, ACTION_PATHS[kind])
  if (page) return { text: label, url: page }

  if (kind === 'reserve' || kind === 'order') {
    const orderUrl = blocks.flatMap((b) => (b.type === 'menu' && b.orderUrl ? [b.orderUrl] : []))[0]
    if (orderUrl) return { text: 'Order online', url: orderUrl }
    const orderPage = firstPath(paths, [/order/])
    if (orderPage) return { text: 'Order online', url: orderPage }
    const menu = firstPath(paths, [/menu/])
    if (menu) return { text: 'See the menu', url: menu }
  }
  return call
}
