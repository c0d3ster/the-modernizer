# Modernizer Tasks

Instructions for agent: This file is the task inventory only. Workflow rules (branching, PRs, testing, archival, NEEDS HUMAN annotations) live in CLAUDE.md under "Overnight Agent Workflow". Work through Agent-Ready tasks in order. Do not attempt Decisions items; those require human input.

Spec reference: docs/market-discovery.md defines the discovery pipeline, scoring rubric, and output format. Tasks below reference it by section rather than duplicating the spec. If the doc and this file conflict, the doc wins; annotate the conflict here.

## Agent-Ready

- [ ] #19 [stack: lead-search] Finish splash page scoring and stop false `no_ssl` flags. The discovery fetch, typed failures and thin-page scoring already shipped (`packages/crawler/src/discovery-fetcher.ts`); what's left is the `no_ssl` rule, the `thin_page` note, tests and docs.
  - Decided: thin pages (splash pages, image-only or JS-only homepages) are scored with a `thin_page` note instead of landing in unreachable.
  - Decided: `no_ssl` is set only when https fails with a TLS/cert or connection error (refused or timed out) and http works. Any HTTP response over https (4xx, 5xx, non-HTML, thin page) means SSL works.
  - Fix the rule in `fetchHomepagePlain` (`scripts/discover-candidates.ts`), and on the browser-retry path in `fetchHomepage`, which can load `http://` and flag `no_ssl` after an https 403.
  - Export `isThinPage(html)` from `@modernizer/crawler`, reusing the 200-char threshold. Set `thinPage` on `ScoredCandidate` and add `thin_page` in `buildCandidateNotes`.
  - Acceptance: tests for an https 5xx with http working (`noSsl` false), a TLS failure (`noSsl` true), an https 403 followed by a browser load (`noSsl` false), and `thin_page` in the `candidates.csv` notes; `docs/stack-notes/discovery.md` and the `no_ssl` definition in `docs/market-discovery.md` updated.
- [ ] #23 [stack: lead-search] Skip known leads via c0d3ster. With `C0D3STER_URL` and `DISCOVERY_INGEST_TOKEN` set, known leads come from `POST /api/discovery/known` (batched by 500) and the skip rule applies: skip when `status` isn't `new`, or when scored within `--rescore-after` days (default 90). `--rescore` turns skipping off. Falls back to `--skip-seen` when unset or unreachable. (PRD: docs/prd/lead-map.md M5)
  - c0d3ster's route is merged (c0d3ster PR 127). New `scripts/known-leads.ts` returning the existing `KnownLeadFilter` type; validate the response with zod, keeping `status` a plain string.
  - When c0d3ster answers it replaces `--skip-seen`, and the run says so. Any network error, timeout, non-2xx or invalid body in any batch falls back for the whole set with a warning. With no `--skip-seen`, continue without skipping and say so.
  - `--rescore` disables both sources and makes no lookup.
  - `--resume` must not skip the run's own leads after they were pushed: don't skip a lead whose `lastScoredAt` equals the run's `ranAt`.
  - Acceptance: tests with a mocked fetch cover batching at 501 ids, each skip-rule branch including the day boundary, `--rescore-after`, `--rescore`, unset env (no fetch), each fallback cause, and resume; README documents the flags and env vars.
- [ ] #7 [stack: discovery] Write one shared modernization report for `--local` and `--claude`. Move `generateReport` and its test from `generator-local` to `@modernizer/generator-config`, output `docs/modernization-report.md`, and add a before/after score block and a shareable top-10 summary. Lovable is out of scope.
  - `generateReport` takes pre-computed page rows instead of importing `generator-local`'s route-mapper. Add the report to `generator-claude`'s `deterministicFiles`.
  - Same section structure for both, but text that describes a generator (components used, output structure, next steps) must match what that generator wrote.
  - "Before" score: `apps/cli/src/from-run.ts` reads the lead's `CandidateScore` and drops it. Pass it through to both generators.
  - Decided: "after" renders as "not yet measured (score once deployed)". Runs without `--from-run` show "not scored" and never compute a score live.
  - Decided: the top-10 summary is client-pitch bullets, up to 10, built from score signals, schema counts and `schema.skipped`, with no internal sales wording such as "Pitch candidate".
  - Use `resolvePalette` for the color rows, since the current `--color-primary-foreground` row is wrong.
  - Acceptance: `--local`, `--claude` and `--compare` all produce the report; a `--from-run` generation shows the lead's score as "before"; no invented numbers without a score; the old `generator-local` report files are deleted; tests cover the page table, block counts, and score present and absent, with the LLM mocked; `docs/stack-notes/discovery.md` updated.
