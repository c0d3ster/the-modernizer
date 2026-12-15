import { describe, expect, it } from 'vitest'
import { shortCategoryLabel } from '@modernizer/ui/menu-labels'

describe('shortCategoryLabel', () => {
  it('drops vendor notes and sizes from menu category names', () => {
    expect(shortCategoryLabel('Scones (Online Ordering)')).toBe('Scones')
    expect(shortCategoryLabel('Quiche Slices (Online Ordering)')).toBe('Quiche Slices')
    expect(shortCategoryLabel('Protein Coffees 16oz Iced Only')).toBe('Protein Coffees Iced')
    expect(shortCategoryLabel('Lotus Plant Energy & Bottled Beverages')).toBe('Lotus Plant Energy')
    expect(shortCategoryLabel('Biscuits, Sandwiches & Sides')).toBe('Biscuits, Sandwiches')
    expect(shortCategoryLabel('Espresso')).toBe('Espresso')
  })
})
