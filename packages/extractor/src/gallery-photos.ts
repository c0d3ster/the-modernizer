import * as cheerio from 'cheerio'
import { imageKey } from '@modernizer/schema'
import type { ContentBlock, ImageGalleryBlock, SiteImage } from '@modernizer/schema'

type GalleryImage = ImageGalleryBlock['images'][number]

const GALLERY_WIDGETS = '.wp-block-gallery, .gallery, .elementor-image-gallery, .elementor-image-carousel, .sqs-gallery, .swiper, .slick-slider, .splide, .flexslider'
const WIX_GALLERY = /"(comp-[\w-]+)_galleryData":/
const WIX_MEDIA = 'https://static.wixstatic.com/media/'

/** One photo whatever its size: resize parameters, WordPress size suffixes and Wix transforms aside. */
const photoKey = (url: string): string => imageKey(url).replace(/\/v1\/(?:fill|fit|crop)\/.*$/, '').replace(/-\d+x\d+(?=\.\w+$)/, '')

const isPhoto = (image: SiteImage): boolean => image.kind === 'photo' && !image.isGraphic

/** Wix lists each gallery widget's photos in the page data, though it draws only the first few. */
const wixSets = (html: string): string[][] => {
  const [, ...parts] = html.split(WIX_GALLERY)
  const sets = parts.flatMap((id, i) => {
    if (i % 2) return []
    const [data = '', rest = ''] = (parts[i + 1] ?? '').split('"totalItemsCount":')
    const photos = [...new Set([...data.matchAll(/"mediaUrl":"([^"/]+\.(?:jpe?g|png|webp))"/gi)].map((match) => `${WIX_MEDIA}${match[1]}`))]
    const total = Number.parseInt(rest, 10)
    if (total > photos.length) console.warn(`  [gallery] a slideshow holds ${total} photos but the page only lists ${photos.length}: get the rest from the owner`)
    return [{ photos, at: html.indexOf(`id="${id}"`) }]
  })
  // The page data is in no particular order; the markup is in the page's
  return sets.sort((a, b) => a.at - b.at).map(({ photos }) => photos)
}

const markupSets = (html: string, pageImages: readonly SiteImage[]): string[][] => {
  const known = new Map(pageImages.filter(isPhoto).map((image) => [photoKey(image.url), image.url]))
  const $ = cheerio.load(html)
  return $(GALLERY_WIDGETS)
    .toArray()
    .filter((widget) => $(widget).parents(GALLERY_WIDGETS).length === 0)
    .map((widget) => {
      const sources = $(widget).find('img').toArray().flatMap((img) => [$(img).attr('data-src'), $(img).attr('src')])
      const urls = sources.flatMap((src) => {
        const url = src && pageImages[0] && URL.canParse(src, pageImages[0].pageUrl) ? known.get(photoKey(new URL(src, pageImages[0].pageUrl).href)) : undefined
        return url ? [url] : []
      })
      return [...new Set(urls)]
    })
}

/** The page's galleries and slideshows, each with its own photos: on a portfolio, one per project. */
export const photoSets = (html: string, pageImages: readonly SiteImage[]): string[][] => {
  const wix = wixSets(html)
  return (wix.length ? wix : markupSets(html, pageImages)).filter((set) => set.length >= 2)
}

/**
 * Adds a gallery page's photos that no block shows, and marks which belong together. Slideshow
 * widgets keep most of theirs in thumbnails or page data, so the model only sees the first few and
 * runs several slideshows together.
 */
export const withEveryPhoto = (blocks: readonly ContentBlock[], pageImages: readonly SiteImage[], sets: readonly string[][] = []): ContentBlock[] => {
  const galleries = blocks.filter((block) => block.type === 'image_gallery')
  const first = galleries[0]
  if (!first) return [...blocks]
  const shown = JSON.stringify(blocks)
  const elsewhere = JSON.stringify(blocks.filter((block) => block.type !== 'image_gallery'))
  const holds = (gallery: ImageGalleryBlock, set: readonly string[]): boolean => gallery.images.some((image) => set.some((url) => photoKey(url) === photoKey(image.url)))
  const described = new Map(pageImages.map((image) => [photoKey(image.url), image.description ?? image.alt]))
  const toImage = (url: string): GalleryImage => {
    const alt = described.get(photoKey(url))
    return { url, ...(alt && { alt }) }
  }

  const fill = (gallery: ImageGalleryBlock): ImageGalleryBlock => {
    // A set goes where the model already put some of it, or in the first gallery
    const own = sets.filter((set) => (galleries.find((g) => holds(g, set)) ?? first) === gallery)
    const inSets = new Set(own.flat().map(photoKey))
    const written = new Map(gallery.images.map((image) => [photoKey(image.url), image]))
    const grouped = own.flatMap((set, group) =>
      set
        .filter((url) => !elsewhere.includes(photoKey(url)))
        .map((url) => ({ ...(written.get(photoKey(url)) ?? toImage(url)), ...(own.length > 1 && { group: group + 1 }) }))
    )
    const allSets = new Set(sets.flat().map(photoKey))
    const missing = gallery === first ? pageImages.filter((image) => isPhoto(image) && !allSets.has(photoKey(image.url)) && !shown.includes(imageKey(image.url))) : []
    const loose = gallery.images.filter((image) => !inSets.has(photoKey(image.url)))
    return { ...gallery, images: [...grouped, ...loose, ...missing.map((image) => toImage(image.url))] }
  }
  return blocks.map((block) => (block.type === 'image_gallery' ? fill(block) : block))
}
