import type { NavItem, PageSchema } from '@modernizer/schema'
import { PageArchetype } from '@modernizer/schema'
import { urlToRoutePath } from './route-utils.js'

const isLocalRoutePath = (url: string): boolean => url.startsWith('/') && !url.startsWith('//')

const firstSegment = (routePath: string): string | undefined => routePath.split('/')[1] || undefined

/** "contact.html" -> "Contact", "about_us" -> "About Us", "frame-repair" -> "Frame Repair" */
const titleCaseFromSegment = (segment: string): string =>
  segment
    .replace(/\.[a-z]{2,5}$/i, '')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')

const TITLE_SEPARATOR = /\s+[-–—|:•·]\s+/

const titleParts = (title: string): string[] => title.split(TITLE_SEPARATOR).map((t) => t.trim()).filter(Boolean)

/** Title parts (lowercased) that two or more pages share: a tagline or city, not what the page is. */
export const sharedTitleParts = (pages: readonly PageSchema[]): Set<string> => {
  const counts = new Map<string, number>()
  for (const page of pages) {
    for (const part of new Set(titleParts(page.title).map((t) => t.toLowerCase()))) counts.set(part, (counts.get(part) ?? 0) + 1)
  }
  return new Set([...counts].filter(([, n]) => n > 1).map(([part]) => part))
}

/**
 * A menu label from a page title. Titles carry the business name ("Gallery - 17 HANDS COFFEE"),
 * which says nothing in that business's own menu, so any part naming the site is dropped, as is
 * any part several pages share (`shared`). A title left with nothing falls back to the URL's last
 * segment.
 */
export const pageMenuLabel = (title: string, routePath: string, siteName?: string, shared?: ReadonlySet<string>): string => {
  const name = siteName?.trim().toLowerCase()
  const parts = titleParts(title).filter((t) => !shared?.has(t.toLowerCase()))
  const kept = name ? parts.filter((t) => !t.toLowerCase().includes(name) && !name.includes(t.toLowerCase())) : parts
  return kept[0] || titleCaseFromSegment(routePath.split('/').filter(Boolean).pop() ?? '') || title
}

/** Labels for pages, using the URL slug for any page whose title label another page also has. */
const menuLabelsFor = (targets: readonly PageSchema[], all: readonly PageSchema[], rootUrl: string, siteName?: string): string[] => {
  const shared = sharedTitleParts(all)
  const slugOf = (p: PageSchema): string => titleCaseFromSegment(urlToRoutePath(p.url, rootUrl).split('/').filter(Boolean).pop() ?? '')
  const labels = targets.map((p) => pageMenuLabel(p.title, urlToRoutePath(p.url, rootUrl), siteName, shared))
  const counts = new Map<string, number>()
  for (const l of labels) counts.set(l.toLowerCase(), (counts.get(l.toLowerCase()) ?? 0) + 1)
  return targets.map((p, i) => {
    const label = labels[i] ?? p.title
    return (counts.get(label.toLowerCase()) ?? 0) > 1 ? slugOf(p) || label : label
  })
}

/**
 * The route the home page is served at: "/" if a page lives there, else the page the site's root
 * URL points to (a root that redirects to /home), else the page classified as Home.
 */
export const homeRoutePath = (pages: readonly PageSchema[], rootUrl: string): string | undefined => {
  const routes = pages.map((p) => urlToRoutePath(p.url, rootUrl))
  const rootRoute = urlToRoutePath(rootUrl, rootUrl)
  const at = [routes.indexOf('/'), routes.indexOf(rootRoute), pages.findIndex((p) => p.archetype === PageArchetype.Home)].find((i) => i !== -1)
  return at === undefined ? undefined : routes[at]
}

// Below this many top-level links a menu without Home reads as broken (a lone "Gallery" tab)
const HOME_LINK_BELOW = 4

/**
 * Puts a Home link first when the menu is short and has none. A big menu can leave Home to the
 * logo; a two- or three-link menu without it looks like a fragment. `homeRoute` is the home page's
 * real route ("/" or e.g. "/home"); with no home page there is nothing to link, and a menu that
 * already links to that route is left alone.
 */
