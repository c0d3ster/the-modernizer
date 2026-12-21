import { writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import type { PageSchema, SiteSchema } from '@modernizer/schema'
import {
  generatePackageJson,
  generateNextConfig,
  generateTsConfig,
  generatePostcss,
  generateGlobalsCss,
  collectImageHostnames,
  generateFavicon,
  installLogo,
  resolvePalette,
  skippedReport,
} from '@modernizer/generator-config'
import { copyDeterministicComponents, headingClassesOf } from './component-copier.js'
import { contentErrors, galleryErrors, headerErrors, linkErrors, navLinksOf, siteFacts, type AllowedLinks } from './content-check.js'
import { callClaudeForFiles, costForUsage, getUnresolvedProblems, getUsageTotals, resetUsageTotals, type GeneratedFile } from './llm-client.js'
import { mapWithConcurrency } from './concurrency.js'
import { buildShellPrompt } from './prompts/shell-prompt.js'
import { buildPagePrompt } from './prompts/page-prompt.js'
import { fillMissingHeroImages } from './hero-image.js'
import { isHomePage, relativizeNavItems, urlToRoutePath } from './route-utils.js'
import { mainActionOf } from './main-action.js'
import { addSiteCredit, footerErrors } from './site-credit.js'
import { extractDesignSystemSpec } from './design-system.js'
import { profileFor, verticalOf } from '@modernizer/design-guide'
import { demoteMainLandmark, generateClaudeLayout } from './layout.js'

const PAGE_CONCURRENCY = 4
const SKIPPED_REPORT = 'docs/skipped.md'

export const generateWithClaude = async (siteSchema: SiteSchema, outDir: string, verbose = false, logoFile?: string): Promise<void> => {
  resetUsageTotals()
  const startTime = Date.now()

  // Fill in hero backgrounds before any prompt is built so both the shell/page Claude calls and
  // collectImageHostnames() below see the final image URLs.
  const schema = await fillMissingHeroImages(siteSchema, outDir, verbose)

  if (verbose) {
    process.stdout.write(`  ${schema.pages.length} pages, concurrency ${PAGE_CONCURRENCY}\n`)
  }

  // The shell call runs first (not alongside the page calls) for two reasons: it decides the
  // design system (spacing/card/heading/button conventions — see design-system.ts) that every
  // page call below needs, and it warms its own cache_control entry before anything else fires.
  const facts = siteFacts(schema)
  const routes = new Set(['/', ...schema.pages.map((p) => urlToRoutePath(p.url, schema.rootUrl))])
  const allowedLinks: AllowedLinks = { mainAction: mainActionOf(schema), nav: navLinksOf(relativizeNavItems(schema.nav, schema.rootUrl)) }
  // The home hero is the home page's alone, so an inner page's gallery is not asked to repeat it
  const galleryExempt = (page: PageSchema): string[] => (schema.heroImageUrl && !isHomePage(schema, page) ? [schema.heroImageUrl] : [])
  const shellResult = await callClaudeForFiles(buildShellPrompt(schema), 'shell', {
    verbose,
    check: (files) => [...contentErrors(files, facts), ...linkErrors(files, routes, allowedLinks), ...footerErrors(files, schema.footer?.socialLinks)],
  })
  const { spec: designSystemSpec, files: shellFiles, validationError } = extractDesignSystemSpec(shellResult)

  if (verbose) {
    if (designSystemSpec) {
      process.stdout.write(`  Design system captured (${designSystemSpec.length.toLocaleString()} chars) — threading into all page calls\n`)
    } else if (validationError) {
      process.stdout.write(`  Design system spec failed validation (${validationError}) — pages will not share explicit visual conventions\n`)
    } else {
      process.stdout.write(`  No design system spec in shell output — pages will not share explicit visual conventions\n`)
    }
  }

  // Every page call shares an identical cache_control-marked site-context block that now
  // includes the design system spec above — a different cached block than the shell used (it
  // doesn't have the spec yet when it runs), so the first page call here re-establishes the
  // cache entry and every page call after it reads from that instead of paying full price.
  const [firstPage, ...restPages] = schema.pages
  let pageFiles: GeneratedFile[] = []
  if (firstPage) {
    const firstPageFiles = await callClaudeForFiles(buildPagePrompt(schema, firstPage, designSystemSpec), firstPage.title, {
      verbose,
      check: (files) => [...contentErrors(files, facts), ...linkErrors(files, routes, allowedLinks), ...galleryErrors(files, firstPage, galleryExempt(firstPage)), ...(isHomePage(schema, firstPage) ? [] : headerErrors(files))],
    })
    const restPageFiles = (
      await mapWithConcurrency(restPages, PAGE_CONCURRENCY, (page) =>
        callClaudeForFiles(buildPagePrompt(schema, page, designSystemSpec), page.title, {
          verbose,
          check: (files) => [...contentErrors(files, facts), ...linkErrors(files, routes, allowedLinks), ...galleryErrors(files, page, galleryExempt(page)), ...(isHomePage(schema, page) ? [] : headerErrors(files))],
        })
      )
    ).flat()
    pageFiles = [...firstPageFiles, ...restPageFiles]
  }

  // The layout supplies the one <main> landmark, so pages don't add their own
  const claudeFiles: GeneratedFile[] = [...addSiteCredit(shellFiles), ...pageFiles.map((f) => (f.path.endsWith('page.tsx') ? { ...f, content: demoteMainLandmark(f.content) } : f))]
  const theme = profileFor(verticalOf(schema)).theme
  const unresolved = getUnresolvedProblems()

  const deterministicComponents = await copyDeterministicComponents({ headingClasses: headingClassesOf(designSystemSpec) })
  const deterministicFiles: GeneratedFile[] = [
    { path: 'package.json', content: generatePackageJson(schema) },
    { path: 'next.config.ts', content: generateNextConfig(collectImageHostnames(schema)) },
    { path: 'tsconfig.json', content: generateTsConfig() },
    { path: 'postcss.config.mjs', content: generatePostcss() },
    { path: 'src/app/globals.css', content: generateGlobalsCss(schema.brandColors, theme) },
    { path: 'src/app/layout.tsx', content: generateClaudeLayout(schema) },
    // Next.js links src/app/icon.svg itself; without one browsers 404 on /favicon.ico
    { path: 'src/app/icon.svg', content: await generateFavicon(schema, resolvePalette(schema.brandColors, theme), logoFile) },
    ...deterministicComponents,
    // docs/ is where every human-facing artifact of the modernization effort lands (design
    // system today; the modernization report will join it once that exists) — not under src/
    // since none of it is app code.
    ...(designSystemSpec ? [{ path: 'docs/design-system.md', content: designSystemSpec }] : []),
    { path: SKIPPED_REPORT, content: skippedReport(schema.skipped, unresolved) },
  ]
  const deterministicPaths = new Set(deterministicFiles.map((f) => f.path))
  const allFiles = [...deterministicFiles, ...claudeFiles.filter((f) => !deterministicPaths.has(f.path))]

  await Promise.all(
    allFiles.map(async ({ path, content }) => {
      const fullPath = join(outDir, path)
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, content)
    })
  )

  if (logoFile) await installLogo(outDir, logoFile)

  const elapsedSeconds = (Date.now() - startTime) / 1000
  const usage = getUsageTotals()
  const cost = costForUsage(usage)

  process.stdout.write(`  Wrote ${allFiles.length} files via ${usage.calls} Claude calls\n`)
  process.stdout.write(`  Time: ${elapsedSeconds.toFixed(1)}s\n`)
  process.stdout.write(
    `  Tokens: ${usage.inputTokens.toLocaleString()} in, ${usage.outputTokens.toLocaleString()} out` +
      (usage.cacheCreationTokens || usage.cacheReadTokens
        ? `, ${usage.cacheCreationTokens.toLocaleString()} cache write, ${usage.cacheReadTokens.toLocaleString()} cache read\n`
        : '\n')
  )
  process.stdout.write(`  Cost: $${cost.toFixed(4)}\n`)
  if (unresolved.length) process.stdout.write(`  ${unresolved.length} problem(s) the generator could not fix: see ${SKIPPED_REPORT}\n`)
}
