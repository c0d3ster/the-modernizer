import type { SiteSchema, ContentBlock, BrandColors } from '@modernizer/schema'
import type { SiteTheme } from '@modernizer/design-guide'
import { blend, contrastRatio, ensureContrast, readableOn, TEXT_CONTRAST } from './contrast.js'

/**
 * Walks all blocks across all pages and collects unique external image hostnames.
 * Next.js requires every remote image hostname to be listed in `images.remotePatterns`
 * or it will block the request.
 */
export const collectImageHostnames = (schema: SiteSchema): string[] => {
  const hostnames = new Set<string>()

  const tryAdd = (url: string | undefined): void => {
    if (!url) return
    try {
      const { hostname, protocol } = new URL(url)
      if (protocol === 'http:' || protocol === 'https:') hostnames.add(hostname)
    } catch {
      // relative or malformed URL — skip
    }
  }

  const collectFromBlock = (block: ContentBlock): void => {
    switch (block.type) {
      case 'hero':
        tryAdd(block.backgroundImageUrl)
        break
      case 'feature_grid':
        block.features.forEach((f) => { tryAdd(f.iconUrl); tryAdd(f.imageUrl) })
        break
      case 'testimonial':
        block.testimonials.forEach((t) => tryAdd(t.avatarUrl))
        break
      case 'team_grid':
        block.members.forEach((m) => tryAdd(m.photoUrl))
        break
      case 'image_gallery':
        block.images.forEach((img) => tryAdd(img.url))
        break
      case 'logo_cloud':
        block.logos.forEach((l) => tryAdd(l.imageUrl))
        break
      case 'menu':
        block.categories.forEach((c) => c.items.forEach((item) => tryAdd(item.imageUrl)))
        break
    }
  }

  for (const page of schema.pages) {
    for (const block of page.blocks) collectFromBlock(block)
  }
  // The logo and the site's photo inventory, which generators may place anywhere
  tryAdd(schema.logoUrl)
  tryAdd(schema.heroImageUrl)
  schema.images?.forEach((img) => tryAdd(img.url))

  return [...hostnames]
}

export const generatePackageJson = (schema: SiteSchema): string =>
  JSON.stringify(
    {
      name: schema.siteName.toLowerCase().replace(/\s+/g, '-'),
      version: '0.1.0',
      private: true,
      scripts: {
        dev: 'next dev',
        build: 'next build',
        start: 'next start',
        lint: 'next lint',
      },
      dependencies: {
        next: '^15.0.0',
        react: '^19.0.0',
        'react-dom': '^19.0.0',
        // Same version as generator-claude's own dependency, which checks icon names against it
        'lucide-react': '0.400.0',
        'class-variance-authority': '^0.7.0',
        clsx: '^2.1.0',
        'tailwind-merge': '^3.0.0',
        '@radix-ui/react-accordion': '^1.2.0',
        '@radix-ui/react-avatar': '^1.1.0',
        '@radix-ui/react-separator': '^1.1.0',
        '@radix-ui/react-slot': '^1.2.0',
      },
      devDependencies: {
        typescript: '^5.0.0',
        '@types/node': '^22.0.0',
        '@types/react': '^19.0.0',
        '@types/react-dom': '^19.0.0',
        tailwindcss: '^4.0.0',
        '@tailwindcss/postcss': '^4.0.0',
        eslint: '^9.0.0',
        '@eslint/eslintrc': '^3.0.0',
        'eslint-config-next': '^15.0.0',
      },
    },
    null,
    2
  )

export const generateNextConfig = (imageHostnames: string[] = []): string => {
  // next/image only fetches listed hosts; old sites still serve some images over plain http
  const remotePatterns = imageHostnames
    .flatMap((hostname) => [`    { protocol: 'https', hostname: '${hostname}' },`, `    { protocol: 'http', hostname: '${hostname}' },`])
    .join('\n')

  const imagesBlock = imageHostnames.length > 0
    ? `  images: {\n    remotePatterns: [\n${remotePatterns}\n    ],\n  },\n`
    : ''

  return `import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Pins the tracing root to this project even when generated inside a parent monorepo
  // (e.g. .generated/ during local dev) — otherwise Next.js can infer the wrong workspace
  // root from an ancestor lockfile and mis-resolve dependencies during the build.
  outputFileTracingRoot: __dirname,
${imagesBlock}}

export default nextConfig
`
}

