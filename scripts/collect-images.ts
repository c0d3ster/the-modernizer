#!/usr/bin/env tsx
// Takes a generated site's photos off the client's old host. Downloads every remote photo in the
// source at web size, then points the source at the downloads: at <base-url>/<file> when the photos
// will be hosted somewhere else, or at the site's own public/images. Works for any site and any
// host. A hosted folder gets an images.json with each file's old address and alt text, so other
// tools can import it. Safe to run again: it only downloads what is missing. --dry-run lists the photos.
import { createHash } from 'node:crypto'
import { access, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Command } from 'commander'
import { z } from 'zod'

export const LIST_FILE = 'images.json'
// What this command has downloaded, kept in the site folder between runs
export const STATE_FILE = 'collected-images.json'
// Where photos go when they will be hosted outside the site
export const HOSTED_DIR = 'site-images'
const PUBLIC_DIR = path.join('public', 'images')
const PUBLIC_URL = '/images'
const CONCURRENCY = 8
const DOWNLOAD_TIMEOUT_MS = 60_000

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.css',
  '.scss',
  '.json',
  '.html',
  '.md',
  '.mdx',
])
const SKIPPED_DIRS = new Set(['node_modules', 'out', 'public', 'dist', HOSTED_DIR])
const SKIPPED_FILES = new Set([STATE_FILE, 'package.json', 'package-lock.json'])

