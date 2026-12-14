# Stack notes: restaurant-menu

## #21 Detect Menufy as an ordering vendor

Branch: overnight/2026-12-13/r1-01-t21-detect-menufy-ordering

### Key decisions

- Added `['Menufy', /menufy|hungerrush/i]` as the last entry of `ORDERING` in `packages/discovery/src/inspect/browser/detect-features.ts`, so every vendor already on the list still wins on a page that has both.
- `img[src]` and `link[href]` URLs go into a new `assetSources` string that only the ordering check reads: `vendorIn(sources, ORDERING) ?? vendorIn(assetSources, ORDERING)`. Booking, payments and the other detectors still read `sources` (links, script src, iframes) as before, so a vendor's logo or stylesheet can't change their results.
- The asset fallback also applies to the other ordering vendors (for example a Toast image), and the `STORE_PLATFORMS` storeEvidence gate still applies afterward.

### Interfaces/exports

- None new. `PageFeatures.ordering` can now be `'Menufy'`.
- Test fixture `/menufy` in `packages/discovery/src/inspect/inspect-site.test.ts`: a same-domain homepage whose only trace is `static.hungerrush.com/menufy/` image and stylesheet URLs.

### Deviations

- The live scan of 17handscoffee.com was not run. This session had no network permission (curl and the Playwright MCP were both denied). It is listed as a NEEDS HUMAN check in the PR.

## #22 Add a menu content block for restaurant sites

Branch: overnight/2026-12-14/r1-01-t22-menufy-menu-block

### Key decisions

- `MenuBlock` (`type: 'menu'`) holds `heading?`, `orderUrl?` and `categories[{ name, description?, items[{ name, description?, price, imageUrl?, modifiersNote? }] }]`. `price` is a display string ("$5.04+"), so any source (Menufy now, Clover's inventory API later) can fill it.
- `extractMenu(rawHtml, { vendor, orderUrl? })` in `packages/extractor/src/menu-extractor.ts` picks an extractor from a `MENU_EXTRACTORS` map keyed by the discovery vendor name. Only `Menufy` exists. It reads `<new-menufy-category>` / `<new-menufy-item-card>` attributes (`item-name`, `item-price`, `item-price-upgrades` adds "+", `item-image-url`), so out-of-stock items keep their real price. Menufy never fills `modifiersNote`.
- `extract()` takes `orderingVendor` and `orderUrl` options (CLI `--ordering-vendor`, `--order-url`). A page the vendor's extractor reads becomes `[compact hero "Menu", MenuBlock]` with title "Menu", archetype `generic`, and skips the LLM call.
- The order button never defaults to the vendor page: Menufy's `/order` lives on the client's domain and breaks when DNS moves. No `orderUrl` means no button.
- `MenuBlock.tsx`: sticky, swipeable row of category anchors (no client JS), one column on phones and two from `md`. Category and item headings start at h2 when the block has no heading, so the page doesn't skip a level under the compact hero's h1.
- Generator mapping is automatic (`menu` -> `MenuBlock`). Added menu item images to `collectImageHostnames` and a "Menu" report label. The cafe vertical's main action already links to an `/order` or `/menu` page.

### Interfaces/exports

- `@modernizer/schema`: `MenuBlock`, `menuBlockSchema`.
- `@modernizer/extractor`: `extractMenu`, `MenuExtractOptions`; `ExtractOptions.orderingVendor`, `ExtractOptions.orderUrl`.
- `@modernizer/ui/blocks`: `MenuBlock`.
- Fixture `packages/extractor/fixtures/17hands-order.json` (one `CrawlResult`, Playwright-rendered `/order`, scripts and styles stripped). Gitignored like Edgehill, so its tests skip in CI; a synthetic Menufy markup test always runs.

### Deviations

- The crawler fetches statically first, and `/order`'s static HTML has no menu, so a live CLI run won't produce the menu yet. A follow-up must render the vendor's menu page with Playwright (or call Menufy's API) before extraction.
- The generated menu page was checked through the generated `page.tsx`, `next.config.ts` and layout, not with a `next build` of the output.
- `orderUrl` for 17 Hands is still unknown (NEEDS HUMAN in the task).
