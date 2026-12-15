import type { ContentBlock, PageSchema, SiteSchema } from '@modernizer/schema'
import type { PromptParts } from '../llm-client.js'
import { routePathToFilePath, urlToRoutePath } from '../route-utils.js'
import { profileFor, verticalOf } from '@modernizer/design-guide'
import { buildSiteContextBlock } from './shared.js'
import { menuFavorites, type MenuFavorites } from '../menu-favorites.js'

// Inner pages are reached from the menu, so the visitor already knows where they are: a full
// photo hero there only pushes the content they came for below the first screen.
export const INNER_PAGE_HEADER_RULE =
  'Open with a compact, styled title band, not a tall photo hero: a brand-colored band (`bg-primary text-primary-foreground`, optionally with a faint photo texture at low opacity under a brand gradient), centered, with a short uppercase eyebrow, the h1, a small decorative divider and a one-line subtitle, about `py-10 sm:py-12` in all. Never `min-h-[50vh]` or taller. The page\'s own content must start on the first screen.'

// A menu page is a tool: people open it to see items and prices, not to read a header
export const MENU_PAGE_RULE =
  'This page holds a menu: get the items on screen right away. Fold hours or ordering notes into the title band as one short line (no separate hours card above the menu). Under the header, add a sticky category bar (sticky just below the site header) as a small client component: it wraps to at most two centered lines on desktop and scrolls sideways on phones (no visible scrollbar, a fade at the edge), uses short labels (drop parentheticals and sizes, e.g. "Scones (Online Ordering)" becomes "Scones"; keep full names in the section headings), highlights the category currently in view as the page scrolls (a scroll listener comparing each section\'s top to the bar\'s bottom, plus the last category at the very bottom), and keeps the active pill scrolled into view on phones. Give each category section a `scroll-mt-*` that clears both sticky bars, and keep the spacing between categories tight.'

const formatFavorites = ({ menuPath, items }: MenuFavorites): string =>
  `## Menu Favorites (real items from the menu at ${menuPath}; feature these on the home page)
${items.map((i) => `- ${i.name}, ${i.price}${i.description ? `: ${i.description}` : ''} (photo: ${i.imageUrl})`).join('\n')}`

const homeOrderRule = (favorites: MenuFavorites | undefined): string =>
  `Order the home page sections: hero, a short about section, ${favorites ? `the Menu Favorites above as cards with photo, name and price, ending in a secondary "See the full menu" button to ${favorites.menuPath}` : 'what the business offers'}, one photo gallery section, community or testimonials if the content has them, then hours and location, then one closing call-to-action section. Never place two photo-only grids on the page, and do not label unlabeled photos as "menu highlights".`

const serializeBlock = (block: ContentBlock): string => {
  if (block.type === 'generic_section') {
    const truncated = block.rawHtml.length > 600
      ? block.rawHtml.substring(0, 600) + '...[truncated]'
      : block.rawHtml
    return JSON.stringify({ ...block, rawHtml: truncated })
  }
  if (block.type === 'embed') {
    return JSON.stringify({ ...block, embedHtml: block.embedHtml.substring(0, 300) + '...' })
  }
  return JSON.stringify(block)
}

/**
 * Builds the prompt for a single page.tsx. The shell (layout/navbar/footer) is generated
 * separately. `designSystemSpec` is the shell call's hand-off of the spacing/card/heading/button
 * conventions it already decided on (see design-system.ts) — pass the same string for every page
 * in a run so the cached block stays identical across all of them.
 */
export const buildPagePrompt = (schema: SiteSchema, page: PageSchema, designSystemSpec: string): PromptParts => {
  const { rootUrl } = schema
  const filePath = routePathToFilePath(urlToRoutePath(page.url, rootUrl))
  const blocks = page.blocks.map((b) => `  ${serializeBlock(b)}`).join('\n')
  const isHome = urlToRoutePath(page.url, rootUrl) === '/'
  const hasMenu = page.blocks.some((b) => b.type === 'menu')
  const favorites = isHome ? menuFavorites(schema) : undefined
  const mainAction = profileFor(verticalOf(schema)).primaryAction.label

  return {
    cached: buildSiteContextBlock(schema, designSystemSpec),
    task: `You are building a single page for this site.

## Page
- Title: ${page.title}
- Archetype: ${page.archetype}
- File: ${filePath}

## Content Blocks
${blocks}
${favorites ? `\n${formatFavorites(favorites)}\n` : ''}
## Additional Notes
- The root layout (src/app/layout.tsx) already renders the Navbar and Footer around every page and wraps the page in \`<main>\` — do NOT render or import Navbar/Footer here, do NOT use a \`<main>\` element (wrap all of the page's sections in a fragment instead), and do NOT import './globals.css' here
- If a \`hero\` block has a \`backgroundImageUrl\`, ${isHome ? 'render it as a full-bleed background via `next/image` (`fill` + `object-cover`), not just a color' : 'use it only as the faint texture inside the title band described below'}
${isHome ? `- ${homeOrderRule(favorites)}` : `- ${INNER_PAGE_HEADER_RULE}`}
${hasMenu ? `- ${MENU_PAGE_RULE}\n` : ''}- The header already shows the main action ("${mainAction}"). On this page use it as a primary button at most twice (${isHome ? 'the hero and the closing call-to-action section' : 'the title band or the closing section'}); everywhere else link onward with a secondary button to the page that fits ("See the full menu", "See the full gallery")
- Section eyebrows name the section ("About us", "Visit us"), never the business name, and never repeat the heading under them. Rewrite headings that the old site set in ALL CAPS in normal sentence or title case
- Photos that are already cut out (circular or transparent PNGs) go in without a card frame, ring or border: crop them to a circle with \`rounded-full\` and a soft shadow instead

## Required File
Generate exactly one file: ${filePath} — the default-exported page component for this route. Do NOT use Next.js dynamic route syntax like [slug] or [...slug].

## Quality Bar
- Follow the Design System section above exactly — same container/padding, section spacing, card style, heading scale, button conventions, and hero treatment as every other page. Do not invent your own variant of any of these; this page must look like it was built by the same person as the rest of the site
- Use the brand colors meaningfully throughout — hero backgrounds, buttons, accents
- Real content from the blocks above — no placeholders, no Lorem Ipsum, and no facts that are not in the content (see Facts above)
- Every button must stay readable on its background: an outline or secondary button over a photo or dark section needs light text and a light border on a transparent background, never light text on a light fill
- Semantic HTML, accessible (aria labels, alt text, a \`title\` on every \`<iframe>\`); headings go down one level at a time (h1, then h2, then h3)
- Text stays readable: never fade text with opacity modifiers (\`text-white/70\`, \`text-primary-foreground/80\`); use \`text-muted-foreground\` on light surfaces and the full-strength foreground token on colored ones
- Generous whitespace, strong visual hierarchy

Call write_files with this one file.`,
  }
}
