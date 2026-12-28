import type { SiteSchema } from './site.js'
import { siteSchemaSchema } from './validation.js'

const parse = (value: string, base: string): URL | undefined => {
  if (!/^(?:https?:\/\/|\/)/.test(value) || !URL.canParse(value, base)) return undefined
  return new URL(value, base)
}

const pathOf = (url: URL): string => url.pathname.replace(/\/+$/, '')

/**
 * A site hosted in a folder ("name.wixsite.com/shop", "name.github.io/shop") as it will sit on its own domain, with
 * its home at "/". Only when every page is in that folder, so a root that redirects to /home stays as it is.
 */
export const rootedSchema = (schema: SiteSchema): SiteSchema => {
  const root = parse(schema.rootUrl, schema.rootUrl)
  const folder = root && root.hostname !== 'web.archive.org' ? pathOf(root) : ''
  if (!root || !folder) return schema
  const inFolder = (url: URL | undefined): url is URL => url?.origin === root.origin && (pathOf(url) === folder || url.pathname.startsWith(`${folder}/`))
  const pages = schema.pages.map(({ url }) => parse(url, schema.rootUrl))
  if (pages.length < 2 || !pages.every(inFolder)) return schema
  const routes = new Set(pages.map(pathOf))
  // Only links to the site's pages move; its images and files stay where they are
  const reviver = (_key: string, value: unknown): unknown => {
    const url = typeof value === 'string' ? parse(value, schema.rootUrl) : undefined
    return inFolder(url) && routes.has(pathOf(url)) ? `${url.origin}${pathOf(url).slice(folder.length) || '/'}${url.search}${url.hash}` : value
  }
  return siteSchemaSchema.parse(JSON.parse(JSON.stringify(schema), reviver))
}
