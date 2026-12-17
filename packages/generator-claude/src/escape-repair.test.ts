import { describe, expect, it } from 'vitest'

import { repairEscapes } from './escape-repair.js'

describe('repairEscapes', () => {
  it('decodes escapes a visitor would see, and leaves the ones JavaScript reads', () => {
    const source = String.raw`const a = 'x \u2013 y'
const b = <h2 title="A \u2013 B">Best \u2013 2026 {'c \u2013 d'}</h2>`
    expect(repairEscapes('page.tsx', source)).toBe(String.raw`const a = 'x \u2013 y'
const b = <h2 title="A – B">Best – 2026 {'c \u2013 d'}</h2>`)
  })

  it('writes characters JSX treats as syntax as entities', () => {
    const source = String.raw`const b = <p title="The \u0022Big Red\u0022 van">a \u003c b \u007b c \u007d \u0026 d didn\u2019t</p>`
    expect(repairEscapes('page.tsx', source)).toBe(`const b = <p title="The &quot;Big Red&quot; van">a &lt; b &#123; c &#125; &amp; d didn\u2019t</p>`)
  })
})
