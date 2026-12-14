# Stack notes: lead-search

## #12 Add CI

Branch: overnight/2026-11-29/r1-01-t12-add-ci

### Decisions

- `.github/workflows/ci.yml`, one `check` job on `ubuntu-latest`, triggered on every pull request and on pushes to main.
- `pnpm/action-setup@v4` has no `version` input, so it reads `packageManager` (`pnpm@9.0.0`). `actions/setup-node@v4` runs after it with Node 20 and `cache: pnpm`.
- Steps: `pnpm install --frozen-lockfile`, `pnpm check-types`, `pnpm lint`, `pnpm test`.
- Concurrency group `ci-${{ github.ref }}` with `cancel-in-progress: true`, so a new push to a PR cancels its older run.
- No secrets or env vars in the workflow. Clean-runner audit of the tests:
  - API keys: no test reads a real key. `discover-candidates.test.ts` deletes `GOOGLE_PLACES_API_KEY` to test the error, and the rest pass `apiKey: 'test-key'` with a fake `fetchImpl`.
  - Network: crawler and discover-candidates integration tests use an in-process `127.0.0.1` server. Wayback and PSI tests mock `global.fetch`, and staleness injects `fetchSnapshots`.
  - Chromium: only `inspect-site.test.ts` launches a browser, and it calls `ctx.skip()` when `launchInspectionBrowser()` fails. No package has a postinstall that downloads browsers, so those tests skip on CI.

### Interfaces

- None. CI only.

### Deviations

- The "green on its own PR and on the main push after merge" check can only be confirmed once Actions runs. That is the NEEDS HUMAN step.
- Locally verified `pnpm lint` (14/14) and `pnpm test` (9/9, uncached). `pnpm check-types` isn't allowed in this session's permissions, so CI will be its first run on this branch. The change adds no TypeScript.
- Locally the API keys aren't exported to the shell and turbo filters env, but Chromium is installed here, so the inspect-site skip path was checked by reading the code, not by running it.

## #13 Split Places queries by ZIP

Branch: overnight/2026-11-29/r1-02-t13-split-places-queries-by-zip

### Decisions

- `DiscoveryConfig.zips?: string[]`. When set, `runDiscovery` runs one query per business type per ZIP (types outer, ZIPs inner); when unset or empty, one city-wide query per type, as before.
- `buildPlacesQuery(type, config, zip?)` puts the ZIP in the city's slot: `plumber 23451 VA`. `city`/`state` still label every output row.
- `parseZips(value)` trims, rejects anything not `^\d{5}$` (listing every bad value), and drops repeats. The CLI calls it for `--zips`.
- `fetchAllPagesForQuery` stops on a page with no results even when it carries a `nextPageToken`.
- Cross-ZIP dedupe reuses `dedupeByPlaceId` (first query wins, so the vertical is the first type that found it).
- Request count: `PlacesFetchOptions.onRequest` fires once per Text Search request; `runDiscovery` counts it and returns `placesRequests`, and the CLI prints `Places requests: <n>`.

### Interfaces

- `parseZips(value: string): string[]` (new export).
- `DiscoveryConfig.zips?: string[]`, `PlacesFetchOptions.onRequest?: () => void`, `DiscoveryResult.placesRequests: number`.
- `buildPlacesQuery` gained an optional third `zip` argument.
- CLI: `--zips <zips>`.

### Deviations

- None from the acceptance criteria.
- `pnpm check-types` isn't allowed in this session's permissions, so CI is its first run here.
- Turbo's `test` inputs are `src/**`, but `@modernizer/scripts` keeps its tests at the package root, so `pnpm test` from the repo root replays a stale cached result for that package. Ran `pnpm test` inside `scripts/` instead (47/47). Logged as a Discovered item in the PR body.

## #14 Run coverage report

Branch: overnight/2026-11-29/r1-03-t14-run-coverage-report

### Decisions