export const generateTsConfig = (): string =>
  JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2017',
        lib: ['dom', 'dom.iterable', 'esnext'],
        allowJs: true,
        skipLibCheck: true,
        strict: true,
        noEmit: true,
        esModuleInterop: true,
        module: 'esnext',
        moduleResolution: 'bundler',
        resolveJsonModule: true,
        isolatedModules: true,
        jsx: 'preserve',
        incremental: true,
        plugins: [{ name: 'next' }],
        paths: { '@/*': ['./src/*'] },
      },
      include: ['next-env.d.ts', '**/*.ts', '**/*.tsx', '.next/types/**/*.ts'],
      exclude: ['node_modules'],
    },
    null,
    2
  )

export const generatePostcss = (): string => `/** @type {import('postcss-load-config').Config} */
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
}

export default config
`

export const generatePrettier = (): string => `/** @type {import('prettier').Config} */
const config = {
  endOfLine: 'auto',
  singleQuote: true,
  semi: false,
  trailingComma: 'es5',
  jsxSingleQuote: true,
  printWidth: 80,
  tabWidth: 2,
  useTabs: false,
}

export default config
`

export const generateEslint = (): string => `import { dirname } from 'path'
import { fileURLToPath } from 'url'
import { FlatCompat } from '@eslint/eslintrc'

const __dirname = dirname(fileURLToPath(import.meta.url))
const compat = new FlatCompat({ baseDirectory: __dirname })

const eslintConfig = [
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
]

export default eslintConfig
`

/** Warm neutral when the schema does not specify a page background (avoids harsh #fff). */
const DEFAULT_PAGE_BACKGROUND = '#f4f1ec'

/** Only emit plausible CSS lengths (rem, px, em) for radii and tracking. */
const sanitizeLength = (value: string | undefined, fallback: string): string =>
  value && /^-?\d*\.?\d+(rem|px|em)$/.test(value.trim()) ? value.trim() : fallback

