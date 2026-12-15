import type { PageSchema } from '@modernizer/schema'
import { PageArchetype } from '@modernizer/schema'
import { unwrapWaybackUrl } from './wayback-utils.js'

/** A page URL's route path ("/about"), with Wayback wrapping removed. */
export const routePathOf = (url: string, rootUrl: string): string => {
  try {
    return new URL(unwrapWaybackUrl(url), unwrapWaybackUrl(rootUrl)).pathname.replace(/\/$/, '') || '/'
  } catch {
    return url
  }
}

/**
 * Index of the home page: the page at "/", else the page the site root URL points to (a root that
 * redirects to /home), else the first page the extractor classified as Home. -1 when none.
 */
export const findHomeIndex = (pages: readonly PageSchema[], rootUrl: string): number => {
  const rootPath = routePathOf(rootUrl, rootUrl)
  for (const match of [(path: string) => path === '/', (path: string) => path === rootPath]) {
    const at = pages.findIndex((p) => match(routePathOf(p.url, rootUrl)))
    if (at !== -1) return at
  }
  return pages.findIndex((p) => p.archetype === PageArchetype.Home)
}

/** The route the home page is served at, or undefined when the site has no home page. */
export const homeRoutePath = (pages: readonly PageSchema[], rootUrl: string): string | undefined => {
  const home = pages[findHomeIndex(pages, rootUrl)]
  return home ? routePathOf(home.url, rootUrl) : undefined
}