const WIX_MEDIA = 'https://static.wixstatic.com/media/'
const EXTENSION = String.raw`\.(?:jpe?g|png|webp|gif)`
// No $ or braces: an address built from a template isn't one image
const IMAGE_URL = new RegExp(String.raw`https?:\/\/[^\s"'\`<>()\\\${}]+?${EXTENSION}(?:[/?][^\s"'\`<>()\\\${}]*)?(?=["'\`)\s])`, 'gi')
// Generated galleries can keep only the file name and add the host in code. Wix names are 32 hex
// characters, usually with an owner id before and ~mv2 after.
const BARE_WIX_FILE = new RegExp(
  String.raw`(?<=["'\`])(?:[\w-]+~mv2[\w.-]*|(?:[0-9a-f]{6}_)?[0-9a-f]{32})${EXTENSION}(?=["'\`])`,
  'gi'
)
// The host those names are joined to, with or without its last slash
const WIX_HOST = /https?:\/\/static\.wixstatic\.com\/media(\/?)(?=["'`]|\$\{)/g
// Any Wix file name that isn't part of an address, including kinds this command can't copy
const ANY_WIX_NAME = /(?<=["'`])[\w.-]+~mv2[^"'`\s]*(?=["'`])/g
// A name joined to a Wix resize path, which the copies don't have
const RESIZE_PATH = /(?:\}|["'`])\/v1\/(?:fit|fill|crop)\//
// Code that checks for a Wix address first, like an image loader, leaves the copies alone
const WIX_ONLY_CODE = /\b(?:includes|startsWith)\(\s*["'`][^"'`]*wixstatic/
// Images this command can't copy, so the summary can name them
const OTHER_IMAGE =
  /(?<=["'`(])https?:\/\/[^"'`\n]+?\.(?:jpe?g|png|webp|gif|svg|avif)\b[^"'`\n]*?(?=["'`]|\)\s*[;}])|(?<=\bsrc=\{?["'`])https?:\/\/[^"'`]+(?=["'`])/gi
// The alt text right after an image: 'file', 'alt' or src: "file", alt: "alt" or "src": "file", "alt": "alt"
const FOLLOWING_ALT = /^["'`]\s*,?\s*(?:["']?alt["']?\s*[:=]\s*)?\{?(["'])((?:\\.|(?!\1).)+)\1(?!\s*:)/
const LOOKS_LIKE_IMAGE = new RegExp(`^https?:|${EXTENSION}$`, 'i')

export interface SiteImage {
  // The text in the source, replaced by the download's address
  token: string
  url: string
  alt?: string
}

// url: the address the site was last pointed at for this photo
const stateSchema = z.array(
  z.object({ file: z.string(), source: z.string(), alt: z.string().optional(), url: z.string() })
)
type State = z.infer<typeof stateSchema>

const decodeEntities = (text: string): string =>
  text.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&apos;', "'").replaceAll('&amp;', '&')

const isBareName = (token: string): boolean => !/^https?:/i.test(token)

const folderOf = (url: string): string => url.slice(0, url.lastIndexOf('/') + 1)

// Wix originals run to 20MB and no page needs that. PNGs barely compress, so they go smaller.
const downloadUrl = (token: string): string => {
  const wixPath = isBareName(token) ? token : /^https?:\/\/static\.wixstatic\.com\/media\/(.+)$/i.exec(token)?.[1]
  // JSX attributes can hold HTML entities
  if (!wixPath) return decodeEntities(token)
  const file = wixPath.split(/[/?]/)[0] ?? wixPath
  const crop = /\/v1\/(crop\/[^/]+\/)/.exec(wixPath)?.[1] ?? ''
  const size = /\.png$/i.test(file) ? 1600 : 2400
  return `${WIX_MEDIA}${file}/v1/${crop}fit/w_${size},h_${size},q_85/${file}`
}

// ownFolders: where earlier copies live, so a second run doesn't copy the copies
export const findImages = (sources: string[], ownFolders: ReadonlySet<string> = new Set()): SiteImage[] => {
  const images = new Map<string, SiteImage>()
  for (const source of sources) {
    for (const match of [...source.matchAll(IMAGE_URL), ...source.matchAll(BARE_WIX_FILE)]) {
      const [token] = match
      if (ownFolders.has(folderOf(token))) continue
      const text = FOLLOWING_ALT.exec(source.slice(match.index + token.length))?.[2]
      const alt =
        text && !LOOKS_LIKE_IMAGE.test(text) ? decodeEntities(text.replace(/\\(.)/g, '$1')) : undefined
      const known = images.get(token)
      if (!known) images.set(token, { token, url: downloadUrl(token), ...(alt && { alt }) })
      else if (!known.alt && alt) known.alt = alt
    }
  }
  return [...images.values()]
}

const findSkipped = (sources: string[], images: SiteImage[], ownFolders: ReadonlySet<string>): string[] => {
  const moved = new Set(images.map(({ token }) => token))
  const others = sources.flatMap((source) => [...source.matchAll(OTHER_IMAGE)].map(([url]) => url))
  return [...new Set(others)].filter((url) => !moved.has(url) && !ownFolders.has(folderOf(url)))
}

interface Rewrite {
  sources: string[]
  // Why the bare gallery names were left on the old host
  galleryNote?: string
}

/**
 * Points every source at the copies. Bare names only work together with the host they are joined
 * to, which can be in another file, so the names and the host change across the site or not at all.
 */
export const rewriteSources = (sources: string[], copies: ReadonlyMap<string, string>): Rewrite => {
  const rewritten = sources.map((source) => source.replace(IMAGE_URL, (token) => copies.get(token) ?? token))
  const names = new Set(sources.flatMap((source) => [...source.matchAll(BARE_WIX_FILE)].map(([name]) => name)))
  const [firstName] = names
  if (!firstName) return { sources: rewritten }

  const allNames = new Set(sources.flatMap((source) => [...source.matchAll(ANY_WIX_NAME)].map(([name]) => name)))
  const missing = [...new Set([...names, ...allNames])].filter((name) => !copies.has(name))
  const leave = (reason: string): Rewrite => ({
    sources: rewritten,
    galleryNote: `Gallery photos still load from Wix: ${reason}`,
  })
  if (missing.length > 0) return leave(`${missing.length} could not be copied (${missing.join(', ')})`)
  const isGalleryCode = (source: string): boolean => !WIX_ONLY_CODE.test(source)
  const galleryCode = sources.filter(isGalleryCode)
  if (!galleryCode.some((source) => source.match(WIX_HOST))) return leave('the Wix address they are joined to was not found')
  if (galleryCode.some((source) => RESIZE_PATH.test(source))) return leave('the code adds a Wix resize path to their names')

  const folder = folderOf(copies.get(firstName) ?? '')
  return {
    sources: rewritten.map((source) => {
      const named = source.replace(BARE_WIX_FILE, (name) => copies.get(name)?.slice(folder.length) ?? name)
      if (!isGalleryCode(source)) return named
      return named.replace(WIX_HOST, (_host, slash: string) => (slash ? folder : folder.slice(0, -1)))
    }),
  }
}

const listSources = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        return entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name) ? [] : listSources(full)
      }
      return SOURCE_EXTENSIONS.has(path.extname(entry.name)) && !SKIPPED_FILES.has(entry.name) ? [full] : []
    })
  )
  return nested.flat()
}

