import { profileFor, resolvePrimaryAction, telHref, verticalOf } from '@modernizer/design-guide'
import type { SiteAction, VerticalProfile } from '@modernizer/design-guide'
import type { NavItem, SiteSchema } from '@modernizer/schema'
import { unwrapWaybackUrl } from './wayback-utils.js'

export type { SiteAction }

/** Everything the local generator decides from the site's vertical profile. */
export interface SiteStyle {
  profile: VerticalProfile
  primaryAction: SiteAction | null
  // Tap-to-call link, offered beside the main action when the main action is not itself a call
  callAction: SiteAction | null
  headerPhone: string | undefined
}

const routePath = (url: string, root: string): string => {
  try {
    return new URL(unwrapWaybackUrl(url), root).pathname.replace(/\/$/, '') || '/'
  } catch {
    return '/'
  }
}

// Same-site nav links become local routes; only links to other sites can be booking or ordering pages
const withLocalLinks = (nav: NavItem[], root: string): NavItem[] =>
  nav.map((item) => {
    const url = unwrapWaybackUrl(item.url)
    const sameSite = (() => {
      try {
        return new URL(url, root).origin === new URL(root).origin
      } catch {
        return true
      }
    })()
    return { ...item, url: sameSite ? '/' : url, children: item.children && withLocalLinks(item.children, root) }
  })

const pagePaths = (schema: SiteSchema): string[] => {
  const root = unwrapWaybackUrl(schema.rootUrl)
  return schema.pages.flatMap((p) => {
    try {
      const path = new URL(unwrapWaybackUrl(p.url), root).pathname.replace(/\/$/, '') || '/'
      return path === '/' ? [] : [path]
    } catch {
      return []
    }
  })
}

/**
 * Picks the site's main action: the vertical's own when the site can fulfil it, otherwise the closest
 * thing it can (see resolvePrimaryAction), otherwise none.
 */
export const resolveSiteStyle = (schema: SiteSchema): SiteStyle => {
  const profile = profileFor(verticalOf(schema))
  const phone = schema.footer?.phone?.trim() || undefined
  const callAction = phone ? { text: `Call ${phone}`, url: telHref(phone) } : null
  const primaryAction = resolvePrimaryAction({
    profile,
    pages: schema.pages,
    paths: pagePaths(schema),
    phone,
    nav: withLocalLinks(schema.nav, unwrapWaybackUrl(schema.rootUrl)),
    routeOf: (url) => routePath(url, unwrapWaybackUrl(schema.rootUrl)),
  })
  return {
    profile,
    primaryAction,
    // No second call button when the main action already calls
    callAction: primaryAction?.url === callAction?.url ? null : callAction,
    headerPhone: profile.headerPhone ? phone : undefined,
  }
}
