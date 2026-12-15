import { exec } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MenuBlock, SiteSchema } from '@modernizer/schema'
import { createLovableProject, outcomeOf } from './claude-session.js'
import type { LovableProject } from './claude-session.js'

const LOVABLE_BUILD_URL = 'https://lovable.dev/'
const PROMPT_LIMIT = 50_000

/**
 * A local page that redirects to the Lovable URL. The URL carries the whole prompt, so passing it on
 * the command line breaks: cmd.exe caps a command at 8,191 characters and a menu-heavy prompt runs
 * far past that. The opener only ever sees this file's short path.
 */
export const writeRedirectPage = (url: string, dir = tmpdir()): string => {
  const file = join(dir, `modernizer-lovable-${Date.now()}.html`)
  const target = JSON.stringify(url).replace(/</g, '\\u003c')
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>Opening Lovable...</title><script>location.replace(${target})</script>`)
  return file
}

const openBrowser = (url: string): void => {
  const file = writeRedirectPage(url)
  const cmd = process.platform === 'win32' ? `start "" "${file}"`
    : process.platform === 'darwin' ? `open "${file}"`
    : `xdg-open "${file}"`
  exec(cmd, (err) => {
    if (err) process.stderr.write(`Couldn't open the browser (${err.message}). Open this file in it: ${file}\n`)
  })
}

// The menu in full: the original is drawn by the ordering vendor's script, so Lovable can't read it
const describeMenu = ({ categories, orderUrl }: MenuBlock): string => {
  const button = orderUrl ? `"Order online" button linking to ${orderUrl}` : 'no order button (the ordering link is still to come)'
  const lines = categories.flatMap(({ name, description, items }) => [
    `      ${name}${description ? ` (${description})` : ''}:`,
    ...items.map((item) => `        - ${item.name}, ${item.price}${item.description ? `: ${item.description}` : ''}`),
  ])
  return [`    - menu, every item and price exactly as listed, ${button}:`, ...lines].join('\n')
}

export const buildLovablePrompt = (schema: SiteSchema): string => {
  const { siteName, rootUrl, brandColors, pages, nav } = schema

  const navItems = nav.map(n => n.label).join(', ')
  const colorInfo = [
    brandColors.primary && `primary: ${brandColors.primary}`,
    brandColors.secondary && `secondary: ${brandColors.secondary}`,
  ].filter(Boolean).join(', ')

  const pageDescriptions = pages.map(p => {
    const blockSummary = p.blocks
      .map(b => (b.type === 'menu' ? describeMenu(b) : `    - ${b.type}${('heading' in b && b.heading) ? `: "${b.heading}"` : ''}`))
      .join('\n')
    return `  ${p.title} (${p.archetype}):\n${blockSummary}`
  }).join('\n\n')

  return `Recreate this website as a modern, responsive React + Tailwind CSS app.

Site: ${siteName}
Original URL: ${rootUrl}
Brand colors: ${colorInfo || 'not specified'}
Navigation: ${navItems}

Pages:
${pageDescriptions}

Requirements:
- Preserve all content, copy, and site structure exactly
- Use the brand colors throughout
- Clean, modern design system with consistent spacing and typography
- Fully responsive for mobile and desktop
- shadcn/ui components where appropriate`
}

/**
 * Creates the Lovable project through a Claude Code session using the Lovable MCP server, and returns
 * its links. If that fails (no Claude Code, no Lovable server, Lovable error), it falls back to opening
 * Lovable in the browser with the prompt, and returns null.
 */
export const generateLovable = async (schema: SiteSchema, verbose = false): Promise<LovableProject | null> => {
  const prompt = buildLovablePrompt(schema)

  if (verbose) {
    process.stdout.write(`  Prompt length: ${prompt.length} chars (limit: ${PROMPT_LIMIT.toLocaleString()})\n`)
  }

  if (prompt.length > PROMPT_LIMIT) {
    throw new Error(`Prompt too long (${prompt.length} chars). Use --max-pages to crawl fewer pages.`)
  }

  process.stdout.write(`\nCreating the Lovable project through Claude Code...\n`)
  try {
    const project = await createLovableProject(prompt, verbose)
    process.stdout.write(`  Project: ${project.projectId}\n`)
    if (project.editorUrl) process.stdout.write(`  Editor:  ${project.editorUrl}\n`)
    if (project.previewUrl) {
      const live = project.creationStatus === 'completed' ? 'ready' : 'live once the build finishes'
      process.stdout.write(`  Preview: ${project.previewUrl} (${live})\n`)
    }
    if (project.briefMatches === false) {
      process.stderr.write('  Warning: the text Claude sent to Lovable differs from the brief; check the first message in the Lovable project.\n')
    }
    return project
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Past this point a project may exist; opening the autosubmit URL would create and charge for a second one
    if (outcomeOf(err) !== 'not-created') {
      process.stderr.write(`  ${message}\n  A Lovable project may already exist: check lovable.dev before trying again. Not opening the browser, to avoid a second project.\n`)
      return null
    }
    process.stderr.write(`  Couldn't create it through Claude Code (${message}); opening Lovable in the browser instead.\n`)
  }

  const url = `${LOVABLE_BUILD_URL}?autosubmit=true#prompt=${encodeURIComponent(prompt)}`
  process.stdout.write(`Log in if prompted — the project will build automatically.\n\n`)
  openBrowser(url)
  return null
}

export type { LovableProject } from './claude-session.js'
