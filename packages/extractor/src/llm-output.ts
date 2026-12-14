/**
 * The model often returns an optional field as null ("heading": null) where the schemas expect it
 * left out, and one null fails the whole block. Drops null values from objects, recursively, so
 * the field reads as absent.
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** An object with its null fields dropped, recursively. */
export const withoutNullFields = (record: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(record)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNulls(v)])
  )

export const withoutNulls = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutNulls)
  return isRecord(value) ? withoutNullFields(value) : value
}
