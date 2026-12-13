# Modernizer Tasks

Instructions for agent: This file is the task inventory only. Workflow rules (branching, PRs, testing, archival, NEEDS HUMAN annotations) live in CLAUDE.md under "Overnight Agent Workflow". Work through Agent-Ready tasks in order. Do not attempt Decisions items; those require human input.

Spec reference: docs/market-discovery.md defines the discovery pipeline, scoring rubric, and output format. Tasks below reference it by section rather than duplicating the spec. If the doc and this file conflict, the doc wins; annotate the conflict here.

## Agent-Ready

- [ ] #12 [stack: lead-search] Add CI. `.github/workflows/ci.yml` on pull requests and pushes to main: checkout, `pnpm/action-setup` (version from `packageManager`), Node 20 with the pnpm cache, `pnpm install --frozen-lockfile`, then `pnpm check-types`, `pnpm lint` and `pnpm test`; concurrency cancels superseded runs. Confirm no test needs API keys, Chromium or live network on a clean runner. (PRD: docs/prd/lead-map.md M6)
  - The full suite passed locally on main on 2026-11-29 (37/37 turbo tasks).
  - NEEDS HUMAN: confirm GitHub Actions is enabled for the repo.
  - Acceptance: green on its own PR and on the main push after merge.
- [ ] #13 [stack: lead-search] Split Places queries by ZIP. `--zips 23451,23452` (comma-separated, each validated as 5 digits) runs one query per vertical per ZIP, query text `<type> <zip> <state>`; without `--zips` behavior is unchanged. `--city`/`--state` stay required since they label every output row. Dedupe across ZIPs with `dedupeByPlaceId`; `fetchAllPagesForQuery` stops paging on an empty page even when a `nextPageToken` is present. Log the Places request count. (PRD: docs/prd/lead-map.md M1)
  - Decided: ZIPs are typed on the command line, no per-city config or ZIP dataset. Map-based scans are the long-term replacement.
  - Touches `scripts/discover-candidates.ts` (`DiscoveryConfig`, `buildPlacesQuery`, `fetchAllPagesForQuery`, `runDiscovery`, CLI options) and its tests.
  - Acceptance: mocked Places tests cover verticals x ZIPs requests with the right `textQuery`, a `place_id` returned by two ZIPs kept once, an empty page with a token stopping paging, and unchanged behavior without `--zips`.
- [ ] #14 [stack: lead-search] Run coverage report. `fetchAllPagesForQuery` returns `{ results, truncated }` (truncated: a `nextPageToken` remains after page 3), and each query records `{ query, vertical, area, resultCount, truncated }`. `routeStage2` returns its filtered count. The run prints the funnel (found, deduped, filtered, skippedKnown, scored, unreachable, pitch) and truncated queries, and writes `<out-dir>/run-summary.json`. (PRD: docs/prd/lead-map.md M2)
  - The summary also records `city`, `state`, `area` (`{ kind: 'city' }` or `{ kind: 'zips' }`) and `ranAt`, so #17 can build the export from the run folder alone. Field names match `DiscoveryRunExport.coverage` in the PRD.
  - `skippedKnown` is 0 until #15. On `--from-candidates`, write the scoring counts and leave the Places counts null.
  - Acceptance: mocked tests for a truncated query, a query that ends early, funnel counts including dedupe and chain/review filtering, and the summary JSON shape.
- [ ] #15 [stack: lead-search] Skip known leads, local. `--skip-seen <dir...>` loads `place_id`s from earlier run folders (`continuing-candidates.json`, `greenfield-leads.csv`, the unreachable CSV) and drops them between `loadCandidates` and `scoreCandidates` on both the fresh and `--from-candidates` paths. A dir with none of those files is an error. Prints `Skipped N known lead(s)` and fills `skippedKnown` in `run-summary.json`. Keep the filter pluggable so the c0d3ster lookup (M5) can layer its skip rule on top. (PRD: docs/prd/lead-map.md M3)
  - Acceptance: tests with fixture run dirs cover overlapping ids across two dirs, a dir with only `continuing-candidates.json`, a missing dir, quoted CSV fields, and the skipped count.
