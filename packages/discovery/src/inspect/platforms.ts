// Site builders, CMSs and page builders, as [name, case-insensitive pattern source]. Sources rather
// than RegExps so the list can be handed to detectFeatures inside page.evaluate, which only takes
// serializable arguments. One list for the browser inspection and the static homepage HTML.
export const PLATFORM_PATTERNS: ReadonlyArray<readonly [name: string, pattern: string]> = [
  ['WordPress', 'wp-content|wp-includes'],
  ['Wix', 'static\\.wixstatic\\.com|wix-warmup'],
  ['Squarespace', 'static1\\.squarespace|squarespace-cdn'],
  ['GoDaddy Website Builder', 'img1\\.wsimg\\.com'],
  ['Weebly', 'weebly|editmysite'],
  ['Duda', 'irp\\.cdn-website\\.com|multiscreensite'],
  ['Webflow', 'data-wf-site'],
  ['Shopify', 'cdn\\.shopify\\.com'],
  ['Next.js', '_next\\/static'],
  ['Elementor', 'elementor'],
  ['Divi', 'et_pb_|\\/themes\\/divi'],
  ['Avada', '\\/themes\\/avada|fusion-builder'],
  ['WPBakery', 'vc_row|wpbakery'],
  ['ProSites', 'prosites'],
  ['Officite', 'officite'],
  ['Sesame', 'sesamecommunications'],
  ['PBHS', 'pbhs'],
]

/** Platform names whose pattern appears in the HTML, in list order. Used for `--no-visual` runs. */
export const detectPlatforms = (html: string): string[] =>
  PLATFORM_PATTERNS.filter(([, pattern]) => new RegExp(pattern, 'i').test(html)).map(([name]) => name)
