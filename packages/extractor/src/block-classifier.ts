import { PageArchetype, contentBlockSchema, pageArchetypeSchema } from '@modernizer/schema'
import type { ContentBlock } from '@modernizer/schema'
import { z } from 'zod'

import { LlmTruncatedError, callLlmWithTool } from './llm-client.js'
import { isRecord, withoutNullFields } from './llm-output.js'
import { classifyBlocksPrompt, classifyBlocksTool } from './prompts/classify-blocks.js'
import type { RawBlock } from './block-splitter.js'

// Each output block names the input block it came from
const outputBlockSchema = z.object({ index: z.number().int().nonnegative() }).passthrough()

const classificationResponseSchema = z.object({
  // An archetype off the list ("testimonials") must not throw away the page's blocks
  archetype: pageArchetypeSchema.catch(PageArchetype.Generic),
  blocks: z.array(z.unknown()),
})

export interface ClassificationResult {
  archetype: PageArchetype
  blocks: ContentBlock[]
}

// Splitting sections into several blocks makes the output long; a page that still runs past this
// is classified in halves
const CLASSIFY_MAX_TOKENS = 16_000

const genericOf = (rawBlocks: RawBlock[]): ContentBlock[] => rawBlocks.map((b) => ({ type: 'generic_section' as const, rawHtml: b.html }))

export const classifyBlocks = async (
  pageTitle: string,
  rawBlocks: RawBlock[]
): Promise<ClassificationResult> => {
  if (rawBlocks.length === 0) {
    return { archetype: PageArchetype.Generic, blocks: [] }
  }

  let toolResult: unknown
  try {
    toolResult = await callLlmWithTool<unknown>(classifyBlocksPrompt(pageTitle, rawBlocks), classifyBlocksTool, { maxTokens: CLASSIFY_MAX_TOKENS })
  } catch (err) {
    if (!(err instanceof LlmTruncatedError)) throw err
    if (rawBlocks.length === 1) {
      console.warn(`  [warn] page "${pageTitle}": one block's output ran past the token limit; kept it as a generic section`)
      return { archetype: PageArchetype.Generic, blocks: genericOf(rawBlocks) }
    }
    const middle = Math.ceil(rawBlocks.length / 2)
    console.warn(`  [warn] page "${pageTitle}": output ran past the token limit; classifying it in two halves`)
    const first = await classifyBlocks(pageTitle, rawBlocks.slice(0, middle))
    const second = await classifyBlocks(pageTitle, rawBlocks.slice(middle))
    // A half that fell back to generic says nothing about the page; take the other half's type
    const archetype = first.archetype === PageArchetype.Generic ? second.archetype : first.archetype
    return { archetype, blocks: [...first.blocks, ...second.blocks] }
  }

  const result = classificationResponseSchema.safeParse(toolResult)
  if (!result.success) {
    console.warn(`  [warn] page "${pageTitle}": tool response failed schema validation, falling back to generic blocks (${result.error.issues[0]?.path.join('.') || 'root'}: ${result.error.issues[0]?.message ?? 'invalid'})`)
    return { archetype: PageArchetype.Generic, blocks: genericOf(rawBlocks) }
  }
  const validated = result.data
  // One output per input with no usable index: the outputs line up with the inputs by position
  const byPosition = validated.blocks.length === rawBlocks.length

  // One input block may become several output blocks (a description next to contact details),
  // so group the outputs by the input they came from and keep input order
  const valid = new Map<number, ContentBlock[]>()
  const invalid = new Set<number>()
  validated.blocks.forEach((rawBlock, position) => {
    const parsed = outputBlockSchema.safeParse(rawBlock)
    const index = parsed.success && parsed.data.index < rawBlocks.length ? parsed.data.index : byPosition ? position : undefined
    if (index === undefined) {
      console.warn(`  [warn] page "${pageTitle}": output block ${position} has no usable index; dropped`)
      return
    }
    if (!isRecord(rawBlock)) {
      console.warn(`  [warn] page "${pageTitle}": output block ${position} is not an object; dropped`)
      return
    }
    const sourceHtml = rawBlocks[index]?.html ?? ''
    const { index: _index, ...fields } = withoutNullFields(rawBlock)

    // inject rawHtml for generic_section — model is not asked to echo it back
    const blockData = fields.type === 'generic_section' ? { ...fields, rawHtml: sourceHtml } : fields
    const blockResult = contentBlockSchema.safeParse(blockData)
    if (blockResult.success) {
      valid.set(index, [...(valid.get(index) ?? []), blockResult.data])
      return
    }
    const issue = blockResult.error.issues[0]
    console.warn(`  [warn] page "${pageTitle}": block ${index} (${String(fields.type)}) failed validation at ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}`)
    invalid.add(index)
  })

  // An input with no valid output keeps its place as a generic section instead of being lost. One
  // with some valid outputs keeps just those: the raw HTML would repeat what they already show.
  const missing = rawBlocks.flatMap((_, i) => (valid.has(i) || invalid.has(i) ? [] : [i]))
  if (missing.length) {
    console.warn(`  [warn] page "${pageTitle}": no output for block(s) ${missing.join(', ')}; kept them as generic sections`)
  }
  // A generic_section carries its whole input's HTML, so next to typed outputs from the same input
  // it would show their content twice: keep it only when it's that input's only output
  const blocks = rawBlocks.flatMap((raw, i): ContentBlock[] => {
    const outputs = valid.get(i)
    if (!outputs) return [{ type: 'generic_section', rawHtml: raw.html }]
    const typed = outputs.filter((b) => b.type !== 'generic_section')
    return typed.length ? typed : outputs
  })

  return { archetype: validated.archetype, blocks }
}