- `fetchAllPagesForQuery` returns `{ results, truncated }`. `truncated` is true only when a token is still set after page 3; an empty page clears the token, so it never counts as truncated.
- `routeStage2` returns `filteredCount`: has-website results dropped for a chain or out-of-bounds review count. Greenfield results are not "filtered".
- `runDiscovery` records one `QueryCoverage` per successful query (a failed query is logged and skipped, not recorded). `area` is the ZIP, or the city on an unsplit run. It also returns `foundCount` (raw, pre-dedupe), `dedupedCount`, `filteredCount`.
- `buildRunSummary` builds `run-summary.json`: `{ city, state, area, ranAt, coverage, queries }`. `coverage` field names match `DiscoveryRunExport.coverage` (`foundCount`, `dedupedCount`, `filteredCount`, `skippedKnownCount`, `scoredCount`, `unreachableCount`, `pitchCount`, `truncatedQueries`). `area` is `{ kind: 'zips', zips }` or `{ kind: 'city', city, state }`.
- `skippedKnownCount` is hardcoded 0 in `buildRunSummary` until #15.
- `--from-candidates`: `foundCount`/`dedupedCount`/`filteredCount`/`truncatedQueries`/`queries`/`area` are null; `city`/`state` come from the first candidate (null if none).
- `ranAt` is taken at CLI start, before discovery.
- CLI prints `Funnel: found N, deduped N, ...` (`-` for null), then the truncated queries, then `Run summary -> <path>`.

### Interfaces

- `QueryPages`, `QueryCoverage`, `SearchArea` (v1 kinds only), `RunCoverage`, `RunSummary`, `RunSummaryInput` types.
- `buildRunSummary(input)`, `formatRunFunnel(summary)`, `writeRunSummary(summary, outDir): Promise<string>` (returns the file path), `RUN_SUMMARY_FILE`.
- `Stage2Routing.filteredCount`, `DiscoveryResult.queries` / `foundCount` / `dedupedCount` / `filteredCount`.

### Deviations

- None from the acceptance criteria.
- `pnpm check-types` still isn't allowed in this session's permissions, so CI is its first typecheck. Tests ran with `pnpm test -- --filter=@modernizer/scripts --force` from the repo root (52/52), which skips the stale turbo cache noted in #13. Lint is clean.

## #15 Skip known leads, local

Branch: overnight/2026-11-29/r1-04-t15-skip-known-leads

### Decisions

