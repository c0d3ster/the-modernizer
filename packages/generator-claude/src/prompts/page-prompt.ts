import { compactHtml, imageKey } from '@modernizer/schema'
import type { ContentBlock, MenuBlock, PageSchema, SiteSchema } from '@modernizer/schema'
import type { PromptParts } from '../llm-client.js'
import { profileFor, verticalOf } from '@modernizer/design-guide'
import { isHomePage, routePathToFilePath, urlToRoutePath } from '../route-utils.js'
import { menuCategoryLinks } from '@modernizer/ui/menu-labels'
import { mainActionOf } from '../main-action.js'
import { buildSiteContextBlock, formatPhoto } from './shared.js'
import { menuFavorites, type MenuFavorites } from '../menu-favorites.js'

// Inner pages are reached from the menu, so the visitor already knows where they are: a full
// photo hero there only pushes the content they came for below the first screen.
export const INNER_PAGE_HEADER_RULE =
  'Open with the provided `PageHeader` (title, one-line subtitle). Never write your own title band, wrap this one or add a background, gradient or photo to it: it must be identical on every page. Never follow it with a full-width photo or a second big title. The page\'s own content must start on the first screen.'

// A menu page is a tool: people open it to see items and prices, not to read a header
export const MENU_PAGE_RULE =
  'This page holds a menu: get the items on screen right away. Fold hours or ordering notes into the title band as one short line (no separate hours card above the menu). For the sticky category bar use the provided `MenuCategoryNav` (it already handles sticking below the header, highlighting the category in view and phone scrolling; do not write your own). Render it as the first child of the one container div that also holds every category section, so it stays stuck for the whole menu. That container must carry the horizontal padding `px-4 sm:px-6 lg:px-8` itself (for example `max-w-7xl mx-auto px-4 sm:px-6 lg:px-8`), because `MenuCategoryNav` pulls its edges out with negative margins (`-mx-4 sm:-mx-6 lg:-mx-8`): any other padding, or none, makes the page scroll sideways. Give each category section the matching id below plus `scroll-mt-36 lg:scroll-mt-48`, show full names in the section headings, and keep the spacing between categories tight. Keep the page itself a server component (no "use client").'

// The menu sits on the home page: the hero and the other sections come first, so no sticky bar
export const HOME_MENU_RULE =
  'This page also holds the full menu. Keep the hero-first order above, then render the menu as its own section after the hero and about section: every category as a block with the matching id below and its full name as the heading, each item with its name, price, description and photo (when listed), tightly spaced. Do not add a category bar or a separate "See the full menu" button, since the menu is on this page.'

const formatCategoryLinks = (menu: MenuBlock, intro: string): string =>
  `  ${intro}: \`categories={${JSON.stringify(menuCategoryLinks(menu.categories.map((c) => c.name)))}}\``

const formatFavorites = ({ menuPath, items }: MenuFavorites): string =>
  `## Menu Favorites (real items from the menu at ${menuPath}; feature these on the home page)
${items.map((i) => `- ${i.name}, ${i.price}${i.description ? `: ${i.description}` : ''}${i.imageUrl ? ` (photo: ${i.imageUrl})` : ''}`).join('\n')}`

const PHOTO_RULE = 'Never place two photo-only grids on the page, and do not label unlabeled photos as "menu highlights".'

// A cafe's or restaurant's home is its menu favorites; every other vertical follows the home page
// order in its own Design Direction
export const HEADLINE_RULE =
  'The h1 says what the business does and where, or uses its own slogan. Never make a call to action the headline ("Contact us", "Call today", "Get a free estimate"); that is the button\'s job. Never point to something this site does not have, such as "contact us below" or "fill out the form" with no form under it.'

const LABEL_RULE =
  'Put every label above a heading in the provided `<Eyebrow>` (or `PageHeader`\'s `eyebrow`), never a Badge or your own styled text. Eyebrows name the section ("About us", "Visit us"), never the business name, and never repeat words of the heading under them ("Photos" over "Gallery", not "Gallery" over "Gallery"); leave the eyebrow out if it would add nothing.'
export const NO_LABEL_RULE =
  'No labels above headings on this site: never use `<Eyebrow>` or pass `eyebrow` to `PageHeader`. Only a license line in the home hero may sit above a heading, as plain bold capitals with no pill or badge.'

const homeOrderRule = (favorites: MenuFavorites | undefined, sellsFood: boolean): string =>
  sellsFood || favorites
    ? `Order the home page sections: hero, a short about section, ${favorites ? `the Menu Favorites above as cards with name, price and photo (where one is listed; do not pair an item with a photo of something else), ending in a secondary "See the full menu" button to ${favorites.menuPath}` : 'what the business offers'}, one photo gallery section, community or testimonials if the content has them, then hours and location, then one closing call-to-action section. ${PHOTO_RULE}`
    : `Order the home page sections as "Home page, in this order" in the Design Direction says, using only what the content provides. ${PHOTO_RULE}`

