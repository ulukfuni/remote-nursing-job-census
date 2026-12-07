# Article notes

Working notes for the SearchApi technical post (and the Nurse Remotely companion). Not publishable prose.

## Working titles

- "I counted remote nursing jobs across four search APIs. Here's what each one knows."
- "Building a remote nursing job census on live search data."
- "Four job APIs, one nursing shortage: a field-by-field census."

## Thesis

Job boards disagree about the same market. A fixed sweep across Google Jobs, Indeed, LinkedIn Jobs, and ZipRecruiter shows how much each contributes, where they overlap, and what they refuse to tell you. The census is reproducible: fixed queries, saved raw responses, published dedupe rules.

## Structure and what fills each section

1. **The problem** — remote nursing search is fragmented; each board shows a slice. No numbers needed.
2. **The four APIs** — the table from the inventory: coverage, pagination, filters, pay shape. Cite the docs.
3. **The sweep** — `queries.mjs` + `census.mjs`. Show: fixed matrix, per-engine caps, stop rules, resume from raw files. Mention the 120-request plan.
4. **Normalization** — `lib.mjs`: `parseLocation`, `parseMoneyText`, `workMode`, `extractLicense`. The interesting part is that each source expresses remote and pay differently.
5. **Dedupe** — `analyze.mjs`: strict employer+title+state vs title+state sensitivity. Publish both counts.
6. **Findings** — use `FINDINGS.md`:
   - 484 strict / 762 broad / 746 fuzzy-merged
   - freshness asymmetry (Google 24%, Indeed 23%, LinkedIn 99.8%, Zip 90%)
   - source-unique contributions and overlap
   - pay disclosure 24–97%, medians $84.4k–$88.4k
   - TX/CA/FL; Optum/CVS/VHA
   - licensure: 7% of strict rows, 10% of described rows
   - query yield: `remote RN` adds 17; `telehealth nurse` adds 79
7. **Cost and ops** — requests, spend at $4/1k, 20%/hour ceiling, 90s timeout, 200-only billing, retries.
8. **Limitations** — use `METHOD.md` verbatim, especially Indeed's missing pagination and LinkedIn's missing descriptions.
9. **Reproduce** — link to this folder; one command to re-run.

## Tables to publish

- Source coverage (rows, remote, likely, strict jobs, source-unique, pay disclosed, median).
- Overlap matrix.
- Query yield (marginal unique jobs).
- Licensure signals (state named, compact mentions).

## Verified after the live run

- [x] Indeed returns one page per query; 373 of 486 rows were older than 7 days.
- [x] LinkedIn page 1 holds 60 and later pages 10.
- [x] Google returns `next_page_token`; 3 pages per query.
- [x] ZipRecruiter accepts `location=Remote` + `work_arrangement=remote`.
- [x] Pay disclosure: Indeed 97%, Zip 76%, Google 54%, LinkedIn list 0%, LinkedIn details 24%.
- [x] Cross-source duplicates are mostly LinkedIn↔Zip (25 broad clusters, 177 fuzzy row pairs).

## Do not claim

- That the count is "all remote nursing jobs" — it is a one-day snapshot of four engines.
- That pay medians are market pay — only disclosed pay.
- That licensure signals are requirements — they are text heuristics.
- That LinkedIn jobs are remote because the query said so — report that separately as query-implied.

## First-party sidebar (optional, recommended)

The Jobboardly admin export gives 991 jobs (748 published, 243 draft/pending). In the window: 61 published, 40 RN-type, 15 matched the APIs (38%), 25 did not (63%). All 61 were imported; 0 direct. Median publish lag -2.5 days (`published_at` is the source date, `created_at` is import time). Use it as "what the APIs missed from our own board," not as part of the four-API census.

## Companion post (Nurse Remotely)

Lead with the nurse-facing findings, not the APIs: how many remote roles, which states, which titles, what pay is disclosed, what licensure language appears. Link the technical post for method and code. Use the same numbers; do not re-run a different sweep.
