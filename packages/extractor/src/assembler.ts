import { PageArchetype, siteSchemaSchema } from '@modernizer/schema'
import type { BrandColors, SiteContact, SiteSchema } from '@modernizer/schema'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { stripChrome } from './chrome-stripper.js'
import { extractMetadata } from './metadata-extractor.js'
import { brandOptions, chooseBrand } from './brand-choice.js'
import type { ColorSourceChoice, RenderedColor } from './brand-choice.js'
import { splitBlocks } from './block-splitter.js'
import { classifyBlocks } from './block-classifier.js'
import type { ClassificationResult } from './block-classifier.js'
import { extractMenu, withMenu, withoutMenuMarkup } from './menu-extractor.js'
import { extractSiteData } from './site-extractor.js'
import { extractCandidateColors } from './color-extractor.js'
import type { ColorCandidate } from './color-extractor.js'
import { fetchLinkedCss } from './css-fetcher.js'
import { imageInventory, isNamedLogo } from './image-inventory.js'
import { describeImages } from './describe-images.js'
import { chooseHeroImage } from './hero-choice.js'
import { contactInfo, navItems, socialLinks } from './site-content.js'
import { formerHosts, rehostLinks } from './former-host.js'
import { photoSets, withEveryPhoto } from './gallery-photos.js'
import { tidyHomeBlocks, withoutGraphicBackgrounds } from './tidy-home.js'
import { skippedContent } from './skipped-content.js'
import type { CrawlResult } from '@modernizer/schema'

export interface ExtractOptions {
  outputPath?: string
  // Brand colors sampled from the rendered home page (buttons, header, logo, links), most trusted first
  renderedColors?: readonly RenderedColor[]
  // Lead with the old site's colors, its logo's, or let the model judge (auto, the default)
  colorSource?: ColorSourceChoice
  // The logo in the rendered header, for sites whose HTML doesn't have it or names another image
  headerLogoUrl?: string
  // Ordering vendor from discovery (e.g. 'Menufy'); a page it renders a menu on becomes a menu page
  orderingVendor?: string
  // Order button target for that menu (the vendor's page often sits on the client's own domain)
  orderUrl?: string
}

const classifyPage = async (title: string, html: string, index: number, total: number): Promise<ClassificationResult> => {
  const rawBlocks = splitBlocks(html, title)
  console.log(`  page ${index + 1}/${total}: ${title} (${rawBlocks.length} blocks)`)
  const result = await classifyBlocks(title, rawBlocks)
  console.log(`    → ${result.archetype}, ${result.blocks.length} classified blocks`)
  return result
}

const present = (value: string | undefined): string | undefined => value?.trim() || undefined

/** The model's reading of the header and footer, with gaps filled from links and text patterns in the same HTML. */
const withoutSecondary = ({ secondary: _secondary, accent: _accent, ...others }: BrandColors): BrandColors => others

export const mergeContact = (fromModel: SiteContact | undefined, fromHtml: SiteContact): SiteContact | undefined => {
  const phone = present(fromModel?.phone) ?? fromHtml.phone
  const email = present(fromModel?.email) ?? fromHtml.email
  const address = present(fromModel?.address) ?? fromHtml.address
  const hours = present(fromModel?.hours)
  const license = present(fromModel?.license)
  const digits = (value: string): string => value.replace(/\D/g, '')
  const otherPhones = (fromModel?.otherPhones ?? []).filter(({ number }) => digits(number) && digits(number) !== digits(phone ?? ''))
  const contact: SiteContact = {
    ...(phone && { phone }),
    ...(otherPhones.length && { otherPhones }),
    ...(email && { email }),
    ...(address && { address }),
    ...(hours && { hours }),
    ...(license && { license }),
    ...(fromHtml.socialLinks?.length && { socialLinks: fromHtml.socialLinks }),
  }
  return Object.keys(contact).length ? contact : undefined
}

