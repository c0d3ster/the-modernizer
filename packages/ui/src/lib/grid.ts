/** Desktop columns for a grid of this many items, so no single item is left alone on the last row. */
export const gridColumns = (count: number): string => {
  if (count === 1) return 'mx-auto max-w-xl'
  if (count === 2) return 'sm:grid-cols-2'
  if (count % 3 === 0) return 'sm:grid-cols-2 lg:grid-cols-3'
  if (count % 4 === 0 || count % 3 === 1) return 'sm:grid-cols-2 lg:grid-cols-4'
  return 'sm:grid-cols-2 lg:grid-cols-3'
}