- [ ] #8 [stack: discovery] Add a `preview` CLI subcommand that builds only the home page with the local generator, plus `--schema-only`.
  - After #7: both edit `apps/cli/src/index.ts` and `generateSite`.
  - Decided: `--schema-only` writes `schema.json` only and stops, also with `--from-schema`. A `score.json` is a possible follow-up.
  - Decided: output defaults to `.generated/<slug>/preview/`, with `-o` to override. Print the dev command, don't start a server.
  - Use `enablePositionalOptions()`, since the root command has options with the same names. Every existing `pnpm modernize` form keeps working. Never fall through to Lovable.
  - Crawl with `maxPages: 1`. For a multi-page `--from-schema`, keep only the home page. Keep the full nav in the preview even though its links 404.
  - Don't pass an ordering vendor to the preview crawl: with `maxPages: 1` the crawler replaces the home page with the menu page.
  - Acceptance: `preview` produces a project that runs under `next dev`; `preview --schema-only` writes no project files; tests cover option parsing for both commands, the home page filter and `--schema-only`; README documents the command and output location.
- [ ] #9 [stack: solo] Scaffold `packages/outreach` with Resend for sending modernization reports to leads. Stubbed report data is fine, so this doesn't wait on #7.
  - Mirror `packages/generator-config`'s scaffold. Framing is an exhaustive `Record<VerticalId, Framing>` reached through `verticalFromBusinessType`: "more leads from Google" for trades, auto and landscaping; "credibility and trust" for dental, legal, chiropractic and veterinary. Starting guesses, to document: leads framing for restaurant and cafe, trust for general.
  - The template is a pure function returning subject, HTML and text. Escape Places-sourced values, strip line breaks from the subject, and leave out the "after" number when there is none.
  - Leave price and billing terms out: `docs/market-discovery.md` says one-time project, current pricing is monthly plans.
  - A test-send script uses stubbed data and defaults to Resend's test recipient, so it can't email a real lead by default. Check the test addresses against Resend's docs.
  - NEEDS HUMAN: set `RESEND_API_KEY` in the repo-root `.env`. Blocks only the live test send.
  - Out of scope: bulk sending, reading `candidates.csv`, tracking. Open items to document: spam avoidance, subject lines, sending domain, postal address and opt-out, and where lead email addresses come from (discovery collects none).
  - Acceptance: tests pass with no key and no network and cover every `VerticalId`, escaping, the send payload, a Resend error and a missing key; a live test send returns a message id when the key is set; `RESEND_API_KEY` is in `turbo.json` and README.
