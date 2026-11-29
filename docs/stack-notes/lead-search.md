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
