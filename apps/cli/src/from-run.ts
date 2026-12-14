import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { detectedProjectFeatureSchema, parseCandidatesCsv } from '@modernizer/schema'
import type { CandidateScore } from '@modernizer/schema'

/** What a discovery run already knows about one lead, so modernize doesn't re-derive it. */
export interface RunLead {
  businessName: string
  url: string
  placeId: string | null
  // The discovery query's business type, e.g. "cafe" or "17 Hands Coffee"
  businessType: string | null
  // Online ordering vendor seen during inspection, e.g. "Menufy"
  orderingVendor: string | null
}

const featuresSchema = detectedProjectFeatureSchema.array()

// project-features.ts writes the vendor into the detail: "Online ordering (Menufy)"
const ORDERING_DETAIL = /^Online ordering \((.+)\)$/

const hostOf = (url: string): string => {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return url.toLowerCase()
  }
}

const pickRow = (rows: CandidateScore[], placeId: string | undefined, url: string | undefined, dir: string): CandidateScore => {
  if (placeId) {
    const row = rows.find((r) => r.place_id === placeId)
    if (!row) throw new Error(`--place-id ${placeId} isn't in ${dir}/candidates.csv`)
    return row
  }
  if (url) {
    const host = hostOf(url)
    const matches = rows.filter((r) => hostOf(r.url) === host)
    if (matches.length === 1 && matches[0]) return matches[0]
    if (matches.length > 1) throw new Error(`${matches.length} leads in ${dir} use ${host}; pass --place-id`)
    throw new Error(`no lead in ${dir}/candidates.csv uses ${host}; pass --place-id`)
  }
  if (rows.length === 1 && rows[0]) return rows[0]
  throw new Error(`${dir} has ${rows.length} scored leads; pass a URL or --place-id to pick one`)
}

const readOrderingVendor = async (dir: string, placeId: string | null): Promise<string | null> => {
  if (!placeId) return null
  let text: string
  try {
    text = await readFile(join(dir, 'inspections.json'), 'utf-8')
  } catch {
    return null
  }
  const byPlace = JSON.parse(text) as Record<string, unknown>
  const parsed = featuresSchema.safeParse(byPlace[placeId] ?? [])
  const features = parsed.success ? parsed.data : []
  for (const { feature, detail } of features) {
    const vendor = feature === 'ecommerce_platform_integration' ? ORDERING_DETAIL.exec(detail)?.[1] : undefined
    if (vendor) return vendor
  }
  return null
}

/** Reads one scored lead from a discovery run folder (candidates.csv plus inspections.json). */
export const readRunLead = async (dir: string, opts: { placeId?: string; url?: string } = {}): Promise<RunLead> => {
  const rows = parseCandidatesCsv(await readFile(join(dir, 'candidates.csv'), 'utf-8'))
  const row = pickRow(rows, opts.placeId, opts.url, dir)
  const placeId = row.place_id ?? null
  return {
    businessName: row.business_name,
    url: row.url,
    placeId,
    businessType: row.vertical ?? null,
    orderingVendor: await readOrderingVendor(dir, placeId),
  }
}
