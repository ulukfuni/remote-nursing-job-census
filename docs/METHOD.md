# Method

## Question

How many distinct US remote nursing postings can be observed in one snapshot, which source contributes what, and what do the postings disclose about pay and licensure?

This is a **snapshot**, not a census of all jobs ever posted. Dates and counts describe the day the sweep ran.

## Corpus

| engine | why it is included | cap used |
|---|---|---|
| `google_jobs` | broadest aggregator; indexes many boards | 5 pages per query |
| `indeed_jobs` | largest US board; structured pay and benefits | 1 page (no documented pagination; extra pages would refetch page 1) |
| `linkedin_jobs` | professional network; applicant and detail signals | 5 pages per query (60 + 10 + 10 + 10 + 10) |
| `ziprecruiter_jobs` | explicit remote filter; structured annual pay | 10 pages per query (20 each; the documented max) |

Matrix history: the published 2026-12-05 snapshot ran caps 3/1/3/3
(120 planned requests). Caps were raised to 5/1/5/10 (252 planned) after;
`results/` still reflects the old matrix until a live sweep regenerates it.

Fixed query matrix (12): `remote registered nurse`, `remote RN`, `telehealth nurse`, `telenursing`, `utilization review nurse`, `RN case manager remote`, `nurse triage remote`, `prior authorization nurse`, `clinical documentation specialist RN`, `nurse informatics remote`, `remote nurse educator`, `home health RN remote`.

Parameters: `gl=us`, `hl=en`, location `United States` (ZipRecruiter uses `location=Remote`). LinkedIn uses `time_period=last_week`. ZipRecruiter has no `last_week` value, so it uses `last_10_days`; the analyzer then enforces a **7-day window** across every source.

Stop rules: stop a query early when the engine returns no next page or zero jobs. Google continues with `next_page_token`; LinkedIn and ZipRecruiter use `page`.

Date window: a row is kept when its parsed posting date falls inside the 7 days before the snapshot. Rows with no parseable date are excluded and counted as `undated`; rows older than the window are excluded and counted as `older_excluded`. The report prints both.

## Remote inclusion

Two definitions, both reported:

- **Strict remote**: engine flag says remote (`work_from_home`, `is_remote`), or the title/description matches remote language (`remote`, `work from home`, `telehealth`, `telework`, `virtual`, `work remotely`) and does not contain an explicit on-site/hybrid contradiction.
- **Query-implied**: no flag and no remote text, but the result came from a query containing `remote`/`telehealth`/`telenursing`. Reported separately because it is an assumption about the engine, not a fact about the posting.

Negative text (`on-site only`, `not remote`, `must be on-site`) overrides a positive flag. Hybrid is not counted as remote.

## Dedupe

- **Strict**: normalized employer + normalized title + state (or country when state is absent).
- **Sensitivity**: normalized title + state only, which over-merges and gives a lower bound.

Employer normalization lowercases, removes punctuation, legal suffixes, and generic words (`health`, `healthcare`, `hospital`, `medical`, `center`, `system`, `services`, `group`). Title normalization expands `RN` to `registered nurse`, drops parentheticals, `remote`, and shift words.

Consequence: two different units at the same employer with the same normalized title in the same state collapse into one cluster. The report prints cluster sizes; treat the strict count as a lower bound on distinct postings and the raw row count as an upper bound.

A second pass merges clusters with the same normalized employer, a title-token Jaccard of at least 0.75, and compatible locations (same state or one side missing; same city or one side missing). This catches full state names, `Anywhere` versus a city, and punctuation drift. It is reported as the **fuzzy-merged** count.

## Pay

- Google often omits `detected_extensions.salary`, `posted_at`, and `work_from_home` while still returning them as strings in `extensions` (for example `54,095–116,760 a year`, `4 days ago`, `Work from home`). The normalizer reads both.
- Structured pay (`indeed_jobs`, `ziprecruiter_jobs`) is annualized: hourly × 2080, daily × 260, weekly × 52, monthly × 12, yearly × 1.
- Text pay (`google_jobs`, and LinkedIn detail responses when enabled) is parsed for amount, period, and currency.
- `is_estimated` is preserved where the source provides it.
- The median uses the midpoint of annual min/max, USD only, and excludes values under $20,000 to avoid hourly values the parser could not classify.

## Licensure

Heuristic, not authoritative: state abbreviations within a short distance of `licence`/`license`, plus mentions of compact/NLC/multistate. It only sees text the source returns; LinkedIn list rows have no description, so they cannot contribute.

## Request accounting

Requests are counted from saved raw files, not from the plan. Detail requests are counted separately. Cost assumes $4 per 1,000 at the Developer tier; SearchApi bills only 200 responses.

## Known biases

1. **Indeed has no documented pagination.** One page per query biases Indeed toward its first-page ranking.
2. **Google Jobs has no date filter.** Postings are whatever Google ranks for the query on the snapshot day; freshness is parsed post-hoc.
3. **LinkedIn list rows have no description.** Remote only when the title says so, unless the query-implied bucket is used.
4. **Duplicate postings across boards** are undercounted by employer/title/state normalization when titles differ.
5. **Pay disclosure is voluntary.** Median pay reflects postings that disclosed pay, not all postings.
6. **Snapshot effects.** Job boards change ranking and inventory during the day.
7. **Query wording** drives coverage. The matrix is fixed and published so the snapshot can be repeated.

## Reproduction

Run the same matrix with a different date and compare `report.json`. Keep `raw/` to re-analyze without re-requesting.

## Ethics

Only public job listings are stored. The dataset does not include applicant or recruiter personal data. Descriptions are quoted only in short excerpts; the published article links to original postings.


## First-party comparison (optional)

Two first-party sources are supported:

- `fetch-board.mjs` downloads `https://www.nurseremotely.com/jobs.json`, the public feed.
- `fetch-jobboardly.mjs` pages through `https://api.jobboardly.com/v1/jobs` with the board-scoped key and stores all states.

The analyzer prefers `jobboardly.json` when present.

- Filter to `state=published`, `expires_at` in the future, and `published_at` inside the 7-day window.
- `created_at` is when Jobboardly imported the job, not the source posting date. The median lag is negative; use `published_at` for the window.
- Exclude NP/PA roles from the fair comparison; the API query matrix was RN-focused.
- Match each board job to the four-API rows by normalized employer and title-token Jaccard >= 0.7. Every matching source is counted, so the per-source table overlaps.
- Caveats: matching is fuzzy; draft/pending jobs are not public; board jobs are not part of the four-API census count.
