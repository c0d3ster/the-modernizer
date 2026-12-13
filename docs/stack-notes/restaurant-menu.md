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
