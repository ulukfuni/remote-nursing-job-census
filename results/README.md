# Published snapshot — 2026-12-05

One day of data, four SearchApi job engines, a seven-day posting window, and an optional Jobboardly board comparison.

## Headline

| metric | value |
|---|---:|
| rows returned by the four APIs | 2,271 |
| dated rows inside the 7-day window | 1,602 |
| undated rows excluded | 143 |
| older rows excluded | 526 |
| broad remote rows (strict + query-implied) | 1,354 |
| broad clusters (employer + title + state) | 762 |
| broad clusters after fuzzy merge | **746** |
| strict remote clusters | **484** |
| SearchApi requests | 119 search + 150 detail = 269 |
| Jobboardly jobs | 991 total; 748 published; 243 draft/pending |
| RN-type board jobs in window | 40 |
| board jobs matched by the four APIs | 15 (38%) |
| board jobs not surfaced | **25 (63%)** |

The board comparison is a coverage check, not part of the 484/746 four-API count. It uses the Jobboardly Management API export (all states) and fuzzy matching (normalized employer + title Jaccard ≥ 0.7).

## Files

- `snapshot-2026-12-05.json` — machine-readable report. Top-level keys: `strict`, `loose`, `details`, `first_party`.
- `snapshot-2026-12-05.md` — the same report as Markdown tables.

Raw responses are not committed: `.data/` is ~45 MB and contains full job descriptions. Re-run the pipeline to regenerate it.

## Regenerate

```sh
cp .env.example .env
# set SEARCHAPI_API_KEY (required) and JOBBOARDLY_API_KEY (optional)

npm run census    # 119 search requests
npm run board     # 20 Jobboardly pages, optional
npm run analyze   # writes .data/report.{json,md}
npm run compare   # optional standalone board-vs-APIs JSON
```

The window is computed from the newest `search_metadata.created_at` in the sweep, not from the wall clock, so a re-analysis of the same raw files is stable.

## Notes

- The four-API count is a snapshot, not a census of the market. See `../docs/METHOD.md` for inclusion rules and biases.
- The public board feed had 757 published jobs while the admin API returned 748. The feed still listed 9 jobs the API no longer returns, including 4 recent RN roles. The admin export is the source of truth.
- `created_at` is Jobboardly’s import time. `published_at` is the source posting date; the median lag is −2.5 days, so the window uses `published_at`.
- Pay medians describe postings that disclosed pay, not the market.