const exists = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false
  )

const readState = async (file: string): Promise<State> =>
  (await exists(file)) ? stateSchema.parse(JSON.parse(await readFile(file, 'utf-8'))) : []

// From the first bytes, since old servers mislabel files
const photoExtension = (bytes: Uint8Array): string | null => {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1')
  if (head.startsWith('\xff\xd8\xff')) return 'jpg'
  if (head.startsWith('\x89PNG')) return 'png'
  if (head.startsWith('GIF8')) return 'gif'
  return head.startsWith('RIFF') && head.endsWith('WEBP') ? 'webp' : null
}

// Points the source from where an earlier run put the photos to where they go now
const moveAddress = (source: string, state: State, address: string): string => {
  const moved = state.reduce((text, { url, file }) => text.replaceAll(url, `${address}${file}`), source)
  const oldFolders = new Set(state.map(({ url }) => folderOf(url)).filter((folder) => folder !== address))
  // A gallery keeps the folder in a string of its own
  return [...oldFolders].reduce(
    (text, folder) =>
      ["'", '"', '`'].reduce(
        (quoted, quote) =>
          quoted
            .replaceAll(`${quote}${folder}${quote}`, `${quote}${address}${quote}`)
            .replaceAll(`${quote}${folder.slice(0, -1)}${quote}`, `${quote}${address.slice(0, -1)}${quote}`),
        text
      ),
    moved
  )
}

