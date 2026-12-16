const ASSET_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.zip', '.tar', '.gz', '.rar',
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.avif',
  '.mp4', '.mov', '.avi', '.webm', '.mp3', '.wav',
  '.woff', '.woff2', '.ttf', '.eot',
  '.css', '.js', '.map',
  '.xml', '.json', '.csv',
])

// Matches web.archive.org/web/{timestamp}{modifier}/{original-url} and captures the original URL.
// Wayback's own chrome (donate banner, calendar picker, screenshot endpoint, bare archive.org
// links) doesn't fit this shape, so it falls through unwrapped and fails the domain check below.
const WAYBACK_URL_PATTERN = /^https?:\/\/web\.archive\.org\/web\/\d{1,14}[a-z_]*\/(https?:\/\/.+)$/i

export const unwrapWaybackUrl = (url: string): string => {
  const match = url.match(WAYBACK_URL_PATTERN)
  return match?.[1] ?? url
}

export const normalizeUrl = (url: string): string => {
  try {
    const parsed = new URL(url)
    parsed.hostname = parsed.hostname.toLowerCase()
    parsed.hash = ''
    // strip trailing slash from pathname unless it's just '/'
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1)
    }
    return parsed.toString()
  } catch {
    return url
  }
}

export const isSameDomain = (url: string, rootUrl: string): boolean => {
  try {
    const parsed = new URL(unwrapWaybackUrl(url))
    const root = new URL(unwrapWaybackUrl(rootUrl))
    return parsed.hostname === root.hostname
  } catch {
    return false
  }
}

/** Points a link on the old seed host at the new site root's host, so both spellings of the site are one set of pages. */
export const rehostUrl = (url: string, newRoot: string): string => {
  try {
    const parsed = new URL(url)
    const root = new URL(newRoot)
    parsed.protocol = root.protocol
    parsed.host = root.host
    return normalizeUrl(parsed.toString())
  } catch {
    return url
  }
}

// Directories, booking platforms and social networks, on any country's domain: they list many businesses, so following
// a forwarded domain there would crawl everyone's pages
const SHARED_HOST =
  /(^|\.)(facebook|fb|instagram|linkedin|twitter|x|tiktok|youtube|youtu|yelp|pinterest|nextdoor|linktr|google|godaddy|sedo|hugedomains|afternic|dan|angi|angieslist|bbb|thumbtack|homeadvisor|houzz|yellowpages|manta|mapquest|tripadvisor|opentable|toasttab|doordash|ubereats|grubhub|eventbrite|amazon|ebay|etsy|apple|microsoft|bing|wikipedia|reddit|github|zocdoc|healthgrades|webmd|vitals|doximity|psychologytoday|realself|bark|porch|fresha|vagaro|booksy|mindbody|setmore|calendly|resy|groupon|citysearch|foursquare|superpages|whitepages|expertise|birdeye|trustpilot)\.[a-z]{2,}(\.[a-z]{2})?$/

// Site builders: their own apex and www are the company's pages; a business's site is a subdomain of them
const BUILDER_DOMAINS = ['wordpress.com', 'wix.com', 'wixsite.com', 'squarespace.com', 'weebly.com', 'godaddysites.com', 'shopify.com', 'myshopify.com', 'webflow.io', 'webflow.com', 'blogspot.com', 'square.site', 'carrd.co', 'strikingly.com', 'jimdo.com', 'jimdofree.com', 'site123.me', 'yolasite.com', 'business.site']

const stripWww = (host: string): string => host.toLowerCase().replace(/^www\./, '')

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu'])

/** "staceyplumbingllc" for staceyplumbingllc.com, without the country or generic ending. */
const nameOf = (host: string): string => {
  const parts = host.split('.')
  parts.pop()
  if (parts.length > 1 && SECOND_LEVEL.has(parts[parts.length - 1] ?? '')) parts.pop()
  return (parts.pop() ?? '').replace(/[^a-z0-9]/g, '')
}

const MIN_SHARED_PREFIX = 6

/** One name contains the other, or they start alike ("staceyplumbingllc" and "staceyplumbing"). */
const similarNames = (a: string, b: string): boolean => {
  if (!a || !b) return false
  if (a.includes(b) || b.includes(a)) return true
  let shared = 0
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++
  return shared >= MIN_SHARED_PREFIX
}

/**
 * The site's real root when the seed URL redirected to another host, or null when it stayed or went somewhere that
 * isn't the business's own site. Followed: the same domain with or without www; the business's own subdomain on a site
 * builder (a similar name); a new domain at its root. Not followed: directories and booking platforms, a builder's own
 * apex or www, and a page deep inside some other site.
 */
export const movedSiteRoot = (seedUrl: string, finalUrl: string): string | null => {
  if (isSameDomain(finalUrl, seedUrl)) return null
  try {
    const final = new URL(unwrapWaybackUrl(finalUrl))
    const seedHost = stripWww(new URL(unwrapWaybackUrl(seedUrl)).hostname)
    const host = stripWww(final.hostname)
    if (host === seedHost) return finalUrl
    if (SHARED_HOST.test(host)) return null
    const builder = BUILDER_DOMAINS.find((domain) => host === domain || host.endsWith(`.${domain}`))
    if (builder) {
      if (host === builder) return null
      return similarNames(host.slice(0, -(builder.length + 1)).replace(/[^a-z0-9]/g, ''), nameOf(seedHost)) ? finalUrl : null
    }
    return /^\/?(index\.(html?|php))?$/i.test(final.pathname.replace(/\/+$/, '')) ? finalUrl : null
  } catch {
    return null
  }
}

export const isAssetUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url)
    const ext = parsed.pathname.slice(parsed.pathname.lastIndexOf('.')).toLowerCase()
    return ASSET_EXTENSIONS.has(ext)
  } catch {
    return false
  }
}

// Platform and plugin paths that are never content pages: CDN helpers, WordPress internals and
// API endpoints, feeds. Crawling them spends the page budget on junk (seen on a real site:
// /cdn-cgi/l/email-protection). wp-content stays crawlable: files there are caught as assets, and
// plugin pages can be real content (a restaurant menu plugin serves its menu from one).
const INFRASTRUCTURE_PATH = /^\/(cdn-cgi|wp-includes|wp-admin|wp-json|xmlrpc\.php|wp-login\.php)(\/|$)|\/(feed|amp)\/?$/i

export const isInfrastructureUrl = (url: string): boolean => {
  try {
    return INFRASTRUCTURE_PATH.test(new URL(unwrapWaybackUrl(url)).pathname)
  } catch {
    return false
  }
}

export const isNavigableUrl = (url: string, rootUrl: string): boolean => {
  if (!url || url.startsWith('javascript:') || url.startsWith('mailto:') || url.startsWith('tel:')) {
    return false
  }
  if (url.startsWith('#')) return false
  if (!isSameDomain(url, rootUrl)) return false
  if (isAssetUrl(url)) return false
  if (isInfrastructureUrl(url)) return false
  return true
}

export const deduplicateUrls = (urls: string[]): string[] =>
  [...new Set(urls.map(normalizeUrl))]
