import { describe, expect, it } from 'vitest'

import { LEAD_SITE_CONTENT_LIMITS, fitSiteContent, leadSiteContentSchema, siteContentBytes } from './lead-site-content.js'
import type { LeadSiteContent } from './lead-site-content.js'

const MINIMAL: LeadSiteContent = {
  capturedAt: '2026-12-13T09:30:00.000Z',
  siteName: 'Good Plumbing Co',
  heroCandidates: [],
  images: [],
  fonts: [],
  nav: [],
  socials: [],
}

const image = (n: number): LeadSiteContent['images'][number] => ({
  url: `https://goodplumbing.example.com/wp-content/uploads/2024/05/job-photo-${n}-with-a-long-descriptive-file-name.jpg`,
  alt: `Water heater install number ${n} in a Virginia Beach home, before and after the job`,
  width: 1200,
  height: 800,
  kind: 'photo',
  pageUrl: 'https://goodplumbing.example.com/',
  order: n,
})

const FULL: LeadSiteContent = {
  ...MINIMAL,
  tagline: 'Family owned since 1987',
  description: 'Licensed plumbers serving Virginia Beach and Chesapeake.',
  headline: 'Fast, reliable plumbing',
  about: 'We have fixed leaks and installed water heaters across Hampton Roads for three generations.',
  logoUrl: 'https://goodplumbing.example.com/logo.png',
  faviconUrl: 'https://goodplumbing.example.com/favicon.ico',
  heroCandidates: [image(1).url, image(2).url],
  images: [{ ...image(0), kind: 'logo', url: 'https://goodplumbing.example.com/logo.png' }, image(1), image(2)],
  brandColors: { primary: '#0a4d8c', secondary: '#f2a900' },
  fonts: ['Montserrat', 'Open Sans'],
  nav: [
    { label: 'Home', url: 'https://goodplumbing.example.com/' },
    { label: 'About', url: 'https://goodplumbing.example.com/about' },
  ],
  footer: { phone: '(757) 555-0101', email: 'office@goodplumbing.example.com', address: '1 Good St, Virginia Beach, VA 23451' },
  socials: [{ platform: 'facebook', url: 'https://www.facebook.com/goodplumbing' }],
  hours: 'Mo-Fr 08:00-17:00',
}

describe('leadSiteContentSchema', () => {
  it('accepts a full object', () => {
    expect(leadSiteContentSchema.parse(FULL)).toEqual(FULL)
  })

  it('accepts a minimal object', () => {
    expect(leadSiteContentSchema.parse(MINIMAL)).toEqual(MINIMAL)
  })

  it('enforces the per-field caps', () => {
    expect(leadSiteContentSchema.safeParse({ ...MINIMAL, heroCandidates: ['a', 'b', 'c', 'd'] }).success).toBe(false)
    expect(leadSiteContentSchema.safeParse({ ...MINIMAL, about: 'x'.repeat(1_501) }).success).toBe(false)
    expect(leadSiteContentSchema.safeParse({ ...MINIMAL, images: Array.from({ length: 25 }, (_, n) => image(n)) }).success).toBe(false)
  })

  it('rejects an object over 32KB', () => {
    const huge = { ...MINIMAL, fonts: Array.from({ length: 400 }, (_, n) => `A font family name long enough ${n}`.padEnd(90, '.')) }
    expect(siteContentBytes(huge)).toBeGreaterThan(LEAD_SITE_CONTENT_LIMITS.bytes)
    expect(leadSiteContentSchema.safeParse(huge).success).toBe(false)
  })
})

describe('fitSiteContent', () => {
  it('leaves content under the cap unchanged', () => {
    expect(fitSiteContent(FULL)).toBe(FULL)
  })

  it('drops images from the end first', () => {
    const content = { ...FULL, images: Array.from({ length: 24 }, (_, n) => image(n)) }
    const max = siteContentBytes({ ...content, images: content.images.slice(0, 10) })
    const fitted = fitSiteContent(content, max)
    expect(fitted.images).toEqual(content.images.slice(0, 10))
    expect(fitted.about).toBe(FULL.about)
  })

  it('trims about once the images are gone', () => {
    const content = { ...FULL, about: 'Plumbing. '.repeat(150).trim(), images: [image(1), image(2)] }
    const max = siteContentBytes({ ...content, images: [] }) - 200
    const fitted = fitSiteContent(content, max)
    expect(fitted.images).toEqual([])
    expect(fitted.about && content.about.startsWith(fitted.about)).toBe(true)
    expect(siteContentBytes(fitted)).toBeLessThanOrEqual(max)
  })

  it('brings a 32KB-plus capture under the cap and through the schema', () => {
    const heavyImage = (n: number): LeadSiteContent['images'][number] => ({ ...image(n), alt: 'x'.repeat(1_400) })
    const content = { ...FULL, about: 'y'.repeat(1_500), images: Array.from({ length: 24 }, (_, n) => heavyImage(n)) }
    expect(siteContentBytes(content)).toBeGreaterThan(LEAD_SITE_CONTENT_LIMITS.bytes)
    const fitted = fitSiteContent(content)
    expect(siteContentBytes(fitted)).toBeLessThanOrEqual(LEAD_SITE_CONTENT_LIMITS.bytes)
    expect(fitted.images.length).toBeLessThan(24)
    expect(fitted.about).toBe(content.about)
    expect(leadSiteContentSchema.safeParse(fitted).success).toBe(true)
  })
})