/** Only emit values that are plausible CSS colors; avoids broken or hostile input in generated CSS. */
const sanitizeThemeColor = (value: string | undefined, fallback: string): string => {
  if (value == null || typeof value !== 'string') return fallback
  const t = value.trim()
  if (/^#[0-9a-fA-F]{3,8}$/.test(t)) return t
  if (/^(?:rgb|hsl|oklch|hwb|lab|lch)\(/i.test(t)) return t
  return fallback
}

/**
 * Deterministic globals.css shared by every generator. Defines the standard shadcn/ui CSS
 * variable set (--color-primary, --color-card, --color-border, etc.) that the shadcn primitives
 * in @modernizer/ui rely on, mapped from the site's detected brand colors. All rules that must
 * win over Tailwind utilities live in `@layer base` — anything left unlayered would override
 * layered utilities like `mx-auto`/`px-4` regardless of specificity, per the CSS cascade layers spec.
 */
export interface Palette {
  primary: string
  primaryForeground: string
  background: string
  foreground: string
  muted: string
  mutedForeground: string
  card: string
  border: string
  accent: string
  /** The brand's second color, for small labels; a neutral when the brand has none that stands out */
  highlight: string
  highlightForeground: string
}

// Enough difference for a small filled label to be seen on the page and on a primary-colored band
const HIGHLIGHT_CONTRAST = 1.8

/** The site's theme colors, with text pairs guaranteed readable (shared by globals.css and the favicon). */
export const resolvePalette = (brandColors: BrandColors, theme?: SiteTheme): Palette => {
  // A site's own background wins; otherwise the vertical's neutral, then the warm default
  const background = sanitizeThemeColor(brandColors.background, sanitizeThemeColor(theme?.background, DEFAULT_PAGE_BACKGROUND))
  // The vertical's text color is tuned for its own light page; a site with a dark background needs
  // light text, and then the light neutrals would sit under it unreadably, so they follow the page.
  const foreground = readableOn(background, [sanitizeThemeColor(theme?.foreground, '#1c1917'), '#f5f5f4', '#1c1917'])
  const readsOnForeground = (value: string): boolean => (contrastRatio(foreground, value) ?? TEXT_CONTRAST) >= TEXT_CONTRAST
  const themeMuted = sanitizeThemeColor(theme?.muted, '#e8e5e0')
  const themeCard = sanitizeThemeColor(theme?.card, '#fffdfb')
  const themeAccent = sanitizeThemeColor(theme?.accent, '#ece8e2')
  const adapted = ![themeMuted, themeCard, themeAccent].every(readsOnForeground)
  const surface = (value: string, towardForeground: number): string => (readsOnForeground(value) ? value : blend(background, foreground, towardForeground))
  const muted = surface(themeMuted, 0.12)
  const card = surface(themeCard, 0.06)
  const accent = surface(themeAccent, 0.12)
  // Primary doubles as link/heading text (`text-primary`) on every light surface, so a pale brand
  // color (yellow, light blue) is deepened just enough to stay readable; the hue is kept.
  const primary = ensureContrast(sanitizeThemeColor(brandColors.primary, '#2563eb'), [background, card, muted])
  // Text on primary fills. The site's body text color is only a candidate, never assumed to fit.
  const primaryForeground = readableOn(primary, ['#ffffff', ...(brandColors.text ? [sanitizeThemeColor(brandColors.text, foreground)] : []), foreground])
  const highlight = [brandColors.secondary, brandColors.accent].find(
    (c): c is string => c !== undefined && [primary, background].every((surface) => (contrastRatio(c, surface) ?? 0) >= HIGHLIGHT_CONTRAST)
  )
  return {
    highlight: highlight ?? muted,
    highlightForeground: highlight ? readableOn(highlight, [foreground, '#ffffff', '#000000']) : primary,
    primary,
    primaryForeground,
    background,
    foreground,
    muted,
    mutedForeground: ensureContrast(sanitizeThemeColor(theme?.mutedForeground, '#57534e'), [background, card, muted]),
    card,
    border: adapted ? blend(background, foreground, 0.2) : sanitizeThemeColor(theme?.border, '#e0d9d0'),
    accent,
  }
}

export const generateGlobalsCss = (brandColors: BrandColors, theme?: SiteTheme): string => {
  const { primary, primaryForeground, background, foreground, muted, mutedForeground, card, border, accent, highlight, highlightForeground } = resolvePalette(brandColors, theme)
  const cardRadius = sanitizeLength(theme?.cardRadius, '0.75rem')
  const buttonRadius = sanitizeLength(theme?.buttonRadius, '0.375rem')
  const headingTransform = theme?.headingTransform ?? 'none'
  const headingTracking = sanitizeLength(theme?.headingTracking, '-0.02em')

  return `@import "tailwindcss";
@source "../";

/* Accordion keyframes (Radix UI) */
@keyframes accordion-down {
  from { height: 0; }
  to { height: var(--radix-accordion-content-height); }
}
@keyframes accordion-up {
  from { height: var(--radix-accordion-content-height); }
  to { height: 0; }
}

@theme {
  --color-primary: ${primary};
  --color-primary-foreground: ${primaryForeground};

  --color-background: ${background};
  --color-foreground: ${foreground};

  --color-muted: ${muted};
  --color-muted-foreground: ${mutedForeground};

  --color-secondary: ${muted};
  --color-secondary-foreground: ${foreground};

  --color-card: ${card};
  --color-card-foreground: ${foreground};

  --color-popover: ${card};
  --color-popover-foreground: ${foreground};

  --color-border: ${border};
  --color-input: ${border};
  --color-ring: ${primary};

  --color-accent: ${accent};
  --color-accent-foreground: ${foreground};

  --color-highlight: ${highlight};
  --color-highlight-foreground: ${highlightForeground};

  --color-destructive: #ef4444;
  --color-destructive-foreground: #ffffff;

  /* Fonts come from next/font variables set on <html> in the root layout; system fonts otherwise */
  --font-sans: var(--font-body, ui-sans-serif, system-ui, sans-serif);
  --font-heading: var(--font-display, var(--font-body, ui-sans-serif, system-ui, sans-serif));

  --radius: 0.5rem;
  --radius-sm: calc(0.5rem - 2px);
  --radius-md: calc(0.5rem - 2px);
  --radius-lg: 0.5rem;
  --radius-xl: ${cardRadius};
  --radius-button: ${buttonRadius};

  --animate-accordion-down: accordion-down 0.2s ease-out;
  --animate-accordion-up: accordion-up 0.2s ease-out;
}

@layer base {
  * {
    border-color: var(--color-border);
  }
  body {
    background-color: var(--color-background);
    color: var(--color-foreground);
    font-family: var(--font-sans);
  }
  h1, h2, h3 {
    font-family: var(--font-heading);
    text-transform: ${headingTransform};
    letter-spacing: ${headingTracking};
  }
}
`
}
