import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { repairButtons } from './button-repair.js'
import { repairEscapes } from './escape-repair.js'
import { repairIcons } from './icon-check.js'
import { syntaxErrors } from './syntax-check.js'

const MODEL = 'claude-sonnet-5'
const MAX_TOKENS = 16_000
const MAX_ATTEMPTS = 3
const HEARTBEAT_MS = 30_000

// claude-sonnet-5 standard Sonnet-tier rate: $3/$15 per MTok (discounted to $2/$10 through 2026-08-31 —
// not reflected here since these constants should stay accurate after the intro window closes).
// Cache write/read multipliers are the standard 1.25x / 0.1x of the input rate (5-minute ephemeral TTL).
const INPUT_PRICE_PER_MTOK = 3.0
const OUTPUT_PRICE_PER_MTOK = 15.0
const CACHE_WRITE_PRICE_PER_MTOK = INPUT_PRICE_PER_MTOK * 1.25
const CACHE_READ_PRICE_PER_MTOK = INPUT_PRICE_PER_MTOK * 0.1

export interface UsageTotals {
  calls: number
  inputTokens: number
  outputTokens: number
  cacheCreationTokens: number
  cacheReadTokens: number
}

const usage: UsageTotals = { calls: 0, inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 }

export const getUsageTotals = (): UsageTotals => ({ ...usage })

// Check problems still there after the last retry, labelled by call, for the run's skipped report
const unresolved: string[] = []

export const getUnresolvedProblems = (): string[] => [...unresolved]

export const resetUsageTotals = (): void => {
  usage.calls = 0
  usage.inputTokens = 0
  usage.outputTokens = 0
  usage.cacheCreationTokens = 0
  usage.cacheReadTokens = 0
  unresolved.length = 0
}

export const costForUsage = (u: UsageTotals): number =>
  (u.inputTokens / 1_000_000) * INPUT_PRICE_PER_MTOK +
  (u.outputTokens / 1_000_000) * OUTPUT_PRICE_PER_MTOK +
  (u.cacheCreationTokens / 1_000_000) * CACHE_WRITE_PRICE_PER_MTOK +
  (u.cacheReadTokens / 1_000_000) * CACHE_READ_PRICE_PER_MTOK

const GeneratedFileSchema = z.object({
  path: z.string(),
  content: z.string(),
})

const WriteFilesInputSchema = z.object({
  files: z.array(GeneratedFileSchema),
})

export type GeneratedFile = z.infer<typeof GeneratedFileSchema>

const WRITE_FILES_TOOL = {
  name: 'write_files',
  description: 'Write all generated project files to disk',
  input_schema: {
    type: 'object' as const,
    properties: {
      files: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to project root (e.g. src/app/page.tsx)' },
            content: { type: 'string', description: 'Full file content' },
          },
          required: ['path', 'content'],
        },
      },
    },
    required: ['files'],
  },
}

let client: Anthropic | null = null

const getClient = (): Anthropic => {
  if (!client) {
    const apiKey = process.env['ANTHROPIC_API_KEY']
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set. Add it to your .env file.')
    client = new Anthropic({ apiKey })
  }
  return client
}

const SYSTEM_PROMPT =
  'You are an expert frontend engineer building a production-quality Next.js 15 + Tailwind CSS + shadcn/ui website. Produce beautiful, polished UI — as good as a professional agency designed it. Always call write_files with the complete generated file tree.'

/**
 * `cached` must be byte-identical across every call in a generation run (the shell call and
 * every page call share the same site-context block) so it can be marked with cache_control —
 * only the first call pays full input-token price for it, the rest read it from cache at ~10%.
 * `task` is the call-specific instructions and is never cached.
 */
export interface PromptParts {
  cached: string
  task: string
}

export interface CallOptions {
  verbose?: boolean
  /** Problems in otherwise valid files (invented quotes, empty call links); a retry is told about each one */
  check?: (files: readonly GeneratedFile[]) => string[]
}

const correctionNote = (problems: readonly string[]): string =>
  problems.length ? `\n\n## Fix these problems from your previous attempt\n${problems.map((p) => `- ${p}`).join('\n')}` : ''