// Enough for a long page of text; a low cap here once cut off every testimonial on a page, and the
// model made one up to fill the gap
const MAX_GENERIC_CHARS = 12_000
const PAGE_PHOTOS = 12

const formatPagePhotos = (schema: SiteSchema, page: PageSchema): string => {
  // The home hero is the home page's alone: the old About page's van photo isn't the About page's any more
  const hero = schema.heroImageUrl && !isHomePage(schema, page) ? imageKey(schema.heroImageUrl) : undefined
  const photos = (schema.images ?? []).filter((i) => i.kind === 'photo' && i.pageUrl === page.url && imageKey(i.url) !== hero).slice(0, PAGE_PHOTOS)
  if (!photos.length) return ''
  return `\n## Photos on this page of the original site\n${photos.map(formatPhoto).join('\n')}\n`
}

const serializeBlock = (block: ContentBlock): string => {
  if (block.type === 'generic_section') {
    const html = compactHtml(block.rawHtml)
    return JSON.stringify({ ...block, rawHtml: html.length > MAX_GENERIC_CHARS ? `${html.slice(0, MAX_GENERIC_CHARS)}...[truncated]` : html })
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
  const isHome = isHomePage(schema, page)
  const sellsFood = ['cafe', 'restaurant'].includes(verticalOf(schema))
  const menu = page.blocks.find((b): b is MenuBlock => b.type === 'menu')
  const favorites = isHome ? menuFavorites(schema) : undefined
  const mainAction = mainActionOf(schema)

  return {
    cached: buildSiteContextBlock(schema, designSystemSpec),
    task: `You are building a single page for this site.

## Page
- Title: ${page.title}
- Archetype: ${page.archetype}
- File: ${filePath}

## Content Blocks
${blocks || '  (none: the original page has no text of its own)'}
${formatPagePhotos(schema, page)}${favorites ? `\n${formatFavorites(favorites)}\n` : ''}
## Additional Notes
- If the content above is thin, make a short page from what is there (its photos, the site's contact details, text from this prompt). Never pad it with claims, stories or descriptions of the business that the original does not make
- The root layout (src/app/layout.tsx) already renders the Navbar and Footer around every page and wraps the page in \`<main>\` — do NOT render or import Navbar/Footer here, do NOT use a \`<main>\` element (wrap all of the page's sections in a fragment instead), and do NOT import './globals.css' here
- If a \`hero\` block has a \`backgroundImageUrl\`, ${isHome ? 'render it as a full-bleed background via `next/image` (`fill` + `object-cover`), not just a color' : 'do not use it behind the page header; place it beside text in a section below if it fits'}
${isHome ? `- ${homeOrderRule(favorites, sellsFood)}\n- ${HEADLINE_RULE}` : `- ${INNER_PAGE_HEADER_RULE}`}
${menu ? `- ${isHome ? HOME_MENU_RULE : MENU_PAGE_RULE}\n${formatCategoryLinks(menu, isHome ? 'Category ids and names' : 'Pass exactly this to MenuCategoryNav')}\n` : ''}${mainAction ? `- The header already shows the main action ("${mainAction.text}", linking to ${mainAction.url}). Always use that exact link. On this page use it as a primary button ${isHome ? 'at most twice (the hero and the closing call-to-action section)' : 'at most once, in the closing section'}; never swap in another action the site does not offer (such as reservations)\n` : ''}- Link onward with a secondary button only from a section that previews another page (menu favorites to "See the full menu", a few photos to "See the full gallery"). A page that previews nothing needs no such button; the header already links everywhere
- ${profileFor(verticalOf(schema)).sectionLabels ? LABEL_RULE : NO_LABEL_RULE} Rewrite headings that the old site set in ALL CAPS in normal sentence or title case
- A portrait shows the whole head: a frame close to the photo's shape, or \`object-cover object-top\`
- Photos (never graphics) that are already cut out (circular or transparent PNGs) go in without a card frame, ring or border: crop them to a circle with \`rounded-full\` and a soft shadow instead

- Show every image of an \`image_gallery\` block with its caption, grouped under a heading per project when captions repeat. Images with the same \`group\` are one project or event: give each group its own slideshow or scrolling row, never one mixed grid${isHome || !schema.heroImageUrl ? '' : ' (except the home hero photo, which is the home page\'s alone: leave it out of the gallery here)'}
- A filler item such as "& More!!" is not a card: leave it out of the grid and, if it helps, end the section with one line of text
- Size a grid to its item count so no card is left alone on the last row: 4 items go 2 by 2 (or 4 across), never 3 plus 1
- Copy customer quotes word for word with the author given for that quote, and show every quote the content has; never write one yourself, not even as an example; to shorten one, cut whole sentences and mark the cut with an ellipsis
- If the content states a review rating, show it as a small badge (stars filled to the rating, the number, the review count and the source), not inside a sentence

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
