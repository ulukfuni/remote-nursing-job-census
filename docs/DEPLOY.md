# Deploy split

Two independently deployable halves. The explorer is static and keyless;
the server holds the keys. Same origin serves both with zero CORS;
split hosts need `ALLOWED_ORIGIN`.

## Explorer → GitHub Pages (snapshot only)

`.github/workflows/pages.yml` builds `web/dist` and deploys on every `main`
push. One-time setup: repo Settings → Pages → Source: **GitHub Actions**.
`vite.config.js` uses `base: './'`, so subpaths work. No keys, no server:
the sweep button and live endpoints answer “server not reachable”;
everything else renders from the bundled snapshot.

## Server → container (live dashboard)

```sh
docker build -t census-dashboard .
docker run -p 3000:3000 --env-file .env \
  -v census-data:/app/.data census-dashboard
# health: GET /api/status -> {key_configured, board_live, refresh, budget}
```

`HEALTHCHECK` hits `/api/status`. The image bakes `web/dist`; `VOLUME
/app/.data` keeps sweeps and the board export across restarts. `server.mjs`
binds `HOST` (default `127.0.0.1`, image sets `0.0.0.0`) and `PORT`
(default `3000`, hosts inject their own).

| env | where | does |
|---|---|---|
| `SEARCHAPI_API_KEY` | server | refresh sweep (503 without); never leaves the server |
| `JOBBOARDLY_API_KEY` | `npm run board` | board export into the data dir (not read by the server directly) |
| `CENSUS_DATA_DIR` | server | data root, default `.data`; mount a volume here |
| `REFRESH_MIN_INTERVAL_SEC` | server | one button, enforced (`429` + `nextAllowedInSec`), default `3600` |
| `REFRESH_TIMEOUT_MS` / `REFRESH_DELAY_MS` / `REFRESH_MAX_PAGES` | server | sweep pacing and caps |
| `TOOL_SEARCH_REQUESTS_PER_HOUR` | server | hourly SearchApi budget shared by refresh (default `300`) |
| `TOOL_RATE_PER_MIN` | server | per-IP rate limit (default `30`) |
| `ALLOWED_ORIGIN` | server | opt-in CORS for split-host deploys; unset = same-origin only |

Going live on the server host (or inside the container):

```sh
npm run board    # .data/raw/first_party/jobboardly.json
# then either: npm run census, or press the dashboard button
# /api/status shows board_live: jobboardly; /api/refresh shows done
```

Fly/Render: deploy the Dockerfile, set the env vars, attach a volume at
`/app/.data`. No buildpacks, no extra services. The dashboard button does
the sweep — no SSH needed after first boot.
