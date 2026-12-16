import type { SiteImage } from '@modernizer/schema'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { describeImages } from './describe-images.js'
import { callLlmWithTool } from './llm-client.js'

vi.mock('./llm-client.js', () => ({ callLlmWithTool: vi.fn() }))
const call = vi.mocked(callLlmWithTool)

const image = (name: string, kind: SiteImage['kind'] = 'photo'): SiteImage => ({ url: `https://x.test/${name}`, kind, pageUrl: 'https://x.test/', order: 0 })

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
    call.mockRejectedValueOnce(new Error('bad image')).mockRejectedValueOnce(new Error('bad image')).mockResolvedValueOnce({ images: [{ index: 0, description: 'White van', isGraphic: false }] })
    const [broken, van] = await describeImages([image('broken.jpg'), image('van.jpg')], 'X')
    expect(broken).toEqual(image('broken.jpg'))
    expect(van?.description).toBe('White van')
  })
})
