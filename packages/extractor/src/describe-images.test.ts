import type { SiteImage } from '@modernizer/schema'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { describeImages } from './describe-images.js'
import { callLlmWithTool } from './llm-client.js'

vi.mock('./llm-client.js', () => ({ callLlmWithTool: vi.fn() }))
const call = vi.mocked(callLlmWithTool)

const image = (name: string, kind: SiteImage['kind'] = 'photo'): SiteImage => ({ url: `https://x.test/${name}`, kind, pageUrl: 'https://x.test/', order: 0 })

const badImage = (): Error => Object.assign(new Error('400 invalid_request_error: Could not process image'), { status: 400 })

describe('describeImages', () => {
  beforeEach(() => {
    call.mockReset()
    vi.spyOn(console, 'warn').mockReturnValue(undefined)
  })

  it('records what photos show and marks graphics, leaving logos alone', async () => {
    call.mockResolvedValueOnce({ images: [{ index: 0, description: 'Name banner', isGraphic: true }, { index: 1, description: 'White van', isGraphic: false }] })
    const [logo, banner, van] = await describeImages([image('logo.png', 'logo'), image('banner.jpg'), image('van.jpg')], 'X')
    expect(logo).toEqual(image('logo.png', 'logo'))
    expect(banner).toMatchObject({ description: 'Name banner', isGraphic: true })
    expect(van).toEqual({ ...image('van.jpg'), description: 'White van' })
  })

  it('keeps the rest when one image can\'t be loaded', async () => {
    call.mockRejectedValueOnce(badImage()).mockRejectedValueOnce(badImage()).mockResolvedValueOnce({ images: [{ index: 0, description: 'White van', isGraphic: false }] })
    const [broken, van] = await describeImages([image('broken.jpg'), image('van.jpg')], 'X')
    expect(broken).toEqual(image('broken.jpg'))
    expect(van?.description).toBe('White van')
  })

  it('does not split a batch on a rate limit, an outage or bad output', async () => {
    const names = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']
    call.mockRejectedValueOnce(Object.assign(new Error('429 rate limited'), { status: 429 }))
    expect(await describeImages(names.map((n) => image(n)), 'X')).toEqual(names.map((n) => image(n)))
    expect(call).toHaveBeenCalledTimes(1)
    call.mockReset()
    call.mockResolvedValueOnce({ nonsense: true })
    await describeImages(names.map((n) => image(n)), 'X')
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('stops splitting when the API refuses every file', async () => {
    call.mockImplementation(() => Promise.reject(badImage()))
    const photos = Array.from({ length: 40 }, (_, i) => image(`p${i}.jpg`))
    expect(await describeImages(photos, 'X')).toEqual(photos)
    // 4 first calls, then 2 per split, six splits at most
    expect(call.mock.calls.length).toBeLessThanOrEqual(4 + 12)
  })
})
