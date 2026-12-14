// Pages an ordering vendor draws in the browser after load, so a static fetch gets an empty shell.
// For a detected vendor the crawler always renders these with Playwright and waits for the menu.
export interface VendorMenuPage {
  /** Paths on the restaurant's own domain */
  paths: readonly string[]
  /** An element that only exists once the menu has rendered */
  readySelector: string
}

export const VENDOR_MENU_PAGES: Readonly<Record<string, VendorMenuPage>> = {
  // Menufy serves the whole site from the restaurant's domain and fills /order from its API
  Menufy: { paths: ['/order'], readySelector: 'new-menufy-item-card' },
}
