import type { ContentBlock, NavItem } from '@modernizer/schema'

// A site that forwards plumber.com to www.plumber.com still has menu links and buttons written with the old host.
// Left alone they look external, so the nav would show every page twice and one copy would leave for the old site.

const stripWww = (host: string): string => host.toLowerCase().replace(/^www\./, '')

/** The host the crawl was asked for, when the site's real root is on another one. Empty when the crawl didn't follow the move. */
export const formerHosts = (requestedUrl: string, rootUrl: string, pagesCrawled: number): string[] => {
  try {
    const former = new URL(requestedUrl).hostname.toLowerCase()
    const root = new URL(rootUrl).hostname.toLowerCase()
    if (former === root) return []
    // A move to another host counts as followed when the crawl went on there; otherwise (a single page, say a directory
    // the domain forwards to) only the www spelling is certainly the same site
    return stripWww(former) === stripWww(root) || pagesCrawled > 1 ? [former] : []
  } catch {
    return []
  }
}

const HREF = /(href\s*=\s*["'])(https?:\/\/[^"'\s]+)/gi

/** Links to a former host point at the root's host instead; every other link, genuinely external ones included, is untouched. */
export interface LinkRehoster {
  nav: (items: readonly NavItem[]) => NavItem[]
  block: (block: ContentBlock) => ContentBlock
}

export const rehostLinks = (rootUrl: string, hosts: readonly string[]): LinkRehoster => {
  const root = new URL(rootUrl)
  const link = (url: string): string => {
    try {
      const parsed = new URL(url)
      if (!hosts.includes(parsed.hostname.toLowerCase())) return url
      parsed.protocol = root.protocol
      parsed.host = root.host
      return parsed.toString()
    } catch {
      return url
    }
  }

  const nav = (items: readonly NavItem[]): NavItem[] =>
    items.map((item) => ({ ...item, url: link(item.url), ...(item.children && { children: nav(item.children) }) }))

  const block = (b: ContentBlock): ContentBlock => {
    switch (b.type) {
      case 'hero':
      case 'cta':
        return b.ctaUrl === undefined ? b : { ...b, ctaUrl: link(b.ctaUrl) }
      case 'menu':
        return b.orderUrl === undefined ? b : { ...b, orderUrl: link(b.orderUrl) }
      case 'pricing_table':
        return { ...b, tiers: b.tiers.map((tier) => (tier.ctaUrl === undefined ? tier : { ...tier, ctaUrl: link(tier.ctaUrl) })) }
      case 'feature_grid':
        return { ...b, features: b.features.map((feature) => (feature.url === undefined ? feature : { ...feature, url: link(feature.url) })) }
      case 'logo_cloud':
        return { ...b, logos: b.logos.map((logo) => (logo.url === undefined ? logo : { ...logo, url: link(logo.url) })) }
      case 'generic_section':
        return { ...b, rawHtml: b.rawHtml.replace(HREF, (_match, prefix: string, url: string) => `${prefix}${link(url)}`) }
      default:
        return b
    }
  }

  return { nav, block }
}
