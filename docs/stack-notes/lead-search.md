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
