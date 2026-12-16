import type { SiteImage } from './site.js'

// Parameters that only resize or re-encode a file, so two URLs differing in them are the same picture
const RESIZE_PARAMETERS = new Set(['w', 'h', 'width', 'height', 'resize', 'fit', 'crop', 'format', 'fm', 'quality', 'q', 'ssl', 'strip', 'zoom', 'dpr', 'auto', 'size'])

/** An image URL without its resize parameters, so "?w=512" and "?w=900" match but "/image.php?id=1" and "?id=2" don't. */
export const imageKey = (url: string): string => {
  const [base = url, query = ''] = url.split('?', 2)
  const kept = query
    .split('#')[0]
    ?.split('&')
    .filter((pair) => pair && !RESIZE_PARAMETERS.has((pair.split('=')[0] ?? '').toLowerCase()))
  return kept?.length ? `${base}?${kept.join('&')}` : base
}

/** Whether an image URL is one the site's images mark as a graphic (a banner, a name sign), which a photo frame would crop. */
export const isGraphicUrl = (url: string, images: readonly SiteImage[] | undefined): boolean => {
  const key = imageKey(url)
  return (images ?? []).some((image) => image.isGraphic && imageKey(image.url) === key)
}