const slug = (url: string): string => {
  const name = new URL(url).pathname.split('/').pop() ?? ''
  return (
    name
      .replace(/~mv2|\.[a-z]+$/gi, '')
      .replace(/%[0-9a-f]{2}|[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 60) || 'image'
  )
}

// The bytes are part of the name, so a changed photo gets a new address and can be cached for good
const download = async (url: string, folder: string, fetchImpl: typeof fetch): Promise<string> => {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`status ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const extension = photoExtension(bytes)
  if (!extension) throw new Error('not a JPG, PNG, WebP or GIF')
  const file = `${slug(url)}-${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.${extension}`
  await writeFile(path.join(folder, file), bytes)
  return file
}

interface CollectImagesOptions {
  dir: string
  baseUrl?: string
  dryRun?: boolean
  fetchImpl?: typeof fetch
}

export const collectImages = async ({
  dir,
  baseUrl,
  dryRun = false,
  fetchImpl = fetch,
}: CollectImagesOptions): Promise<string> => {
  if (baseUrl !== undefined && !/^https?:\/\/[^\s/]+/i.test(baseUrl)) {
    throw new Error('--base-url must be a full address, e.g. https://media.example.com/my-site')
  }
  const address = `${(baseUrl ?? PUBLIC_URL).replace(/\/+$/, '')}/`
  const statePath = path.join(dir, STATE_FILE)
  const state = await readState(statePath)
  const files = await Promise.all((await listSources(dir)).map(async (file) => ({ file, text: await readFile(file, 'utf-8') })))
  const sources = files.map(({ text }) => moveAddress(text, state, address))
  const ownFolders = new Set([address])
  const images = findImages(sources, ownFolders)
  const skipped = findSkipped(sources, images, ownFolders)
  const skippedNote = skipped.length ? `\nNot moved, copy these by hand:\n${skipped.join('\n')}` : ''

  const folder = path.join(dir, baseUrl ? HOSTED_DIR : PUBLIC_DIR)
  const kept = await Promise.all(state.map(async (entry) => ((await exists(path.join(folder, entry.file))) ? [entry] : [])))
  const downloaded = new Map(kept.flat().map((entry) => [entry.source, entry]))
  // Everything the site uses: photos from earlier runs, then new ones. Two sizes of one photo
  // share a download, and the first alt text wins.
  const wanted = new Map(state.map(({ source, alt }) => [source, alt]))
  for (const { url, alt } of images) wanted.set(url, wanted.get(url) ?? alt)
  const queue = [...wanted].filter(([url]) => !downloaded.has(url))
  if (dryRun) return `${[`${queue.length} photos would be downloaded:`, ...queue.map(([url]) => url)].join('\n')}${skippedNote}`
  if (wanted.size === 0) return `No remote photos to collect in ${dir}${skippedNote}`

  await mkdir(folder, { recursive: true })
  const failures: string[] = []
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [source, alt] = next
      try {
        const file = await download(source, folder, fetchImpl)
        downloaded.set(source, { file, source, url: `${address}${file}`, ...(alt && { alt }) })
      } catch (err) {
        failures.push(`${source}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  // Failed photos keep their old address, so the site still shows them
  const copies = new Map(
    images.flatMap(({ token, url }) => {
      const entry = downloaded.get(url)
      return entry ? [[token, `${address}${entry.file}`] as const] : []
    })
  )
  const result = rewriteSources(sources, copies)
  const changed = files.flatMap(({ file, text }, index) => {
    const next = result.sources[index]
    return next === undefined || next === text ? [] : [{ file, next }]
  })
  // Written beside the originals first, so a full disk or locked file can't leave half a gallery
  await Promise.all(changed.map(({ file, next }) => writeFile(`${file}.tmp`, next)))
  await Promise.all(changed.map(({ file }) => rename(`${file}.tmp`, file)))

  const list = [...downloaded.values()].map((entry) => ({ ...entry, url: `${address}${entry.file}` }))
  await writeFile(statePath, `${JSON.stringify(list, null, 2)}\n`)
  if (baseUrl) {
    const published = list.map(({ file, source, alt }) => ({ file, source, ...(alt && { alt }) }))
    await writeFile(path.join(folder, LIST_FILE), `${JSON.stringify(published, null, 2)}\n`)
  }

  const notes = [
    `${downloaded.size} photos in ${folder}, ${failures.length} failed${failures.length ? `:\n${failures.join('\n')}` : ''}`,
    `${changed.length} files changed. Photos now load from ${address}`,
  ]
  if (baseUrl) {
    notes.push('Upload the folder there, and allow that host in next.config if it lists image hosts.')
  } else if (files.some(({ file, text }) => path.basename(file).startsWith('next.config') && text.includes('basePath'))) {
    notes.push('This site can be built under a base path: check any plain <img> tags and CSS images there.')
  }
  if (result.galleryNote) notes.push(result.galleryNote)
  return notes.join('\n') + skippedNote
}

const program = new Command()
  .name('collect-images')
  .description("Download a generated site's photos and point its source at them")
  .argument('<dir>', 'Generated site folder, e.g. .generated/rogue/claude')
  .option('--base-url <url>', "Where the photos will be hosted (default: the site's own public/images)")
  .option('--dry-run', 'List the photos without downloading them')
  .action(async (dir: string, options: { baseUrl?: string; dryRun?: boolean }) => {
    try {
      console.log(await collectImages({ dir, ...options }))
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    }
  })

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await program.parseAsync()
}
