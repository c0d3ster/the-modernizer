import type { ContentBlock, NavItem, SiteSchema } from '@modernizer/schema'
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
  /** The site's nav, with same-site links already turned into local routes; its external links can be booking or ordering pages */
  nav?: readonly NavItem[]
  /** Turns a page URL into its local route path; defaults to the URL's own path */
  routeOf?: (url: string) => string
}

type PathTerms = readonly (readonly string[])[]

// Words a page path names its purpose with, best group first. A term matches a whole word of a
// path segment ("book" in /book-now, never in /books) or a whole hyphenated run ("case-review").
const ACTION_TERMS: Readonly<Record<Exclude<PrimaryActionKind, 'reserve' | 'order'>, PathTerms>> = {
  book: [['book', 'booking', 'bookings', 'appointment', 'appointments', 'schedule', 'scheduling'], ['request'], ['contact']],
  schedule: [['schedule', 'scheduling', 'book', 'booking', 'service-request'], ['request', 'estimate', 'quote'], ['contact']],
  estimate: [['estimate', 'estimates', 'quote', 'quotes'], ['appointment', 'schedule', 'booking', 'book'], ['contact']],
  consult: [['consult', 'consultation', 'consultations', 'case-review', 'evaluation'], ['contact']],
  call: [['contact']],
  contact: [['contact']],
}
const RESERVATION_TERMS: PathTerms = [['reserve', 'reservation', 'reservations', 'booking', 'book-a-table']]
const RESERVATION_CONTACT_TERMS: PathTerms = [['contact', 'visit']]
const ORDER_TERMS: PathTerms = [['order', 'ordering', 'order-online', 'online-ordering', 'pickup', 'takeout']]
const MENU_TERMS: PathTerms = [['menu', 'menus']]

// Content paths that merely mention an action ("/blog/best-kids-books") are never the action's page
const CONTENT_SEGMENTS = new Set(['blog', 'news', 'post', 'posts', 'article', 'articles', 'press', 'category', 'tag', 'author'])

const segmentsOf = (path: string): string[] => path.toLowerCase().split('/').filter(Boolean)

const hasTerm = (segment: string, term: string): boolean => `-${segment.replace(/_/g, '-')}-`.includes(`-${term}-`)

const matchesTerms = (path: string, terms: readonly string[]): boolean => segmentsOf(path).some((s) => terms.some((t) => hasTerm(s, t)))

/** The page for the first group of terms any path matches; within a group the shortest, most top-level path wins. */
const firstPath = (paths: readonly string[], groups: PathTerms): string | undefined => {
  const eligible = paths.filter((p) => !segmentsOf(p).some((s) => CONTENT_SEGMENTS.has(s)))
  return groups
    .map((terms) => eligible.filter((p) => matchesTerms(p, terms)).sort((a, b) => segmentsOf(a).length - segmentsOf(b).length)[0])
    .find((p) => p !== undefined)
}

const US_PHONE = /(?:\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}/
const ANY_PHONE = /\+?\(?\d[\d\s().-]{5,}\d/
const EXTENSION = /^\s*,?\s*(?:ext(?:ension)?\.?|x|#)\s*(\d{1,6})/i

/** A tap-to-call link for the first number in the text, with its extension when it has one. */
export const telHref = (phone: string): string => {
  const match = US_PHONE.exec(phone) ?? ANY_PHONE.exec(phone)
  if (!match) return `tel:${phone.replace(/[^\d+]/g, '')}`
  const number = match[0].replace(/[^\d+]/g, '')
  const extension = EXTENSION.exec(phone.slice(match.index + match[0].length))?.[1]
  return `tel:${number}${extension ? `;ext=${extension}` : ''}`
}

const stringsOf = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringsOf)
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsOf)
  return []
}

// A reservation as a thing offered: "reservations", "reserve a table". Bare "reserve" is a menu item
// ("Woodford Reserve") and "All rights reserved" is legal text.
const RESERVATION_MENTION = /\breservations?\b|\breserve\s+(?:a\s+|your\s+|our\s+|the\s+|my\s+)?(?:table|spot|seat|booth)s?\b|\bbook\s+(?:a|your)\s+table\b/

