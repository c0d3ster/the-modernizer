# Modernizer Tasks

Instructions for agent: This file is the task inventory only. Workflow rules (branching, PRs, testing, archival, NEEDS HUMAN annotations) live in CLAUDE.md under "Overnight Agent Workflow". Work through Agent-Ready tasks in order. Do not attempt Decisions items; those require human input.

Spec reference: docs/market-discovery.md defines the discovery pipeline, scoring rubric, and output format. Tasks below reference it by section rather than duplicating the spec. If the doc and this file conflict, the doc wins; annotate the conflict here.

## Agent-Ready

- [ ] #19 [stack: solo] Score splash pages and stop false `no_ssl` flags. Add a discovery fetch to `@modernizer/crawler` that skips the 200-char visible-text check and returns a typed failure reason (`network`, `tls`, `status`, `non_html`); `staticFetch`'s default stays as is for the crawler's JS-render fallback. `fetchHomepage` in `scripts/discover-candidates.ts` uses it.
  - Decided: thin pages (splash pages, image-only or JS-only homepages) are scored with a `thin_page` note instead of landing in unreachable.
  - Decided: `no_ssl` is set only when https fails with a TLS/cert or connection error (refused or timed out) and http works. Any HTTP response over https (5xx, thin page) means SSL works.
  - Edits `fetchHomepage` in the same file as #13-#16 but different functions; expect a small rebase.
  - Acceptance: tests for a thin page that gets scored, an https 5xx with http working (`noSsl` false) and a TLS failure (`noSsl` true); the integration test's "too little visible text" candidate becomes scored; `docs/stack-notes/discovery.md` and the `no_ssl` definition in `docs/market-discovery.md` updated.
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

## Research (agent can draft findings, human decides)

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
- [ ] Tentative, next phase: Generic Docker image of the CLI. A Dockerfile and published image with Node, pnpm, the built CLI, `scripts/` with `tsx` (the root commands run TypeScript through it) and Playwright Chromium, so any project can run modernizer commands (e.g. `pull-scans`, `discover`, `push-run`) in a container. Holds no project-specific settings: target URLs, tokens and API keys come from env at run time. A `.dockerignore` keeps `.env` and `leads/` out of the image. Acceptance: `docker run` with env set runs `pull-scans --help` and a small mocked scan; the image build is in CI; README documents the env vars. Source: c0d3ster C0D-23, which runs this image on Cloudflare Containers from c0d3ster's own Worker.
  - Proposed stack: map-scan (after N3)
  - Depends on: N3
  - Registry: Cloudflare Containers can't pull from GitHub Container Registry. It pulls from Cloudflare's own registry, Docker Hub, Amazon ECR or Google Artifact Registry, and only from Cloudflare's own with the `durable_object` scheduling policy (https://developers.cloudflare.com/containers/platform-details/image-management/). If the image is published to GitHub's registry, c0d3ster has to copy it to Cloudflare's.
  - Open decision: where to publish the image (a registry Cloudflare can pull from, or GitHub's plus that copy step), and whether Chromium comes from the Playwright base image or is installed on a slim Node image.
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
