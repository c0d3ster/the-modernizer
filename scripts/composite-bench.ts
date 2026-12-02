#!/usr/bin/env tsx
// Builds real composite scores for the hand-rated Winchester bench: visual points from a saved
// visual eval, plus a live static v2 fetch and live PSI, combined with computeFinalScore. Saves
// per-site results so the band analysis can be rerun without refetching; sites already saved
// with PSI reuse their fetched data (never their visual or composite) unless --refresh is passed.
//
// Usage: node --env-file=.env --import tsx scripts/composite-bench.ts \
//   --rating leads/winchester-test-three-verticals/rating --visual visual-eval-sonnet-v4-verify3.json
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Command } from 'commander'
import { z } from 'zod'
import { discoveryFetch } from '@modernizer/crawler'
import { computeFinalScore, computeStaticV2, fetchPsiScore } from '@modernizer/discovery'
import type { PsiScoreResult } from '@modernizer/discovery'
import { fetchHomepage, isSiteProblem } from './discover-candidates.js'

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
  // null only when the site has no entry in the visual eval
  humanPitch: z.enum(['yes', 'maybe', 'no']).nullable(),
  humanOverall: z.number().nullable(),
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

const OptionsSchema = z.object({
  rating: z.string(),
  visual: z.string(),
  out: z.string(),
  concurrency: z.coerce.number().int().positive(),
  refresh: z.boolean(),
})

const PSI_BACKOFF_MS = [5000, 15000]

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Retries with a growing pause so a 429 has time to clear
const fetchPsiWithRetry = async (url: string, tries: number): Promise<PsiScoreResult | null> => {
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(PSI_BACKOFF_MS[Math.min(i - 1, PSI_BACKOFF_MS.length - 1)] ?? 0)
    const psi = await fetchPsiScore(url)
    if (psi) return psi
  }
  return null
}

const mapLimit = async <T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> => {
  const out: (R | undefined)[] = new Array(items.length).fill(undefined)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      const item = items[i]
      if (item === undefined) continue
      out[i] = await fn(item, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out.map((r, i): R => {
    if (r === undefined) throw new Error(`no result for item ${i}`)
    return r
  })
}

const isNotFound = (err: unknown): boolean => err instanceof Error && 'code' in err && err.code === 'ENOENT'

// A missing file is a first run; a corrupt or invalid one is surfaced rather than overwritten
const readSaved = async (outPath: string): Promise<BenchSite[]> => {
  try {
    return BenchFileSchema.parse(JSON.parse(await readFile(outPath, 'utf8'))).sites
  } catch (err) {
    if (isNotFound(err)) return []
    throw new Error(`could not read saved bench ${outPath}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const main = async (): Promise<void> => {
  const opts = OptionsSchema.parse(
    new Command()
      .requiredOption('--rating <dir>', 'rating folder')
      .requiredOption('--visual <file>', 'visual eval json inside the rating folder')
      .option('--out <file>', 'output file inside the rating folder', 'composite-bench.json')
      .option('--concurrency <n>', 'sites at once (positive integer)', '4')
      .option('--refresh', 'refetch sites that already have PSI', false)
      .parse()
      .opts()
  )

  if (!process.env['PSI_API_KEY']) throw new Error('PSI_API_KEY is not set')
  const measured = MeasuredSchema.parse(JSON.parse(await readFile(path.join(opts.rating, 'visual-eval-measured.json'), 'utf8')))
  const visual = VisualEvalSchema.parse(JSON.parse(await readFile(path.join(opts.rating, opts.visual), 'utf8')))
  const outPath = path.join(opts.rating, opts.out)

  const savedByName = new Map((await readSaved(outPath)).map((s) => [s.name, s]))
  const byName = new Map(visual.sites.map((s) => [s.name, s]))

  // Slots fill as sites finish; unfinished slots keep their previously saved entry so a crash
  // never drops cached data. Writes are chained so they never overlap.
  const slots: (BenchSite | undefined)[] = measured.items.map((item) => savedByName.get(item.name))
  const buildFile = (): string => {
    const sites = slots.filter((s): s is BenchSite => s !== undefined)
    return `${JSON.stringify({ visualSource: opts.visual, builtAt: new Date().toISOString(), sites }, null, 1)}\n`
  }
  let writeChain: Promise<void> = Promise.resolve()
  const save = (): Promise<void> => {
    writeChain = writeChain.then((): Promise<void> => writeFile(outPath, buildFile()))
    return writeChain
  }

  const results = await mapLimit(measured.items, opts.concurrency, async (item, index): Promise<BenchSite> => {
    const finish = async (site: BenchSite): Promise<BenchSite> => {
      slots[index] = site
      await save()
      return site
    }
    const rated = byName.get(item.name)
    if (!rated) {
      const message = `no visual eval entry for ${item.name}`
      process.stdout.write(`  ERR  ${item.name}: ${message}\n`)
      return finish({ name: item.name, url: item.inspection.url, finalUrl: null, humanPitch: null, humanOverall: null, visual: null, staticV2: null, psi: null, composite: null, missing: [], error: message, fetchedAt: new Date().toISOString() })
    }
    const visualPoints = rated.model && !rated.model.unassessable ? (rated.model.points ?? null) : null
    const base = { name: item.name, url: item.inspection.url, humanPitch: rated.human.pitch, humanOverall: rated.human.overall, visual: visualPoints }
    // Only network data is reused; visual, human and composite always come from the current eval
    const cached = savedByName.get(item.name)
    const reusable = !opts.refresh && cached?.url === item.inspection.url && cached.psi && cached.staticV2 ? { ...cached, psi: cached.psi, staticV2: cached.staticV2 } : null
    try {
      if (reusable) {
        const final = computeFinalScore({ visual: visualPoints, staticScore: reusable.staticV2.score, psiScore: reusable.psi })
        process.stdout.write(`${final.score.toFixed(1).padStart(5)}  ${rated.human.pitch.padEnd(5)} ${item.name}  (cached)\n`)
        return await finish({ ...base, finalUrl: reusable.finalUrl, staticV2: reusable.staticV2, psi: reusable.psi, composite: final.score, missing: final.missing, browserUa: reusable.browserUa, fetchedAt: reusable.fetchedAt })
      }
      // Same fetch as the discovery CLI: https then http, with parked landers and bot checks as problems
      const page = await fetchHomepage(item.inspection.url, discoveryFetch)
      if (isSiteProblem(page)) throw new Error(`${page.siteStatus}: ${page.detail}`)
      const staticV2 = computeStaticV2({ html: page.html })
      const psi = await fetchPsiWithRetry(page.url, 3)
      const final = computeFinalScore({ visual: visualPoints, staticScore: staticV2.score, psiScore: psi })
      process.stdout.write(`${final.score.toFixed(1).padStart(5)}  ${rated.human.pitch.padEnd(5)} ${item.name}${psi ? '' : '  (no PSI)'}\n`)
      return await finish({ ...base, finalUrl: page.url, staticV2, psi, composite: final.score, missing: final.missing, fetchedAt: new Date().toISOString() })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      process.stdout.write(`  ERR  ${rated.human.pitch.padEnd(5)} ${item.name}: ${message}\n`)
      return finish({ ...base, finalUrl: null, staticV2: null, psi: null, composite: null, missing: [], error: message, fetchedAt: new Date().toISOString() })
    }
  })

  await save()
  process.stdout.write(`\nSaved ${results.length} sites to ${outPath}\n`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
}
