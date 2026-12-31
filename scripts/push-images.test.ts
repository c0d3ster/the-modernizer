import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { findImages, pushImages, rewriteSources } from './push-images.js'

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

  it('ignores the media host on its own and addresses built from templates', () => {
    expect(findImages([`const media = '${WIX}'`, 'const url = `https://${host}/a.jpg`'])).toEqual([])
  })

  it('keeps a crop, resizes http addresses and decodes entities', () => {
    const urls = findImages([
      `"${WIX}${FILE}/v1/crop/x_1,y_1,w_9,h_9/fill/w_420,h_200/logo.jpg"`,
      `"http://static.wixstatic.com/media/${FILE}"`,
      `"https://old.test/a.jpg?w=1&amp;sig=2"`,
    ]).map(({ url }) => url)

    expect(urls).toEqual([
      `${WIX}${FILE}/v1/crop/x_1,y_1,w_9,h_9/fit/w_2400,h_2400,q_85/${FILE}`,
      `${WIX}${FILE}/v1/fit/w_2400,h_2400,q_85/${FILE}`,
      'https://old.test/a.jpg?w=1&sig=2',
    ])
  })

  it('does not caption an image with the next one in a list', () => {
    expect(findImages([`['https://old.test/1.jpg', 'https://old.test/2.jpg']`])[0]).toEqual({
      token: 'https://old.test/1.jpg',
      url: 'https://old.test/1.jpg',
    })
  })
})

describe('rewriteSources', () => {
  const OLD_NAME = '94e1ea5ae2914bc997730bb067c6bcb3.jpg'
  const copies = new Map([
    ['c59019_bb~mv2.jpg', `${MEDIA}1.jpg`],
    [OLD_NAME, `${MEDIA}2.jpg`],
  ])

  it('swaps names and a host that is in another file', () => {
    expect(
      rewriteSources([`export const media = '${WIX.slice(0, -1)}'`, `['c59019_bb~mv2.jpg', '${OLD_NAME}']`], copies)
    ).toEqual({ sources: [`export const media = '${MEDIA.slice(0, -1)}'`, `['1.jpg', '2.jpg']`] })
  })

  it.each([
    ['a name was not copied', [`'${WIX}'`, `['c59019_bb~mv2.jpg', 'c59019_zz~mv2.jpg']`]],
    ['the host is missing', [`['c59019_bb~mv2.jpg']`]],
    ['the code resizes through Wix', [`'${WIX}'`, "`${media}${file}/v1/fill/w_8,h_8/x.jpg`", `['c59019_bb~mv2.jpg']`]],
  ])('leaves the whole gallery alone when %s', (_, sources) => {
    const result = rewriteSources(sources, copies)

    expect(result.sources).toEqual(sources)
    expect(result.galleryNote).toContain('still load from Wix')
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

  it('still moves the pages when a gallery image fails', async () => {
    const dir = await writeSite()
    const fetchImpl = server((url) => url.includes('_bb'))

    const summary = await pushImages({ dir, projectRequestId: 'r1', rewrite: true, env, fetchImpl })

    expect(summary).toContain('Gallery photos still load from Wix')
    expect(await readFile(path.join(dir, 'src', 'gallery.ts'), 'utf-8')).toBe(GALLERY)
    expect(await readFile(path.join(dir, 'src', 'page.tsx'), 'utf-8')).toContain(MEDIA)
  })

  it('on a second run sends only what is left, and keeps the record of the first', async () => {
    const dir = await writeSite()
    await pushImages({ dir, projectRequestId: 'r1', rewrite: true, env, fetchImpl: server((url) => url.includes('old.test')) })
    const fetchImpl = server()

    await pushImages({ dir, projectRequestId: 'r1', rewrite: true, env, fetchImpl })

    const sent: { images: SentImage[] } = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))
    expect(sent.images.map(({ url }) => url)).toEqual(['https://old.test/pics/b.png?w=100'])
    const record: Record<string, string> = JSON.parse(await readFile(path.join(dir, 'site-images.json'), 'utf-8'))
    expect(Object.keys(record)).toHaveLength(4)
  })

  it('names the images it cannot move', async () => {
    const dir = await writeSite()
    await writeFile(path.join(dir, 'src', 'logo.tsx'), '<img src="https://old.test/logo.svg" /><img src="https://cdn.test/abc" />')

    const summary = await pushImages({ dir, projectRequestId: 'r1', dryRun: true, env, fetchImpl: server() })

    expect(summary).toContain('Not moved, copy these by hand:\nhttps://old.test/logo.svg\nhttps://cdn.test/abc')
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
