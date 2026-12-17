import { describe, expect, it } from 'vitest'

import { repairEscapes } from './escape-repair.js'

describe('repairEscapes', () => {
  it('decodes escapes a visitor would see, and leaves the ones JavaScript reads', () => {
    const source = String.raw`const a = 'x \u2013 y'
const b = <h2 title="A \u2013 B">Best \u2013 2026 {'c \u2013 d'}</h2>`
    expect(repairEscapes('page.tsx', source)).toBe(String.raw`const a = 'x \u2013 y'
const b = <h2 title="A – B">Best – 2026 {'c \u2013 d'}</h2>`)
  })
})
