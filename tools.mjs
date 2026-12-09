// Dashboard tool implementations. Dependency-free; the SearchApi key stays
// server-side (env or .env) and is never included in tool output.
import fs from 'node:fs';
import path from 'node:path';
import { employerKey } from './lib.mjs';
import { QUERIES, ENGINES } from './queries.mjs';
import { loadFirstParty, loadRecords, windowFilter } from './analyze.mjs';

// ---- budget guard (per process) -------------------------------------------
const budget = { windowStart: Date.now(), count: 0, total: 0 };
export function budgetCaps() {
  return {
    maxPages: Math.max(1, Math.min(3, Number(process.env.TOOL_MAX_PAGES ?? 1))),
    delayMs: Math.max(0, Number(process.env.TOOL_DELAY_MS ?? 350)),
    perHour: Math.max(1, Number(process.env.TOOL_SEARCH_REQUESTS_PER_HOUR ?? 120))
  };
}
export function budgetCheck(n) {
  const caps = budgetCaps();
  const now = Date.now();
  if (now - budget.windowStart > 3600e3) { budget.windowStart = now; budget.count = 0; }
  if (budget.count + n > caps.perHour) {
    const err = new Error(`Hourly SearchApi budget exceeded (${budget.count}/${caps.perHour} used). Try again later.`);
    err.code = 429;
    throw err;
  }
  budget.count += n;
  budget.total += n;
}
export function budgetStatus() {
  return { hour_used: budget.count, total: budget.total, caps: budgetCaps() };
}

// ---- tool definitions (served at GET /api/tools) ---------------------------
export const TOOL_DEFS = [
  {
    name: 'snapshot_stats',
    needsKey: false,
    description: 'Headline census counts for a universe (strict remote postings or broad fuzzy-merged). Always cite these instead of inventing totals.',
    parameters: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['strict', 'broad'], default: 'strict' } }
    }
  },
  {
    name: 'salary_stats',
    needsKey: false,
    description: 'Pay disclosure rates and median annual pay per engine. Medians describe disclosed postings only, not the market.',
    parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['strict', 'broad'], default: 'strict' } } }
  },
  {
    name: 'board_check',
    needsKey: false,
    description: 'Check whether a board job (title + employer) was surfaced by the four APIs. Without .data/raw/first_party it falls back to snapshot-level board stats.',
    parameters: {
      type: 'object',
      required: ['title', 'employer'],
      properties: {
        title: { type: 'string', maxLength: 200 },
        employer: { type: 'string', maxLength: 200 }
      }
    }
  },
];

