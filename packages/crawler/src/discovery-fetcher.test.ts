import { afterEach, describe, expect, it, vi } from 'vitest'

import { classifyFetchError, discoveryFetch } from './discovery-fetcher.js'

const withCause = (code: string, message = code): Error => {
  const cause = Object.assign(new Error(message), { code })
  return new TypeError('fetch failed', { cause })
}

describe('classifyFetchError', () => {
  it('tells timeouts, TLS errors and network errors apart', () => {
    expect(classifyFetchError(new DOMException('timed out', 'TimeoutError')).failure).toBe('timeout')
    expect(classifyFetchError(withCause('CERT_HAS_EXPIRED'))).toEqual({
      failure: 'tls',
      status: null,
      detail: 'CERT_HAS_EXPIRED',
    })
    expect(classifyFetchError(withCause('ENOTFOUND'))).toEqual({ failure: 'network', status: null, detail: 'ENOTFOUND' })
  })
})

describe('discoveryFetch', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps a thin page instead of rejecting it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html><body>Hi</body></html>', { headers: { 'content-type': 'text/html' } }))
    )
    expect(await discoveryFetch('https://small.example.com')).toMatchObject({ html: '<html><body>Hi</body></html>' })
  })

  it('returns the status and body of an error response, so a bot check can be recognized', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Just a moment...', { status: 403 })))
    expect(await discoveryFetch('https://blocked.example.com')).toEqual({
      failure: 'status',
      status: 403,
      detail: 'Just a moment...',
    })
  })

  it('reports a non-HTML homepage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })))
    expect(await discoveryFetch('https://pdf.example.com')).toMatchObject({ failure: 'non_html', detail: 'application/pdf' })
  })
})
