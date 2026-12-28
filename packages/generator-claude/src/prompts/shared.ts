import type { BrandColors, NavItem, SiteContact, SiteImage, SiteSchema } from '@modernizer/schema'
import { imageKey } from '@modernizer/schema'
import { designDirection, profileFor, verticalOf } from '@modernizer/design-guide'
import { relativizeNavItems } from '../route-utils.js'
import { homeRoutePath, reconcileNav, withHomeLink } from '../nav-reconciliation.js'
import { siteContact } from '../site-contact.js'
import { mainActionOf } from '../main-action.js'

export const formatColorInfo = (brandColors: BrandColors): string =>
  [
    brandColors.primary && `primary: ${brandColors.primary}`,
    brandColors.secondary && `second brand color: ${brandColors.secondary}`,
    brandColors.background && `background: ${brandColors.background}`,
    brandColors.text && `text foreground: ${brandColors.text}`,
  ].filter(Boolean).join(', ') || 'not specified — choose tastefully'

export const formatNav = (nav: NavItem[]): string =>
  nav.map((n) =>
    n.children?.length
      ? `${n.label} (${n.url}) > [${n.children.map((c) => `${c.label}: ${c.url}`).join(', ')}]`
      : `${n.label}: ${n.url}`
  ).join('\n  ') || 'none'

export const ICON_GUARDRAIL =
  'lucide-react for icons — only import icon names that actually exist in the package. Do not guess at plausible-sounding names (there is no `Fax`, for example — use `Printer` or `Phone` instead). If unsure whether an icon exists, use a common one you\'re confident about (Phone, Mail, MapPin, Clock, Check, X, Menu, ChevronDown, ArrowRight, Star, Users, Calendar, Facebook, Twitter, Instagram, Linkedin).'

export const PROVIDED_PRIMITIVES = `These files are generated deterministically and already correct — do NOT generate them, and do NOT redefine the components they export:
- package.json, next.config.ts, tsconfig.json, postcss.config.mjs
- src/app/layout.tsx (fonts, metadata and share tags, Navbar + <main> + Footer) and src/app/icon.svg (favicon, made from the header logo)
- src/app/globals.css — defines the full shadcn CSS variable theme (\`--color-primary\`, \`--color-card\`, \`--color-border\`, etc.) mapped from the site's brand colors, plus \`@layer base\` rules. It also sets the neutrals and corner radii for this business type, \`font-sans\` (body) and \`font-heading\` (h1-h3 use it automatically) from the next/font variables \`--font-body\` and \`--font-display\`, and \`--radius-button\` used by the Button primitive. Use Tailwind classes like \`bg-primary\`, \`text-primary-foreground\`, \`bg-card\`, \`border\`, \`bg-muted\`, \`text-muted-foreground\`, \`bg-accent\` throughout for consistent theming — do not invent your own color variables or write a competing global CSS reset.
- \`bg-secondary\` and \`bg-muted\` are LIGHT neutrals here, not the brand's second color. Pair every surface with its own text token (\`bg-secondary\` with \`text-secondary-foreground\`); for a dark section or footer use \`bg-foreground text-background\`. Never put \`text-background\` on a light surface.
- src/lib/utils.ts (cn helper)
- src/components/site/eyebrow.tsx — \`import { Eyebrow } from '@/components/site/eyebrow'\`; the one label style used above headings, on light sections and colored bands alike. Takes only children; do not restyle it
- src/components/site/page-header.tsx — \`import { PageHeader } from '@/components/site/page-header'\`; the title band that opens every inner page: \`<PageHeader eyebrow="..." title="..." subtitle="..." />\`. It takes text only, no buttons. It already renders the h1, the Eyebrow and the divider
- src/components/site/social-icon.tsx — \`import { SocialIcon } from '@/components/site/social-icon'\`; \`<SocialIcon platform="yelp" className="size-5" />\` draws a network's own mark in the current text color (facebook, instagram, x, linkedin, youtube, tiktok, yelp, pinterest, nextdoor). Use it for every social profile link, never lucide-react icons, which have no brand marks
- src/components/site/menu-category-nav.tsx —\`import { MenuCategoryNav } from '@/components/site/menu-category-nav'\`; sticky category links for a menu page
- src/components/ui/button.tsx, badge.tsx, card.tsx, accordion.tsx, avatar.tsx, separator.tsx (shadcn primitives, with \`asChild\`/Slot support where applicable) — import them from \`@/components/ui/<name>\`, do not redeclare them
Assume \`class-variance-authority\`, \`clsx\`, \`tailwind-merge\`, \`lucide-react\`, and the \`@radix-ui/*\` packages are already installed.`

