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
| `FRAME_ANCESTORS` | server | `frame-ancestors` CSP on HTML; unset = frameable anywhere |

Going live on the server host (or inside the container):

```sh
npm run board    # .data/raw/first_party/jobboardly.json
# then either: npm run census, or POST /api/refresh (the dashboard is
# read-only; sweeps run via the API, cron, or one-off commands)
curl -X POST localhost:3000/api/refresh
# /api/status shows board_live: jobboardly; /api/refresh shows done
```

Fly/Render: deploy the Dockerfile, set the env vars, attach a volume at
`/app/.data`. No buildpacks, no extra services. Trigger sweeps with
`POST /api/refresh` (cron-friendly; the dashboard itself is read-only).

## Vercel → static explorer (snapshot only)

`vercel.json` builds `web/dist` (`npm --prefix web ci && npm --prefix web
run build`); no env vars needed. Import the repo, keep the framework
preset on Other (the file drives the build), deploy. The sweep button and
live endpoints answer "server not reachable" until `/api/*` resolves.

## Embed on Nurse Remotely (iframe)

1. Serve HTML somewhere: Vercel above, Pages, or the container.
2. Scope framing: `FRAME_ANCESTORS=https://www.nurseremotely.com https://nurseremotely.com`.
   Without it the page stays frameable anywhere (fine for testing, not for launch).
3. The sweep is server-side: point the embed at the container host, **not**
   the static host, or `POST /api/refresh` has nothing to hit. Split-host
   alternative: static on Vercel plus a rewrite to the container
   (`/api/:path*` to `https://api-host.example/api/:path*`) plus
   `ALLOWED_ORIGIN=https://<vercel-host>`.
4. Drop this on the Nurse Remotely side (check `e.origin` in production):

```html
<iframe id="census-frame" src="https://census-host.example?embed=1"
  title="Remote nursing job census" style="width:100%;border:0"></iframe>
<script>
addEventListener('message', (e) => {
  if (e.data && e.data.type === 'census-height' && typeof e.data.height === 'number') {
    document.getElementById('census-frame').style.height =
      Math.min(e.data.height, 6000) + 'px';
  }
});
</script>
```

`?embed=1` makes the page post its height on load and on resize, so the
iframe grows instead of scrolling internally. The embedded page never sees
Nurse Remotely cookies or keys; all API calls stay same-origin to the
census host.