- `KnownLeadFilter = (placeIds: string[]) => Promise<Set<string>>` returns the ids to skip. Batch-shaped and async so M5's c0d3ster lookup is just another filter in the list. `skipKnownLeads(candidates, filters)` drops anything any filter flags.
- The CLI builds the filter list before `loadCandidates`: a bad `--skip-seen` dir fails before any Places cost, and the seen files are read before a fresh run can overwrite them (same out-dir). M5 adds its filter to `knownLeadFilters` in the CLI action.
- Only continuing candidates are skipped (they're what gets scored). `greenfield-leads.csv` is still written in full.
- A path that isn't a directory, or a dir with none of the three files, throws. A CSV with no `place_id` column throws. The CSV column is looked up by header name, not position.
- The unreachable file is `unreachable.csv` (the name `writeUnreachableCsv` and the integration test use). The CLI itself still doesn't write it, so real run folders only have the other two files for now.
- `parseCsvRecords` in `@modernizer/schema` is now exported and reused, no second CSV parser.
- CLI prints `Skipped N known lead(s)` only when `--skip-seen` is given. `buildRunSummary` takes optional `skippedKnownCount` (default 0); `candidates` passed to it is the pre-skip list, so the city/state labels survive an all-skipped `--from-candidates` run.

### Interfaces

- `KnownLeadFilter`, `KnownLeadSkip` types.
- `loadSeenPlaceIds(dirs)`, `createSeenLeadFilter(dirs)`, `skipKnownLeads(candidates, filters)`.
- `CONTINUING_CANDIDATES_FILE`, `GREENFIELD_LEADS_FILE`, `UNREACHABLE_FILE` constants.
- `RunSummaryInput.skippedKnownCount?`; `parseCsvRecords` exported from `@modernizer/schema`.

### Deviations

- None from the acceptance criteria.
- `pnpm check-types` still isn't allowed in this session's permissions, so CI is its first typecheck. Full `pnpm test` and `pnpm lint` pass (scripts 60/60).

## #16 Save platform and site features per lead

Branch: overnight/2026-11-29/r1-05-t16-save-platform-features

### Decisions

- `VisualOutcome` is now `{ points: number | null, costUsd, platform: string[], detectedFeatures: DetectedProjectFeature[] }`. The scorer returns null only when the site couldn't be inspected (blocked, or `inspectSite` threw); no screenshots, unassessable, or a `scoreSiteVisually` error give `points: null` with platform and features kept. A blocked page returns null because its features are the bot check's.
- Platform from the inspection is the union of every viewport's `features.platform`, first-seen order.
- The platform list moved to `PLATFORM_PATTERNS` in `packages/discovery/src/inspect/platforms.ts` as `[name, pattern source]` pairs. `detectFeatures` takes it as its `page.evaluate` argument (RegExps can't cross into the page), and `detectPlatforms(html)` runs the same list on static HTML. One list, no drift.
- `ScoredCandidate` gets `platform` and `detectedFeatures`. `platform` uses the inspection's when non-empty, else `detectPlatforms(homepage.html)` (covers `--no-visual`, no `ANTHROPIC_API_KEY`, and a failed inspection). `detectedFeatures` is `[]` without an inspection.
- `notes` says `visual: unavailable` whenever `points` is null, as before.
- CSV cells: platform names and feature labels joined by `CSV_LIST_SEPARATOR` (`'; '`, exported from `@modernizer/schema`). Schema parses both as strings, `''` when missing.
- `inspections.json` is `{ [placeId]: DetectedProjectFeature[] }` for every ranked candidate (empty arrays included), written next to `candidates.csv` every run.

### Interfaces

- `PLATFORM_PATTERNS`, `detectPlatforms(html)` exported from `@modernizer/discovery`.
- `VisualOutcome` new shape (above); `ScoredCandidate.platform`, `ScoredCandidate.detectedFeatures`.
- `CANDIDATE_SCORE_COLUMNS` + `platform`, `detected_features`; `CSV_LIST_SEPARATOR`.
- `inspectionsToJson(candidates)`, `writeInspectionsJson(candidates, path)`, `INSPECTIONS_FILE` in `scripts/discover-candidates.ts`.
- PRD `Lead` has `platform: string[]` and `detectedFeatures: DetectedProjectFeature[]` for #17.

### Deviations

- None from the acceptance criteria.
- `pnpm check-types` still isn't allowed in this session's permissions, so CI is its first typecheck. Full `pnpm test` and `pnpm lint` pass.

## #17 `DiscoveryRunExport` schema and `pnpm push-run <dir>`

Branch: overnight/2026-11-29/r1-06-t17-discovery-run-export

### Decisions

- Schema v1 lives in `packages/schema/src/discovery-run-export.ts`, matching the PRD's "Export payload". `SearchArea` defines all four kinds (`city`, `zips`, `circle`, `boundary` with `type: 'place' | 'zcta'`); `scripts/discover-candidates.ts` now imports `SearchArea` from `@modernizer/schema` instead of declaring its own v1-only union.
- `candidates.csv` gets `place_id`, `review_count`, `rating` appended last (older files still parse, read as `''`/null). `ContinuingCandidate` gained `rating: number | null`; `continuing-candidates.json` files without it default to null.
- The CLI never wrote `unreachable.csv`, so push-run had nothing to read for unreachable leads. The CLI now writes it every run, and `UNREACHABLE_CSV_HEADER` gains `vertical` and `rating` (appended; push-run defaults them when missing).
- `leads.json` (dry run) holds the whole payload, not just the leads array.
- push-run rejects a `--from-candidates` run folder: its `run-summary.json` has `area: null` and null Places counts, which the schema requires. It also rejects a `candidates.csv` row with no `place_id` (written before the column).
- `runId` = `<slug(city)>-<slug(state)>-<ranAt.slice(0, 10)>` (UTC date). `screenshotUrl` is null; `pitchThreshold` is `PITCH_THRESHOLD`. Greenfield and unreachable leads have null score/pitch/signals, `notes: ''`, empty platform/features; greenfield `url` is null.
- Signals map: `visual_points`, `static_v2_score`, `psi_code`, `psi_seo`, `psi_accessibility`, `psi_best_practices`, `psi_performance`.
- Any 2xx is success; a non-2xx throws with the status and up to 500 chars of the body. A trailing slash on `C0D3STER_URL` is stripped.

### Interfaces

- `@modernizer/schema`: `discoveryRunExportSchema`, `searchAreaSchema`, `leadSchema`, `leadSignalsSchema`, `runCoverageSchema`, `LEAD_KINDS`, `DISCOVERY_RUN_EXPORT_VERSION`; types `DiscoveryRunExport`, `SearchArea`, `Lead`, `LeadKind`, `LeadSignals`, `RunCoverageExport`.
- `CANDIDATE_SCORE_COLUMNS` + `place_id`, `review_count`, `rating`.
- `scripts/push-run.ts`: `buildRunExport(dir)`, `buildRunId(city, state, ranAt)`, `pushRun({ dir, dryRun?, env?, fetchImpl? })` (returns a one-line report), `DRY_RUN_FILE`, `RUNS_ENDPOINT`. Root script `pnpm push-run <dir> [--dry-run]` loads `.env`.
- `CANDIDATES_FILE` constant in `scripts/discover-candidates.ts`.

### Deviations

- None from the acceptance criteria.
- `pnpm check-types` still isn't allowed in this session's permissions, so CI is its first typecheck. Full `pnpm test` and `pnpm lint` pass.

## #18 Verify Places API (New) Text Search pricing

Branch: overnight/2026-11-29/r1-07-t18-places-pricing

### Decisions

- `docs/market-discovery.md` Method P1 now states one reusable figure for N4: `$0.035 per Text Search request, first 1,000 requests/month free` (Text Search Enterprise, 0-100,000 tier). Each `pageToken` page bills as its own request.
- Worked Virginia Beach estimate: 12 assumed residential ZIPs x 9 default verticals x 1-3 pages. Worst case is 324 requests ($11.34 past the free cap), typical is 162 ($5.67) at an assumed 1.5 pages per query. One run fits inside the free cap.

### Interfaces

- None (docs only).

### Deviations

- The price was unverified overnight (no web access). Checked against Google's pricing and Places SKU pages on 2026-12-01: Text Search Enterprise is $35.00 per 1,000 up to 100,000 a month ($28.00 after), 1,000 free a month, so the figure stands and N4 can use it. Neither page says whether `nextPageToken` pages bill separately; the estimate assumes they do.

## #20 Capture site content per lead for the export

Branch: overnight/2026-12-13/r1-02-t20-lead-site-content

### Decisions

- Capture runs in `scoreCandidate` stage 4, alongside PSI and the visual score, from the static homepage HTML already fetched in stage 3. The about and contact pages are loaded with the same `fetchPage` (plain GET); a page that fails, or loads as a parked or bot-check page, is skipped. No browser, no LLM.
- A capture error gives `siteContent: null` and never fails the score.
- Stored per run in `site-content.json` (`{ [placeId]: LeadSiteContent | null }`), written by `RunWriter` next to `inspections.json` and merged on `--resume`. `push-run` reads it if present; older runs send `siteContent: null, hasLogo: null`.
- `hasLogo` = `Boolean(siteContent.logoUrl)`: a schema.org declared logo, else the inventory's header or logo-named image. `null` when not captured (greenfield, unreachable, failed capture), per the PRD's `boolean | null`.
- Nav, footer contact, socials, fonts and hours are new deterministic parsers in `packages/extractor/src/site-content.ts`; the extractor's own nav and footer come from the LLM, so only `stripChrome`'s chrome HTML is reused for the footer. Contact-page fields fill gaps the chrome leaves.
- Colors: `extractCandidateColors` with each page's inline `<style>` text standing in for external CSS (no stylesheet fetches). Primary and secondary are the top two high/medium candidates; omitted when none.
- Hero: `heroCandidates` top 3; `og:image` only when that is empty.

### Interfaces

- `@modernizer/schema`: `leadSiteContentSchema` (refined to the 32KB cap), `fitSiteContent(content, maxBytes?)`, `siteContentBytes`, `socialLinkSchema`, `LEAD_SITE_CONTENT_LIMITS`; types `LeadSiteContent`, `SocialLink`. `leadSchema` gained `hasLogo: boolean | null` and `siteContent: LeadSiteContent | null` (still version 1).
- `@modernizer/extractor`: `buildSiteContent({ home, about?, contact? }, capturedAt?)`, `captureSiteContent(home, fetchPage, capturedAt?)`, `findSubpageUrls(home)`; types `SitePage`, `SiteContentPages`, `SitePageFetcher`.
- `scripts/discover-candidates.ts`: `ScoredCandidate.siteContent`, `ScoringOptions.captureContent`, `ExistingRun.siteContent`, `SITE_CONTENT_FILE`, `siteContentFileSchema`. `@modernizer/scripts` now depends on `@modernizer/extractor`.

### Deviations

- Not done: `push-run` uploading the screenshot to `/api/discovery/runs/:id/assets` as WebP. The endpoint's request and response shape isn't defined in the PRD, and WebP needs a new image dependency (none in the repo). `screenshotUrl` stays null. Logo and hero were never uploaded, so nothing to remove there.