- [ ] #16 [stack: lead-search] Save the detected platform and site features per lead. `inspectSite` already detects the platform (`PLATFORMS` in `packages/discovery/src/inspect/browser/detect-features.ts`) and `projectFeatures`, but `createVisualScorer` returns only points and cost, so both are dropped. Return them in `VisualOutcome`, keeping them even when the visual score fails or is unassessable. Add `platform` and `detected_features` columns (names or labels joined by `; `) to `candidates.csv`, appended to `CANDIDATE_SCORE_COLUMNS` so older files still parse, and write the full `DetectedProjectFeature[]` per `place_id` to `<out-dir>/inspections.json`. With `--no-visual`, run the same platform patterns on the static homepage HTML so `platform` is still filled; `detected_features` stays empty.
  - Update the PRD's `Lead` in "Export payload" with `platform: string[]` and `detectedFeatures: DetectedProjectFeature[]` so #17 exports them; c0d3ster's `leads.detected_features` column already expects them.
  - Acceptance: tests that a WordPress fixture yields `WordPress` in the row's `platform`, features survive a failed visual score, `--no-visual` still fills `platform` from static HTML, and a CSV without the new columns still parses.
- [ ] #17 [stack: lead-search] `DiscoveryRunExport` schema and `pnpm push-run <dir>`. Zod schema v1 in `packages/schema/src/discovery-run-export.ts` per the PRD's "Export payload", exported from the barrel. `scripts/push-run.ts` (root script `push-run`, loading `.env` like `score`) builds the payload from a run folder (`candidates.csv`, `greenfield-leads.csv`, unreachable CSV, `run-summary.json`, `inspections.json`), validates it, and POSTs to `<C0D3STER_URL>/api/discovery/runs` with `Authorization: Bearer <DISCOVERY_INGEST_TOKEN>`; `--dry-run` writes `<dir>/leads.json` and skips the POST. `runId` is `<city-slug>-<state>-<ranAt date>`; `screenshotUrl` is null in v1; any 2xx is success. (PRD: docs/prd/lead-map.md M4)
  - Decided: `C0D3STER_URL` and `DISCOVERY_INGEST_TOKEN` live in the repo-root `.env`, next to the CLI's other keys.
  - Decided: the payload carries `area: SearchArea`, a discriminated union (`city`, `zips`, `circle`, `boundary` with `type: 'place' | 'zcta'`), so map-based scans don't need a schema v2. v1 only produces `city` and `zips`, but the schema defines all four.
  - Decided: add `place_id`, `review_count` and `rating` columns to `candidates.csv` (`CANDIDATE_SCORE_COLUMNS` in `packages/schema/src/candidate-score.ts` plus the writer and tests), so scored leads carry the upsert key directly instead of a name/address join.
  - Acceptance: schema tests for each area kind, a wrong version and a bad `kind`; `push-run` tests with a mocked fetch for 200, 401 and 400, and a dry run that writes `leads.json` without calling fetch.
- [ ] #19 [stack: solo] Score splash pages and stop false `no_ssl` flags. Add a discovery fetch to `@modernizer/crawler` that skips the 200-char visible-text check and returns a typed failure reason (`network`, `tls`, `status`, `non_html`); `staticFetch`'s default stays as is for the crawler's JS-render fallback. `fetchHomepage` in `scripts/discover-candidates.ts` uses it.
  - Decided: thin pages (splash pages, image-only or JS-only homepages) are scored with a `thin_page` note instead of landing in unreachable.
  - Decided: `no_ssl` is set only when https fails with a TLS/cert or connection error (refused or timed out) and http works. Any HTTP response over https (5xx, thin page) means SSL works.
  - Edits `fetchHomepage` in the same file as #13-#16 but different functions; expect a small rebase.
  - Acceptance: tests for a thin page that gets scored, an https 5xx with http working (`noSsl` false) and a TLS failure (`noSsl` true); the integration test's "too little visible text" candidate becomes scored; `docs/stack-notes/discovery.md` and the `no_ssl` definition in `docs/market-discovery.md` updated.
