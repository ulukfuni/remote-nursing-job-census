# Deploy split

Two independently deployable halves. The explorer is static and keyless;
the server holds the keys. Same origin serves both with zero CORS; split
hosts need `ALLOWED_ORIGIN`.

## Explorer → GitHub Pages (snapshot only)

`.github/workflows/pages.yml` builds `web/dist` and deploys on every `main`
push. One-time setup: repo Settings → Pages → Source: **GitHub Actions**.
`vite.config.js` uses `base: './'`, so subpaths work. No keys, no server:
`search_jobs` and `ask` answer 503 / hint at `npm run serve`, everything
else renders from the bundled snapshot.

## Server → container (full chatbot)

```sh
docker build -t census-tools .
docker run -p 3000:3000 --env-file .env \
  -v census-data:/app/.data census-tools
# health: GET /api/status -> {key_configured, llm_configured, board_live, budget}
```

`server.mjs` binds `HOST` (default `127.0.0.1`, image sets `0.0.0.0`) and
`PORT` (default `3000`, hosts inject their own). `HEALTHCHECK` hits
`/api/status`; startup logs `key=`/`board=` flags, never key material.

| env | where | does |
|---|---|---|
| `SEARCHAPI_API_KEY` | server | live `search_jobs` (503 without) |
| `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` / `LLM_MAX_TOKENS` | server | `ask` + `ask/stream` (503 without) |
| `JOBBOARDLY_API_KEY` | run `npm run board` | board export into `.data` (not read by the server directly) |
| `CENSUS_DATA_DIR` | server | data root, default `.data`; mount a volume here so board/raw survive restarts |
| `TOOL_SEARCH_REQUESTS_PER_HOUR` / `TOOL_DELAY_MS` / `TOOL_MAX_PAGES` | server | SearchApi spend guards |
| `TOOL_RATE_PER_MIN` | server | per-IP rate limit (default 30) |
| `ALLOWED_ORIGIN` | server | opt-in CORS for split-host deploys; exact origin or `*`. Unset = same-origin only |

Going live on the server host:

```sh
npm run board    # .data/raw/first_party/jobboardly.json
npm run census   # .data/raw/* (enables API-side board matching)
# restart the container; /api/status shows board_live: jobboardly
```

Fly/Render: deploy the Dockerfile, set the env vars, attach a volume at
`/app/.data`. No buildpacks, no extra services.
