import { imageKey } from '@modernizer/schema'
import type { ContentBlock, SiteImage } from '@modernizer/schema'

/**
 * Adds a gallery page's photos that no block shows. Slideshow widgets keep most of theirs in
 * thumbnails or background images, so the model only sees the first few.
 */
export const withEveryPhoto = (blocks: readonly ContentBlock[], pageImages: readonly SiteImage[]): ContentBlock[] => {
  const at = blocks.findIndex((block) => block.type === 'image_gallery')
  const gallery = blocks[at]
  if (gallery?.type !== 'image_gallery') return [...blocks]
  const shown = JSON.stringify(blocks)
  const missing = pageImages.filter((image) => image.kind === 'photo' && !image.isGraphic && !shown.includes(imageKey(image.url)))
  const images = [...gallery.images, ...missing.map(({ url, description, alt }) => ({ url, ...((description ?? alt) && { alt: description ?? alt }) }))]
  return blocks.map((block, i) => (i === at ? { ...gallery, images } : block))
}
