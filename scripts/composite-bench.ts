#!/usr/bin/env tsx
// Builds real composite scores for the hand-rated Winchester bench: visual points from a saved
// visual eval, plus a live static v2 fetch and live PSI, combined with computeFinalScore. Saves
// per-site results so the band analysis can be rerun without refetching; sites already saved
// with PSI are skipped unless --refresh is passed.
//
// Usage: node --env-file=.env --import tsx scripts/composite-bench.ts \
//   --rating leads/winchester-test-three-verticals/rating --visual visual-eval-sonnet-v4-verify3.json
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Command } from 'commander'
import { z } from 'zod'
import { computeFinalScore, computeStaticV2, fetchPsiScore } from '@modernizer/discovery'
import type { PsiScoreResult } from '@modernizer/discovery'

const USER_AGENT = 'Mozilla/5.0 (compatible; ModernizerDiscoveryCli/1.0)'

const MeasuredSchema = z.object({
  items: z.array(z.object({ name: z.string(), inspection: z.object({ url: z.string(), finalUrl: z.string().optional() }) })),
})

const VisualEvalSchema = z.object({
  sites: z.array(
    z.object({
      name: z.string(),
      human: z.object({ overall: z.number(), pitch: z.enum(['yes', 'maybe', 'no']) }),
      model: z.object({ points: z.number().nullable().optional(), unassessable: z.boolean().optional() }).nullable(),
    })
  ),
})

const PsiSchema = z.object({
  performance: z.number(),
  seo: z.number(),
  accessibility: z.number(),
  score: z.number(),
  bestPractices: z.number().nullable(),
  code: z.number().nullable(),
})

const BenchSiteSchema = z.object({
  name: z.string(),
  url: z.string(),
  finalUrl: z.string().nullable(),
  humanPitch: z.enum(['yes', 'maybe', 'no']),
  humanOverall: z.number(),
  visual: z.number().nullable(),
  staticV2: z.object({ score: z.number(), copyrightYearsBehind: z.number().nullable(), noSrcset: z.boolean(), inlineStyles: z.number() }).nullable(),
  psi: PsiSchema.nullable(),
  composite: z.number().nullable(),
  missing: z.array(z.string()),
  browserUa: z.boolean().optional(),
  error: z.string().optional(),
  fetchedAt: z.string(),
})

export type BenchSite = z.infer<typeof BenchSiteSchema>

export const BenchFileSchema = z.object({ visualSource: z.string(), builtAt: z.string(), sites: z.array(BenchSiteSchema) })

// Some WAFs drop the bot user agent (and a bare Chrome UA without Chrome's other headers); discover
// retries those in a browser, and a plain Mozilla UA gets through here
const BROWSER_USER_AGENT = 'Mozilla/5.0'

const fetchHtml = async (url: string, userAgent = USER_AGENT): Promise<{ html: string; finalUrl: string }> => {
  const res = await fetch(url, { headers: { 'user-agent': userAgent }, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { html: await res.text(), finalUrl: res.url || url }
}

// Same order as the discovery CLI: https first, http only when https fails below HTTP level
const fetchWithFallback = async (url: string): Promise<{ html: string; finalUrl: string; browserUa: boolean }> => {
  const https = url.replace(/^http:\/\//i, 'https://')
  try {
    return { ...(await fetchHtml(https)), browserUa: false }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('HTTP ')) throw err
    try {
      return { ...(await fetchHtml(https.replace(/^https:\/\//i, 'http://'))), browserUa: false }
    } catch {
      return { ...(await fetchHtml(https, BROWSER_USER_AGENT)), browserUa: true }
    }
  }
}

const fetchPsiWithRetry = async (url: string, tries: number): Promise<PsiScoreResult | null> => {
  for (let i = 0; i < tries; i++) {
    const psi = await fetchPsiScore(url)
    if (psi) return psi
  }
  return null
}

const mapLimit = async <T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

const main = async (): Promise<void> => {
  const opts = new Command()
    .requiredOption('--rating <dir>', 'rating folder')
    .requiredOption('--visual <file>', 'visual eval json inside the rating folder')
    .option('--out <file>', 'output file inside the rating folder', 'composite-bench.json')
    .option('--concurrency <n>', 'sites at once', (v) => Number(v), 4)
    .option('--refresh', 'refetch sites that already have PSI', false)
    .parse()
    .opts<{ rating: string; visual: string; out: string; concurrency: number; refresh: boolean }>()

  if (!process.env['PSI_API_KEY']) throw new Error('PSI_API_KEY is not set')
  const measured = MeasuredSchema.parse(JSON.parse(await readFile(path.join(opts.rating, 'visual-eval-measured.json'), 'utf8')))
  const visual = VisualEvalSchema.parse(JSON.parse(await readFile(path.join(opts.rating, opts.visual), 'utf8')))
  const outPath = path.join(opts.rating, opts.out)

  const previous = new Map<string, BenchSite>()
  try {
    const saved = BenchFileSchema.parse(JSON.parse(await readFile(outPath, 'utf8')))
    for (const s of saved.sites) if (s.psi && !opts.refresh) previous.set(s.name, s)
  } catch {
    // no saved run yet
  }

  const byName = new Map(visual.sites.map((s) => [s.name, s]))
  const results = await mapLimit(measured.items, opts.concurrency, async (item): Promise<BenchSite> => {
    const cached = previous.get(item.name)
    if (cached) return cached
    const rated = byName.get(item.name)
    if (!rated) throw new Error(`no visual eval entry for ${item.name}`)
    const visualPoints = rated.model && !rated.model.unassessable ? (rated.model.points ?? null) : null
    const base = { name: item.name, url: item.inspection.url, humanPitch: rated.human.pitch, humanOverall: rated.human.overall, visual: visualPoints, fetchedAt: new Date().toISOString() }
    try {
      const { html, finalUrl, browserUa } = await fetchWithFallback(item.inspection.url)
      const staticV2 = computeStaticV2({ html })
      const psi = await fetchPsiWithRetry(finalUrl, 3)
      const final = computeFinalScore({ visual: visualPoints, staticScore: staticV2.score, psiScore: psi })
      process.stdout.write(`${final.score.toFixed(1).padStart(5)}  ${rated.human.pitch.padEnd(5)} ${item.name}${psi ? '' : '  (no PSI)'}\n`)
      return { ...base, finalUrl, staticV2, psi, composite: final.score, missing: final.missing, browserUa }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      process.stdout.write(`  ERR  ${rated.human.pitch.padEnd(5)} ${item.name}: ${message}\n`)
      return { ...base, finalUrl: null, staticV2: null, psi: null, composite: null, missing: [], error: message }
    }
  })

  await writeFile(outPath, `${JSON.stringify({ visualSource: opts.visual, builtAt: new Date().toISOString(), sites: results }, null, 1)}\n`)
  process.stdout.write(`\nSaved ${results.length} sites to ${outPath}\n`)
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
