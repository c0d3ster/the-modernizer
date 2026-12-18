import { describe, it, expect } from 'vitest'

import { hexIn, siteExtractionResponseSchema, sloganOf } from './site-extractor.js'

describe('sloganOf', () => {
  it('keeps slogans and drops calls to action', () => {
    for (const slogan of ['Honest work since 2003', 'Your call, our craft', 'Order in the court', 'Call the family you trust']) expect(sloganOf(slogan)).toBe(slogan)
    expect(sloganOf('Family owned since 1985. Free estimates!')).toBe('Family owned since 1985.')
    expect(sloganOf('Made to order, baked fresh today')).toBe('Made to order, baked fresh today')
    expect(sloganOf('Honest work. Call now! Free quotes today.')).toBe('Honest work.')
    for (const cta of ['CONTACT US BELOW FOR YOUR FREE ESTIMATE TODAY!', 'Call now', 'Book your appointment online', 'Click here', ' ', undefined]) expect(sloganOf(cta)).toBeUndefined()
  })
})

describe('hexIn', () => {
  it('pulls the hex out of a candidate label the model echoed back', () => {
    expect(hexIn('inline-style (#950E12)')).toBe('#950e12')
    expect(hexIn('#2563eb')).toBe('#2563eb')
    expect(hexIn('#fff')).toBe('#fff')
    expect(hexIn('brand red')).toBeUndefined()
    expect(hexIn(undefined)).toBeUndefined()
  })
})

describe('siteExtractionResponseSchema', () => {
  it('drops bad optional contact details instead of failing', () => {
    const result = siteExtractionResponseSchema.parse({
      siteName: 'Plumber',
      nav: [],
      footer: { phone: '555-1234', otherPhones: [{ label: 'Fax' }, { label: 'Cell', number: '555-9999' }], hours: ['Mon 9-5', 'Tue 9-5'] },
    })
    expect(result.footer?.otherPhones).toEqual([{ label: 'Cell', number: '555-9999' }])
    expect(result.footer?.hours).toBe('Mon 9-5; Tue 9-5')
  })
})
