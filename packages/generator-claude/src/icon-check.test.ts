import { describe, expect, it } from 'vitest'

import { repairIcons } from './icon-check.js'

describe('repairIcons', () => {
  it('swaps icons lucide-react does not export and keeps their local names', () => {
    const { content, replaced } = repairIcons('page.tsx', `import { Phone, ToiletIcon, Nope as Pipe } from 'lucide-react'\nexport const a = <ToiletIcon />`)
    expect(content).toContain('{ Phone, CircleCheck as ToiletIcon, CircleCheck as Pipe }')
    expect(replaced).toEqual(['ToiletIcon', 'Nope'])
  })

  it('leaves real icons and other imports alone', () => {
    const source = `import { Phone, Facebook, type LucideIcon } from 'lucide-react'\nimport { Nope } from './x'`
    expect(repairIcons('page.tsx', source)).toEqual({ content: source, replaced: [] })
  })
})

describe('repairIcons type names', () => {
  it('does not treat lucide type names imported without type as missing icons', () => {
    const source = `import { Phone, LucideIcon, LucideProps, IconNode } from 'lucide-react'`
    expect(repairIcons('page.tsx', source)).toEqual({ content: source, replaced: [] })
  })
})
