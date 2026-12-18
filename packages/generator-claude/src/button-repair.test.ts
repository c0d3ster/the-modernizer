import { describe, expect, it } from 'vitest'

import { repairButtons } from './button-repair.js'

describe('repairButtons', () => {
  it('makes a white-text outline button see-through instead of white on white', () => {
    expect(repairButtons('p.tsx', 'const a = <Button variant="outline" className="border-background text-background hover:bg-background">Go</Button>')).toContain('className="bg-transparent border-background text-background')
  })

  it('leaves readable buttons alone', () => {
    for (const button of ['<Button variant="outline">Go</Button>', '<Button variant="outline" className="bg-primary text-white">Go</Button>', '<Button className="text-white">Go</Button>', '<Button variant="outline" className="hover:text-white">Go</Button>']) {
      expect(repairButtons('p.tsx', `const a = ${button}`)).toBe(`const a = ${button}`)
    }
  })
})