- [/] #22 [stack: restaurant-menu] Add a menu content block for restaurant sites. New `MenuBlock` ContentBlock type in `packages/schema` (categories, each with items: name, description, price, optional image, optional modifiers note) plus an optional `orderUrl` for the order button. Extraction v1 reads Menufy's menu markup only (deterministic). Follow-ups, not part of this task: schema.org `Menu`/`MenuItem` JSON-LD, then the existing LLM pass for other menu sources. Add `MenuBlock.tsx` to `packages/ui/src/blocks/` (category tabs or anchors, mobile first) and map it in `@modernizer/generator`.
  - Depends on #21 (so the vendor is known when choosing the extractor). Reuse #20's site content capture for finding the menu page where it fits.
  - Fixture: save the crawled 17handscoffee.com menu HTML for repeatable tests, like the Edgehill fixture.
  - The menu is a copy until the client's POS (Clover) inventory API replaces it as the data source; keep the block's input shape independent of where the data came from.
  - NEEDS HUMAN: Menufy's ordering lives on the client's domain (`/order`), so it breaks when DNS moves to the generated site. Confirm a Menufy-hosted ordering URL that doesn't depend on the client's domain before using it as `orderUrl`.
  - Acceptance: the 17 Hands fixture produces a `MenuBlock` with every category and item and the right prices; the generated site renders the menu page with a working order button.
  - Priority: needed for the 17 Hands case study, alongside c0d3ster C0D-16 and C0D-21.
  - Unblocked (2026-12-13): overnight sessions can use Playwright now (nightlight PR 165), so the session can crawl the 17handscoffee.com menu page and save it as the fixture.
  - Findings (2026-12-14): `17handscoffee.com/order` renders its menu in the browser from Menufy's API (location `17392`, `api.menufy.com/v1/locations/17392/categories/all`), so the static HTML has no menu. Save the Playwright-rendered `/order` DOM as the fixture and extract from that markup. The site links ordering only to its own `/order` page plus `checkout.menufy.com`; no Menufy-hosted menu URL was found, so the `orderUrl` NEEDS HUMAN above still stands (ask Menufy or the client).
  - NEEDS HUMAN (2026-12-14, PR 70): MenuBlock, Menufy extractor and UI shipped in PR 70. Remaining: get a Menufy-hosted ordering URL that doesn't depend on 17handscoffee.com (location `17392`) from Menufy or the client, generate with `--ordering-vendor Menufy --order-url <url>` (or set `orderUrl` on the saved schema's `menu` block and use `--from-schema`), confirm "Order online" reaches the ordering flow, then /review-prs and merge PR 70. Live runs also need the crawler to render `/order` with Playwright (follow-up, not yet a task).
- [ ] #24 [stack: map-scan] Adaptive tiler. Search a rectangle with Places `locationRestriction`, split any tile that hits the 60-result cap into quadrants down to a minimum size, dedupe by `place_id` across tiles. Takes any shape via "intersects tile" and "contains point" checks. (PRD: docs/prd/lead-map.md N1)
  - Generalize the `--expand-truncated` splitter (`searchSplit`, `splitRectangle`) into a new `scripts/tile-search.ts`; don't write a second one. `--expand-truncated` keeps its current behavior.
  - Decided: minimum tile side 500 m, and at most 200 tile searches per run across all verticals (up to 600 requests, about $21 past the free 1,000 a month). Callers can override both.
  - Go breadth-first so a budget stop leaves even coverage, and keep a capped parent's results.
  - Acceptance: tests with mocked Places pages cover a split, a min-size stop, dedupe across tiles, a non-intersecting tile never requested, outside points and places with no coordinates dropped and counted, the tile guard, and a failed tile not stopping the rest; tiles still capped are reported; `discover-expand.test.ts` still passes; `docs/stack-notes/map-scan.md` added.
- [ ] #25 [stack: map-scan] Circle area. `--center <lat,lng> --radius <miles>`: tile the circle's bounding box, skip tiles that don't touch the circle, drop leads farther than the radius from the center, and write `area: { kind: 'circle' }` in the export. (PRD: docs/prd/lead-map.md N2)
  - Depends on #24.
  - Decided: the two flags go together and can't be combined with `--zips`, `--from-candidates` or `--resume`. `--city` and `--state` stay required as labels only. Resuming a circle run reads its area from the run folder.
  - Add a `--max-tiles` flag for #24's guard.
  - Filter after dedupe and before `routeToLeads`, so greenfield leads are covered. Count outside drops in `filteredCount`.
  - `--expand-truncated` must refuse circle runs, since its boxes ignore the radius.
  - Acceptance: tests with mocked Places pages cover an outside tile (no request), an edge tile (searched), out-of-radius leads dropped for both continuing and greenfield, miles converted to `radiusMeters`, and invalid flag combinations failing before any request; `--skip-seen` and `--resume` work on a circle run; README and `docs/market-discovery.md` updated.
