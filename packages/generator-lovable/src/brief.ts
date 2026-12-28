import { htmlToText, imageKey } from '@modernizer/schema'
import type { ContentBlock, MenuBlock, PageSchema, SiteSchema } from '@modernizer/schema'

// The menu in full: the original is drawn by the ordering vendor's script, so Lovable can't read it
const describeMenu = ({ categories, orderUrl }: MenuBlock): string => {
  const button = orderUrl ? `"Order online" button linking to ${orderUrl}` : 'no order button (the ordering link is still to come)'
  const lines = categories.flatMap(({ name, description, items }) => [
    `      ${name}${description ? ` (${description})` : ''}:`,
    ...items.map((item) => `        - ${item.name}, ${item.price}${item.description ? `: ${item.description}` : ''}`),
  ])
  return [`    - menu, every item and price exactly as listed, ${button}:`, ...lines].join('\n')
}

const headingOf = (block: ContentBlock): string => ('heading' in block && block.heading ? `: "${block.heading}"` : '')

const outlineBlock = (block: ContentBlock): string => (block.type === 'menu' ? describeMenu(block) : `    - ${block.type}${headingOf(block)}`)

const isPresent = (line: string | false | undefined): line is string => Boolean(line)

/** A block's own copy, one line per item. */
const contentLines = (block: ContentBlock): string[] => {
  switch (block.type) {
    case 'hero':
      return [block.subheading, block.ctaText && `Button: ${block.ctaText}${block.ctaUrl ? ` (${block.ctaUrl})` : ''}`].filter(isPresent)
    case 'text_section':
      return block.body.split(/\n+/)
    case 'feature_grid':
      return block.features.map((f) => `- ${f.title}${f.description ? `: ${f.description}` : ''}`)
    case 'testimonial':
      return block.testimonials.map((t) => `- "${t.quote}" (${[t.author, t.role].filter(Boolean).join(', ')})`)
    case 'team_grid':
      return block.members.map((m) => `- ${[m.name, m.role, m.bio, m.photoUrl].filter(Boolean).join(' | ')}`)
    case 'cta':
      return [block.subheading, `Button: ${block.ctaText} (${block.ctaUrl})`].filter(isPresent)
    case 'contact_info':
      return [block.phone, block.email, block.address].filter(isPresent)
    case 'faq':
      return block.items.flatMap((i) => [`Q: ${i.question}`, `A: ${i.answer}`])
    case 'stats':
      return block.stats.map((s) => `- ${s.value} ${s.label}`)
    case 'image_gallery':
      return block.images.map((i) => `- ${i.group ? `[project ${i.group}, keep together] ` : ''}${i.url}${i.caption ? ` (caption: ${i.caption})` : ''}`)
    case 'pricing_table':
      return block.tiers.map((t) => `- ${[t.name, t.price, t.description, ...t.features].filter(Boolean).join(' | ')}`)
    case 'logo_cloud':
      return block.logos.map((l) => `- ${l.name}: ${l.imageUrl}`)
    case 'generic_section':
      return [htmlToText(block.rawHtml)].filter(Boolean)
    case 'embed':
    case 'menu':
      return []
  }
}

const describeBlock = (block: ContentBlock): string => [outlineBlock(block), ...contentLines(block).map((line) => `      ${line.trim()}`)].join('\n')

const pageHeading = (page: PageSchema): string => `  ${page.title} (${page.archetype}, ${page.url}):`

