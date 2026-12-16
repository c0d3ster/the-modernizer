import type { SiteSchema } from '@modernizer/schema'
import { describe, expect, it } from 'vitest'

import { brandOptions, chooseBrand, withColorSource } from './brand-choice.js'

const FILLS = [{ hex: '#aa0000', weight: 1000, source: 'fill' }, { hex: '#ffaa00', weight: 500, source: 'fill' }, { hex: '#123456', weight: 10, source: 'fill' }]
const LOGO = [{ hex: '#1880b0', weight: 100, source: 'logo' }, { hex: '#28a0c0', weight: 80, source: 'logo' }]
const LINK = { hex: '#0000ee', weight: 9000, source: 'link' }
const both = brandOptions([...FILLS, ...LOGO, LINK])

describe('brandOptions', () => {
  it('keeps the site\'s colors and the logo\'s apart, and ignores link text and stray colors', () => {
    expect(both).toEqual({ site: { primary: '#aa0000', secondary: '#ffaa00' }, logo: { primary: '#1880b0', secondary: '#28a0c0' } })
    expect(brandOptions([FILLS[0]!, FILLS[2]!])).toEqual({ site: { primary: '#aa0000' } })
    expect(brandOptions([LINK])).toEqual({})
  })
})

describe('chooseBrand', () => {
  it('follows an explicit choice, then the judgement, then whatever exists', () => {
    expect(chooseBrand(both, 'logo', 'site')).toEqual(both.logo)
    expect(chooseBrand(both, 'site', 'logo')).toEqual(both.site)
    expect(chooseBrand(both, 'auto', 'logo')).toEqual(both.logo)
    expect(chooseBrand(both)).toEqual(both.site)
    expect(chooseBrand(brandOptions(LOGO), 'site')).toEqual(both.logo)
    expect(chooseBrand({})).toBeUndefined()
  })
})

describe('withColorSource', () => {
  const schema: SiteSchema = { rootUrl: 'https://x.test/', siteName: 'X', brandColors: { primary: '#aa0000', secondary: '#ffaa00', accent: '#00aa00', background: '#ffffff' }, brandOptions: { logo: { primary: '#1880b0' } }, nav: [], pages: [] }
  it('switches a saved schema without leaving the old secondary behind', () => {
    // The old accent would be the highlight when there is no secondary
    expect(withColorSource(schema, 'logo').brandColors).toEqual({ primary: '#1880b0', background: '#ffffff' })
    expect(withColorSource(schema, 'auto')).toBe(schema)
    expect(withColorSource(schema, 'site')).toBe(schema)
  })
})
