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
const IMAGE_URL = /https?:\/\/[^\s"'`<>()\\]+?\.(?:jpe?g|png|webp|gif)(?:[/?][^\s"'`<>()\\]*)?(?=["'`)\s])/gi
// Generated galleries can keep only the file name and add the host in code
const BARE_WIX_FILE = /(?<=["'`])[\w.-]+~mv2[\w.-]*\.(?:jpe?g|png|webp|gif)(?=["'`])/gi
// The alt text right after an image: 'file', 'alt' or src: "file", alt: "alt" or src="file" alt="alt"
const FOLLOWING_ALT = /^["'`]\s*,?\s*(?:alt\s*[:=]\s*)?\{?(["'])((?:(?!\1).)+)\1/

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

// Wix originals run to 20MB and c0d3ster takes up to 5MB. PNGs barely compress, so they go smaller.
const downloadUrl = (token: string): string => {
  const wixFile = token.startsWith('http') ? token.split(WIX_MEDIA)[1]?.split(/[/?]/)[0] : token
  if (!wixFile) return token
  const size = /\.png$/i.test(wixFile) ? 1600 : 2400
  return `${WIX_MEDIA}${wixFile}/v1/fit/w_${size},h_${size},q_85/${wixFile}`
}

export const findImages = (sources: string[]): SiteImage[] => {
  const images = new Map<string, SiteImage>()
  for (const source of sources) {
    for (const match of [...source.matchAll(IMAGE_URL), ...source.matchAll(BARE_WIX_FILE)]) {
      const [token] = match
      const caption = FOLLOWING_ALT.exec(source.slice(match.index + token.length))?.[2]
      const known = images.get(token)
      if (!known) images.set(token, { token, url: downloadUrl(token), ...(caption && { caption }) })
      else if (!known.caption && caption) known.caption = caption
    }
  }
  return [...images.values()]
}

export const rewriteSource = (source: string, copies: ReadonlyMap<string, string>): string => {
  // One pass, so a replacement is never matched again
  const swapped = source.replace(IMAGE_URL, (token) => copies.get(token) ?? token)
  let folder: string | undefined
  const renamed = swapped.replace(BARE_WIX_FILE, (token) => {
    const copy = copies.get(token)
    if (!copy) return token
    folder = copy.slice(0, copy.lastIndexOf('/') + 1)
    return copy.slice(folder.length)
  })
  // The host those bare names are joined to
  return folder ? renamed.replace(/https:\/\/static\.wixstatic\.com\/media\/(?=["'`$])/g, folder) : renamed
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
  const images = findImages(files.map(({ text }) => text))
  // Two sizes of one photo share a download
  const unique = [...new Map(images.map((image) => [image.url, image])).values()]
  if (unique.length === 0) return `No remote images in ${dir}`
  if (dryRun) return [`${unique.length} images would be sent:`, ...unique.map(({ url }) => url)].join('\n')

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

  await writeFile(path.join(dir, RESULTS_FILE), `${JSON.stringify(Object.fromEntries(copies), null, 2)}\n`)
  const summary = `${copies.size} images copied, ${failures.length} failed${failures.length ? `:\n${failures.join('\n')}` : ''}`
  if (!rewrite) return summary

  // Failed images keep their old address, so the site still shows them
  const byToken = new Map(
    images.flatMap(({ token: text, url }) => {
      const copy = copies.get(url)
      return copy ? [[text, copy] as const] : []
    })
  )
  // Bare names and their host change together, so one failure would break the rest
  const failedBareName = images.some(({ token: text, url }) => !text.startsWith('http') && !copies.has(url))
  if (failedBareName) throw new Error(`${summary}\nNothing was rewritten: a gallery image failed. Run it again.`)

  let changed = 0
  for (const { file, text } of files) {
    const next = rewriteSource(text, byToken)
    if (next === text) continue
    await writeFile(file, next)
    changed += 1
  }
  return `${summary}\n${changed} files now use the copies. Allow the new host in next.config if it lists image hosts.`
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