const isRootPath = (url: string): boolean => {
  try {
    return new URL(url).pathname === '/'
  } catch {
    return false
  }
}

export const extract = async (
  crawlResults: CrawlResult[],
  options: ExtractOptions = {}
): Promise<SiteSchema> => {
  const seen = new Set<string>()
  const uniqueResults = crawlResults.filter((r) => {
    if (seen.has(r.finalUrl)) return false
    seen.add(r.finalUrl)
    return true
  })

  if (uniqueResults.length === 0) {
    throw new Error('Cannot extract: no crawl pages provided')
  }

  const first = uniqueResults[0]!
  const rootUrl = first.finalUrl || first.url

  // --- deterministic passes ---
  const { contentHtml, chromeHtml } = stripChrome(
    uniqueResults.map((r) => ({ url: r.url, rawHtml: r.rawHtml }))
  )

  // --- deterministic: fetch external CSS + extract color candidates ---
  const externalCss = await fetchLinkedCss(
    uniqueResults.map((r) => ({ rawHtml: r.rawHtml, url: r.finalUrl || r.url }))
  )
  // A color several sources share is one candidate; the per-source pairs in brandOptions keep their own copies
  const rendered = (options.renderedColors ?? [])
    .filter((c, i, all) => all.findIndex((other) => other.hex === c.hex) === i)
    .map((c, i): ColorCandidate => ({ label: `rendered-${c.source ?? 'page'}-${i + 1}`, hex: c.hex, confidence: 'high' }))
  const colorCandidates = [...rendered, ...extractCandidateColors(uniqueResults, externalCss)]

  // --- LLM: site-level data from chrome (1 call) ---
  const brands = brandOptions(options.renderedColors)
  const siteData = await extractSiteData(chromeHtml, rootUrl, colorCandidates, brands)
  const chosenBrand = chooseBrand(brands, options.colorSource, siteData.brandSource)
  const brand = chosenBrand ?? (rendered[0] && { primary: rendered[0].hex })
  if (brand) {
    const judged = brands.site && brands.logo && (options.colorSource ?? 'auto') === 'auto'
    console.log(`  [color] ${[brand.primary, brand.secondary].filter(Boolean).join(', ')} from the ${brand === brands.logo ? 'logo' : 'site'}${judged ? ' (both had colors; --color-source changes the pick)' : ''}`)
  }

  // --- LLM: per-page block classification (1 call per page, sequential to respect rate limits) ---
  const pages = []
  // Only the first non-home page with the vendor's menu becomes the site's Menu page
  let menuPageTaken = false
  for (const [i, result] of uniqueResults.entries()) {
    const html = contentHtml[result.url] ?? result.rawHtml
    const metadata = extractMetadata(result.rawHtml, result.url)
    // A vendor-rendered menu is read deterministically; the rest of the page is still classified
    const vendor = options.orderingVendor
    const menu = vendor
      ? extractMenu(result.rawHtml, { vendor, pageUrl: result.finalUrl || result.url, ...(options.orderUrl && { orderUrl: options.orderUrl }) })
      : null
    if (menu) console.log(`  page ${i + 1}/${uniqueResults.length}: ${metadata.title} has a ${vendor} menu`)
    const classified = await classifyPage(metadata.title, menu && vendor ? withoutMenuMarkup(html, vendor) : html, i, uniqueResults.length)
    const asMenuPage = menu !== null && i !== 0 && !menuPageTaken
    if (asMenuPage) menuPageTaken = true
    const { archetype, blocks, menuPage } = menu ? withMenu(classified, menu, asMenuPage) : { ...classified, menuPage: false }

    pages.push({
      url: result.finalUrl,
      title: menuPage ? 'Menu' : metadata.title,
      // The home page often opens with an "our mission" text, which reads as an about page
      archetype: i === 0 && isRootPath(result.finalUrl) ? PageArchetype.Home : archetype,
      ...(metadata.metaDescription && { metaDescription: metadata.metaDescription }),
      ...(metadata.ogImage && { ogImage: metadata.ogImage }),
      blocks,
    })
  }

  const homePage = { url: rootUrl, rawHtml: first.rawHtml }
  const footer = mergeContact(siteData.footer, { ...contactInfo(chromeHtml), socialLinks: socialLinks([homePage]) })
  const former = formerHosts(first.url, rootUrl, uniqueResults.length)
  const rehost = rehostLinks(rootUrl, former)
  // Links written with the host the site moved away from now point at the new one
  const nav = rehost.nav(siteData.nav.length ? siteData.nav : navItems(homePage))
  if (former.length) for (const page of pages) page.blocks = page.blocks.map(rehost.block)
  if (!footer?.phone) console.warn('  [warn] no phone number found in the header or footer')

  // --- deterministic image inventory, then a look at the photos, then one vision call to pick the hero ---
  const { images: found, logoUrl: logoInHtml } = imageInventory(uniqueResults.map((r) => ({ url: r.finalUrl || r.url, rawHtml: r.rawHtml })))
  const logoUrl = logoInHtml && isNamedLogo(logoInHtml) ? logoInHtml : (options.headerLogoUrl ?? logoInHtml)
  const images = await describeImages(found, siteData.siteName)
  const heroImageUrl = await chooseHeroImage(images, rootUrl, siteData.siteName)
  console.log(`  images: ${images.length} found (${images.filter((i) => i.isGraphic).length} graphics, never cropped), logo ${logoUrl ? 'found' : 'not found'}, hero ${heroImageUrl ?? 'none suitable'}`)
  // The home page's own hero goes first, without duplicate bands around it, and shows the chosen photo
  const home = pages[0]
  if (home) home.blocks = tidyHomeBlocks(home.blocks, heroImageUrl)
  // Whatever band still has a graphic as its background goes without: a generator would crop it
  for (const page of pages) page.blocks = withoutGraphicBackgrounds(page.blocks, images)
  for (const page of pages) {
    if (page.archetype !== PageArchetype.Gallery) continue
    const onPage = images.filter((image) => image.pageUrl === page.url)
    const html = uniqueResults.find((r) => r.finalUrl === page.url)?.rawHtml ?? ''
    page.blocks = withEveryPhoto(page.blocks, onPage, photoSets(html, onPage))
  }

  // Forms and embeds the pages had that the schema doesn't carry: the run reports them instead of losing them quietly
  const skipped = skippedContent(
    uniqueResults.map((r) => ({ url: r.finalUrl || r.url, rawHtml: r.rawHtml })),
    pages.flatMap((page) => page.blocks)
  )
  if (skipped.length) console.log(`  skipped: ${skipped.map(({ summary }) => summary).join('; ')}`)

  const siteSchema = {
    rootUrl,
    siteName: siteData.siteName,
    ...(siteData.tagline && { tagline: siteData.tagline }),
    // A chosen pair replaces the model's secondary and accent too (as --color-source does), or a one-color logo would keep the old site's other colors
    brandColors: chosenBrand ? { ...withoutSecondary(siteData.brandColors), ...chosenBrand } : { ...siteData.brandColors, ...brand },
    ...((brands.site || brands.logo) && { brandOptions: brands }),
    ...(logoUrl && { logoUrl }),
    ...(heroImageUrl && { heroImageUrl }),
    ...(images.length > 0 && { images }),
    nav,
    ...(footer && { footer }),
    pages,
    // Always written, even empty, so a schema without it reads as "not checked" rather than "nothing left out"
    skipped,
  }

  // validate the whole thing before returning
  const validated = siteSchemaSchema.parse(siteSchema)

  if (options.outputPath) {
    await mkdir(dirname(options.outputPath), { recursive: true })
    await writeFile(options.outputPath, JSON.stringify(validated, null, 2), 'utf-8')
  }

  return validated
}
