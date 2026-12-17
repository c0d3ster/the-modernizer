import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { crawl } from './crawler.js'

// Small in-process HTTP server with 4 linked pages
const PAGES: Record<string, string> = {
  '/': `<html><head><title>Home</title></head><body>
    <nav><a href="/about">About</a><a href="/services">Services</a></nav>
    <main><p>${'Welcome to our site. '.repeat(20)}</p></main>
  </body></html>`,

  '/about': `<html><head><title>About Us</title></head><body>
    <nav><a href="/">Home</a><a href="/contact">Contact</a></nav>
    <main><p>${'We are a company that does things. '.repeat(20)}</p></main>
  </body></html>`,

  '/services': `<html><head><title>Services</title></head><body>
    <nav><a href="/">Home</a></nav>
    <main><p>${'We offer many services. '.repeat(20)}</p></main>
  </body></html>`,

  '/contact': `<html><head><title>Contact</title></head><body>
    <nav><a href="/">Home</a></nav>
    <main><p>${'Get in touch with us today. '.repeat(20)}</p></main>
  </body></html>`,
}

// Like Menufy's /order: an empty shell that a script fills with the menu after load. Not linked
// from the other pages, so only the vendor render reaches it.
const ORDER_PAGE = `<html><head><title>Order</title></head><body><main id="menu">${'Loading the menu. '.repeat(20)}</main>
  <script>setTimeout(() => {
    document.getElementById('menu').innerHTML = '<new-menufy-category><div class="category-name">Coffee</div><new-menufy-item-card item-name="Latte" item-price="4.5"></new-menufy-item-card></new-menufy-category>'
  }, 300)
  setTimeout(() => {
    document.getElementById('menu').insertAdjacentHTML('beforeend', '<new-menufy-category><div class="category-name">Tea</div><new-menufy-item-card item-name="Chai" item-price="4"></new-menufy-item-card></new-menufy-category>')
  }, 1200)</script></body></html>`

let server: Server
let baseUrl: string
// The vendor render tests skip, rather than fail, where no Chromium is installed (CI)
let canRender = false

beforeAll(async () => {
  const probe = await chromium.launch({ headless: true, executablePath: process.env.MODERNIZER_CHROMIUM_PATH }).catch(() => null)
  canRender = probe !== null
  await probe?.close()
  await new Promise<void>((resolve) => {
    server = createServer((req, res) => {
      const path = req.url ?? '/'
      if (path === '/robots.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('User-agent: *\nDisallow: /order\n')
        return
      }
      const html = path === '/order' ? ORDER_PAGE : PAGES[path]
      if (html) {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end(html)
      } else {
        res.writeHead(404)
        res.end('Not found')
      }
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      baseUrl = `http://127.0.0.1:${addr.port}`
      resolve()
    })
  })
// Launching the browser probe can take longer than the default 10s on a busy machine
}, 60_000)

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()))
  })
})

describe('crawl (integration)', () => {
  it('discovers all 4 pages from the seed URL', async () => {
    const results = await crawl(baseUrl, { respectRobotsTxt: false, delayMs: 0 })
    expect(results.length).toBe(4)
  }, 30000)

  it('each result has required fields', async () => {
    const results = await crawl(baseUrl, { respectRobotsTxt: false, delayMs: 0 })
    for (const result of results) {
      expect(result.url).toBeTruthy()
      expect(result.rawHtml).toBeTruthy()
      expect(result.title).toBeTruthy()
      expect(result.fetchMethod).toBe('static')
      expect(result.crawledAt).toBeTruthy()
    }
  }, 30000)

  it('respects maxPages limit', async () => {
    const results = await crawl(baseUrl, {
      maxPages: 2,
      respectRobotsTxt: false,
      delayMs: 0,
    })
    expect(results.length).toBeLessThanOrEqual(2)
  }, 30000)

  it('captures correct page titles', async () => {
    const results = await crawl(baseUrl, { respectRobotsTxt: false, delayMs: 0 })
    const titles = results.map((r) => r.title)
    expect(titles).toContain('Home')
    expect(titles).toContain('About Us')
    expect(titles).toContain('Services')
    expect(titles).toContain('Contact')
  }, 30000)

  it('follows the seed to another host and crawls the site there', async () => {
    const forwarder = createServer((_req, res) => {
      res.writeHead(301, { location: `${baseUrl}/` })
      res.end()
    })
    const port = await new Promise<number>((resolve) => {
      forwarder.listen(0, '127.0.0.1', () => resolve((forwarder.address() as { port: number }).port))
    })
    try {
      const results = await crawl(`http://localhost:${port}`, { respectRobotsTxt: false, delayMs: 0 })
      expect(results).toHaveLength(4)
    } finally {
      forwarder.close()
    }
  }, 30000)

  it('does not visit the same page twice', async () => {
    const results = await crawl(baseUrl, { respectRobotsTxt: false, delayMs: 0 })
    const urls = results.map((r) => r.url)
    const unique = new Set(urls)
    expect(unique.size).toBe(urls.length)
  }, 30000)

  it('renders the ordering vendor\'s menu page and waits for the menu', async (ctx) => {
    if (!canRender) return ctx.skip()
    const results = await crawl(baseUrl, { maxPages: 10, delayMs: 0, respectRobotsTxt: false, orderingVendor: 'Menufy', playwrightHeadless: true })
    const order = results.find((r) => r.url.endsWith('/order'))
    expect(order?.fetchMethod).toBe('playwright')
    expect(order?.rawHtml).toContain('item-name="Latte"')
    // The second category arrives after the first item: the snapshot waits for it
    expect(order?.rawHtml).toContain('item-name="Chai"')
    expect(results.filter((r) => r.url.endsWith('/order'))).toHaveLength(1)
  }, 60_000)

  it('keeps the menu page within maxPages and respects robots.txt', async (ctx) => {
    if (!canRender) return ctx.skip()
    const capped = await crawl(baseUrl, { maxPages: 2, delayMs: 0, respectRobotsTxt: false, orderingVendor: 'Menufy', playwrightHeadless: true })
    expect(capped).toHaveLength(2)
    expect(capped.some((r) => r.url.endsWith('/order'))).toBe(true)
    const blocked = await crawl(baseUrl, { maxPages: 10, delayMs: 0, orderingVendor: 'Menufy', playwrightHeadless: true })
    expect(blocked.some((r) => r.url.endsWith('/order'))).toBe(false)
  }, 60_000)

  it('still returns the crawl when the browser for the menu page won\'t launch', async () => {
    const previous = process.env.MODERNIZER_CHROMIUM_PATH
    process.env.MODERNIZER_CHROMIUM_PATH = '/no/such/chromium'
    try {
      const results = await crawl(baseUrl, { maxPages: 10, delayMs: 0, respectRobotsTxt: false, orderingVendor: 'Menufy', playwrightHeadless: true })
      expect(results.length).toBeGreaterThan(0)
      expect(results.some((r) => r.url.endsWith('/order'))).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.MODERNIZER_CHROMIUM_PATH
      else process.env.MODERNIZER_CHROMIUM_PATH = previous
    }
  }, 60_000)

  it('leaves the menu page out without an ordering vendor', async () => {
    const results = await crawl(baseUrl, { maxPages: 10, delayMs: 0, respectRobotsTxt: false })
    expect(results.some((r) => r.url.endsWith('/order'))).toBe(false)
  })
})
