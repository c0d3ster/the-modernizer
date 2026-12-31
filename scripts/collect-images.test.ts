import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { collectImages, findImages, rewriteSources } from './collect-images.js'

const WIX = 'https://static.wixstatic.com/media/'
const FILE = 'c59019_aa~mv2.jpg'
const MEDIA = 'https://media.example.com/sites/r1/'

const PAGE = `<Image src="${WIX}${FILE}" alt="A kitchen" />\n<img src='https://old.test/pics/b.png?w=100' />`
const GALLERY = `const media = '${WIX}'\nconst files = [['c59019_bb~mv2.jpg', 'A porch'], ['c59019_cc~mv2_d_1_2.png']]`

const writeSite = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), 'collect-images-'))
  await mkdir(path.join(dir, 'src'))
  await writeFile(path.join(dir, 'src', 'page.tsx'), PAGE)
  await writeFile(path.join(dir, 'src', 'gallery.ts'), GALLERY)
  return dir
}

const host = (fail: (url: string) => boolean = () => false) =>
  vi.fn<typeof fetch>(async (input) => {
    const url = String(input)
    if (fail(url)) return new Response('gone', { status: 404 })
    // The type comes from the bytes: this server calls everything a download
    const head = url.includes('.png') ? '\x89PNG' : '\xff\xd8\xff'
    return new Response(Buffer.from(head + url, 'latin1'), { headers: { 'content-type': 'application/octet-stream' } })
  })

const read = (dir: string, ...file: string[]): Promise<string> => readFile(path.join(dir, ...file), 'utf-8')