const PROMPT_PHOTOS = 12

// Many small businesses' best brand asset is an illustrated emblem that the old site showed big
// over its hero photo; shrinking it to a 44px header mark throws that away.
export const LOGO_HERO_RULE =
  'If the logo is an emblem or illustrated mark (not just a line of text), also feature it large in the home hero: on desktop in its own column beside the headline and actions (about max-w-md), stacked above them on phones. Then lighten the hero photo with a light wash (e.g. a `from-background/95 via-background/85 to-background/60` gradient) and use dark text, so a dark or brand-colored logo stays legible.'

// A van or storefront with the name on it already does the logo's job in the hero
const BRANDED_HERO_RULE =
  'The home hero photo already shows the business\'s name or logo, so do not feature the logo in the hero: beside the photo it would say the same thing twice. Set light text over the photo on a dark scrim as described for the hero photo, and the logo stays in the header.'

// An even tint strong enough for the words hides the photo; one weak enough to show it leaves the words hard to read
export const HERO_SCRIM_RULE =
  'Text set over a photo sits on a directional scrim, strongest behind the words and fading out where there are none: on desktop, with the text on the left, a left-to-right gradient nearly solid behind it and almost clear over the far side (e.g. `lg:bg-gradient-to-r lg:from-black/90 lg:via-black/65 lg:to-black/10`), so the photo shows where there is no text. On phones the text spans the width, so the gradient runs bottom-up instead, at least as strong behind the text (e.g. `bg-gradient-to-t from-black/90 via-black/70 to-black/30`). A light wash for a dark logo takes the same shape in the background color. Never an even, weak tint over a busy photo.'

const LOGO_BADGE_RULE =
  'On a brand-colored or dark surface such as the footer, set the logo on a solid light badge (e.g. a `bg-background` circle of equal width and height, `shrink-0`, with a soft ring and shadow) so its colors never blend into the background. A logo that already sits on its own solid disc or badge needs no second one around it.'

const BRAND_WORDS = /\b(logo|lettered|lettering|branding|branded|decal|sign(?:age)?)\b/i

/** Whether a photo's description says it shows the business's name or mark (a lettered van, a sign). */
export const showsBrand = (shows: string | undefined, siteName: string): boolean => {
  if (!shows) return false
  const name = siteName.replace(/\b(llc|inc|co|ltd|the)\b\.?/gi, '').trim().toLowerCase()
  return BRAND_WORDS.test(shows) || (name.length > 2 && shows.toLowerCase().includes(name))
}

// Below this a logo looks soft when featured large; small businesses often only have a social avatar
const LARGE_LOGO_MIN_WIDTH = 400

