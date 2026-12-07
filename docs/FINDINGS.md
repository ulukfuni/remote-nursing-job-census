# Findings — 2026-12-05 snapshot

Source of truth: `.data/report.json` / `.data/report.md`. All numbers are from a 7-day window ending 2026-12-05.

## Funnel

| step | count |
|---|---:|
| rows returned by four APIs | 2,271 |
| dated rows inside 7 days | 1,602 |
| broad remote rows (strict + query-implied) | 1,354 |
| broad clusters (employer + title + state) | 762 |
| broad clusters after fuzzy merge | 746 |
| strict remote clusters | 484 |

## 1. Freshness is the biggest difference between the APIs

| source | rows returned | in window | undated | older |
|---|---:|---:|---:|---:|
| Google Jobs | 325 | 79 (24%) | 143 | 103 |
| Indeed | 486 | 113 (23%) | 0 | 373 |
| LinkedIn | 960 | 958 (99.8%) | 0 | 2 |
| ZipRecruiter | 500 | 452 (90%) | 0 | 48 |

Google and Indeed have no usable date filter. LinkedIn and ZipRecruiter do. If freshness matters, two of the four APIs are discovery-only.

## 2. “Remote” is four different data models

| source | how remote is expressed | strict rows | query-implied rows |
|---|---|---:|---:|
| Google Jobs | `work_from_home` or “Work from home” extension | 70 | 3 |
| Indeed | `is_remote` boolean | 69 | 25 |
| LinkedIn | title text only; list has no description | 278 | 457 |
| ZipRecruiter | `is_remote` + `work_arrangement=remote` filter | 452 | 0 |

LinkedIn contributes the most rows and the least certainty. That is why the census publishes 484 strict and 746 broad.

## 3. Pay disclosure is a source property, not a market property

| source | disclosure | median annual |
|---|---:|---:|
| Indeed | 97% | $88,400 |
| ZipRecruiter | 76% | $85,000 |
| Google Jobs | 54% | $84,450 |
| LinkedIn list | 0% | — |
| LinkedIn details | 24% (50 sampled) | $72,730 |

Medians only describe postings that disclosed pay. The LinkedIn detail median is lower and based on 12 salaries; do not present it as the market median.

## 4. Cross-source overlap is real but hard to see

- Strict universe: 464 jobs on one source, 20 on two, 0 on three.
- Broad universe: 732 on one source, 29 on two, 1 on three.
- LinkedIn ↔ ZipRecruiter: 25 shared broad jobs.
- Fuzzy matching found 177 LinkedIn↔Zip row pairs that collapse into those 25 jobs.

Titles drift (`RN` vs `Registered Nurse`, punctuation), locations drift (`Tennessee, United States` vs `TN`, `Anywhere` vs a city), and employers drift (`Monogram Health` vs `Monogram Health Inc`). Strict keys miss most duplicates; the fuzzy pass is the honest correction.

## 5. Licensure language is sparse

- 59 of 869 strict remote rows (7%) name a state licence or compact/NLC; 10% of rows that have a description.
- 54 rows mention compact / NLC / multistate.
- Only 5 rows name a specific state in the matched pattern (MI 3, IL 1, AZ 1).

LinkedIn list rows have no description, so they cannot contribute. This is a product opportunity for Nurse Remotely: parse licence requirements at ingest.

## 6. Market shape

- Top states: TX 30, CA 22, FL 20, IL 19, NY 19, VA 17, WA 15.
- Top employers: Optum 11, CVS Health 8, Veterans Health Administration 7, UnitedHealth Group 6, Allara 6, IntellaTriage 5, Vivo Care 5, Health Care Service Corporation 5.
- Employment: full-time 481, unspecified 289, part-time 47, contract 30, per diem 22.
- Detail sample: 49/50 Zip jobs still active; 28/50 Google listings had employer ratings (Glassdoor 28, Indeed 24, Comparably 11).

## 7. Cost

- 119 search requests + 150 detail requests = 269.
- ~$1.08 at $4 per 1,000; 0.5% of a 50k monthly allocation.
- 746 broad jobs per 269 requests = 2.8 jobs per request after dedupe.

## 8. First-party board comparison (Jobboardly API)

The admin export (`GET /v1/jobs`) has **991 jobs**: 748 published, 224 draft, 19 pending. The public feed had 757 published; the 9-job difference is feed drift (the feed still listed jobs the API no longer returns).

- **61 published** in the same 7-day window; **69 created** in the window (8 re-imports with an older publish date).
- **40 RN-type** and 17 NP/PA.
- **15 of 40 (38%)** RN-type board jobs matched at least one of the four API rows; **12** matched a strict-remote row; **25 of 40 (63%)** were not surfaced.
- Matching sources overlap: LinkedIn 16, ZipRecruiter 15, Google 8, Indeed 3.
- **61/61** in-window published jobs are `imported`; **0** are direct employer postings.
- Median **publish lag −2.5 days**: `published_at` is the source posting date, `created_at` is when Jobboardly imported it. Use `published_at` for the census window.
- Board pay disclosure: 53%; median annual (midpoint): **$85,428**.
- The 243 draft/pending jobs are invisible to the public feed and the four APIs.

Use the admin numbers as the source of truth. The public-feed comparison (43 RN, 19 matched, 24 not) differs because the feed had 9 extra jobs and a slightly different category shape.

## Claims that survive scrutiny

- “A one-week snapshot across four APIs yields 484 unambiguously remote postings; 746 when query-implied LinkedIn results are included and duplicates are merged.”
- “Two of the four APIs return mostly stale inventory when you cannot filter by date.”
- “Pay disclosure ranges from 24% to 97% depending on the source.”
- “The same job appears with different titles, locations, and employer names across boards.”

## Claims that do not

- “There are 746 remote nursing jobs in the US.” It is a snapshot of four engines, not the market.
- “Remote nursing pays $85k.” It is the median of disclosed postings.
- “LinkedIn has 122 remote nursing jobs.” It has 122 strict + 457 query-implied in this sample.
