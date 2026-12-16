import { describe, it, expect } from 'vitest'

import { hexIn, siteExtractionResponseSchema } from './site-extractor.js'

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
