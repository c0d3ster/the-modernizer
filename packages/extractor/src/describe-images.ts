import type { SiteImage } from '@modernizer/schema'
import { z } from 'zod'

import { callLlmWithTool } from './llm-client.js'
import { describeImagesPrompt, describeImagesTool } from './prompts/describe-images.js'

const BATCH = 10
// Generators use the first dozen or so; a long gallery doesn't need every photo described
const MAX_DESCRIBED = 40

const responseSchema = z.object({
  images: z.array(z.object({ index: z.number().int().nonnegative(), description: z.string(), isGraphic: z.boolean() })),
})

/** One call for the batch. A file the API can't load fails the whole call, so a failed batch is split to isolate it. */
const describeBatch = async (images: readonly SiteImage[], siteName: string): Promise<SiteImage[]> => {
  try {
    const { images: described } = responseSchema.parse(await callLlmWithTool<unknown>(describeImagesPrompt(images, siteName), describeImagesTool))
    const byIndex = new Map(described.map((d) => [d.index, d]))
    return images.map((image, i) => {
      const found = byIndex.get(i)
      return found ? { ...image, ...(found.description.trim() && { description: found.description.trim() }), ...(found.isGraphic && { isGraphic: true }) } : image
    })
  } catch (err) {
    if (images.length <= 1) {
      console.warn(`  [warn] couldn't look at ${images[0]?.url ?? 'an image'} (${err instanceof Error ? err.message.split('\n')[0] : String(err)})`)
      return [...images]
    }
    const middle = Math.ceil(images.length / 2)
    return [...(await describeBatch(images.slice(0, middle), siteName)), ...(await describeBatch(images.slice(middle), siteName))]
  }
}

/**
 * Looks at the site's photos, so generators know what each one shows and which are really graphics.
 * The HTML can't tell: a name banner called "image-8-22-25.jpg" got cropped into a photo frame and
 * captioned "team and truck".
 */
export const describeImages = async (images: readonly SiteImage[], siteName: string): Promise<SiteImage[]> => {
  const photos = images.filter(({ kind, url }) => kind === 'photo' && /^https?:/.test(url)).slice(0, MAX_DESCRIBED)
  const described = new Map<string, SiteImage>()
  for (let i = 0; i < photos.length; i += BATCH) {
    for (const image of await describeBatch(photos.slice(i, i + BATCH), siteName)) described.set(image.url, image)
  }
  return images.map((image) => described.get(image.url) ?? image)
}