describe('findImages', () => {
  it('finds full URLs and bare gallery names, with alt text, at web size', () => {
    expect(findImages([PAGE, GALLERY])).toEqual([
      { token: `${WIX}${FILE}`, url: `${WIX}${FILE}/v1/fit/w_2400,h_2400,q_85/${FILE}`, alt: 'A kitchen' },
      { token: 'https://old.test/pics/b.png?w=100', url: 'https://old.test/pics/b.png?w=100' },
      expect.objectContaining({ token: 'c59019_bb~mv2.jpg', alt: 'A porch' }),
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

  it('reads alt text from JSON keys, escapes and entities', () => {
    const alts = findImages([
      '{"src": "https://o.test/1.jpg", "alt": "Kitchen"}',
      '{"src": "https://o.test/2.jpg", "title": "x"}',
      String.raw`{ src: 'https://o.test/3.jpg', alt: 'Bob\'s kitchen' }`,
      '<img src="https://o.test/4.jpg" alt="Tom &amp; Co" />',
    ]).map(({ alt }) => alt)

    expect(alts).toEqual(['Kitchen', undefined, "Bob's kitchen", 'Tom & Co'])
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

  it('ignores a loader that resizes only Wix addresses', () => {
    const loader = "if (!src.includes('static.wixstatic.com')) return src\nreturn `${src}/v1/fit/w_8/image.jpg`"
    const result = rewriteSources([loader, `'${WIX}'`, `['c59019_bb~mv2.jpg']`], copies)

    expect(result).toEqual({ sources: [loader, `'${MEDIA}'`, `['1.jpg']`] })
  })

  it('swaps names and a host that is in another file', () => {
    expect(
      rewriteSources([`export const media = '${WIX.slice(0, -1)}'`, `['c59019_bb~mv2.jpg', '${OLD_NAME}']`], copies)
    ).toEqual({ sources: [`export const media = '${MEDIA.slice(0, -1)}'`, `['1.jpg', '2.jpg']`] })
  })

  it.each([
    ['a name was not copied', [`'${WIX}'`, `['c59019_bb~mv2.jpg', 'c59019_zz~mv2.jpg']`]],
    ['a name is a kind that cannot be copied', [`'${WIX}'`, `['c59019_bb~mv2.jpg', 'c59019_cc~mv2.svg']`]],
    ['the resize path is added with a plus', [`'${WIX}' + f + '/v1/fill/w_8,h_8/x.jpg'`, `['c59019_bb~mv2.jpg']`]],
    ['the host is missing', [`['c59019_bb~mv2.jpg']`]],
    ['the code resizes through Wix', [`'${WIX}'`, "`${media}${file}/v1/fill/w_8,h_8/x.jpg`", `['c59019_bb~mv2.jpg']`]],
  ])('leaves the whole gallery alone when %s', (_, sources) => {
    const result = rewriteSources(sources, copies)

    expect(result.sources).toEqual(sources)
    expect(result.galleryNote).toContain('still load from Wix')
  })
})

describe('collectImages', () => {
  it("downloads the photos into the site's own public folder by default", async () => {
    const dir = await writeSite()

    await collectImages({ dir, fetchImpl: host() })

    const files = await readdir(path.join(dir, 'public', 'images'))
    expect(files).toHaveLength(4)
    const page = await read(dir, 'src', 'page.tsx')
    expect(page).toMatch(/src="\/images\/c59019-aa-[0-9a-f]{8}\.jpg" alt="A kitchen"/)
    expect(files).toContain(/\/images\/(b-[0-9a-f]{8}\.png)/.exec(page)?.[1])
    expect(await read(dir, 'src', 'gallery.ts')).toMatch(/^const media = '\/images\/'\nconst files = \[\['c59019-bb-[0-9a-f]{8}\.jpg'/)
  })

  it('points at another host, and lists the files for whoever uploads them', async () => {
    const dir = await writeSite()

    await collectImages({ dir, baseUrl: MEDIA, fetchImpl: host() })

    expect(await read(dir, 'src', 'page.tsx')).toContain(`src="${MEDIA}c59019-aa-`)
    const list: unknown[] = JSON.parse(await read(dir, 'site-images', 'images.json'))
    expect(list).toHaveLength(4)
    expect(list).toContainEqual({
      file: expect.stringMatching(/^c59019-bb-/),
      source: expect.stringContaining('c59019_bb~mv2.jpg'),
      alt: 'A porch',
    })
  })

  it('keeps the old address of a failed photo, and gets only that one next time', async () => {
    const dir = await writeSite()
    const summary = await collectImages({ dir, fetchImpl: host((url) => url.includes('old.test')) })

    expect(summary).toContain('1 failed')
    expect(await read(dir, 'src', 'page.tsx')).toContain('https://old.test/pics/b.png?w=100')

    const fetchImpl = host()
    await collectImages({ dir, fetchImpl })

    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(await read(dir, 'src', 'page.tsx')).not.toContain('https://')
    expect(JSON.parse(await read(dir, 'collected-images.json'))).toHaveLength(4)
  })

  it('still moves the pages when a gallery photo fails', async () => {
    const dir = await writeSite()

    const summary = await collectImages({ dir, fetchImpl: host((url) => url.includes('_bb')) })

    expect(summary).toContain('Gallery photos still load from Wix')
    expect(await read(dir, 'src', 'gallery.ts')).toBe(GALLERY)
    expect(await read(dir, 'src', 'page.tsx')).toContain('/images/')
  })

  it('downloads nothing on a dry run, and names the images it cannot move', async () => {
    const dir = await writeSite()
    await writeFile(path.join(dir, 'src', 'logo.tsx'), '<img src="https://old.test/logo.svg" /><img src="https://cdn.test/abc" />\nconst p = "https://old.test/photo(1).jpg"')
    const fetchImpl = host()

    const summary = await collectImages({ dir, dryRun: true, fetchImpl })

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(summary).toContain('4 photos')
    expect(summary).toContain('Not moved, copy these by hand:\nhttps://old.test/logo.svg\nhttps://cdn.test/abc\nhttps://old.test/photo(1).jpg')
  })

  it.each(['media', 'localhost:3000/x'])('rejects %s as a base url', async (baseUrl) => {
    await expect(collectImages({ dir: await writeSite(), baseUrl })).rejects.toThrow('full address')
  })

  it('moves everything when the photos get a different home', async () => {
    const dir = await writeSite()
    await collectImages({ dir, fetchImpl: host() })
    await collectImages({ dir, baseUrl: 'https://wrong.test/x', fetchImpl: host() })
    const fetchImpl = host()

    await collectImages({ dir, baseUrl: MEDIA, fetchImpl })

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await read(dir, 'src', 'page.tsx')).toContain(`src="${MEDIA}c59019-aa-`)
    expect(await read(dir, 'src', 'gallery.ts')).toContain(`const media = '${MEDIA}'`)
    expect(await readdir(path.join(dir, 'site-images'))).toHaveLength(5)
  })

  it('downloads again when the files are gone', async () => {
    const dir = await writeSite()
    await collectImages({ dir, fetchImpl: host() })
    await rm(path.join(dir, 'public'), { recursive: true })

    await collectImages({ dir, fetchImpl: host() })

    expect(await readdir(path.join(dir, 'public', 'images'))).toHaveLength(4)
  })
})