// SiteImage.width is often only the <img width> attribute, the size it was displayed at, not the
// file's. It is the file's own when the URL encodes it ("w_600", "-600x400.png", "?w=600"), and a
// vector file has no resolution to run out of.
export const fileWidthOf = (image: SiteImage | undefined): number | undefined => {
  if (!image || /\.svg(?:[?#]|$)/i.test(image.url)) return undefined
  const encoded =
    /\/w_(\d+),h_\d+/.exec(image.url)?.[1] ??
    /-(\d{2,5})x\d{2,5}(?:x[\dx]+)?\.(?:jpe?g|png|webp|avif|gif)/i.exec(image.url)?.[1] ??
    /[?&](?:w|width)=(\d{2,5})\b/i.exec(image.url)?.[1]
  return encoded ? Number(encoded) : undefined
}

// The logo is its own badge: a light circle around it only adds a ring
const ROUND_LOGO_RULE =
  'The logo is already a round badge on its own solid disc: show it as it is everywhere, filling its circle edge to edge (`rounded-full`, the same size as any circle it sits in), never inside a second circle, ring, border or padded badge, on the footer too.'

const ROUND_LOGO = /\b(?:round|circular)\b.*\b(?:badge|emblem|seal|logo|disc)\b|\bsolid disc\b/i

/** Whether the logo is drawn on its own disc, from what the image is described as showing. */
export const isRoundLogo = (logo: SiteImage | undefined): boolean => ROUND_LOGO.test(logo?.description ?? '')

const logoFeatureRule = (width: number | undefined, brandedHero: boolean, round: boolean): string => {
  const small = width !== undefined && width < LARGE_LOGO_MIN_WIDTH
  const hero = brandedHero ? BRANDED_HERO_RULE : small ? LOGO_HERO_RULE.replace('(about max-w-md)', `(at most ${width}px wide)`) : LOGO_HERO_RULE
  return [small && `The logo file is only ${width}px wide: never show it wider than ${width}px anywhere, or it turns blurry.`, hero, round ? ROUND_LOGO_RULE : LOGO_BADGE_RULE].filter(Boolean).join(' ')
}

// A size only when it is the file's own (see fileWidthOf); the extractor's width and height are often the size the old
// page displayed it at, which would cap a large banner far below its real resolution. Otherwise only its shape.
const sizeOf = (image: SiteImage): string => {
  const { width, height } = image
  if (!width || !height) return ''
  const fileWidth = fileWidthOf(image)
  if (fileWidth) return ` [${fileWidth}x${Math.round((fileWidth * height) / width)}]`
  return ` [shape ${(width / height).toFixed(1)}:1, file size unknown]`
}

/** One image as a prompt line: its URL, what it shows, and whether it may be cropped. */
export const formatPhoto = (image: SiteImage): string => {
  const { url, description, alt, isGraphic } = image
  return `- ${url}${sizeOf(image)}${(description ?? alt) ? ` (shows: ${description ?? alt})` : ''}${isGraphic ? ' [GRAPHIC: never crop]' : ''}`
}

export const GRAPHIC_RULE =
  'An image marked [GRAPHIC: never crop] is a banner, sign, scan or illustration. Show all of it: give `next/image` a `width` and `height` with `h-auto object-contain`, sized as below, or an `object-contain` box. Never use `object-cover`, a fixed photo frame or a background for it, `rounded-full` or `overflow-hidden` with a rounded frame that cuts its corners, and never present it as a photo of the team or the work. In a gallery, put graphics in their own section, apart from the photo grid, with `items-start` so a tall scan does not stretch its neighbors into blank cards. Outside a gallery, a column holds one image: never stack two graphics (such as a logo and a mascot) on top of each other; move the second beside the text of another section, or leave it out. A graphic always sits beside or with text, like the rest of a section\'s content: never a section that holds only an image. Beside text, it matches the height of the text as well as its column\'s width allows: let the two-column grid stretch (`items-stretch`, not `items-center`), put the graphic in a box that fills its column (`relative h-full min-h-72 w-full`), and give `next/image` `fill`, `sizes` and `object-contain`, so a tall mascot grows to the height of the words beside it and a wide logo to the full width. Cap the box at the image\'s file width when the list gives one and it is narrower than the column (`[WxH]` after its URL; e.g. `mx-auto max-w-[512px]` for one listed 512 wide), so it never turns blurry. A `[shape ...]` entry only says the proportions: do not cap that one. The same file with another `?w=` is the same graphic. Write alt text from what an image "shows"; without that, keep it generic and never guess what is in it.'

/** The logo and the site's own photos, so the new site shows the real business instead of stock or nothing. */
export const formatImages = (schema: SiteSchema): string => {
  const logo = schema.images?.find((i) => i.url === schema.logoUrl)
  const logoAlt = logo?.alt
  const photos = (schema.images ?? []).filter((i) => i.kind === 'photo' && i.url !== schema.heroImageUrl).slice(0, PROMPT_PHOTOS)
  // What the hero shows decides whether a large logo beside it would only repeat it
  const heroKey = schema.heroImageUrl && imageKey(schema.heroImageUrl)
  const hero = heroKey ? schema.images?.find((i) => imageKey(i.url) === heroKey) : undefined
  const heroShows = hero?.description ?? hero?.alt
  const lines = [
    schema.logoUrl
      ? `- Logo: ${schema.logoUrl}${logoAlt ? ` (${logoAlt})` : ''}. Show it in the header, small (about h-9 on phones, h-11 on desktop, \`w-auto\`, \`object-contain\`), linking home, with the site name as its alt text instead of a separate text title. Never stretch, recolor or crop it. ${logoFeatureRule(fileWidthOf(logo), showsBrand(heroShows, schema.siteName), isRoundLogo(logo))}`
      : '- Logo: none found. Set the site name as a text wordmark in the heading font.',
    schema.heroImageUrl && `- Home hero photo (already chosen as the best of the site's photos): ${schema.heroImageUrl}${heroShows ? ` (shows: ${heroShows})` : ''}. Show it only as the home hero, never again on another page; where a section elsewhere wants an image and no photo is left for it, use one of the business's graphics (a wide logo, a mascot) instead. ${HERO_SCRIM_RULE}`,
    photos.length > 0 &&
      `- Other photos from the site, in page order. Use them where a section benefits from a picture (about, team, services, a gallery); never repeat one, and leave out any that would not fit:\n${photos.map((p) => `  ${formatPhoto(p)}`).join('\n')}`,
    `- ${GRAPHIC_RULE}`,
  ]
  return lines.filter(Boolean).join('\n')
}

export const LINK_GUARDRAIL =
  'Every nav URL above is already a local route path on THIS Next.js site (e.g. `/about`), not a link to the original live site — use `next/link`\'s `Link` component with that exact path for all internal navigation (navbar, footer, buttons, CTAs). Never hardcode the original site\'s domain or absolute URL for an internal link. Only use a plain `<a>` with a full URL for links that are genuinely external (e.g. social media, third-party booking systems).'

/** Hours, license, further numbers and profiles; each line only when the site states it. */
export const formatContactExtras = ({ otherPhones = [], hours, license, socialLinks = [] }: SiteContact): string =>
  [
    ...otherPhones.map(({ label, number }) => `- ${label ? `${label} phone` : 'Other phone'}: ${number}`),
    hours && `- Hours: ${hours}`,
    license && `- License: ${license}`,
    ...socialLinks.map(({ platform, url }) => `- ${platform} profile: ${url}`),
  ].filter(Boolean).join('\n')

/**
 * The large block of context (site info, nav, tech stack, provided primitives) shared by the
 * shell prompt and every page prompt, marked as a cache_control breakpoint — only the first call
 * to use a given version of this text pays full input-token price for it, every call after reads
 * it from cache at ~10% of the cost.
 *
 * `designSystemSpec`, when provided, is appended as its own section. It's the shell call's
 * hand-off of the spacing/card/heading/button conventions it already decided on (see
 * design-system.ts) — every page call gets the identical spec text, so this is still one
 * consistent cacheable block across all of them, just a different one than the shell used.
 */
export const buildSiteContextBlock = (schema: SiteSchema, designSystemSpec?: string): string => {
  const { siteName, rootUrl, brandColors, nav, pages, tagline } = schema
  const footer = siteContact(schema)
  // Nav is extracted from the site's own <nav> menu HTML; pages come from crawling
  // independently, and the two can drift out of sync (a nav entry with no crawled page 404s;
  // a crawled page with no nav entry is unreachable). Reconcile before handing nav to Claude
  // so the generated Navbar never links to a route that doesn't exist.
  const localNav = withHomeLink(reconcileNav(relativizeNavItems(nav, rootUrl), pages, rootUrl, siteName), homeRoutePath(pages, rootUrl))
  const direction = designDirection(profileFor(verticalOf(schema)), mainActionOf(schema)?.text ?? null)

  return `## Site
- Name: ${siteName}
- Original URL: ${rootUrl}
${tagline ? `- Tagline: ${tagline}` : ''}
- Brand colors: ${formatColorInfo(brandColors)}
${footer?.phone ? `- Phone: ${footer.phone}` : ''}
${footer?.email ? `- Email: ${footer.email}` : ''}
${footer?.address ? `- Address: ${footer.address}` : ''}
${formatContactExtras(footer)}

## Images (render remote images with \`next/image\`; their hosts are already allowed in next.config.ts)
${formatImages(schema)}

## Navigation (local route paths, already resolved for this site)
  ${formatNav(localNav)}

## Tech Stack
- Next.js 15 App Router, React 19, TypeScript strict mode
- Tailwind CSS v4 — the theme is already defined in globals.css, use Tailwind classes like \`bg-primary\`, \`text-primary-foreground\`, \`bg-card\`, \`border\`, \`bg-muted\`, \`text-muted-foreground\`, \`bg-accent\`
- shadcn/ui (Button, Card, Badge, Accordion, Avatar, Separator) — already provided at \`@/components/ui/<name>\`, import them, do not redeclare them
- ${ICON_GUARDRAIL}
- ${LINK_GUARDRAIL}
- Mobile-first responsive design

## Facts
Use only facts that appear in this prompt or the page content. Never invent customer quotes or testimonials, phone numbers, addresses, emails, hours, prices, ratings, review counts, years in business, awards or service areas. Never call the business insured, bonded, licensed, certified, guaranteed or available 24/7 unless the content says so: "licensed" alone does not make it "licensed and insured"; and never use placeholder numbers like 555. Never widen a claim: an in-house architect does not make every trade in-house, and a photo is not the business's own work unless the site says so. If a fact you would like to show is missing, leave that element out: no empty \`tel:\` or \`mailto:\` links, no hidden or "placeholder" buttons.

${direction}

## Already Provided
${PROVIDED_PRIMITIVES}${designSystemSpec ? `

## Design System (already decided for this site — apply these exact conventions everywhere; do not invent new spacing, card, heading, or button conventions)
${designSystemSpec}` : ''}`
}