export const withHomeLink = (nav: NavItem[], homeRoute: string | undefined): NavItem[] => {
  if (!homeRoute || nav.length === 0 || nav.length >= HOME_LINK_BELOW) return nav
  if (nav.some((item) => item.url === homeRoute)) return nav
  return [{ label: 'Home', url: homeRoute }, ...nav]
}

/**
 * Reconciles the extracted nav tree against the pages that actually got crawled. Nav is
 * extracted from the site's own <nav> menu HTML; pages come from crawling independently — they
 * can drift out of sync, which surfaces as two distinct bugs in the generated site:
 *
 *  - Dead links: a nav entry whose target was never crawled as a page 404s once generated. A
 *    leaf item with no matching page is dropped. A parent whose own link is dead but that still
 *    has at least one surviving child keeps the group, re-pointing its own link at that child
 *    instead of a nonexistent section-index page.
 *  - Orphaned pages: a page that got crawled but isn't reachable from any nav entry is
 *    unreachable in the generated site except by typing its URL directly. These are appended to
 *    nav — merged into an existing top-level entry that shares their first path segment if one
 *    exists, otherwise grouped into a new synthesized entry (or added standalone if there's only
 *    one orphan for that segment).
 */
export const reconcileNav = (nav: NavItem[], pages: PageSchema[], rootUrl: string, siteName?: string): NavItem[] => {
  const routePathOf = (url: string): string => urlToRoutePath(url, rootUrl)
  const pageRoutePaths = new Set(pages.map((p) => routePathOf(p.url)))

  const reconcileItem = (item: NavItem): NavItem | undefined => {
    const children = item.children?.map(reconcileItem).filter((child): child is NavItem => child !== undefined)
    const ownUrlIsValid = !isLocalRoutePath(item.url) || pageRoutePaths.has(item.url)

    if (ownUrlIsValid) return { ...item, children: children?.length ? children : undefined }

    const [firstChild] = children ?? []
    if (firstChild) return { ...item, url: firstChild.url, children }
    return undefined
  }

  const reconciled = nav.map(reconcileItem).filter((item): item is NavItem => item !== undefined)

  const linkedPaths = new Set<string>()
  const collectLinkedPaths = (items: NavItem[]): void => {
    for (const item of items) {
      if (isLocalRoutePath(item.url)) linkedPaths.add(item.url)
      if (item.children) collectLinkedPaths(item.children)
    }
  }
  collectLinkedPaths(reconciled)

  const orphanedPages = pages.filter((p) => {
    const routePath = routePathOf(p.url)
    return routePath !== '/' && !linkedPaths.has(routePath)
  })

  const labels = menuLabelsFor(orphanedPages, pages, rootUrl, siteName)
  const orphanLabels = new Map(orphanedPages.map((p, i) => [p, labels[i] ?? p.title]))
  const orphansBySegment = new Map<string, PageSchema[]>()
  for (const page of orphanedPages) {
    const segment = firstSegment(routePathOf(page.url))
    if (!segment) continue
    orphansBySegment.set(segment, [...(orphansBySegment.get(segment) ?? []), page])
  }

  const mergedSegments = new Set<string>()
  const withMergedOrphans = reconciled.map((item) => {
    if (!isLocalRoutePath(item.url)) return item
    const segment = firstSegment(item.url)
    const orphansForSegment = segment ? orphansBySegment.get(segment) : undefined
    if (!segment || !orphansForSegment) return item

    mergedSegments.add(segment)
    const newChildren = orphansForSegment.map((p) => ({ label: orphanLabels.get(p) ?? '', url: routePathOf(p.url) }))
    return { ...item, children: [...(item.children ?? []), ...newChildren] }
  })

  const newGroups: NavItem[] = []
  for (const [segment, orphans] of orphansBySegment) {
    if (mergedSegments.has(segment)) continue

    const children = orphans.map((p) => ({ label: orphanLabels.get(p) ?? '', url: routePathOf(p.url) }))
    const [firstChild] = children
    if (!firstChild) continue

    newGroups.push(
      children.length > 1
        ? { label: titleCaseFromSegment(segment), url: firstChild.url, children }
        : { label: firstChild.label, url: firstChild.url }
    )
  }

  return [...withMergedOrphans, ...newGroups]
}