- [ ] #20 [stack: lead-search] Capture site content per lead for the export. During inspection, build a `LeadSiteContent` from the homepage plus up to two linked pages (an about page and a contact page, found by nav label or path), reusing the extractor's deterministic parts: `imageInventory` and `declaredLogo` (`packages/extractor/src/image-inventory.ts`), `heroCandidates` (`hero-choice.ts`, top 3, no vision call), `extractMetadata`, the color extractor, nav, and the chrome stripper's footer contact. No LLM calls. Add `siteContent: LeadSiteContent | null` to the export's `Lead` (null for leads with no site) and `hasLogo` (true when a declared logo was found). (PRD: docs/prd/lead-map.md "Site content")
  - `LeadSiteContent` (zod, `packages/schema/src/lead-site-content.ts`, exported from the barrel) reuses `SiteImage`, `BrandColors`, `NavItem` and `SiteFooterInfo` from `site.ts`: `capturedAt`, `siteName`, `tagline?`, `description?` (meta description), `headline?` (first h1), `about?` (first substantial paragraphs of the homepage or about page, max 1,500 chars), `logoUrl?`, `faviconUrl?`, `heroCandidates: string[]` (max 3), `images: SiteImage[]` (photos and the logo, icons dropped, max 24), `brandColors?`, `fonts: string[]`, `nav: NavItem[]` (top level, max 12), `footer?`, `socials: { platform, url }[]` (links to known social domains), `hours?` (schema.org `openingHours` or a matched hours block).
  - Image URLs are stored as found (absolute, original size via `originalImageUrl`); nothing is downloaded here. c0d3ster copies the images you pick into R2 when it converts the lead.
  - Cap the serialized object at 32KB: drop images from the end, then trim `about`.
  - The screenshot stays a file: `push-run` uploads it to `/api/discovery/runs/:id/assets` for scored leads only, as WebP at about 1280px wide. Logo and hero are no longer uploaded.
  - Acceptance: schema tests for a full object, a minimal one and the size cap; fixture-page tests for a header logo, an `og:image` hero fallback, no logo (`hasLogo` false), socials, an about page found from the nav, and `siteContent` null for a greenfield lead.
