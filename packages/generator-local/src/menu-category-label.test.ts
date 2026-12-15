import { describe, expect, it } from 'vitest'
import { menuCategoryLinks, shortCategoryLabel } from '@modernizer/ui/menu-labels'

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

describe('menuCategoryLinks', () => {
  it('keeps full names when shortening would make two labels the same', () => {
    const links = menuCategoryLinks(['6 Inch Subs', '12 Inch Subs', 'Coffee (Hot)', 'Coffee (Iced)', 'Salads'])
    expect(links.map((l) => l.label)).toEqual(['6 Inch Subs', '12 Inch Subs', 'Coffee (Hot)', 'Coffee (Iced)', 'Salads'])
    expect(new Set(links.map((l) => l.id)).size).toBe(5)
  })

  it('still shortens names that stay distinct', () => {
    expect(menuCategoryLinks(['Scones (Online Ordering)', 'Espresso']).map((l) => l.label)).toEqual(['Scones', 'Espresso'])
  })
})
