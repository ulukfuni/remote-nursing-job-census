# Dashboard API

`server.mjs` is a dependency-free Node HTTP server. Snapshot tools work
with no key and no data; the refresh button needs `SEARCHAPI_API_KEY`
server-side (env or `.env`). Keys never leave the server.

```sh
npm run serve            # :3000, serves web/dist/ + /api/*
```

Vite dev proxies `/api` to `:3000`, so `npm run explorer` (port 5173)
talks to the same endpoints.

## Endpoints

| method | path | key? | does |
|---|---|---|---|
| `GET` | `/api/tools` | no | tool names, descriptions, JSON schemas |
| `GET` | `/api/snapshot` | no | published `snapshot-2026-12-05.json` |
| `GET` | `/api/status` | no | `key_configured`, `board_live`, `refresh` state, budget use |
| `POST` | `/api/tools/:name` | varies | run `snapshot_stats`, `salary_stats`, `board_check` |
| `POST` | `/api/refresh` | yes | one rate-limited sweep (`202` running, `409` busy, `429` too soon, `503` no key). Dashboard is read-only; call this from ops/cron |
| `GET` | `/api/refresh` | no | sweep state: `idle`/`running`/`done`/`error`, `nextAllowedInSec` |
| `GET` | `/api/jobs` | no | trimmed job rows (no descriptions); `404` before any sweep |
| `GET` | `/api/report` | no | fresh `report.json` metrics; `404` before any sweep |

`GET /` and other non-API paths serve `web/dist/` (build it first).

## Tools

- `snapshot_stats {mode}` — headline counts (strict 484 / broad 746), freshness, overlap, top states/employers.
- `salary_stats {mode}` — disclosure + medians per engine. Medians describe disclosed postings only.
- `board_check {title, employer}` — employer-key + title Jaccard ≥ 0.7.
  - `live: true`: board export **and** raw API sweep present; `matches` are API-side cards, `matched` means surfaced.
  - `live: 'board-only'`: export without a sweep; `board_matches` only, `matched: null`.
  - `live: false`: no board export; snapshot fallback (40 RN / 15 / 25).

## Refresh (one button, rate limited)

`POST /api/refresh` runs the full 12-query × 4-engine sweep (`census.mjs`)
then `analyze.mjs`, and writes trimmed `jobs.json` + `report.json` into
the data dir. Worst-case cost is charged to the hourly SearchApi budget
up front (252 requests before early stops).

```sh
cp .env.example .env   # set SEARCHAPI_API_KEY (+ JOBBOARDLY_API_KEY for board)
npm run serve
curl -X POST localhost:3000/api/refresh
curl localhost:3000/api/refresh   # poll until done
curl localhost:3000/api/jobs | head -c 500
```

| env | default | does |
|---|---|---|
| `SEARCHAPI_API_KEY` | — | required for refresh (503 without) |
| `JOBBOARDLY_API_KEY` | — | `npm run board` only; board export enables `board_check` live paths |
| `CENSUS_DATA_DIR` | `.data` | data root (absolute as-is, relative against repo root); mount a volume here |
| `REFRESH_MIN_INTERVAL_SEC` | `3600` | one button, enforced server-side (`429` + `nextAllowedInSec`) |
| `REFRESH_TIMEOUT_MS` | `1200000` | kills a stuck sweep |
| `REFRESH_DELAY_MS` | `350` | per-request pacing, mirrors `census.mjs` |
| `REFRESH_MAX_PAGES` | caps | `1`–`3` cap per engine (test hook; unset = full matrix) |
| `TOOL_SEARCH_REQUESTS_PER_HOUR` | `300` | hourly SearchApi budget shared by refresh |
| `TOOL_RATE_PER_MIN` | `30` | per-IP rate limit |
| `ALLOWED_ORIGIN` | — | opt-in CORS for split-host deploys; unset = same-origin only |

## Evals

`node eval-answers.mjs` (also in `npm test`) replays a fixture sweep and
asserts the files a refresh writes: no descriptions in `jobs.json`, every
row linkable, row counts cover raw, report totals match an independent
recomputation, fuzzy count matches the second pass, and a board RN job
matches sweep rows end to end.

## Guards

- Validation everywhere: tool args, refresh state machine (`409` while running, `429` inside the interval).
- Bodies capped at 64 KiB; unknown tools/paths 404.
- `/api/jobs` sends `no-store`; the window is derived from the newest `search_metadata.created_at`, so re-analysis is stable.