- [ ] #26 [stack: map-scan] Cost estimate. `--estimate` prints tiles, verticals, pages, requests and the Places cost without searching. (PRD: docs/prd/lead-map.md N4)
  - Depends on #24 and #25.
  - Decided: print a low-to-high range. Low is the initial tiles at one page each. High counts every tile searched, including capped parents, at three pages each, up to the max-tiles guard.
  - Put a pure function in `packages/schema/src/scan-estimate.ts` so c0d3ster can vendor it. Share the tile geometry with #24 so the two can't drift. Price: $0.035 per request, from `docs/market-discovery.md`.
  - Acceptance: works for city, ZIP and circle runs; makes no request, needs no key and writes no files; the output says it covers Places only and notes the free 1,000 without subtracting it; a mocked run never exceeds the high figure; rejected with `--resume`, `--from-candidates` and `--expand-truncated`.
- [ ] #27 [stack: map-scan] Boundary areas. Load Census cartographic boundary shapes (`place` for cities, `zcta` for ZIP areas), filter leads by point-in-polygon, write `area: { kind: 'boundary' }`. No counties. (PRD: docs/prd/lead-map.md N5)
  - Depends on #24; after #25 and #26 because they edit the same code.
  - Decided: 500k shapefiles with the vintage pinned in one constant (check the newest `place` and `zcta` vintages on census.gov), and two new dependencies, `shapefile` and `fflate`. Point-in-polygon is hand-written.
  - Decided: add `--place <name>` and `--zcta <zip>` and leave `--zips` as is. A boundary holds one shape, so a ZIP list can't map onto it.
  - The loader and geometry live in `packages/discovery/src/area/` and cache downloads in a gitignored folder. The flags can't be combined with `--zips`, `--center`/`--radius` or `--resume`. `--expand-truncated` refuses boundary runs.
  - Acceptance: tests cover points inside, outside, in a hole and in a second polygon part, and a shape entirely inside one tile; a mocked run drops outside leads from both continuing and greenfield, and `push-run --dry-run` accepts it; an unknown place or a ZIP with no ZCTA fails before any Places request; README updated.

## Research (agent can draft findings, human decides)

- [ ] #10 [stack: solo] Compare local generation, Lovable and Claude API output on quality, cost and speed in `docs/research/generation-comparison.md`. Do not switch the default pipeline.
  - Run all three from the same schema file (`pnpm generate-compare`) and record its date and the commit. The Edgehill fixture is gitignored, so this runs on the local machine only.
  - NEEDS HUMAN: approve the spend first. Lovable now creates a real project and uses credits, and `--claude` costs API money. Record Lovable's credit cost by hand.
  - Time Lovable until the project reports completed, not until the CLI exits. Run `--claude` 2-3 times and give a range.
  - Use one quality checklist for all three: builds, pages generated, content lost or invented, broken links and images, mobile layout. The visual scorer shares design rules with the generators, so it isn't an independent judge.
  - Acceptance: each mode has measured time, cost and checklist results, with gaps marked "not measured"; extraction cost is reported separately; the recommendation is marked as the human's call; stale "opens browser" wording in `scripts/compare-generators.sh` and README fixed.
- [ ] #11 [stack: solo] Research whether the shadcn skill helps `@modernizer/generator-local` output, in `docs/research/shadcn-skill.md`. Do not switch the default generator.
  - Starting point: the skill is guidance for agents, and `generator-local` makes no LLM calls, so it can't change output at run time. Evaluate it as help for whoever edits `packages/ui`, and for `generator-claude`'s prompts.
  - Read it from `.agents/skills/shadcn/`; the `.claude/skills/shadcn` link is broken.
  - Audit `packages/ui/src` against its rules, and list hand-rolled primitives (`Navbar`, `ImageGalleryBlock`, `MenuCategoryNav`) with possible replacements and their JS and dependency cost.
  - Acceptance: a verdict with `path:line` examples on composition, Tailwind idiom and fewer hand-rolled primitives; fixes that don't need the skill listed separately; ends with adopt, dev-time only or drop; no code changes.