// Only a real refusal: a negation tied to taking or offering reservations, not any "don't" nearby
const RESERVATION_REFUSALS: readonly RegExp[] = [
  /\b(?:no|without)\s+(?:\w+\s+){0,2}?reserv/,
  /\b(?:do(?:es)?\s+not|don['’]t|doesn['’]t|never|cannot|can['’]t|won['’]t|will\s+not|unable\s+to)\s+(?:\w+\s+){0,2}?(?:take|taking|accept|accepting|offer|offering|honou?r|have|book|allow|do|make)\s+(?:\w+\s+){0,2}?reserv/,
  /\breserv\w*\s+(?:(?:are|is|will\s+be)\s+)?(?:not|never|no\s+longer)\s+(?!required|needed|necessary)\w+/,
  /\breserv\w*\s+(?:aren['’]t|isn['’]t|won['’]t\s+be)\s+(?!required|needed|necessary)\w+/,
  /\bwalk-?\s?ins?\s+only\b|\bfirst\s+come,?\s+first\s+served\b/,
]

const SENTENCE_BREAK = /[.!?;\n]+|\bbut\b/

// Each mention is judged in its own sentence, so one refusal never cancels another sentence's offer
const mentionsReservations = (blocks: readonly ContentBlock[]): boolean =>
  blocks
    .filter((b) => b.type !== 'menu')
    .flatMap(stringsOf)
    .filter((s) => !/^(?:https?:)?\//.test(s))
    .flatMap((s) => s.toLowerCase().split(SENTENCE_BREAK))
    .some((sentence) => RESERVATION_MENTION.test(sentence) && !RESERVATION_REFUSALS.some((refusal) => refusal.test(sentence)))

const isExternal = (url: string): boolean => /^https?:\/\//i.test(url)

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

const RESERVATION_HOST = /(?:^|\.)(?:opentable|resy|exploretock|tock|sevenrooms|tablein|resdiary|bookatable)\./
const ORDER_HOST = /(?:^|\.)(?:toasttab|menufy|chownow|order\.online|olo|doordash|ubereats|grubhub|slicelife)\./
const RESERVATION_LABEL = /\breserv|\bbook\s+a\s+table\b/i
const ORDER_LABEL = /^\s*order\b/i

const navLinks = (nav: readonly NavItem[]): NavItem[] => nav.flatMap((item) => [item, ...navLinks(item.children ?? [])])

/** External links worth offering, from the nav first, then the calls to action in the page content. */
const externalLinks = (nav: readonly NavItem[], blocks: readonly ContentBlock[]): Array<{ label: string; url: string }> => [
  ...navLinks(nav).map(({ label, url }) => ({ label, url })),
  ...blocks.flatMap((b) =>
    b.type === 'cta' ? [{ label: b.ctaText, url: b.ctaUrl }] : b.type === 'hero' && b.ctaUrl ? [{ label: b.ctaText ?? '', url: b.ctaUrl }] : []
  ),
].filter(({ url }) => isExternal(url))

const reservationLink = (links: ReadonlyArray<{ label: string; url: string }>): string | undefined =>
  (links.find(({ url }) => RESERVATION_HOST.test(hostOf(url))) ?? links.find(({ label }) => RESERVATION_LABEL.test(label)))?.url

const orderLink = (links: ReadonlyArray<{ label: string; url: string }>): string | undefined =>
  (links.find(({ url }) => ORDER_HOST.test(hostOf(url))) ?? links.find(({ label }) => ORDER_LABEL.test(label)))?.url

const defaultRouteOf = (url: string): string => {
  try {
    return new URL(url, 'https://site.invalid').pathname.replace(/\/$/, '') || '/'
  } catch {
    return '/'
  }
}

/**
 * The site's main action: the vertical's own when the site can fulfil it, otherwise the closest
 * thing it can. Plenty of restaurants take no reservations, so "Make a reservation" needs a
 * reservations page or link, or a mention of them; without one the button orders, shows the menu
 * or calls. A menu page is one whose blocks hold a menu, whatever its URL.
 */
export const resolvePrimaryAction = ({ profile, pages, paths, phone, nav = [], routeOf = defaultRouteOf }: PrimaryActionInput): SiteAction | null => {
  const { kind, label } = profile.primaryAction
  const blocks = pages.flatMap((p) => p.blocks)
  const call = phone ? { text: 'Call now', url: telHref(phone) } : null
  const links = externalLinks(nav, blocks)

  if (kind === 'reserve') {
    const reservations = firstPath(paths, RESERVATION_TERMS)
    if (reservations) return { text: label, url: reservations }
    const external = reservationLink(links)
    if (external) return { text: label, url: external }
    if (mentionsReservations(blocks)) {
      const contact = firstPath(paths, RESERVATION_CONTACT_TERMS)
      if (contact) return { text: label, url: contact }
    }
  }

  if (kind !== 'reserve' && kind !== 'order') {
    const page = firstPath(paths, ACTION_TERMS[kind])
    return page ? { text: label, url: page } : call
  }

  // Order online, else show the menu, else call. A "menu" page is any page whose blocks hold one.
  const menuPaths = pages.flatMap((p) => (p.blocks.some((b) => b.type === 'menu' && b.categories.some((c) => c.items.length > 0)) ? [routeOf(p.url)] : []))
  const innerMenuPaths = menuPaths.filter((p) => p !== '/' && paths.includes(p))
  const orderUrl = blocks.flatMap((b) => (b.type === 'menu' && b.orderUrl ? [b.orderUrl] : []))[0] ?? orderLink(links)
  if (orderUrl) return { text: 'Order online', url: orderUrl }
  // An order page that only lists items (a vendor menu rebuilt locally) is a menu, not a way to order
  const orderPage = firstPath(paths.filter((p) => !innerMenuPaths.includes(p)), ORDER_TERMS)
  if (orderPage) return { text: 'Order online', url: orderPage }
  const menu = firstPath(innerMenuPaths, MENU_TERMS) ?? innerMenuPaths[0] ?? firstPath(paths, MENU_TERMS)
  if (menu) return { text: 'See the menu', url: menu }
  return call
}
