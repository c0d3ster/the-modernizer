import { describe, expect, it } from 'vitest'

import { largestLogoFile, logoColors, orderSamples, roundedHex } from './rendered-colors.js'

const pixels = (...runs: [number[], number][]): number[] => runs.flatMap(([rgba, count]) => Array.from({ length: count }, () => rgba).flat())

describe('roundedHex', () => {
  it('keeps channels near 255 instead of wrapping them to 00', () => {
    // Facebook's icon blue used to come out as #086800, a green
    expect(roundedHex(8, 102, 255)).toBe('#0868ff')
    expect(roundedHex(0, 0, 0)).toBe('#000000')
  })
})

describe('largestLogoFile', () => {
  it('prefers the largest srcset file over the thumbnail the browser loaded', () => {
    const src = 'https://x.test/wp-content/uploads/acme-300x100.png'
    expect(largestLogoFile({ src, srcset: 'https://x.test/wp-content/uploads/acme-300x100.png 300w, /wp-content/uploads/acme.png 900w' })).toBe('https://x.test/wp-content/uploads/acme.png')
    expect(largestLogoFile({ src, srcset: '' })).toBe(src)
  })
})

describe('logoColors', () => {
  it('puts the strong mid-tone first and ignores greys, noise and transparent pixels', () => {
    const colors = logoColors(pixels([[10, 20, 40, 255], 100], [[24, 144, 208, 255], 60], [[140, 220, 240, 255], 70], [[200, 30, 30, 255], 2], [[0, 200, 0, 0], 500]))
    expect(colors.map((c) => c.hex)[0]).toBe('#1890d0')
    expect(colors).toHaveLength(2)
  })

  it('takes no colors from a photo a site calls its logo', () => {
    expect(logoColors(pixels(...Array.from({ length: 8 }, (_, i): [number[], number] => [[i * 32, 120, 224 - i * 24, 255], 50])))).toEqual([])
  })
})

describe('orderSamples', () => {
  const logo = [{ hex: '#1890d0', source: 'logo' as const, weight: 1 }]
  it('trusts a real button fill over the logo, and the logo over link text', () => {
    const link = { r: 200, g: 0, b: 0, source: 'link' as const, weight: 9000 }
    const button = { r: 0, g: 128, b: 0, source: 'fill' as const, weight: 5000 }
    expect(orderSamples([link, button], logo).map((c) => c.source)).toEqual(['fill', 'logo', 'link'])
    expect(orderSamples([link, { ...button, weight: 300 }], logo).map((c) => c.source)).toEqual(['logo', 'link'])
  })

  it('keeps the logo\'s own colors when buttons use the same one', () => {
    const button = { r: 24, g: 144, b: 208, source: 'fill' as const, weight: 5000 }
    const both = [{ hex: '#1890d0', source: 'logo' as const, weight: 2 }, { hex: '#f0a000', source: 'logo' as const, weight: 1 }]
    const ordered = orderSamples([button], both)
    expect(ordered.filter((c) => c.source === 'logo').map((c) => c.hex)).toEqual(['#1890d0', '#f0a000'])
  })
})
