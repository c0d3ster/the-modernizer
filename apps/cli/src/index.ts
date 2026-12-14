#!/usr/bin/env node
import { config } from 'dotenv'
import { resolve as resolvePath } from 'node:path'
config({ path: resolvePath(process.cwd(), '.env') })
import { writeFile, mkdir, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { Command } from 'commander'
import { crawl, sampleRenderedColors } from '@modernizer/crawler'
import { extract, getUsageStats } from '@modernizer/extractor'
import { generateSite } from '@modernizer/generator-local'
import { VERTICAL_IDS, siteSchemaSchema, verticalIdSchema } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
import { verticalFromBusinessType, verticalOf } from '@modernizer/design-guide'
import { generateLovable } from '@modernizer/generator-lovable'
import { generateWithClaude } from '@modernizer/generator-claude'

const slugify = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

const program = new Command()

program
  .name('the-modernizer')
  .description('Crawl an outdated website and regenerate it as a modern Next.js app')
  .version('0.0.0')
  .argument('[url]', 'URL of the site to modernize')
  .option('-o, --output <dir>', 'output directory (defaults to .generated/<site-slug>)')
  .option('--max-pages <n>', 'maximum pages to crawl', '100')
  .option('--max-depth <n>', 'maximum crawl depth', '3')
  .option('--schema-only', 'stop after extraction and write schema.json (no generation)', false)
  .option('--from-schema <file>', 'skip crawl/extract and load from a saved schema JSON')
  .option('--primary-color <hex>', 'override auto-detected brand color (e.g. #2563eb)')
  .option('--vertical <type>', `business type for the design profile: ${VERTICAL_IDS.join(', ')}, or a discovery business type like "plumber" (detected when omitted)`)
  .option('--ordering-vendor <name>', 'online ordering vendor from discovery (e.g. Menufy); its rendered menu page becomes a menu block')
  .option('--order-url <url>', 'where the menu\'s order button goes (one that keeps working after DNS moves)')
  .option('--lovable', 'generate via Lovable browser (default when no generator flag is set)', false)
  .option('--claude', 'generate via Claude API (requires ANTHROPIC_API_KEY in .env)', false)
  .option('--local', 'generate a local Next.js project using the deterministic template generator', false)
  .option('--verbose', 'detailed logging', false)
  .option(
    '--headless',
    'use headless Chromium for Playwright fallback (CI, Docker); default is headful. Env MODERNIZER_HEADLESS=true also enables headless',
  )

/** Sets the design profile: the --vertical flag (an id or a discovery business type), else the saved or detected one. */
const withVertical = (schema: SiteSchema, flag: string | undefined): SiteSchema => {
  if (!flag) return { ...schema, vertical: verticalOf(schema) }
  const id = verticalIdSchema.safeParse(flag)
  return { ...schema, vertical: id.success ? id.data : verticalFromBusinessType(flag) }
}

program.action(async (url: string | undefined, opts: {
  output?: string
  maxPages: string
  maxDepth: string
  schemaOnly: boolean
  fromSchema?: string
  primaryColor?: string
  vertical?: string
  orderingVendor?: string
  orderUrl?: string
  lovable: boolean
  claude: boolean
  local: boolean
  verbose: boolean
  headless?: boolean
}) => {
  const verbose = opts.verbose
  const log = (msg: string): void => { process.stdout.write(msg + '\n') }
  const debug = (msg: string): void => { if (verbose) process.stdout.write('  ' + msg + '\n') }

  try {
    // ── Stage 0: load from saved schema (skip crawl + extract) ────────────
    if (opts.fromSchema) {
      const schemaPath = resolve(opts.fromSchema)
      log(`Loading schema from ${schemaPath}...`)
      const raw = await readFile(schemaPath, 'utf-8')
      let schema = siteSchemaSchema.parse(JSON.parse(raw))

      if (opts.primaryColor) {
        schema = { ...schema, brandColors: { ...schema.brandColors, primary: opts.primaryColor } }
      }
      schema = withVertical(schema, opts.vertical)
      log(`  Design profile: ${schema.vertical}`)

      if (opts.local) {
        const outDir = resolve(opts.output ?? join('.generated', slugify(schema.siteName)))
        log(`Generating: ${schema.siteName} (${schema.pages.length} pages)`)
        await mkdir(outDir, { recursive: true })
        await generateSite(schema, outDir)
        const displayDir = (opts.output ?? outDir).replace(/\\/g, '/')
        log(`\nDone! Output: ${displayDir}`)
        log(`  cd ${displayDir} && npm install && npm run dev`)
      } else if (opts.claude) {
        const outDir = resolve(opts.output ?? join('.generated', slugify(schema.siteName)))
        log(`Generating via Claude API: ${schema.siteName} (${schema.pages.length} pages)`)
        await mkdir(outDir, { recursive: true })
        await generateWithClaude(schema, outDir, verbose)
        const displayDir = (opts.output ?? outDir).replace(/\\/g, '/')
        log(`\nDone! Output: ${displayDir}`)
        log(`  cd ${displayDir} && npm install && npm run dev`)
      } else {
        log(`Generating site via Lovable...`)
        generateLovable(schema, verbose)
      }
      return
    }

    // ── Stage 1: crawl ─────────────────────────────────────────────────────
    if (!url) {
      process.stderr.write('\nError: <url> is required unless --from-schema is used\n')
      process.exit(1)
    }
    log(`Crawling ${url}...`)
    const maxPages = parseInt(opts.maxPages, 10)
    const pages = await crawl(url, {
      maxPages,
      maxDepth: parseInt(opts.maxDepth, 10),
      ...(opts.headless ? { playwrightHeadless: true } : {}),
      ...(opts.orderingVendor && { orderingVendor: opts.orderingVendor }),
      onPageCrawled: (result, total) => {
        process.stdout.write(`\r  Crawled ${total} / ${maxPages}: ${result.title || result.url}`.padEnd(80))
      },
    })
    process.stdout.write('\n')
    log(`  Done — ${pages.length} pages`)
    debug(`  Seed URL: ${url}`)

    // ── Stage 2: extract ───────────────────────────────────────────────────
    log(`Extracting content...`)
    const renderedColors = await sampleRenderedColors(pages[0]?.finalUrl ?? url)
    debug(`  Rendered colors: ${renderedColors.map((c) => c.hex).join(', ') || 'none'}`)
    let schema = await extract(pages, {
      renderedColors,
      ...(opts.orderingVendor && { orderingVendor: opts.orderingVendor }),
      ...(opts.orderUrl && { orderUrl: opts.orderUrl }),
    })
    const stats = getUsageStats()
    log(`  Extracted ${schema.pages.length} pages — ${stats.calls} LLM calls, ${stats.inputTokens + stats.outputTokens} tokens, ~$${stats.estimatedCostUsd.toFixed(4)}`)

    if (opts.primaryColor) {
      schema = { ...schema, brandColors: { ...schema.brandColors, primary: opts.primaryColor } }
    }
    schema = withVertical(schema, opts.vertical)
    log(`  Design profile: ${schema.vertical}`)

    const outDir = resolve(opts.output ?? join('.generated', slugify(schema.siteName)))
    await mkdir(outDir, { recursive: true })

    // ── Schema-only mode ───────────────────────────────────────────────────
    if (opts.schemaOnly) {
      const schemaPath = join(outDir, 'schema.json')
      await writeFile(schemaPath, JSON.stringify(schema, null, 2))
      log(`\nSchema written to ${schemaPath.replace(/\\/g, '/')}`)
      return
    }

    // ── Stage 3: generate ──────────────────────────────────────────────────
    if (opts.local) {
      log(`Generating site...`)
      await generateSite(schema, outDir)
      const displayDir = (opts.output ?? outDir).replace(/\\/g, '/')
      log(`\nDone! Output: ${displayDir}`)
      log(`  cd ${displayDir} && npm install && npm run dev`)
    } else if (opts.claude) {
      log(`Generating via Claude API: ${schema.siteName} (${schema.pages.length} pages)`)
      await generateWithClaude(schema, outDir, verbose)
      const displayDir = (opts.output ?? outDir).replace(/\\/g, '/')
      log(`\nDone! Output: ${displayDir}`)
      log(`  cd ${displayDir} && npm install && npm run dev`)
    } else {
      log(`Generating site via Lovable...`)
      generateLovable(schema, verbose)
    }
  } catch (err) {
    process.stderr.write(`\nError: ${err instanceof Error ? err.message : String(err)}\n`)
    if (verbose && err instanceof Error && err.stack) {
      process.stderr.write(err.stack + '\n')
    }
    process.exit(1)
  }
})

program.parse()
