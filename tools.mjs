// Chatbot tool implementations. Dependency-free; the SearchApi key stays
// server-side (env or .env) and is never included in tool output.
import fs from 'node:fs';
import path from 'node:path';
import { search, getApiKey, workMode, parseLocation, toIsoDate, parseRelativeDate, sleep, employerKey } from './lib.mjs';
import { ENGINES } from './queries.mjs';
import { loadFirstParty, loadRecords, windowFilter } from './analyze.mjs';

const ENGINE_NAMES = ENGINES.map((e) => e.engine);
const ENGINE_PARAMS = Object.fromEntries(ENGINES.map((e) => [e.engine, e.params]));

// ---- budget guard (per process) -------------------------------------------
const budget = { windowStart: Date.now(), count: 0, total: 0 };
export function budgetCaps() {
  return {
    maxPages: Math.max(1, Math.min(3, Number(process.env.TOOL_MAX_PAGES ?? 1))),
    delayMs: Math.max(0, Number(process.env.TOOL_DELAY_MS ?? 350)),
    perHour: Math.max(1, Number(process.env.TOOL_SEARCH_REQUESTS_PER_HOUR ?? 120))
  };
}
function budgetCheck(n) {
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
  {
    name: 'ask',
    needsKey: false,
    needsLlm: true,
    description: 'Ask a free-text question; the server runs an LLM tool loop over the census tools and returns a grounded answer with a tool trace.',
    parameters: {
      type: 'object',
      required: ['question'],
      properties: {
        question: { type: 'string', maxLength: 500 },
        mode: { type: 'string', enum: ['strict', 'broad'], default: 'strict' },
        history: { type: 'array', maxItems: 6, items: { type: 'object' } }
      }
    }
  },
  {
    name: 'search_jobs',
    needsKey: true,
    description: 'Live job search across the four SearchApi engines. Returns trimmed cards (no descriptions). Each engine page costs one SearchApi request.',
    parameters: {
      type: 'object',
      required: ['q'],
      properties: {
        q: { type: 'string', maxLength: 80, description: 'Free-text query, e.g. "remote utilization review nurse"' },
        engines: { type: 'array', items: { type: 'string', enum: ENGINE_NAMES }, default: ENGINE_NAMES },
        maxPages: { type: 'integer', minimum: 1, maximum: 3, default: 1 }
      }
    }
  }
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

// ---- live search (needs key) --------------------------------------------------
function trimCard(engine, job, q) {
  const de = job.detected_extensions || {};
  const salary = job.salary;
  const salary_text = salary?.text || de.salary || (typeof salary === 'string' ? salary : '') || '';
  const posted_text = job.date || job.iso_date || job.posted_at || de.posted_at || '';
  const rec = {
    title: job.title || '',
    description: job.description || '',
    remote_flag: typeof job.is_remote === 'boolean' ? job.is_remote : (typeof de.work_from_home === 'boolean' ? de.work_from_home : null),
    is_hybrid: typeof job.is_hybrid === 'boolean' ? job.is_hybrid : null
  };
  const loc = parseLocation(job.location, job);
  return {
    source: engine,
    title: job.title || '',
    employer: job.company_name || '',
    city: loc.city,
    state: loc.state,
    salary_text,
    posted_at: toIsoDate(job.date || job.iso_date) || parseRelativeDate(job.posted_at || de.posted_at || '', Date.now()),
    posted_text,
    url: job.apply_link || job.link || '',
    work: workMode(rec, { query: q }).mode
  };
}

export async function searchJobs({ q, engines = ENGINE_NAMES, maxPages = 1 } = {}) {
  if (!q || typeof q !== 'string' || !q.trim() || q.length > 80) {
    const err = new Error('q must be a non-empty string up to 80 characters');
    err.code = 400;
    throw err;
  }
  const list = [...new Set(engines)];
  if (!list.length || !list.every((e) => ENGINE_NAMES.includes(e))) {
    const err = new Error(`engines must be a subset of ${ENGINE_NAMES.join(', ')}`);
    err.code = 400;
    throw err;
  }
  const caps = budgetCaps();
  maxPages = Math.max(1, Math.min(caps.maxPages, Math.floor(Number(maxPages) || 1)));
  const key = getApiKey();
  if (!key) {
    const err = new Error('SEARCHAPI_API_KEY not configured on this server');
    err.code = 503;
    throw err;
  }
  // Worst case before early stops: one request per engine per page.
  budgetCheck(list.length * maxPages);
  const cards = [];
  let requests = 0;
  for (const engine of list) {
    const base = { engine, q: q.trim(), ...ENGINE_PARAMS[engine] };
    let token = null;
    for (let page = 1; page <= maxPages; page++) {
      const params = { ...base };
      if (engine === 'indeed_jobs' || engine === 'google_jobs') delete params.page;
      else params.page = page;
      if (engine === 'google_jobs' && page > 1) params.next_page_token = token;
      if (engine === 'linkedin_jobs' && page > 1) params.page = page;
      const { body } = await search(params, { key });
      requests++;
      if (!body || !Array.isArray(body.jobs) || !body.jobs.length) break;
      for (const job of body.jobs) {
        if (!job?.title) continue;
        cards.push(trimCard(engine, job, q));
      }
      if (engine === 'google_jobs') {
        token = body.pagination?.next_page_token;
        if (!token) break;
      } else if (engine === 'linkedin_jobs' || engine === 'ziprecruiter_jobs') {
        if (!body.pagination?.next) break;
      } else break; // indeed: no documented pagination
      await sleep(caps.delayMs);
    }
    await sleep(caps.delayMs);
  }
  return { q: q.trim(), engines: list, requests, cards: cards.slice(0, 100) };
}
