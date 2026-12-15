import { profileFor, resolvePrimaryAction, verticalOf } from '@modernizer/design-guide'
import type { SiteAction } from '@modernizer/design-guide'
import type { SiteSchema } from '@modernizer/schema'
import { relativizeNavItems, urlToRoutePath } from './route-utils.js'
import { siteContact } from './site-contact.js'

/** The main action this site can fulfil, resolved once so the shell and every page agree on it. */
export const mainActionOf = (schema: SiteSchema): SiteAction | null =>
  resolvePrimaryAction({
    profile: profileFor(verticalOf(schema)),
    pages: schema.pages,
    paths: schema.pages.map((p) => urlToRoutePath(p.url, schema.rootUrl)).filter((p) => p !== '/'),
    phone: siteContact(schema).phone,
    nav: relativizeNavItems(schema.nav, schema.rootUrl),
    routeOf: (url) => urlToRoutePath(url, schema.rootUrl),
  })
