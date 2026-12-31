#!/usr/bin/env tsx
// Takes a generated site's photos off the client's old host. Downloads every remote photo in the
// source at web size, then points the source at the downloads: at <base-url>/<file> when the photos
// will be hosted somewhere else, or at the site's own public/images. Works for any site and any
// host. images.json lists each file with its old address and alt text, so other tools can import
// the folder. Safe to run again: it only downloads what is missing. --dry-run lists the photos.
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Command } from 'commander'
import { z } from 'zod'

export const LIST_FILE = 'images.json'
// Where photos go when they will be hosted outside the site
export const HOSTED_DIR = 'site-images'
const PUBLIC_DIR = path.join('public', 'images')
const PUBLIC_URL = '/images'
const CONCURRENCY = 8
const DOWNLOAD_TIMEOUT_MS = 60_000

const FILE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.css', '.json'])
const SKIPPED_DIRS = new Set(['node_modules', 'out', 'public', 'dist', HOSTED_DIR])
const SKIPPED_FILES = new Set([LIST_FILE, 'package.json', 'package-lock.json'])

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
// A name joined to a Wix resize path, which the copies don't have
const RESIZED_TEMPLATE = /\$\{[^}]*\}\/v1\/(?:fit|fill|crop)\//
// Images this command can't copy, so the summary can name them
const OTHER_IMAGE = /https?:\/\/[^\s"'`<>\\]+?\.(?:svg|avif)(?=["'`)\s?])|(?<=\bsrc=\{?["'`])https?:\/\/[^"'`]+(?=["'`])/gi
// The alt text right after an image: 'file', 'alt' or src: "file", alt: "alt" or src="file" alt="alt"
const FOLLOWING_ALT = /^["'`]\s*,?\s*(?:alt\s*[:=]\s*)?\{?(["'])((?:(?!\1).)+)\1/
const LOOKS_LIKE_IMAGE = new RegExp(`^https?:|${EXTENSION}$`, 'i')

export interface SiteImage {
  // The text in the source, replaced by the download's address
  token: string
  url: string
  alt?: string
}

const listSchema = z.array(z.object({ file: z.string(), source: z.string(), alt: z.string().optional() }))
export type ImageList = z.infer<typeof listSchema>

const isBareName = (token: string): boolean => !/^https?:/i.test(token)

const folderOf = (url: string): string => url.slice(0, url.lastIndexOf('/') + 1)

// Wix originals run to 20MB and no page needs that. PNGs barely compress, so they go smaller.
const downloadUrl = (token: string): string => {
  const wixPath = isBareName(token) ? token : /^https?:\/\/static\.wixstatic\.com\/media\/(.+)$/i.exec(token)?.[1]
  // JSX attributes can hold HTML entities
  if (!wixPath) return token.replaceAll('&amp;', '&')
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
      const alt = text && !LOOKS_LIKE_IMAGE.test(text) ? text : undefined
      const known = images.get(token)
      if (!known) images.set(token, { token, url: downloadUrl(token), ...(alt && { alt }) })
      else if (!known.alt && alt) known.alt = alt
    }
  }
  return [...images.values()]
}

const findSkipped = (sources: string[], ownFolders: ReadonlySet<string>): string[] => {
  const moved = new Set(findImages(sources).map(({ token }) => token))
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

  const missing = [...names].filter((name) => !copies.has(name))
  const leave = (reason: string): Rewrite => ({
    sources: rewritten,
    galleryNote: `Gallery photos still load from Wix: ${reason}`,
  })
  if (missing.length > 0) return leave(`${missing.length} of ${names.size} could not be copied (${missing.join(', ')})`)
  if (!sources.some((source) => source.match(WIX_HOST))) return leave('the Wix address they are joined to was not found')
  if (sources.some((source) => RESIZED_TEMPLATE.test(source))) return leave('the code adds a Wix resize path to their names')

  const folder = folderOf(copies.get(firstName) ?? '')
  return {
    sources: rewritten.map((source) =>
      source
        .replace(BARE_WIX_FILE, (name) => copies.get(name)?.slice(folder.length) ?? name)
        .replace(WIX_HOST, (_host, slash: string) => (slash ? folder : folder.slice(0, -1)))
    ),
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

const readList = async (file: string): Promise<ImageList> => {
  try {
    return listSchema.parse(JSON.parse(await readFile(file, 'utf-8')))
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return []
    throw err
  }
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
  const type = response.headers.get('content-type')?.split(';')[0] ?? ''
  const extension = FILE_EXTENSIONS[type]
  if (!extension) throw new Error(`not a photo (${type || 'no content type'})`)
  const bytes = new Uint8Array(await response.arrayBuffer())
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
  if (baseUrl !== undefined && !z.string().url().safeParse(baseUrl).success) {
    throw new Error('--base-url must be a full address, e.g. https://media.example.com/my-site')
  }
  const files = await Promise.all((await listSources(dir)).map(async (file) => ({ file, text: await readFile(file, 'utf-8') })))
  const sources = files.map(({ text }) => text)
  const address = `${(baseUrl ?? PUBLIC_URL).replace(/\/+$/, '')}/`
  const ownFolders = new Set([address])
  const images = findImages(sources, ownFolders)
  const skipped = findSkipped(sources, ownFolders)
  const skippedNote = skipped.length ? `\nNot moved, copy these by hand:\n${skipped.join('\n')}` : ''
  // Two sizes of one photo share a download
  const unique = [...new Map(images.map((image) => [image.url, image])).values()]
  if (unique.length === 0) return `No remote photos to collect in ${dir}${skippedNote}`
  if (dryRun) return `${[`${unique.length} photos would be downloaded:`, ...unique.map(({ url }) => url)].join('\n')}${skippedNote}`

  const folder = path.join(dir, baseUrl ? HOSTED_DIR : PUBLIC_DIR)
  // Not in public/, which is served to visitors
  const listPath = path.join(baseUrl ? folder : dir, LIST_FILE)
  await mkdir(folder, { recursive: true })
  const list = await readList(listPath)
  const downloaded = new Map(list.map(({ source, file }) => [source, file]))

  const queue = unique.filter(({ url }) => !downloaded.has(url))
  const failures: string[] = []
  const worker = async (): Promise<void> => {
    for (let image = queue.shift(); image; image = queue.shift()) {
      const { url, alt } = image
      try {
        const file = await download(url, folder, fetchImpl)
        downloaded.set(url, file)
        list.push({ file, source: url, ...(alt && { alt }) })
      } catch (err) {
        failures.push(`${url}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  await writeFile(listPath, `${JSON.stringify(list, null, 2)}\n`)

  // Failed photos keep their old address, so the site still shows them
  const copies = new Map(
    images.flatMap(({ token, url }) => {
      const file = downloaded.get(url)
      return file ? [[token, `${address}${file}`] as const] : []
    })
  )
  const result = rewriteSources(sources, copies)
  let changed = 0
  for (const [index, { file, text }] of files.entries()) {
    const next = result.sources[index]
    if (next === undefined || next === text) continue
    await writeFile(file, next)
    changed += 1
  }
  return [
    `${unique.length - failures.length} photos in ${folder}, ${failures.length} failed${failures.length ? `:\n${failures.join('\n')}` : ''}`,
    `${changed} files now use ${address}`,
    ...(baseUrl
      ? [`Upload the folder so its files load from ${address}, and allow that host in next.config if it lists image hosts.`]
      : []),
    ...(result.galleryNote ? [result.galleryNote] : []),
  ].join('\n') + skippedNote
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