// ---- snapshot-backed tools (offline, no key) --------------------------------
function readSnapshot(root) {
  const file = path.join(root, 'results', 'snapshot-2026-12-05.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function snapshotStats(root, { mode = 'strict' } = {}) {
  if (!['strict', 'broad'].includes(mode)) {
    const err = new Error(`mode must be strict or broad, got ${JSON.stringify(mode)}`);
    err.code = 400;
    throw err;
  }
  const snap = readSnapshot(root);
  const m = mode === 'strict' ? snap.strict : snap.loose;
  const t = m.totals;
  return {
    mode,
    snapshot: m.snapshot,
    jobs: mode === 'strict' ? t.remote_jobs : m.broad.fuzzy_jobs,
    rows: mode === 'strict' ? t.remote_rows : m.broad.rows,
    in_window: t.rows,
    undated: t.undated,
    older_excluded: t.older_excluded,
    source_unique: mode === 'strict' ? t.source_unique : m.broad.source_unique,
    clusters_by_source_count: t.clusters_by_source_count,
    freshness: m.freshness,
    overlap: mode === 'strict' ? m.overlap : m.broad.overlap,
    top_states: Object.entries(m.states).sort((a, b) => b[1] - a[1]).slice(0, 15),
    top_employers: m.top_employers.slice(0, 15),
    requests: m.requests
  };
}

export function salaryStats(root, { mode = 'strict' } = {}) {
  const snap = readSnapshot(root);
  const m = mode === 'strict' ? snap.strict : snap.loose;
  const per_source = {};
  for (const [engine, s] of Object.entries(m.per_source)) {
    per_source[engine] = {
      remote_rows: s.remote_rows,
      salary_disclosed: s.salary_disclosed,
      salary_disclosure_pct: s.salary_disclosure_pct,
      median_annual_usd: s.median_annual_usd
    };
  }
  return {
    mode,
    as_of: String(m.snapshot).slice(0, 10),
    note: 'Medians describe postings that disclosed pay, not the market.',
    overall_disclosure_pct: m.totals.salary_disclosure_pct,
    overall_median_annual_usd: m.totals.median_annual_usd,
    per_source,
    board_median_annual_usd: snap.first_party?.median_annual_usd ?? null,
    board_disclosure_pct: snap.first_party?.salary_disclosure_pct ?? null
  };
}

function titleJaccard(a, b) {
  const tok = (s) => new Set(String(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean));
  const A = tok(a), B = tok(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

// .data lives beside results/, never in git. CENSUS_DATA_DIR overrides it
// (absolute path used as-is, relative resolved against the repo root).
export function dataRoot(root) {
  const d = process.env.CENSUS_DATA_DIR || '.data';
  return path.isAbsolute(d) ? d : path.join(root, d);
}

function isRnBoard(r) {
  return /rn\b|registered nurse|lpn|lvn|utilization|case manager|triage|clinical documentation|cdi|telehealth|telenursing|nurse/i.test(r.title) && !/nurse practitioner|\bnp\b|physician assistant|\bpa-c\b/i.test(r.title);
}

export function boardCheck(root, { title, employer } = {}) {
  if (!title || !employer) {
    const err = new Error('board_check needs title and employer');
    err.code = 400;
    throw err;
  }
  const board = loadFirstParty(dataRoot(root));
  if (!board) {
    const snap = readSnapshot(root);
    const fp = snap.first_party;
    return {
      live: false,
      as_of: String(snap.strict.snapshot).slice(0, 10),
      note: 'No board export in this deployment (run npm run board); snapshot-level board stats only.',
      rn_in_window: fp?.rn_in_window ?? null,
      matched: fp?.matched ?? null,
      unmatched: fp?.unmatched ?? null,
      unmatched_titles: fp?.unmatched_titles ?? []
    };
  }
  const rn = board.records.filter(isRnBoard);
  const k = employerKey(employer);
  const boardHits = rn
    .filter((r) => employerKey(r.employer) === k && titleJaccard(r.title, title) >= 0.7)
    .map((r) => ({ title: r.title, employer: r.employer, posted_at: r.posted_at }))
    .slice(0, 5);
  // Full match needs the raw API sweep alongside the board export.
  const api = loadRecords(dataRoot(root));
  if (!api.length) {
    return {
      live: 'board-only',
      kind: board.kind,
      rn_in_window: rn.length,
      board_matches: boardHits,
      matched: null,
      matches: [],
      note: 'Board export present but no raw API sweep; run npm run census for API-side matching.'
    };
  }
  const w = windowFilter(api);
  const pool = [...w.kept, ...w.undated];
  const blocks = new Map();
  for (const r of pool) {
    const ek = employerKey(r.employer);
    if (!ek) continue;
    if (!blocks.has(ek)) blocks.set(ek, []);
    blocks.get(ek).push(r);
  }
  const hits = (blocks.get(k) || [])
    .filter((c) => titleJaccard(title, c.title) >= 0.7)
    .map((c) => ({ title: c.title, employer: c.employer, source: c.source, posted_at: c.posted_at, url: c.url }))
    .slice(0, 5);
  return {
    live: true,
    kind: board.kind,
    rn_in_window: rn.length,
    board_matches: boardHits,
    matched: hits.length > 0,
    matches: hits
  };
}

// Trimmed job row for the dashboard. Descriptions are never stored or served.
export function trimJob(r) {
  return {
    title: r.title || '',
    employer: r.employer || '',
    city: r.location?.city || null,
    state: r.location?.state || null,
    salary_text: r.salary_text || '',
    posted_at: r.posted_at || null,
    posted_text: r.posted_text || '',
    source: r.source,
    query: r.query,
    url: r.url || '',
    work: r.work?.mode || null,
    employment: r.employment || ''
  };
}

// ---- refresh caps -------------------------------------------------------------
// One button, one sweep. Worst case before early pagination stops.
export function refreshCaps() {
  return {
    minIntervalSec: Math.max(0, Number(process.env.REFRESH_MIN_INTERVAL_SEC ?? 3600)),
    timeoutMs: Math.max(1000, Number(process.env.REFRESH_TIMEOUT_MS ?? 20 * 60e3)),
    delayMs: Math.max(0, Number(process.env.REFRESH_DELAY_MS ?? 350)),
    maxPages: process.env.REFRESH_MAX_PAGES ? Math.max(1, Number(process.env.REFRESH_MAX_PAGES)) : null
  };
}

export function refreshEstimate() {
  const caps = refreshCaps();
  let perQuery = 0;
  for (const e of ENGINES) perQuery += caps.maxPages ? Math.min(caps.maxPages, e.maxPages) : e.maxPages;
  return perQuery * QUERIES.length;
}
