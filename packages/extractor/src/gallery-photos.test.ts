import { describe, expect, it } from 'vitest'
import type { SiteImage } from '@modernizer/schema'

import { photoSets, withEveryPhoto } from './gallery-photos.js'

const photo = (name: string, extra: Partial<SiteImage> = {}): SiteImage => ({ url: `https://a.test/${name}.jpg`, kind: 'photo', pageUrl: 'https://a.test/work', order: 0, ...extra })

describe('withEveryPhoto', () => {
  it('adds the photos no block shows, but not logos or graphics', () => {
    const [, gallery] = withEveryPhoto(
      [{ type: 'hero', heading: 'Work', backgroundImageUrl: 'https://a.test/hero.jpg' }, { type: 'image_gallery', images: [{ url: 'https://a.test/one.jpg?w=300' }] }],
      [photo('hero'), photo('one'), photo('two', { description: 'A new kitchen' }), photo('sign', { isGraphic: true }), photo('logo', { kind: 'logo' })]
    )
    expect(gallery).toEqual({ type: 'image_gallery', images: [{ url: 'https://a.test/one.jpg?w=300' }, { url: 'https://a.test/two.jpg', alt: 'A new kitchen' }] })
  })

  it('keeps each slideshow together, in page order, with the photos the model missed', () => {
    const [gallery] = withEveryPhoto(
      [{ type: 'image_gallery', images: [{ url: 'https://a.test/b1.jpg' }, { url: 'https://a.test/a1.jpg', alt: 'Front' }] }],
      [photo('a1'), photo('b1'), photo('b2', { description: 'Porch' }), photo('loose')],
      [['https://a.test/a1.jpg', 'https://a.test/a2.jpg'], ['https://a.test/b1.jpg', 'https://a.test/b2.jpg']]
    )
    expect(gallery).toEqual({
      type: 'image_gallery',
      images: [
        { url: 'https://a.test/a1.jpg', alt: 'Front', group: 1 },
        { url: 'https://a.test/a2.jpg', group: 1 },
        { url: 'https://a.test/b1.jpg', group: 2 },
        { url: 'https://a.test/b2.jpg', alt: 'Porch', group: 2 },
        { url: 'https://a.test/loose.jpg' },
      ],
    })
  })

  it('leaves a slideshow in the gallery that already shows it, without group numbers', () => {
    const blocks = withEveryPhoto(
      [{ type: 'image_gallery', heading: 'Oak St', images: [{ url: 'https://a.test/a1.jpg' }] }, { type: 'image_gallery', heading: 'Elm St', images: [{ url: 'https://a.test/b1.jpg' }] }],
      [],
      [['https://a.test/a1.jpg', 'https://a.test/a2.jpg'], ['https://a.test/b1.jpg', 'https://a.test/b2.jpg']]
    )
    expect(blocks.map((block) => block.type === 'image_gallery' && block.images.map(({ url, group }) => [url.at(-5), url.at(-6), group]))).toEqual([
      [['1', 'a', undefined], ['2', 'a', undefined]],
      [['1', 'b', undefined], ['2', 'b', undefined]],
    ])
  })
})

describe('photoSets', () => {
  it('reads every photo of each Wix slideshow from the page data, in the order of the markup', () => {
    const data = (id: string, names: string[]): string => `"${id}_galleryData":{"items":[${names.map((n) => `{"metaData":{"name":"${n}"},"mediaUrl":"${n}"}`).join(',')}],"totalItemsCount":${names.length}}`
    const html = `<div id="comp-one"></div><div id="comp-two"></div><script>{${data('comp-two', ['c.jpg', 'd.jpg'])},${data('comp-one', ['a.jpg', 'b.jpg'])}}</script>`
    const media = (name: string): string => `https://static.wixstatic.com/media/${name}`
    expect(photoSets(html, [])).toEqual([[media('a.jpg'), media('b.jpg')], [media('c.jpg'), media('d.jpg')]])
  })

  it('reads gallery widgets from the markup, whatever the photo size, and skips other images', () => {
    const html = '<div class="wp-block-gallery"><img src="/one-300x200.jpg"><img src="/two.jpg"><img src="/icon.jpg"></div><div class="swiper"><div class="swiper"><img src="/three.jpg"><img src="/four.jpg"></div></div>'
    const url = (name: string): string => `https://a.test/${name}.jpg`
    expect(photoSets(html, ['one', 'two', 'three', 'four'].map((name) => photo(name)))).toEqual([[url('one'), url('two')], [url('three'), url('four')]])
  })
})