## Decisions (human only, do not attempt)

- [ ] Determine if specialized Claude agents would be useful for the pipeline.
- [ ] Decide email deliverability strategy: spam avoidance approach, per-client customization depth, subject line testing.
- [ ] Decide whether categorization and feature breakdown live in Modernizer or c0d3ster.
- [ ] SerpAPI fallback (doc Method P3, ~$50/mo): only if Places API website coverage proves unreliable. Defer until Stage 1 results are in.
- [ ] Decide how to catch stale WordPress installs: add an `old_wp_core` signal from `<meta name="generator" content="WordPress X.X">` next to `old_wp_theme`, or replace `old_wp_theme`; pick the version cutoff and rebalance `packages/discovery/src/static-score/weights.ts` and the weights table in `docs/market-discovery.md`. Static signals are report-only now (not in the composite), so this changes only the legacy `static_score` and talking points; once #16 lands the platform column already says a site runs WordPress, and this would add how old the install is. First check whether the 2018 edgehillrecovery.org snapshot still has the generator tag; if not, the signal doesn't fix the case that motivated it.

## Discovered

- [ ] Tentative, next phase: Lead map N3: Pull scan requests. `pnpm pull-scans` (or `--scan-request <id>`) fetches queued scan requests from c0d3ster with `DISCOVERY_INGEST_TOKEN`, runs each, pushes the run with the request id and reports status back. Must stay non-interactive and env-driven so c0d3ster's later worker can run the same command. Source: lead-map PRD.
  - Proposed stack: map-scan (after #27)
  - Depends on: #23, #25, the large-run push item below, c0d3ster 12 (scan request routes)
  - Waits on: c0d3ster 12 (scan request routes)
  - Settle with c0d3ster 12: fetching one request by id, an atomic claim when marking `running`, requeueing stale requests, and accepting the request id on the runs route (unknown keys are dropped today).
  - PRD: docs/prd/lead-map.md N3
- [ ] Tentative, next phase: Generic Docker image of the CLI. A Dockerfile and published image with Node (22.19 or newer), pnpm, the package sources and `scripts/` run through `tsx`, and Playwright Chromium, so any project can run modernizer commands (e.g. `pull-scans`, `discover-candidates`, `push-run`) in a container. Holds no project-specific settings: target URLs, tokens and API keys come from env at run time. A `.dockerignore` keeps `.env` and `leads/` out of the image. Acceptance: `docker run` with env set runs `pull-scans --help` and a small mocked scan; the image build is in CI; README documents the env vars. Source: c0d3ster C0D-23, which runs this image on Cloudflare Containers from c0d3ster's own Worker.
  - Proposed stack: map-scan (after N3)
  - Depends on: N3
  - Registry: Cloudflare Containers can't pull from GitHub Container Registry. It pulls from Cloudflare's own registry, Docker Hub, Amazon ECR or Google Artifact Registry, and only from Cloudflare's own with the `durable_object` scheduling policy (https://developers.cloudflare.com/containers/platform-details/image-management/). If the image is published to GitHub's registry, c0d3ster has to copy it to Cloudflare's.
  - Open decision: where to publish the image (suggested: public on Docker Hub), and whether Chromium comes from the Playwright base image (suggested) or is installed on a slim Node image.
- [ ] Push large runs in parts. `push-run` refuses exports over 4MB, which a wide map scan could reach. c0d3ster already accepts `siteContentDeferred: true` plus `POST /api/discovery/runs/:id/site-content` (parts up to 4MB and 100 leads); send site content that way when a run is too big. Acceptance: tests with a mocked fetch cover a small run (one request), a large run (split) and a failed part. Source: found while planning lead-map N3.
  - Proposed stack: lead-search (after #23)