const describePage = (page: PageSchema, schema: SiteSchema): string => {
  const blocks = page.blocks.map(describeBlock)
  // Only what the brief prints counts as shown: background, avatar and icon URLs and img tags aren't
  const shown = blocks.join('\n')
  const shownKeys = new Set((shown.match(/https?:\/\/[^\s"'()<>]+/g) ?? []).map(imageKey))
  const photos = (schema.images ?? []).filter((i) => i.kind === 'photo' && i.pageUrl === page.url && !shownKeys.has(imageKey(i.url)))
  return [
    pageHeading(page),
    ...blocks,
    ...(photos.length ? ['    - photos on this page:', ...photos.map((p) => `      - ${p.url}${(p.description ?? p.alt) ? ` (${p.description ?? p.alt})` : ''}${p.isGraphic ? ' [graphic: show it whole, never cropped]' : ''}`)] : []),
  ].join('\n')
}

const outlinePage = (page: PageSchema): string => [pageHeading(page), ...page.blocks.map(outlineBlock), '    (copy the text from the original page at that URL)'].join('\n')

// Claude repeats the whole brief to Lovable word for word, so every character costs time
const CONTENT_BUDGET = 30_000
// Menus print in full even in an outline, so a menu-heavy site can pass the budget. A menu is never cut (the original
// can't show it, its items are drawn by a script), so past this limit the brief fails instead
const PAGES_HARD_CAP = 40_000

/** Pages in full until the budget runs out; later ones as an outline that points at the original. */
const describePages = (schema: SiteSchema): string => {
  // Every page costs at least its outline (menus included), so that is reserved before any page gets its full copy
  const outlines = schema.pages.map(outlinePage)
  let used = outlines.reduce((sum, outline) => sum + outline.length, 0)
  const text = schema.pages
    .map((page, i) => {
      const outline = outlines[i] ?? outlinePage(page)
      const full = describePage(page, schema)
      const extra = full.length - outline.length
      if (used + extra > CONTENT_BUDGET) return outline
      used += extra
      return full
    })
    .join('\n\n')
  if (text.length > PAGES_HARD_CAP) throw new Error(`Prompt too long (${text.length} chars of pages, menus included in full). Use --max-pages to crawl fewer pages.`)
  return text
}

const describeContact = ({ footer, pages }: SiteSchema): string => {
  const block = pages.flatMap((p) => p.blocks).find((b) => b.type === 'contact_info')
  const contact = { ...(block?.type === 'contact_info' ? { phone: block.phone, email: block.email, address: block.address } : {}), ...footer }
  const lines = [
    contact.phone && `Phone: ${contact.phone}`,
    ...(footer?.otherPhones ?? []).map(({ label, number }) => `${label ? `${label} phone` : 'Other phone'}: ${number}`),
    contact.email && `Email: ${contact.email}`,
    contact.address && `Address: ${contact.address}`,
    footer?.hours && `Hours: ${footer.hours}`,
    footer?.license && `License: ${footer.license}`,
    ...(footer?.socialLinks ?? []).map(({ platform, url }) => `${platform}: ${url}`),
  ].filter(isPresent)
  return lines.length ? `\nContact details (show them in the footer, and the phone in the header as a tap-to-call button):\n${lines.map((l) => `  ${l}`).join('\n')}\n` : ''
}

/** The brief Lovable builds from: the site's real copy, photos and contact details, not just its headings. */
export const buildLovablePrompt = (schema: SiteSchema): string => {
  const { siteName, rootUrl, brandColors, nav, logoUrl, heroImageUrl, tagline } = schema
  const colorInfo = [brandColors.primary && `primary: ${brandColors.primary}`, brandColors.secondary && `secondary: ${brandColors.secondary}`].filter(Boolean).join(', ')

  return `Recreate this website as a modern, responsive React + Tailwind CSS app.

Site: ${siteName}
${tagline ? `Tagline: ${tagline}\n` : ''}Original URL: ${rootUrl}
Brand colors: ${colorInfo || 'not specified'}
${logoUrl ? `Logo: ${logoUrl}\n` : ''}${heroImageUrl ? `Home hero photo: ${heroImageUrl}\n` : ''}Navigation: ${nav.map((n) => n.label).join(', ') || 'one link per page below'}
${describeContact(schema)}
Pages:
${describePages(schema)}

Requirements:
- Preserve all content, copy, and site structure exactly
- Use only facts given here or on the original site; never invent testimonials, reviews, phone numbers, prices or claims
- Name buttons for where they go, never "Click here", and leave out text like "Click the link below"
- Use the brand colors throughout
${logoUrl ? '- Show the logo in the header, and use that same logo as the favicon\n' : ''}- Clean, modern design system with consistent spacing and typography
- End the footer of every page with one small line: the copyright on the left and, on the right of the same line, "Website design by c0d3ster", with "c0d3ster" linking to https://c0d3ster.com in a new tab (stacked and centered on phones)
- Fully responsive for mobile and desktop, with readable text contrast (WCAG AA) and images sized for each screen
- shadcn/ui components where appropriate`
}
