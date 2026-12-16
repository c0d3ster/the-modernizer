import { describe, expect, it } from 'vitest'

import { imageKey } from './image-url.js'

describe('imageKey', () => {
  it('ignores resize parameters only', () => {
    expect(imageKey('https://a.test/b.jpg?w=512')).toBe(imageKey('https://a.test/b.jpg?w=900&ssl=1'))
    expect(imageKey('https://a.test/b.jpg')).toBe(imageKey('https://a.test/b.jpg?w=900'))
    expect(imageKey('https://a.test/image.php?id=1')).not.toBe(imageKey('https://a.test/image.php?id=2'))
    expect(imageKey('https://a.test/image.php?id=1&w=300')).toBe('https://a.test/image.php?id=1')
  })
})
