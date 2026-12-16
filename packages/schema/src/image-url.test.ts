import { describe, expect, it } from 'vitest'

import { imageKey, isGraphicUrl } from './image-url.js'

describe('imageKey', () => {
  it('ignores resize parameters only', () => {
    expect(imageKey('https://a.test/b.jpg?w=512')).toBe(imageKey('https://a.test/b.jpg?w=900&ssl=1'))
    expect(imageKey('https://a.test/b.jpg')).toBe(imageKey('https://a.test/b.jpg?w=900'))
    expect(imageKey('https://a.test/image.php?id=1')).not.toBe(imageKey('https://a.test/image.php?id=2'))
    expect(imageKey('https://a.test/image.php?id=1&w=300')).toBe('https://a.test/image.php?id=1')
  })
})

describe('isGraphicUrl', () => {
  it('matches a graphic through its resize parameters only', () => {
    const images = [{ url: 'https://a.test/banner.jpg?w=512', kind: 'photo' as const, isGraphic: true, pageUrl: 'https://a.test/', order: 0 }]
    expect(isGraphicUrl('https://a.test/banner.jpg?w=900', images)).toBe(true)
    expect(isGraphicUrl('https://a.test/van.jpg', images)).toBe(false)
    expect(isGraphicUrl('https://a.test/banner.jpg', undefined)).toBe(false)
  })
})
