import { describe, expect, it } from 'vitest'

import { copyDeterministicComponents, headingClassesOf } from './component-copier.js'

describe('shared title band', () => {
  it('takes the capitals and weight of the site\'s section headings', async () => {
    const classes = headingClassesOf('- Hero heading: text-5xl font-black\n- Section heading: text-3xl font-heading font-bold uppercase lg:font-black\n- Sub-heading: font-medium')
    expect(classes).toBe('font-bold uppercase')
    const header = (await copyDeterministicComponents({ headingClasses: classes })).find((f) => f.path.endsWith('page-header.tsx'))
    expect(header?.content).toContain('<h1 className="font-heading font-bold uppercase ')
    expect(headingClassesOf('')).toBe('')
  })
})
