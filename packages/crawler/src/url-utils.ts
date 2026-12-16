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

// Hosts shared by many businesses, where following a forwarded domain would crawl everyone's pages
const SHARED_HOST =
  /(^|\.)(facebook|fb|instagram|linkedin|twitter|x|tiktok|youtube|youtu|yelp|pinterest|nextdoor|linktr|google|godaddy|sedo|hugedomains|afternic|dan|angi|angieslist|bbb|thumbtack|homeadvisor|houzz|yellowpages|manta|mapquest|tripadvisor|opentable|toasttab|doordash|ubereats|grubhub|eventbrite|amazon|ebay|etsy|apple|microsoft|bing|wikipedia|reddit|github)\.(com|ee|org|net|be|me)$/

/** The site's real root when the seed URL redirected to another host, or null when it stayed or left for a shared one. */
export const movedSiteRoot = (seedUrl: string, finalUrl: string): string | null => {
  if (isSameDomain(finalUrl, seedUrl)) return null
  try {
    return SHARED_HOST.test(new URL(unwrapWaybackUrl(finalUrl)).hostname) ? null : finalUrl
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
