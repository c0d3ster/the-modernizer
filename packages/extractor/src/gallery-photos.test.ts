import { describe, expect, it } from 'vitest'
import type { SiteImage } from '@modernizer/schema'

import { withEveryPhoto } from './gallery-photos.js'

const photo = (name: string, extra: Partial<SiteImage> = {}): SiteImage => ({ url: `https://a.test/${name}.jpg`, kind: 'photo', pageUrl: 'https://a.test/work', order: 0, ...extra })

describe('withEveryPhoto', () => {
  it('adds the photos no block shows, but not logos or graphics', () => {
    const [, gallery] = withEveryPhoto(
      [{ type: 'hero', heading: 'Work', backgroundImageUrl: 'https://a.test/hero.jpg' }, { type: 'image_gallery', images: [{ url: 'https://a.test/one.jpg?w=300' }] }],
      [photo('hero'), photo('one'), photo('two', { description: 'A new kitchen' }), photo('sign', { isGraphic: true }), photo('logo', { kind: 'logo' })]
    )
    expect(gallery).toEqual({ type: 'image_gallery', images: [{ url: 'https://a.test/one.jpg?w=300' }, { url: 'https://a.test/two.jpg', alt: 'A new kitchen' }] })
  })
})
