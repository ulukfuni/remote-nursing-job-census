# Remote nursing job census

![CI](https://github.com/ulukfuni/remote-nursing-job-census/actions/workflows/ci.yml/badge.svg)

A reproducible snapshot of US remote nursing postings across four [SearchApi](https://www.searchapi.io/?utm_source=dev&utm_medium=ambassador&utm_campaign=vietnguyen.site) job engines, with an optional comparison against a Jobboardly-powered board.

A "How it was made" [article](https://www.vietnguyen.site/making-remote-nursing-census/) includes the developer talking about this repo.

No dependencies. Node 22+ (global `fetch`, `--env-file-if-exists`).

## What it does

1. Runs a fixed 12-query matrix against `google_jobs`, `indeed_jobs`, `linkedin_jobs`, and `ziprecruiter_jobs`.
2. Saves every raw response, so the snapshot can be re-analyzed without spending requests.
3. Normalizes titles, employers, locations, remote signals, pay, and licensure signals.
4. Deduplicates with a strict key and a fuzzy second pass.
5. Optionally compares the four-API census with a Jobboardly board export (all states, import vs direct, publish lag).

The published 2026-12-05 snapshot is in [`results/`](results/): 2,271 rows, 484 strict remote postings, 746 broad after fuzzy merge. See [`results/README.md`](results/README.md) for the schema and caveats.

## Quickstart

```sh
git clone https://github.com/ulukfuni/remote-nursing-job-census.git
cd remote-nursing-job-census
node --version   # 22+

npm run check    # syntax check (node --check) on every .mjs file
npm test         # offline: parser/dedupe/analyzer + mocked collector + first-party
npm run demo     # offline: fixture data -> demo-report.md
npm run plan     # offline: request count and cost estimate
npm run verify   # verify headline counts (484 strict, 746 broad, 40 RN, 15/25)
```

Live run:

```sh
cp .env.example .env
# edit .env and set SEARCHAPI_API_KEY
npm run census
npm run analyze
```

Optional board comparison:

```sh
# edit .env and set JOBBOARDLY_API_KEY
npm run board
npm run compare
```

The public board feed needs no key:

```sh
npm run board:public
```

## Scripts

| command | what it does |
|---|---|
| `npm run check` | `node --check` on every `.mjs` file (runs first in CI) |
| `npm test` | offline tests (16 analyzer tests + mocked collector e2e + 29 first-party tests) |
| `npm run verify` | recomputes headline counts (484 strict, 746 broad, 40 RN, 15 matched, 25 unmatched) |
| `npm run demo` | fixture-only report; no keys, no network |
| `npm run plan` | request plan and cost estimate |
| `npm run census` | live four-API sweep into `.data/` |
| `npm run analyze` | normalize, dedupe, write `.data/report.{json,md}` |
| `npm run board` | Jobboardly Management API export (all states) |
| `npm run board:public` | Nurse Remotely public `/jobs.json` feed |
| `npm run compare` | standalone board-vs-APIs comparison |
| `npm run explorer` | dashboard: snapshot aggregates + live jobs table (needs `npm run serve`) |
| `npm run serve` | snapshot API + one-button live sweep on :3000 (serves `web/dist`) |

## Layout

```
queries.mjs            fixed query matrix + engine caps
census.mjs             collector (pagination, retries, resume, manifest)
lib.mjs                API client, date/location/money/remote/key helpers
analyze.mjs            normalizers, dedupe, metrics, markdown report
demo.mjs               offline fixture pipeline
fetch-board.mjs        one request to the public board feed
fetch-jobboardly.mjs   paginated Jobboardly Management API export
compare-jobboardly.mjs standalone board-vs-APIs comparison
verify-snapshot.mjs    headline count verifier (results/ + optional data/ snapshot)
fixtures/              documented SearchApi response shapes + board fixtures
web/                   Vite static explorer (own package.json, committed snapshot copy)
results/               published snapshot report (JSON + Markdown)
docs/                  method notes and article notes
```

## Cost

Default plan: 252 [SearchApi](https://www.searchapi.io/?utm_source=dev&utm_medium=ambassador&utm_campaign=vietnguyen.site) requests (~$1.01 at $4/1,000), before early pagination stops. SearchApi bills only HTTP 200 responses; per-plan limit is 20% of monthly credits per hour. The Jobboardly API is 20 pages for 991 jobs and does not consume SearchApi credits.

## Docs

- [`docs/METHOD.md`](docs/METHOD.md) — definitions, window, dedupe, pay normalization, biases.
- [`docs/FINDINGS.md`](docs/FINDINGS.md) — the numbers and the claims that survive scrutiny.
- [`docs/ARTICLE-NOTES.md`](docs/ARTICLE-NOTES.md) — outline for the technical post.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — local setup, test, and PR rules.
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — Vercel explorer + container server split.
- [`SECURITY.md`](SECURITY.md) — vulnerability reporting.

## Scope

US, English, four SearchApi engines, one snapshot day, seven-day posting window. Not a census of the whole market.

## License

MIT. See [`LICENSE`](LICENSE).
