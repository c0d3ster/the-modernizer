import type { ContentBlock } from '@modernizer/schema'
import { describe, expect, it } from 'vitest'

import { formerHosts, rehostLinks } from './former-host.js'

describe('formerHosts', () => {
  it('finds the host the site moved away from', () => {
    expect(formerHosts('http://plumber.com/', 'https://www.plumber.com/', 1)).toEqual(['plumber.com'])
    expect(formerHosts('https://www.plumber.com/', 'https://www.plumber.com/', 4)).toEqual([])
    expect(formerHosts('https://plumber.com/', 'https://plumber.wordpress.com/', 5)).toEqual(['plumber.com'])
  })

  it('leaves a single page on an unrelated host alone', () => {
    expect(formerHosts('https://plumber.com/', 'https://www.zocdoc.com/practice/x', 1)).toEqual([])
  })
})

describe('rehostLinks', () => {
  const { nav, block } = rehostLinks('https://www.plumber.com/', ['plumber.com'])

  it('moves nav links to the new host and leaves external ones', () => {
    expect(nav([{ label: 'About', url: 'http://plumber.com/about', children: [{ label: 'Team', url: 'http://plumber.com/team' }] }, { label: 'Yelp', url: 'https://www.yelp.com/biz/plumber' }])).toEqual([
      { label: 'About', url: 'https://www.plumber.com/about', children: [{ label: 'Team', url: 'https://www.plumber.com/team' }] },
      { label: 'Yelp', url: 'https://www.yelp.com/biz/plumber' },
    ])
  })

  it('moves block links, including hrefs in raw HTML', () => {
    const generic: ContentBlock = { type: 'generic_section', rawHtml: '<a href="http://plumber.com/about">About</a> <a href="https://other.test/">x</a>' }
    expect(block(generic)).toEqual({ type: 'generic_section', rawHtml: '<a href="https://www.plumber.com/about">About</a> <a href="https://other.test/">x</a>' })
    expect(block({ type: 'cta', heading: 'Hi', ctaText: 'Go', ctaUrl: 'http://plumber.com/contact' })).toMatchObject({ ctaUrl: 'https://www.plumber.com/contact' })
  })
})
