import { contentBlockSchema, pageArchetypeSchema } from '@modernizer/schema'
import type { ContentBlock, PageArchetype } from '@modernizer/schema'
import { z } from 'zod'

import { callLlmWithTool } from './llm-client.js'
import { classifyBlocksPrompt, classifyBlocksTool } from './prompts/classify-blocks.js'
import type { RawBlock } from './block-splitter.js'

// Each output block names the input block it came from
const outputBlockSchema = z.object({ index: z.number().int().nonnegative() }).passthrough()

const classificationResponseSchema = z.object({
  archetype: pageArchetypeSchema,
  blocks: z.array(z.unknown()),
})

export interface ClassificationResult {
  archetype: PageArchetype
  blocks: ContentBlock[]
}

export const classifyBlocks = async (
  pageTitle: string,
  rawBlocks: RawBlock[]
): Promise<ClassificationResult> => {
  if (rawBlocks.length === 0) {
    return { archetype: 'generic' as PageArchetype, blocks: [] }
  }

  const prompt = classifyBlocksPrompt(pageTitle, rawBlocks)
  const toolResult = await callLlmWithTool<unknown>(prompt, classifyBlocksTool)

  const result = classificationResponseSchema.safeParse(toolResult)
  if (!result.success) {
    console.warn(`  [warn] page "${pageTitle}": tool response failed schema validation, falling back to generic blocks`)
return {
      archetype: 'generic' as PageArchetype,
      blocks: rawBlocks.map((b) => ({ type: 'generic_section' as const, rawHtml: b.html })),
    }
  }
  const validated = result.data

  // One input block may become several output blocks (a description next to contact details),
  // so group the outputs by the input they came from and keep input order
  const byInput = new Map<number, ContentBlock[]>()
  for (const rawBlock of validated.blocks) {
    const parsed = outputBlockSchema.safeParse(rawBlock)
    if (!parsed.success) continue
    const { index, ...fields } = parsed.data
    const sourceHtml = rawBlocks[index]?.html
    if (sourceHtml === undefined) continue

    // inject rawHtml for generic_section — model is not asked to echo it back
    const blockData = fields.type === 'generic_section' ? { ...fields, rawHtml: sourceHtml } : fields
    const blockResult = contentBlockSchema.safeParse(blockData)
    if (!blockResult.success) {
      const issue = blockResult.error.issues[0]
      console.warn(`  [warn] page "${pageTitle}": block ${index} (${String(fields.type)}) failed validation at ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}; kept as a generic section`)
    }
    const block: ContentBlock = blockResult.success ? blockResult.data : { type: 'generic_section', rawHtml: sourceHtml }
    byInput.set(index, [...(byInput.get(index) ?? []), block])
  }

  // An input the model skipped keeps its place as a generic section instead of being lost
  const missing = rawBlocks.flatMap((_, i) => (byInput.has(i) ? [] : [i]))
  if (missing.length) {
    console.warn(`  [warn] page "${pageTitle}": no output for block(s) ${missing.join(', ')}; kept them as generic sections`)
  }
  const blocks = rawBlocks.flatMap((raw, i): ContentBlock[] => byInput.get(i) ?? [{ type: 'generic_section', rawHtml: raw.html }])

  return { archetype: validated.archetype, blocks }
}
