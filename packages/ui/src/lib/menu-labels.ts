const SHORT_LABEL_MAX = 20

/**
 * A pill-sized name for a menu category. Vendor menus carry notes in category names ("Scones
 * (Online Ordering)", "Protein Coffees 16oz Iced Only"); the section heading keeps the full name.
 */
export const shortCategoryLabel = (name: string): string => {
  const words = name
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !/\d/.test(w))
  const kept: string[] = []
  for (const word of words) {
    if (kept.length > 0 && [...kept, word].join(' ').length > SHORT_LABEL_MAX) break
    kept.push(word)
  }
  // Never end on a connector or a dangling comma ("Biscuits, Sandwiches &")
  while (kept.length > 1 && /^(&|and|or|with|-)$/i.test(kept[kept.length - 1] ?? '')) kept.pop()
  const label = kept.join(' ').replace(/[,;:]$/, '')
  return label || name
}

/**
 * Pill labels for a whole menu. Shortening can make two categories read the same ("6 Inch Subs"
 * and "12 Inch Subs" both lose their numbers), so those keep their full names.
 */
export const shortCategoryLabels = (names: readonly string[]): string[] => {
  const shorts = names.map(shortCategoryLabel)
  const count = (label: string): number => shorts.filter((s) => s.toLowerCase() === label.toLowerCase()).length
  return shorts.map((short, i) => (count(short) > 1 ? (names[i] ?? short) : short))
}

/** Index-prefixed so two categories with the same name still get their own anchor. */
export const menuCategoryId = (name: string, index: number): string =>
  `menu-${index + 1}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`

/** The id and pill label for each category of a menu, in order. */
export const menuCategoryLinks = (names: readonly string[]): Array<{ id: string; label: string }> => {
  const labels = shortCategoryLabels(names)
  return names.map((name, i) => ({ id: menuCategoryId(name, i), label: labels[i] ?? name }))
}
