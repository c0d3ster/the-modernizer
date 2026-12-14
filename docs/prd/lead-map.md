# PRD: Lead Map (the-modernizer side)

Status: draft, 2026-11-27. The full PRD lives in c0d3ster: [`docs/prd/lead-map.md`](https://github.com/c0d3ster/c0d3ster/blob/main/docs/prd/lead-map.md). This doc holds only the modernizer's part, so `/discover-tasks` in this repo finds it. It replaces the earlier `docs/lead-map-research.md`, whose recommendation (a local CLI that pushes runs to c0d3ster) both PRDs adopt.

## Goal

The modernizer finds and scores local businesses (discovery, composite score, coordinates: all merged) and hands each run to c0d3ster, which shows the leads on an admin map. This repo's part: better coverage of large cities, a coverage report per run, skipping leads already scored or visited, and the push to c0d3ster.

## Contract with c0d3ster

- **Ingest:** `pnpm push-run <dir>` builds a `DiscoveryRunExport` (zod, `@modernizer/schema`, version 1) from a run's output and POSTs it to `<C0D3STER_URL>/api/discovery/runs` with `Authorization: Bearer <DISCOVERY_INGEST_TOKEN>`. Leads are matched on Google's `place_id`.
- **Known leads:** `POST <C0D3STER_URL>/api/discovery/known` with the same token and `{ placeIds: string[] }` (max 500 per call). The response lists only the ids c0d3ster already has, each with `lastScoredAt`, `score` and `status`.
- **Screenshot:** after the run push, `POST <C0D3STER_URL>/api/discovery/runs/<runId>/assets` per scored lead, same token, multipart with `placeId` and `screenshot` (the inspection's desktop top-of-page JPEG, `shots/<slug>-desktop-top.jpg`; c0d3ster takes WebP, PNG or JPEG up to 2MB). c0d3ster stores it in R2 and links it on the lead; a re-upload replaces it. A failed upload is reported and doesn't fail the push.
- **Skip rule:** a known lead is not re-scored when its `status` is anything but `new`, or it was scored within `--rescore-after` days (default 90). `--rescore` forces a full re-score. Skipped leads count as `skipped_known_count`.
- **Offline fallback:** `--skip-seen <dir...>` applies the same skip against earlier runs' output folders.

## Export payload

`DiscoveryRunExport`, version 1, defined with zod in `@modernizer/schema` next to the CSV contract it mirrors. c0d3ster validates it again with a vendored copy of the schema, so the package doesn't need publishing.

```ts
interface DiscoveryRunExport {
  version: 1
  runId: string            // e.g. "virginia-beach-va-2026-11-21-0930" (local date and time); makes a re-push idempotent
  city: string             // display label; for a circle, the city the center falls in
  state: string
  area: SearchArea         // what was searched; see "Next phase: map-based scans"
  ranAt: string            // ISO timestamp
  pitchThreshold: number   // 81 today; stored per run so old runs keep their meaning
  maybeThreshold: number   // 86 today; scored leads from pitchThreshold up to this are maybes
  coverage: {
    foundCount: number         // raw results across all queries
    dedupedCount: number
    filteredCount: number      // chains and review-count bounds
    skippedKnownCount: number
    scoredCount: number
    unreachableCount: number   // deadSiteCount + parkedDomainCount + socialPageCount + blockedCount
    deadSiteCount: number
    parkedDomainCount: number
    socialPageCount: number
    blockedCount: number
    pitchCount: number
    maybeCount: number         // scored from pitchThreshold up to maybeThreshold
    truncatedQueries: string[] // queries that hit the 60-result cap
    failedQueries: string[]    // queries that errored; push-run refuses the run without --allow-partial
  }
  leads: Lead[]
}

// Discriminated union so new area kinds are added without a schema v2.
// v1 ships 'city' and 'zips'; 'circle' and 'boundary' land with the map-based scan phase.
type SearchArea =
  | { kind: 'city'; city: string; state: string }
  | { kind: 'zips'; zips: string[] }
  | { kind: 'circle'; center: { latitude: number; longitude: number }; radiusMeters: number }
  | { kind: 'boundary'; type: 'place' | 'zcta'; geoid: string; name: string }

interface Lead {
  placeId: string          // stable Google id: the upsert key across runs
  name: string
  kind: 'scored' | 'greenfield' | 'dead_site' | 'parked_domain' | 'social_page' | 'unreachable' // dead_site: listed site doesn't load; parked_domain: parking or for-sale page; social_page: listed site is a Facebook page; unreachable: bot check
  vertical: string
  phone: string
  address: string
  latitude: number | null
  longitude: number | null
  url: string | null
  reviewCount: number
  rating: number | null
  score: number | null     // composite; null for greenfield and unreachable
  pitch: boolean | null
  signals: {               // the breakdown, for the lead's detail panel and the pitch
    visual: number | null
    staticV2: number | null
    code: number | null
    seo: number | null
    accessibility: number | null
    bestPractices: number | null
    performance: number | null   // not in the score; a talking point
  } | null
  notes: string            // e.g. "no_ssl, copyright 9 years behind"
  platform: string[]       // e.g. ["WordPress", "Elementor"]; empty for greenfield and unreachable
  detectedFeatures: DetectedProjectFeature[]   // from inspections.json; feeds c0d3ster's leads.detected_features
  screenshotUrl: string | null   // always null: the screenshot goes to the assets route (see Contract with c0d3ster), and c0d3ster links its own copy
  hasLogo: boolean | null        // null when not inspected
  siteContent: LeadSiteContent | null   // null for leads with no site; see "Site content"
}
```

## Site content

So a converted lead's project request can start from what the business already has, inspection captures its site content alongside the score (#20). It's built from the homepage plus up to two linked pages (about, contact) with the extractor's deterministic parts, so it adds no LLM cost.

```ts
interface LeadSiteContent {
  capturedAt: string
  siteName: string
  tagline?: string
  description?: string          // meta description
  headline?: string             // first h1
  about?: string                // max 1,500 chars
  logoUrl?: string
  faviconUrl?: string
  heroCandidates: string[]      // up to 3, best first
  images: SiteImage[]           // photos and the logo, max 24
  brandColors?: BrandColors
  fonts: string[]
  nav: NavItem[]                // top level, max 12
  footer?: SiteFooterInfo       // phone, email, address
  socials: { platform: string; url: string }[]
  hours?: string
}
```

Images are source URLs, not files. c0d3ster downloads only the ones you pick, into R2, when it converts a lead to a project request, so storage grows with conversions rather than with every scanned lead. The screenshot is the exception: it's generated during inspection, so it's still uploaded, for scored leads only.

## Run coverage

Places Text Search returns no total count. A run reports instead:

- **Truncated queries:** a query that still has a `nextPageToken` after its third page (60 results) has more results than it returned. Listed per run; any listed query needs a finer split.
- **Funnel counts:** found, after dedupe, filtered (chains and review-count bounds), skipped as known, scored, unreachable, pitch. Printed at the end of the run, written to `run-summary.json`, and included in `DiscoveryRunExport`.

## Milestones

Stacks: `discovery: M1 -> M2 -> M3`, `handoff: M4 -> M5`, `solo: M6, M7`.

**M1: ZIP or neighborhood split.** A city config with ZIPs (or neighborhoods) runs one query per vertical per area, dedupes by `place_id`, and stops paging when a page is empty. Acceptance: tests with mocked Places pages cover the split, dedupe across areas, and an empty page.

**M2: Run coverage report.** Each query records whether it hit the 60-result cap; the run prints the funnel counts and truncated queries and writes `run-summary.json`. Acceptance: tests with mocked Places pages, including a truncated query.

**M3: Skip known leads, local.** `--skip-seen <dir...>` drops `place_id`s found in earlier runs' output before scoring, and reports the skipped count. Acceptance: tests with fixture run directories.

**M4: `DiscoveryRunExport` schema and `push-run`.** Zod schema v1 in `@modernizer/schema` per "Export payload" above; `pnpm push-run <dir>` builds it from a run's output and POSTs it with the token; `--dry-run` writes `leads.json` instead. Acceptance: schema tests, and `push-run` tests with a mocked fetch for success, 401 and 400.

**M5: Skip known leads via c0d3ster.** With `C0D3STER_URL` and the token set, known leads come from `/api/discovery/known` (batched by 500) and the skip rule applies (`--rescore-after`, `--rescore`); falls back to `--skip-seen` when unset or unreachable. Depends on M3, M4, and c0d3ster's known-leads route (c0d3ster PRD issue 3a). Acceptance: tests with a mocked fetch.

**M6: CI.** A GitHub Actions workflow runs `pnpm check-types`, `pnpm lint` and `pnpm test` on pull requests and pushes to main. The repo has no CI today. Acceptance: the workflow passes on main.

**M7: Verify Places API pricing (research).** Update `docs/market-discovery.md` with the current Places API (New) Text Search price and free usage, with a source link, and an estimated cost for a ZIP-split Virginia Beach run. The current figures likely predate Google's March 2025 pricing change.

## Next phase: map-based scans

Not part of M1-M7. Picking an area on c0d3ster's map and scanning it, instead of typing a city or ZIPs. The picker, the scan queue and the eventual worker live in c0d3ster (its PRD's M4, "scans from the website via a worker"); this repo does the searching.

**Why tiling, not shapes.** Text Search (New) only takes a hard `locationRestriction` as a rectangle (a circle is only allowed as `locationBias`, which leaks), and a city, county or ZIP named in the text query leaks past its edge and stops at 60 results. Coverage comes from tiling: search rectangles, split any tile that hits the 60 cap into quadrants until nothing truncates or a minimum tile size is reached, dedupe by `place_id`, then drop leads outside the requested shape using their coordinates. The shape only says where you care about; the tiler makes coverage complete for any shape.

**Area kinds.**
- **Circle** (first): center plus radius, e.g. 10 miles around where you're staying. Matches in-person prospecting on a trip, and keeps cost bounded. Tile the circle's bounding box, skip tiles that don't touch the circle, and filter leads by distance from the center.
- **Boundary** (later): a real city or ZIP outline from the Census Bureau's free cartographic boundary files (`place` for cities, `zcta` for ZIP areas), filtered by point-in-polygon. For covering a whole market. Costs more, since every tile is a request even when empty. Replaces the M1 text-query ZIP split, which leaks past ZIP edges.
- **Counties: not planned.** No easier than a boundary, and Virginia's independent cities (Virginia Beach, Norfolk and about 36 more) belong to no county.

**Milestones (tentative; listed in TASKS.md under Discovered).**
- **N1: Adaptive tiler.** Search a rectangle with `locationRestriction`, split truncated tiles into quadrants down to a minimum size, dedupe across tiles. Takes any shape with an "intersects tile" and "contains point" check. Depends on M1 and M2. Acceptance: tests with mocked Places pages cover a split, a min-size stop and dedupe across tiles.
- **N2: Circle area.** `--center <lat,lng> --radius <miles>`; writes `area: { kind: 'circle' }` in the export. Depends on N1.
- **N3: Pull scan requests.** `pnpm pull-scans` (or `--scan-request <id>`) fetches queued requests from c0d3ster with the same token, runs each, pushes the run with the request id and reports status back. Must stay non-interactive and env-driven so c0d3ster's later worker can run the same command. Depends on N2, M4, and c0d3ster's scan request routes.
- **N4: Cost estimate.** `--estimate` prints tiles x verticals x pages x the Places price (from M7) without searching. The map's pre-scan estimate uses or mirrors it. Depends on N1 and M7.
- **N5: Boundary areas.** Load Census `place` and `zcta` shapes, point-in-polygon filter, `area: { kind: 'boundary' }`. Depends on N1.

**c0d3ster's part** (to add to its PRD): an area picker on the leads map (circle first), vertical selection and the cost estimate; a `scan_requests` table (area, verticals, status queued/running/done/failed, resulting `runId`) with routes for N3; pending and finished scans shown on the map; later a worker that runs N3.

## Decisions

1. ZIPs for M1 are typed on the command line (`--zips 23451,23452`), no per-city config or dataset. Map-based scans (above) are the long-term replacement.
2. `C0D3STER_URL` and `DISCOVERY_INGEST_TOKEN` live in the repo-root `.env`, next to the CLI's other keys. The token is a shared secret: the same random value is set in c0d3ster's env, and its ingest and known-leads routes reject requests without it.
3. Site content is captured as data and image URLs (#20). Only the screenshot is uploaded; logo, hero and other images are copied into c0d3ster's R2 at conversion.
