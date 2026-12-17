#!/usr/bin/env node
import { config } from 'dotenv'
import { resolve as resolvePath } from 'node:path'
config({ path: resolvePath(process.cwd(), '.env') })
import { access, writeFile, mkdir, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { Command, Option } from 'commander'
import { crawl, sampleRenderedBrand } from '@modernizer/crawler'
import { COLOR_SOURCES, extract, getUsageStats, imageInventory, withColorSource } from '@modernizer/extractor'
import type { ColorSourceChoice } from '@modernizer/extractor'
import { localLogoUrl } from '@modernizer/generator-config'
import { generateSite } from '@modernizer/generator-local'
import { VERTICAL_IDS, siteSchemaSchema, verticalIdSchema } from '@modernizer/schema'
import type { SiteSchema } from '@modernizer/schema'
import { verticalFromBusinessType, verticalOf } from '@modernizer/design-guide'
import { generateLovable } from '@modernizer/generator-lovable'
import { generateWithClaude } from '@modernizer/generator-claude'
import { readRunLead } from './from-run.js'

const slugify = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

interface GenerateOptions {
  logo?: string
  output?: string
  local: boolean
  claude: boolean
  compare: boolean
  verbose: boolean
}

const show = (dir: string): string => dir.replace(/\\/g, '/')

const isWebUrl = (value: string): boolean => /^https?:\/\//i.test(value)

interface ReplacementLogo {
  // The schema for generators that write files, and the file they copy in
  schema: SiteSchema
  logoFile?: string
  // Lovable builds online, so it can only use a logo with a web address
  forLovable: SiteSchema
}

const withLogo = (schema: SiteSchema, logo: string | undefined): ReplacementLogo => {
  if (!logo) return { schema, forLovable: schema }
  if (isWebUrl(logo)) return { schema: { ...schema, logoUrl: logo }, forLovable: { ...schema, logoUrl: logo } }
  const logoFile = resolve(logo)
  return { schema: { ...schema, logoUrl: localLogoUrl(logoFile) }, logoFile, forLovable: schema }
}

/** Fails before any paid work when the --logo file is missing or not an image. */
const checkLogo = async (logo: string | undefined): Promise<void> => {
  if (!logo || isWebUrl(logo)) return
  localLogoUrl(logo)
  await access(resolve(logo)).catch(() => {
    throw new Error(`--logo file not found: ${resolve(logo)}`)
  })
}

const runLovable = async (schema: SiteSchema, opts: GenerateOptions): Promise<void> => {
  if (opts.logo && !isWebUrl(opts.logo)) process.stdout.write('  Lovable can\'t read a logo file from this computer, so it gets the original logo. Upload the new one in Lovable, or pass --logo a web address\n')
  await generateLovable(schema, opts.verbose)
}

/** Stage 3: one generator, or all three from the same schema with --compare. */
const runGenerators = async (original: SiteSchema, opts: GenerateOptions, log: (msg: string) => void): Promise<void> => {
  const { schema, logoFile, forLovable } = withLogo(original, opts.logo)
  const outDir = resolve(opts.output ?? join('.generated', slugify(schema.siteName)))
  if (opts.compare) {
    await mkdir(outDir, { recursive: true })
    await writeFile(join(outDir, 'schema.json'), JSON.stringify(original, null, 2))
    log(`Schema written to ${show(join(outDir, 'schema.json'))}`)
    log(`[1/3] Local template generator...`)
    await generateSite(schema, join(outDir, 'local'), logoFile)
    log(`[2/3] Claude API generator: ${schema.siteName} (${schema.pages.length} pages)`)
    await generateWithClaude(schema, join(outDir, 'claude'), opts.verbose, logoFile)
    log(`[3/3] Lovable...`)
    await runLovable(forLovable, opts)
    log(`\nDone! Local: ${show(join(outDir, 'local'))}  Claude: ${show(join(outDir, 'claude'))}  Lovable: see above`)
    log(`  cd ${show(join(outDir, 'local'))} && npm install && npm run dev`)
    return
  }
  if (opts.local || opts.claude) {
    await mkdir(outDir, { recursive: true })
    if (opts.local) {
      log(`Generating: ${schema.siteName} (${schema.pages.length} pages)`)
      await generateSite(schema, outDir, logoFile)
    } else {
      log(`Generating via Claude API: ${schema.siteName} (${schema.pages.length} pages)`)
      await generateWithClaude(schema, outDir, opts.verbose, logoFile)
    }
    log(`\nDone! Output: ${show(opts.output ?? outDir)}`)
    log(`  cd ${show(opts.output ?? outDir)} && npm install && npm run dev`)
    return
  }
  await runLovable(forLovable, opts)
}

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
  .option('--secondary-color <hex>', 'override auto-detected second brand color')
  .addOption(new Option('--color-source <source>', 'brand colors to lead with: the old site\'s, its logo\'s, or a judgement call between them').choices(COLOR_SOURCES).default('auto'))
  .option('--logo <file>', 'use this logo in the header and as the favicon instead of the old site\'s (an image file, or a web address)')
  .option('--vertical <type>', `business type for the design profile: ${VERTICAL_IDS.join(', ')}, or a discovery business type like "plumber" (detected when omitted)`)
  .option('--ordering-vendor <name>', 'online ordering vendor from discovery (e.g. Menufy); its rendered menu page becomes a menu block')
  .option('--order-url <url>', 'where the menu\'s order button goes (one that keeps working after DNS moves)')
  .option('--from-run <dir>', 'discovery run folder: takes the lead\'s URL, business type and ordering vendor from it instead of re-deriving them (flags still win)')
  .option('--place-id <id>', 'with --from-run: which lead, when the run has more than one and no URL is given')
  .option('--compare', 'run all three generators from one extraction: <output>/schema.json, <output>/local, <output>/claude, then Lovable', false)
  .option('--lovable', 'generate via Lovable, through Claude Code\'s Lovable MCP server (default when no generator flag is set)', false)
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

interface ColorOptions {
  primaryColor?: string
  secondaryColor?: string
  colorSource: ColorSourceChoice
}

/** Applies the color flags: the source first, then any color given outright. */
const withColors = (schema: SiteSchema, { primaryColor, secondaryColor, colorSource }: ColorOptions): SiteSchema => {
  const sourced = withColorSource(schema, colorSource)
  if (colorSource !== 'auto' && !schema.brandOptions?.[colorSource]) process.stdout.write(`  No ${colorSource} colors were found; keeping ${schema.brandColors.primary}\n`)
  return {
    ...sourced,
    brandColors: { ...sourced.brandColors, ...(primaryColor && { primary: primaryColor }), ...(secondaryColor && { secondary: secondaryColor }) },
  }
}

program.action(async (url: string | undefined, opts: {
  output?: string
  maxPages: string
  maxDepth: string
  schemaOnly: boolean
  fromSchema?: string
  primaryColor?: string
  secondaryColor?: string
  colorSource: ColorSourceChoice
  logo?: string
  vertical?: string
  orderingVendor?: string
  orderUrl?: string
  fromRun?: string
  placeId?: string
  compare: boolean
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
    await checkLogo(opts.logo)

    // ── Stage 0: load from saved schema (skip crawl + extract) ────────────
    if (opts.fromSchema) {
      const schemaPath = resolve(opts.fromSchema)
      log(`Loading schema from ${schemaPath}...`)
      const raw = await readFile(schemaPath, 'utf-8')
      let schema = siteSchemaSchema.parse(JSON.parse(raw))

      schema = withColors(schema, opts)
      schema = withVertical(schema, opts.vertical)
      log(`  Design profile: ${schema.vertical}`)

      await runGenerators(schema, opts, log)
      return
    }

    // ── Stage 0b: reuse what a discovery run already knows ───────────────
    if (opts.fromRun) {
      const lead = await readRunLead(resolve(opts.fromRun), { ...(opts.placeId && { placeId: opts.placeId }), ...(url && { url }) })
      url ??= lead.url
      if (!opts.orderingVendor && lead.orderingVendor) opts.orderingVendor = lead.orderingVendor
      if (!opts.vertical && lead.businessType && verticalFromBusinessType(lead.businessType) !== 'general') opts.vertical = lead.businessType
      log(`From run: ${lead.businessName} (${lead.url})`)
      log(`  ordering vendor: ${opts.orderingVendor ?? 'none'}, design profile from business type: ${opts.vertical ?? 'detected'}`)
    }

    // ── Stage 1: crawl ─────────────────────────────────────────────────────
    if (!url) {
      process.stderr.write('\nError: <url> is required unless --from-schema or --from-run is used\n')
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
    const { logoUrl } = imageInventory(pages.map((p) => ({ url: p.finalUrl || p.url, rawHtml: p.rawHtml })))
    const { colors: renderedColors, headerLogoUrl } = await sampleRenderedBrand(pages[0]?.finalUrl ?? url, { ...(logoUrl && { logoUrl }) })
    debug(`  Rendered colors: ${renderedColors.map((c) => `${c.hex} (${c.source})`).join(', ') || 'none'}`)
    let schema = await extract(pages, {
      renderedColors,
      ...(headerLogoUrl && { headerLogoUrl }),
      colorSource: opts.colorSource,
      ...(opts.orderingVendor && { orderingVendor: opts.orderingVendor }),
      ...(opts.orderUrl && { orderUrl: opts.orderUrl }),
    })
    const stats = getUsageStats()
    log(`  Extracted ${schema.pages.length} pages — ${stats.calls} LLM calls, ${stats.inputTokens + stats.outputTokens} tokens, ~$${stats.estimatedCostUsd.toFixed(4)}`)

    schema = withColors(schema, opts)
    schema = withVertical(schema, opts.vertical)
    log(`  Design profile: ${schema.vertical}`)

    // ── Schema-only mode ───────────────────────────────────────────────────
    if (opts.schemaOnly) {
      const outDir = resolve(opts.output ?? join('.generated', slugify(schema.siteName)))
      await mkdir(outDir, { recursive: true })
      const schemaPath = join(outDir, 'schema.json')
      await writeFile(schemaPath, JSON.stringify(schema, null, 2))
      log(`\nSchema written to ${show(schemaPath)}`)
      return
    }

    // ── Stage 3: generate ──────────────────────────────────────────────────
    await runGenerators(schema, opts, log)
  } catch (err) {
    process.stderr.write(`\nError: ${err instanceof Error ? err.message : String(err)}\n`)
    if (verbose && err instanceof Error && err.stack) {
      process.stderr.write(err.stack + '\n')
    }
    process.exit(1)
  }
})

program.parse()
