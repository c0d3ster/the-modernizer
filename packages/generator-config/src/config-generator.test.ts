import { describe, expect, it } from 'vitest'
import { VERTICAL_PROFILES } from '@modernizer/design-guide'

import { generateGlobalsCss, resolvePalette } from './config-generator.js'
import { contrastRatio, TEXT_CONTRAST } from './contrast.js'

describe('generateGlobalsCss', () => {
  it('keeps the default look when no theme is given', () => {
    const css = generateGlobalsCss({ primary: '#115e59' })
    expect(css).toContain('--color-primary: #115e59;')
    expect(css).toContain('--color-background: #f4f1ec;')
    expect(css).toContain('text-transform: none;')
  })

  it('applies the vertical theme: neutrals, heading style and radii', () => {
    const css = generateGlobalsCss({ primary: '#0f766e' }, VERTICAL_PROFILES['home-services'].theme)
    expect(css).toContain('--color-background: #f6f7f9;')
    expect(css).toContain('--radius-button: 0.375rem;')
    expect(css).toContain('text-transform: uppercase;')
  })

  it("lets the site's own background win over the theme", () => {
    const css = generateGlobalsCss({ primary: '#0f766e', background: '#101010' }, VERTICAL_PROFILES.restaurant.theme)
    expect(css).toContain('--color-background: #101010;')
  })

  it('drops unsafe theme values', () => {
    const theme = { ...VERTICAL_PROFILES.general.theme, buttonRadius: '1rem; } body { display: none', muted: 'url(x)' }
    const css = generateGlobalsCss({ primary: '#0f766e' }, theme)
    expect(css).toContain('--radius-button: 0.375rem;')
    expect(css).toContain('--color-muted: #e8e5e0;')
  })
})

describe('resolvePalette on a dark site', () => {
  const theme = VERTICAL_PROFILES.restaurant.theme
  const dark = resolvePalette({ primary: '#d4a24c', background: '#121212' }, theme)

  it('takes a foreground that reads on the dark background', () => {
    expect(contrastRatio(dark.foreground, dark.background)).toBeGreaterThanOrEqual(TEXT_CONTRAST)
  })

  it('keeps every text pair readable: foreground on card and muted, muted text on all three surfaces', () => {
    for (const surface of [dark.card, dark.muted, dark.accent]) expect(contrastRatio(dark.foreground, surface)).toBeGreaterThanOrEqual(TEXT_CONTRAST)
    for (const surface of [dark.background, dark.card, dark.muted]) expect(contrastRatio(dark.mutedForeground, surface)).toBeGreaterThanOrEqual(TEXT_CONTRAST)
    expect(contrastRatio(dark.primary, dark.background)).toBeGreaterThanOrEqual(TEXT_CONTRAST)
  })

  it('leaves a light site as the vertical designed it', () => {
    const light = resolvePalette({ primary: '#9a3412' }, theme)
    expect(light.foreground).toBe(theme.foreground)
    expect(light.card).toBe(theme.card)
    expect(light.border).toBe(theme.border)
  })
})
