# Census explorer

Static Vite site rendering the committed `results/snapshot-2026-12-05.json`.
No keys, no live requests — the JSON is bundled at build time.

```sh
cd web
npm install
npm test        # offline DOM-stub smoke test (484 strict / 746 broad)
npm run dev     # http://localhost:5173
npm run build   # -> dist/
npm run preview # serve dist/ locally
```

## Chat panel

`src/assistant.js` (pure router, unit-tested) maps free text to tools;
`src/chat.js` calls `POST /api/tools/*` and renders sourced answers with
request counts. Snapshot answers work on any static host; `search_jobs`
needs `npm run serve`. Board checks use the dedicated title+employer form.

## Data

`public/data/snapshot-2026-12-05.json` is a committed copy of
`../results/snapshot-2026-12-05.json`. After the snapshot changes:

```sh
npm run sync-data   # re-copies results/*.json into public/data/
```

`main.js` refuses to render unless `strict.totals.remote_jobs` is 484 —
the explorer must always show the published numbers (`npm run verify` at root).

## Layout

```
index.html   semantic sections, strict/broad toggle, filters
src/main.js  fetch local JSON, render tables/bars, mode toggle
src/style.css  chart-room editorial theme (paper/ink/teal)
test.mjs     offline smoke test with DOM stubs
```

## Deploy

Any static host. `vite.config.js` uses `base: './'`, so `dist/` works
from a subpath. No server, no env vars.
