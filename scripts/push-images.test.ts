import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { findImages, pushImages, rewriteSource } from './push-images.js'

const WIX = 'https://static.wixstatic.com/media/'
const FILE = 'c59019_aa~mv2.jpg'
const MEDIA = 'https://media.example.com/sites/r1/'
const env = { C0D3STER_URL: 'https://c0d3ster.test', DISCOVERY_INGEST_TOKEN: 't' }

const PAGE = `<Image src="${WIX}${FILE}" alt="A kitchen" />\n<img src='https://old.test/pics/b.png?w=100' />`
const GALLERY = `const media = '${WIX}'\nconst files = [['c59019_bb~mv2.jpg', 'A porch'], ['c59019_cc~mv2_d_1_2.png']]`

const writeSite = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), 'push-images-'))
  await mkdir(path.join(dir, 'src'))
  await writeFile(path.join(dir, 'src', 'page.tsx'), PAGE)
  await writeFile(path.join(dir, 'src', 'gallery.ts'), GALLERY)
  return dir
}

interface SentImage {
  url: string
}

const server = (fail: (url: string) => boolean = () => false) =>
  vi.fn<typeof fetch>(async (_url, init) => {
    const { images }: { images: SentImage[] } = JSON.parse(String(init?.body))
    const results = images.map(({ url }) => {
      if (fail(url)) return { url, error: 'nope' }
      const name = (url.split('/').pop() ?? '').split('?')[0]
      return { url, publicUrl: `${MEDIA}copy-${name?.replace('~mv2', '')}` }
    })
    return Response.json({ results })
  })

describe('findImages', () => {
  it('finds full URLs and bare gallery names, with alt text, at web size', () => {
    expect(findImages([PAGE, GALLERY])).toEqual([
      { token: `${WIX}${FILE}`, url: `${WIX}${FILE}/v1/fit/w_2400,h_2400,q_85/${FILE}`, caption: 'A kitchen' },
      { token: 'https://old.test/pics/b.png?w=100', url: 'https://old.test/pics/b.png?w=100' },
      expect.objectContaining({ token: 'c59019_bb~mv2.jpg', caption: 'A porch' }),
      expect.objectContaining({ token: 'c59019_cc~mv2_d_1_2.png' }),
    ])
  })

  it('ignores the media host on its own', () => {
    expect(findImages([`const media = '${WIX}'`])).toEqual([])
  })
})

describe('rewriteSource', () => {
  it('leaves an image without a copy alone', () => {
    expect(rewriteSource(PAGE, new Map())).toBe(PAGE)
  })
})

describe('pushImages', () => {
  it('copies the images and points the source at them', async () => {
    const dir = await writeSite()
    const fetchImpl = server()

    await pushImages({ dir, projectRequestId: 'r1', rewrite: true, env, fetchImpl })

    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(await readFile(path.join(dir, 'src', 'page.tsx'), 'utf-8')).toContain(`src="${MEDIA}copy-c59019_aa.jpg" alt="A kitchen"`)
    expect(await readFile(path.join(dir, 'src', 'gallery.ts'), 'utf-8')).toBe(
      `const media = '${MEDIA}'\nconst files = [['copy-c59019_bb.jpg', 'A porch'], ['copy-c59019_cc_d_1_2.png']]`
    )
  })

  it('keeps the old address of a failed image', async () => {
    const dir = await writeSite()

    const summary = await pushImages({
      dir,
      projectRequestId: 'r1',
      rewrite: true,
      env,
      fetchImpl: server((url) => url.includes('old.test')),
    })

    expect(summary).toContain('1 failed')
    expect(await readFile(path.join(dir, 'src', 'page.tsx'), 'utf-8')).toContain('https://old.test/pics/b.png?w=100')
  })

  it('rewrites nothing when a gallery image fails', async () => {
    const dir = await writeSite()
    const fetchImpl = server((url) => url.includes('_bb'))

    await expect(pushImages({ dir, projectRequestId: 'r1', rewrite: true, env, fetchImpl })).rejects.toThrow('Nothing was rewritten')
    expect(await readFile(path.join(dir, 'src', 'gallery.ts'), 'utf-8')).toBe(GALLERY)
  })

  it('sends nothing on a dry run', async () => {
    const fetchImpl = server()

    expect(await pushImages({ dir: await writeSite(), projectRequestId: 'r1', dryRun: true, env, fetchImpl })).toContain('4 images')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('explains how to continue when c0d3ster refuses', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('Unauthorized', { status: 401 }))

    await expect(pushImages({ dir: await writeSite(), projectRequestId: 'r1', env, fetchImpl })).rejects.toThrow('401')
  })
})
