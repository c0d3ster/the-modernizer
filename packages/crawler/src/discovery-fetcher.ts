import type { StaticFetchResult } from './static-fetcher.js'

// Lead discovery fetches one homepage per business to score it. Unlike staticFetch (the
// crawler's step before its JS-render fallback), it keeps thin pages, since a small or
// script-built site is still a site to score, and it says why a fetch failed instead of
// returning null, so a dead site and a bot check can be told apart.

// A browser user agent: Wix and other hosts answer a self-identified bot with 403 or 429
export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const FETCH_TIMEOUT_MS = 30000

export type PageFetchFailureReason = 'network' | 'tls' | 'timeout' | 'status' | 'non_html'

export interface PageFetchFailure {
  failure: PageFetchFailureReason
  // HTTP status for 'status' and 'non_html'; null when no response arrived
  status: number | null
  detail: string
}

export type DiscoveryFetchResult = StaticFetchResult | PageFetchFailure

const TLS_ERROR_CODE = /^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|ERR_OSSL)/

// Node's fetch wraps the socket error in `cause`
const errorCode = (err: unknown): string => {
  const cause = err instanceof Error ? err.cause : undefined
  if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string') return cause.code
  return ''
}

const errorMessage = (err: unknown): string => {
  const cause = err instanceof Error ? err.cause : undefined
  if (cause instanceof Error) return cause.message
  return err instanceof Error ? err.message : String(err)
}

export const classifyFetchError = (err: unknown): PageFetchFailure => {
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return { failure: 'timeout', status: null, detail: `no response within ${FETCH_TIMEOUT_MS / 1000}s` }
  }
  const code = errorCode(err)
  const message = errorMessage(err)
  if (TLS_ERROR_CODE.test(code) || /certificate|ssl|tls/i.test(message)) {
    return { failure: 'tls', status: null, detail: code || message }
  }
  return { failure: 'network', status: null, detail: code || message }
}

export const discoveryFetch = async (url: string): Promise<DiscoveryFetchResult> => {
  try {
    const response = await fetch(url, {
      headers: {
        'user-agent': BROWSER_USER_AGENT,
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })

    if (!response.ok) {
      // Kept for the caller: a bot check's body is how it's recognized
      const body = await response.text().catch(() => '')
      return { failure: 'status', status: response.status, detail: body.slice(0, 2000) }
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('text/html')) {
      return { failure: 'non_html', status: response.status, detail: contentType || 'no content-type' }
    }

    return { html: await response.text(), statusCode: response.status, finalUrl: response.url }
  } catch (err) {
    return classifyFetchError(err)
  }
}
