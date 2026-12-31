#!/usr/bin/env tsx
// Moves a generated site's photos off the client's old host: sends every image URL in the site's
// source to <C0D3STER_URL>/api/site-images, which copies them into c0d3ster's public bucket, then
// with --rewrite points the source at the copies. Safe to run again: c0d3ster returns the first
// copy of an image it already has. --dry-run only lists what would be sent.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Command } from 'commander'
import { z } from 'zod'

export const IMAGES_ENDPOINT = '/api/site-images'
export const RESULTS_FILE = 'site-images.json'
export const BATCH_SIZE = 10
const PUSH_TIMEOUT_MS = 90_000

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.css', '.json'])
const SKIPPED_DIRS = new Set(['node_modules', 'out', 'public', 'dist'])
const SKIPPED_FILES = new Set([RESULTS_FILE, 'package.json', 'package-lock.json'])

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
  // The text in the source, replaced by the copy's address
  token: string
  url: string
  caption?: string
}

const resultSchema = z.object({
  url: z.string(),
  publicUrl: z.string().url().optional(),
  error: z.string().optional(),
})
const responseSchema = z.object({ results: z.array(resultSchema) })
const savedSchema = z.record(z.string(), z.string())

const isBareName = (token: string): boolean => !/^https?:/i.test(token)

const folderOf = (url: string): string => url.slice(0, url.lastIndexOf('/') + 1)

// Wix originals run to 20MB and c0d3ster takes up to 5MB. PNGs barely compress, so they go smaller.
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
      const caption = text && !LOOKS_LIKE_IMAGE.test(text) ? text : undefined
      const known = images.get(token)
      if (!known) images.set(token, { token, url: downloadUrl(token), ...(caption && { caption }) })
      else if (!known.caption && caption) known.caption = caption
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

const readSaved = async (file: string): Promise<Record<string, string>> => {
  try {
    return savedSchema.parse(JSON.parse(await readFile(file, 'utf-8')))
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return {}
    throw err
  }
}

interface PushImagesOptions {
  dir: string
  projectRequestId: string
  dryRun?: boolean
  rewrite?: boolean
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
}

export const pushImages = async ({
  dir,
  projectRequestId,
  dryRun = false,
  rewrite = false,
  env = process.env,
  fetchImpl = fetch,
}: PushImagesOptions): Promise<string> => {
  const files = await Promise.all((await listSources(dir)).map(async (file) => ({ file, text: await readFile(file, 'utf-8') })))
  const sources = files.map(({ text }) => text)
  const resultsPath = path.join(dir, RESULTS_FILE)
  const saved = await readSaved(resultsPath)
  const ownFolders = new Set(Object.values(saved).map(folderOf))
  const images = findImages(sources, ownFolders)
  const skipped = findSkipped(sources, ownFolders)
  const skippedNote = skipped.length ? `\nNot moved, copy these by hand:\n${skipped.join('\n')}` : ''
  // Two sizes of one photo share a download
  const unique = [...new Map(images.map((image) => [image.url, image])).values()]
  if (unique.length === 0) return `No remote images to copy in ${dir}${skippedNote}`
  if (dryRun) return `${[`${unique.length} images would be sent:`, ...unique.map(({ url }) => url)].join('\n')}${skippedNote}`

  const baseUrl = env['C0D3STER_URL']
  const token = env['DISCOVERY_INGEST_TOKEN']
  if (!baseUrl || !token) {
    throw new Error('C0D3STER_URL and DISCOVERY_INGEST_TOKEN must be set (repo-root .env), or pass --dry-run')
  }

  const copies = new Map<string, string>()
  const failures: string[] = []
  for (let start = 0; start < unique.length; start += BATCH_SIZE) {
    const batch = unique.slice(start, start + BATCH_SIZE)
    const response = await fetchImpl(new URL(IMAGES_ENDPOINT, baseUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        projectRequestId,
        images: batch.map(({ url, caption }) => ({ url, ...(caption && { caption: caption.slice(0, 500) }) })),
      }),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    })
    if (!response.ok) {
      throw new Error(
        `c0d3ster returned ${response.status} after ${copies.size} images: ${(await response.text()).slice(0, 300)}. Run it again to continue.`
      )
    }
    for (const { url, publicUrl, error } of responseSchema.parse(await response.json()).results) {
      if (publicUrl) copies.set(url, publicUrl)
      else failures.push(`${url}: ${error ?? 'no address returned'}`)
    }
    console.log(`${Math.min(start + BATCH_SIZE, unique.length)}/${unique.length}`)
  }

  // Kept across runs: after a rewrite this is the only record of the old addresses
  await writeFile(resultsPath, `${JSON.stringify({ ...saved, ...Object.fromEntries(copies) }, null, 2)}\n`)
  const summary = `${copies.size} images copied, ${failures.length} failed${failures.length ? `:\n${failures.join('\n')}` : ''}${skippedNote}`
  if (!rewrite) return summary

  // Failed images keep their old address, so the site still shows them
  const byToken = new Map(
    images.flatMap(({ token: text, url }) => {
      const copy = copies.get(url)
      return copy ? [[text, copy] as const] : []
    })
  )
  const result = rewriteSources(sources, byToken)
  let changed = 0
  for (const [index, { file, text }] of files.entries()) {
    const next = result.sources[index]
    if (next === undefined || next === text) continue
    await writeFile(file, next)
    changed += 1
  }
  return [
    summary,
    `${changed} files now use the copies. Allow the new host in next.config if it lists image hosts.`,
    ...(result.galleryNote ? [result.galleryNote] : []),
  ].join('\n')
}

const program = new Command()
  .name('push-images')
  .description("Copy a generated site's photos into c0d3ster")
  .argument('<dir>', 'Generated site folder, e.g. .generated/rogue/claude')
  .requiredOption('--request <id>', 'c0d3ster project request id')
  .option('--rewrite', 'Point the source at the copies')
  .option('--dry-run', 'List the images without sending them')
  .action(async (dir: string, options: { request: string; rewrite?: boolean; dryRun?: boolean }) => {
    try {
      const { request, rewrite, dryRun } = options
      console.log(await pushImages({ dir, projectRequestId: request, rewrite, dryRun }))
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    }
  })

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await program.parseAsync()
}