/** Calls Claude with the write_files tool forced, validates the response, and retries on malformed output. */
export const callClaudeForFiles = async (prompt: PromptParts, label: string, { verbose = false, check }: CallOptions = {}): Promise<GeneratedFile[]> => {
  let files: GeneratedFile[] | undefined
  let problems: string[] = []
  // The latest attempt that parsed cleanly, used when a later attempt comes back unusable
  let lastValid: GeneratedFile[] | undefined
  // What that attempt's checks still found, so keeping it records them
  let lastValidProblems: string[] = []

  const finalize = (list: readonly GeneratedFile[]): GeneratedFile[] =>
    list.map((file) => {
      const { content, replaced } = repairIcons(file.path, file.content)
      if (replaced.length) process.stdout.write(`  [${label}] replaced icons lucide-react doesn't have: ${replaced.join(', ')}\n`)
      return { ...file, content }
    })

  const fallBack = (why: string): GeneratedFile[] | undefined => {
    if (!lastValid) return undefined
    process.stderr.write(`  [${label}] ${why}; kept the latest valid attempt\n`)
    unresolved.push(`${label}: ${why}; kept an earlier attempt`, ...lastValidProblems.map((problem) => `${label}: ${problem}`))
    return finalize(lastValid)
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !files; attempt++) {
    if (verbose) {
      process.stdout.write(attempt === 1 ? `  [${label}] calling Claude...\n` : `  [${label}] retrying...\n`)
    }

    const stream = getClient().messages.stream({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // claude-sonnet-5 runs adaptive thinking by default when `thinking` is omitted (unlike 4.5, which
      // never thought at all) — disabled explicitly to keep this call's cost/latency profile unchanged.
      thinking: { type: 'disabled' },
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      tools: [WRITE_FILES_TOOL],
      tool_choice: { type: 'tool', name: 'write_files' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt.cached, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: `${prompt.task}${correctionNote(problems)}` },
          ],
        },
      ],
    })

    let streamedChars = 0
    stream.on('inputJson', (partialJson) => {
      streamedChars += partialJson.length
    })

    const attemptStartTime = Date.now()
    const elapsedLabel = (): string => `${Math.round((Date.now() - attemptStartTime) / 1000)}s`

    const heartbeat = verbose
      ? setInterval(() => {
          process.stdout.write(`  [${label} - ${elapsedLabel()}] ...still generating (${streamedChars.toLocaleString()} chars streamed)\n`)
        }, HEARTBEAT_MS)
      : undefined

    const response = await stream.finalMessage().finally(() => {
      if (heartbeat) clearInterval(heartbeat)
    })

    // Accumulate across every attempt — a retried (malformed/missing tool_use) attempt still
    // consumed real tokens and should count toward the true total cost of this generation.
    usage.calls += 1
    usage.inputTokens += response.usage.input_tokens
    usage.outputTokens += response.usage.output_tokens
    usage.cacheCreationTokens += response.usage.cache_creation_input_tokens ?? 0
    usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0

    const toolUse = response.content.find((b) => b.type === 'tool_use' && b.name === 'write_files')
    if (!toolUse || toolUse.type !== 'tool_use') {
      if (attempt === MAX_ATTEMPTS) {
        if ((files = fallBack('Claude did not return a write_files tool call'))) continue
        throw new Error(`[${label}] Claude did not return a write_files tool call`)
      }
      continue
    }

    const parsed = WriteFilesInputSchema.safeParse(toolUse.input)
    if (!parsed.success) {
      if (attempt === MAX_ATTEMPTS) {
        if ((files = fallBack('Claude returned malformed files'))) continue
        throw new Error(`[${label}] Claude returned malformed files (stop_reason: ${response.stop_reason}): ${parsed.error.message}`)
      }
      continue
    }

    // Repaired before any check, so the checks see what a visitor will read ("didn\u2019t" is a real quote)
    const repaired = parsed.data.files.map((file) => ({ ...file, content: repairButtons(file.path, repairEscapes(file.path, file.content)) }))

    // A corrupted line in a generated file breaks the whole build; retry the call when one parses badly
    const errors = syntaxErrors(repaired)
    if (errors.length) {
      process.stderr.write(`  [${label}] generated code has syntax errors (attempt ${attempt}/${MAX_ATTEMPTS}): ${errors.slice(0, 3).join('; ')}\n`)
      if (attempt < MAX_ATTEMPTS) continue
      // Prefer an earlier attempt that parsed over an unbuildable last one; with none, keep this one
      // rather than lose the page (the warning above says why it may not build)
      if ((files = fallBack('the last attempt has syntax errors'))) continue
      unresolved.push(...errors.map((error) => `${label}: syntax error kept in the page, it may not build: ${error}`))
    } else {
      lastValid = repaired
    }

    problems = errors.length ? [] : (check?.(repaired) ?? [])
    if (!errors.length) lastValidProblems = problems
    if (problems.length) {
      process.stderr.write(`  [${label}] generated content has problems (attempt ${attempt}/${MAX_ATTEMPTS}):\n${problems.map((p) => `    - ${p}\n`).join('')}`)
      if (attempt < MAX_ATTEMPTS) continue
      process.stderr.write(`  [${label}] WARNING: kept the last attempt with the problems above; fix them by hand before showing this site\n`)
      unresolved.push(...problems.map((problem) => `${label}: ${problem}`))
    }

    files = finalize(repaired)

    if (verbose) {
      process.stdout.write(
        `  [${label} - ${elapsedLabel()}] wrote ${files.length} file(s), ${response.usage.output_tokens.toLocaleString()} output tokens\n`
      )
    }
  }

  if (!files) throw new Error(`[${label}] Claude failed to return valid files`)
  return files
}