- [ ] #7 [stack: discovery] Consolidate `MODERNIZATION_REPORT.md` into a `docs/` folder (matching `generator-claude`'s `docs/design-system.md`), add a before/after score reusing the `docs/market-discovery.md` scoring methodology, and a shareable top-10 bulleted summary; bring `--claude` to parity (it currently has no report at all, confirmed — `generateWithClaude` never writes one today) and keep `generator-local`/`generator-claude` consistent in location/format/scoring (Lovable is explicitly out-of-band, being a hosted third-party platform). Move `generateReport` into `@modernizer/generator-config` as the single shared implementation.
  - Sequenced after #6 (relocates the scoring logic #6 just added, doesn't duplicate it). Change `generateReport`'s signature to accept pre-computed page route/label data instead of importing `generator-local`'s route-mapper, to avoid a reverse package dependency.
  - Output path: `docs/modernization-report.md`, mirroring `generator-claude`'s existing `docs/design-system.md` convention.
  - NEEDS HUMAN: what an "after" score means for freshly generated, undeployed output — PSI needs a live URL, and the static rubric's signals (old WP theme, old jQuery, etc.) don't meaningfully apply to a Next.js/Tailwind output.
  - NEEDS HUMAN: top-10 summary format/audience — proposed default is client-pitch bullets (ties into #9's outreach framing) rather than a technical changelog; confirm.
  - Acceptance (none stated originally — proposed): both `--local` and `--claude` produce `docs/modernization-report.md` with identical section structure and a before/after score block; old `packages/generator-local/src/report-generator.ts` is deleted, not left dangling; unit tests cover the page table, block-count table, and score rendering (no test file exists for this today).
- [ ] #8 [stack: solo] Create CLI command for preview, including a --schema-only flag scoped to score output (see doc "Method 5" note: save schema after a successful crawl, --from-schema for stable fixtures).
  - Scoring now exists (`packages/discovery`, `pnpm score`). NEEDS HUMAN: what `preview --schema-only` writes: the preview schema only, or also a `score.json` from the discovery scorer.
  - `apps/cli` has a root `[url]` argument, so add `preview` with `enablePositionalOptions()` or a default subcommand and keep every existing `pnpm modernize <url>` invocation working.
  - Open sub-questions to resolve with sensible defaults and document in the PR: does preview rebuild the home page (proposed default: yes, homepage-only — avoids duplicating the existing full-site `--local` command), and where does output save (proposed default: `.generated/<slug>/preview/`)? `apps/cli` currently has a single implicit command, not subcommands — add `preview` as a Commander subcommand.
  - Acceptance: preview and preview --schema-only both run end to end with documented output location.
- [ ] #9 [stack: discovery] Scaffold lead outreach package with Resend integration for sending modernization reports to leads.
  - Template variables: business name, score, before/after framing. Per docs/market-discovery.md "Notes on Outreach": contractors/trades get "more leads from Google" framing, professional services get "credibility and trust" framing; support per-vertical template variants.
  - New package `packages/outreach` (mirror `packages/generator-config`'s scaffold). The doc only defines 2 framings against 9 target verticals — build a starter vertical→framing mapping and document it as a starting point.
  - Requires Resend API key. If absent, annotate NEEDS HUMAN with the exact env var name (proposed: `RESEND_API_KEY`). Also clarify "test environment": proposed default is Resend's `*.resend.dev` sandbox recipient (no domain verification needed) rather than a verified sending domain + real inbox.
  - Template inputs (business name, score, report data) can be stubbed/hardcoded for this task — true end-to-end wiring to real score/report data depends on #5/#6/#7 landing first.
  - Acceptance: package sends a templated email via Resend in a test environment; deliverability concerns (spam avoidance, subject lines) documented as open items, not solved.
- [ ] #21 [stack: restaurant-menu] Detect Menufy as an ordering vendor. Add `['Menufy', /menufy|hungerrush/i]` to `ORDERING` in `packages/discovery/src/inspect/browser/detect-features.ts`. Menufy hosts the whole site on the restaurant's own domain (e.g. 17handscoffee.com, assets from `static.hungerrush.com/menufy/`), so links alone may not show it: add `img[src]` and `link[href]` URLs to `sources`, or match those for `ORDERING` only, so a Menufy-hosted homepage is caught.
  - Context: restaurants on fee-bearing hosted ordering (Menufy, Slice) are the strongest leads for the c0d3ster Partner offer (customers pay per-order fees the shop keeps none of). 17 Hands Coffee is the case study.
  - Acceptance: a fixture of a Menufy-hosted homepage reports `ordering: 'Menufy'`; existing vendor tests unchanged; a scan of 17handscoffee.com flags Menufy.
- [ ] #22 [stack: restaurant-menu] Add a menu content block for restaurant sites. New `MenuBlock` ContentBlock type in `packages/schema` (categories, each with items: name, description, price, optional image, optional modifiers note) plus an optional `orderUrl` for the order button. Extraction v1 reads Menufy's menu markup only (deterministic). Follow-ups, not part of this task: schema.org `Menu`/`MenuItem` JSON-LD, then the existing LLM pass for other menu sources. Add `MenuBlock.tsx` to `packages/ui/src/blocks/` (category tabs or anchors, mobile first) and map it in `@modernizer/generator`.
  - Depends on #21 (so the vendor is known when choosing the extractor). Reuse #20's site content capture for finding the menu page where it fits.
  - Fixture: save the crawled 17handscoffee.com menu HTML for repeatable tests, like the Edgehill fixture.
  - The menu is a copy until the client's POS (Clover) inventory API replaces it as the data source; keep the block's input shape independent of where the data came from.
  - NEEDS HUMAN: Menufy's ordering lives on the client's domain (`/order`), so it breaks when DNS moves to the generated site. Confirm a Menufy-hosted ordering URL that doesn't depend on the client's domain before using it as `orderUrl`.
  - Acceptance: the 17 Hands fixture produces a `MenuBlock` with every category and item and the right prices; the generated site renders the menu page with a working order button.
  - Priority: needed for the 17 Hands case study, alongside c0d3ster C0D-16 and C0D-21.

## Research (agent can draft findings, human decides)

- [ ] #18 [stack: lead-search] Verify Places API (New) Text Search pricing. The field mask (website, rating, review count, phone) puts requests in the Enterprise SKU. Replace the stale "~$0.017 per request, $200/month free credit" in `docs/market-discovery.md` Method P1 with the current per-1,000 price, the monthly free cap and a dated source link, stated as one figure the later cost estimate (N4) can reuse. Add a worked estimate for a ZIP-split Virginia Beach run (ZIPs x 9 verticals x 1-3 pages), worst and typical case, with assumed counts labeled. Needs web access; if the pricing page is unreachable, annotate NEEDS HUMAN. (PRD: docs/prd/lead-map.md M7)
- [ ] #10 [stack: solo] Compare/contrast generation results: local generation vs Lovable vs Claude API. Document quality, cost, and speed tradeoffs in docs/research/generation-comparison.md. Do not switch the default pipeline.
  - Existing tooling already covers most of the mechanical work: `pnpm generate-compare` (`scripts/compare-generators.sh`) runs all three modes against the saved Edgehill fixture; `--claude` already prints elapsed time/token counts/dollar cost; `--local` is $0 (no LLM calls, confirmed). Lovable requires manual browser interaction — no programmatic timing/cost readback exists, so wall-clock time and credit cost must be recorded by hand.
  - No `docs/research/` folder exists yet — this task creates it.
- [ ] #11 [stack: solo] Research the shadcn skill for `@modernizer/generator-local` output quality. Evaluate whether it improves component composition, Tailwind idiom quality, or reduces hand-rolled primitives versus the current copy-from-`packages/ui` approach. Document findings (fit, integration effort, tradeoffs vs. the current deterministic template approach) in docs/research/shadcn-skill.md. Do not switch the default generator.

## Decisions (human only, do not attempt)

- [ ] Determine if specialized Claude agents would be useful for the pipeline.
- [ ] Decide email deliverability strategy: spam avoidance approach, per-client customization depth, subject line testing.
- [ ] Decide whether categorization and feature breakdown live in Modernizer or c0d3ster.
- [ ] SerpAPI fallback (doc Method P3, ~$50/mo): only if Places API website coverage proves unreliable. Defer until Stage 1 results are in.
- [ ] Decide how to catch stale WordPress installs: add an `old_wp_core` signal from `<meta name="generator" content="WordPress X.X">` next to `old_wp_theme`, or replace `old_wp_theme`; pick the version cutoff and rebalance `packages/discovery/src/static-score/weights.ts` and the weights table in `docs/market-discovery.md`. Static signals are report-only now (not in the composite), so this changes only the legacy `static_score` and talking points; once #16 lands the platform column already says a site runs WordPress, and this would add how old the install is. First check whether the 2018 edgehillrecovery.org snapshot still has the generator tag; if not, the signal doesn't fix the case that motivated it.

## Discovered

- [ ] Lead map M5: Skip known leads via c0d3ster. With `C0D3STER_URL` and the token set, known leads come from `POST /api/discovery/known` (batched by 500) and the skip rule applies (`--rescore-after`, default 90 days, and `--rescore`); falls back to `--skip-seen` when unset or unreachable. Acceptance: tests with a mocked fetch. Source: lead-map PRD.
  - Proposed stack: lead-search (after #17)
  - Depends on: #15, #17, c0d3ster 3a (known-leads route)
  - Waits on: c0d3ster 3a (known-leads route)
  - PRD: docs/prd/lead-map.md M5
- [ ] Tentative, next phase: Lead map N1: Adaptive tiler. Search a rectangle with Places `locationRestriction`, split any tile that hits the 60-result cap into quadrants down to a minimum size, dedupe by `place_id` across tiles. Takes any shape via "intersects tile" and "contains point" checks. Acceptance: tests with mocked Places pages cover a split, a min-size stop and dedupe across tiles. Source: lead-map PRD, "Next phase: map-based scans".
  - Proposed stack: map-scan (1)
  - Depends on: #13, #14
  - Open decision: default minimum tile size, and a max-tiles guard for cost.
  - PRD: docs/prd/lead-map.md N1
- [ ] Tentative, next phase: Lead map N2: Circle area. `--center <lat,lng> --radius <miles>`: tile the circle's bounding box, skip tiles that don't touch the circle, drop leads farther than the radius from the center, and write `area: { kind: 'circle' }` in the export. Source: lead-map PRD.
  - Proposed stack: map-scan (2)
  - Depends on: N1, #17
  - Open decision: whether `--center`/`--radius` can combine with `--city`/`--zips` or are exclusive.
  - PRD: docs/prd/lead-map.md N2
- [ ] Tentative, next phase: Lead map N3: Pull scan requests. `pnpm pull-scans` (or `--scan-request <id>`) fetches queued scan requests from c0d3ster with `DISCOVERY_INGEST_TOKEN`, runs each, pushes the run with the request id and reports status back. Must stay non-interactive and env-driven so c0d3ster's later worker can run the same command. Source: lead-map PRD.
  - Proposed stack: map-scan (3)
  - Depends on: N2, #17, c0d3ster 12 (scan request routes)
  - Waits on: c0d3ster 12 (scan request routes)
  - PRD: docs/prd/lead-map.md N3
- [ ] Tentative, next phase: Lead map N4: Cost estimate. `--estimate` prints tiles x verticals x pages x the Places price without searching; c0d3ster's pre-scan estimate uses or mirrors it. Source: lead-map PRD.
  - Proposed stack: map-scan (after N1, parallel to N2)
  - Depends on: N1, #18
  - Open decision: the adaptive tiler only knows its real tile count after searching, so the estimate is an upper bound or a range.
  - PRD: docs/prd/lead-map.md N4
- [ ] Tentative, next phase: Lead map N5: Boundary areas. Load Census cartographic boundary shapes (`place` for cities, `zcta` for ZIP areas), filter leads by point-in-polygon, write `area: { kind: 'boundary' }`. Replaces #13's text-query ZIP split, which leaks past ZIP edges. No counties. Source: lead-map PRD.
  - Proposed stack: map-scan (after N1)
  - Depends on: N1, #17
  - Open decision: boundary file format and vintage, whether to add a geo parsing dependency, and whether `--zips` is retired or routed to `zcta`.
  - PRD: docs/prd/lead-map.md N5
