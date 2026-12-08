# Chatbot tools

`server.mjs` is a dependency-free Node HTTP server for the Nurse Remotely
audience. Snapshot tools work with no key; live search needs
`SEARCHAPI_API_KEY` server-side (env or `.env`, never in output).

```sh
npm run serve            # :3000, serves web/dist/ + /api/*
npm run serve -- --port 3001 --root /path/to/repo
```

Vite dev proxies `/api` to `:3000`, so `npm run explorer` (port 5173)
talks to the same tools.

## Endpoints

| method | path | key? | does |
|---|---|---|---|
| `GET` | `/api/tools` | no | tool names, descriptions, JSON schemas |
| `GET` | `/api/snapshot` | no | published `snapshot-2026-12-05.json` |
| `GET` | `/api/status` | no | snapshot date, `key_configured` bool, budget use |
| `POST` | `/api/tools/:name` | varies | run a tool; body is args or `{arguments: args}` |

`GET /` and other non-API paths serve `web/dist/` (build it first).

## Tools

- `snapshot_stats {mode}` — headline counts (strict 484 / broad 746), freshness, overlap, top states/employers. Cite these, never invent totals.
- `salary_stats {mode}` — disclosure + medians per engine. Medians describe disclosed postings only.
- `board_check {title, employer}` — employer-key + title Jaccard ≥ 0.7 match against in-window RN board jobs when `.data/raw/first_party` exists; otherwise snapshot-level fallback (`live: false`, 40 RN / 15 / 25).
- `search_jobs {q, engines?, maxPages?}` — live search, trimmed cards only (`source,title,employer,city,state,salary_text,posted_at,posted_text,url,work`). **No descriptions** are stored or returned. Defaults: all 4 engines, 1 page each (≤ 4 requests).

## Ask (LLM loop)

`POST /api/tools/ask {question, mode?, history?}` runs a server-side
function-calling loop over the four tools above (never `ask` itself) and
returns `{answer, trace, searches, mode}`. Without `LLM_API_KEY` it answers
503, and the explorer falls back to its rule router.

```sh
LLM_API_KEY=... LLM_MODEL=gpt-4o-mini npm run serve
```

| env | default | does |
|---|---|---|
| `LLM_API_KEY` | — | required for `ask`; never sent to the browser |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | any OpenAI-compatible endpoint |
| `LLM_MODEL` | `gpt-4o-mini` | model name (also shown in `/api/status`) |
| `LLM_MAX_TOKENS` | `500` | cap per LLM call |

Per-answer caps: 6 loop iterations, 3 `search_jobs` calls, 500-char
question, 6 history messages. The explorer sends its own rule-router
output nowhere — when `ask` is available, free text goes to the loop and
the board form stays deterministic.

## Guards

- Validation: `q` ≤ 80 chars, engine allowlist, `maxPages` clamped to `TOOL_MAX_PAGES` (default 1, max 3).
- Budget: `TOOL_SEARCH_REQUESTS_PER_HOUR` (default 120) per process; `429` past it. Delay `TOOL_DELAY_MS` (default 350) between SearchApi calls.
- Rate limit: `TOOL_RATE_PER_MIN` (default 30) per IP, same-origin only (no CORS headers).
- Errors are `{error}` with 400/404/405/413/429/503; keyed tools answer 503 without a key.

## curl

```sh
curl localhost:3000/api/status
curl -X POST localhost:3000/api/tools/snapshot_stats \
  -H 'content-type: application/json' -d '{"mode":"broad"}'
curl -X POST localhost:3000/api/tools/search_jobs \
  -H 'content-type: application/json' \
  -d '{"q":"remote utilization review nurse","engines":["ziprecruiter_jobs"]}'
```

## LLM mapping

`GET /api/tools` returns function-calling-ready schemas (`name`,
`description`, `parameters`, `needsKey`). Suggested system rules:

1. Ground every count in `snapshot_stats`; label strict vs broad.
2. Ground pay claims in `salary_stats`; say “of disclosed postings”.
3. Link `url` for every recommended job; never invent postings.
4. Say when results are live (`search_jobs`) vs snapshot (2026-12-05).
