import { describe, expect, it } from 'vitest'
import { currentLine, linesNeeded } from './MenuCategoryNav'

describe('linesNeeded', () => {
  it('packs pills left to right and counts the lines', () => {
    expect(linesNeeded([], 500, 8)).toBe(0)
    expect(linesNeeded([100, 100, 100], 500, 8)).toBe(1)
    expect(linesNeeded([200, 200, 200], 500, 8)).toBe(2)
    expect(linesNeeded(Array(18).fill(120), 900, 8)).toBe(3)
  })

  it('gives an oversized pill its own line', () => {
    expect(linesNeeded([600, 100], 500, 8)).toBe(2)
  })
})

describe('currentLine', () => {
  it('uses the scroll margin a clicked section parks at when it is below the bar', () => {
    // One-line desktop bar ends at 139px; the section parks at 192px
    expect(currentLine(139, 192)).toBeGreaterThanOrEqual(192)
  })

  it('keeps the bar-bottom slack when there is no scroll margin', () => {
    expect(currentLine(139, 0)).toBe(163)
  })
})
