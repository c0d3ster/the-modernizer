import { exec } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SiteSchema } from '@modernizer/schema'
import { buildLovablePrompt } from './brief.js'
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

export { buildLovablePrompt } from './brief.js'
export type { LovableProject } from './claude-session.js'
