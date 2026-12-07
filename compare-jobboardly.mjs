import { loadRecords, windowFilter } from './analyze.mjs';
import { titleKey, employerKey, readJson } from './lib.mjs';

const API = loadRecords('.data');
const w = windowFilter(API);
const api = [...w.kept, ...w.undated];
const now = w.now;
const cut = now - 7 * 864e5;

const jobs = readJson('.data/raw/first_party/jobboardly.json');
const published = jobs.filter((j) => j.state === 'published');
const recent = published.filter((j) => j.published_at && new Date(j.published_at).getTime() >= cut);

const cats = (j) => (j.categories || []).map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean);
const isNp = (j) => cats(j).some((c) => /nurse practitioner/i.test(c)) || /nurse practitioner|\bnp\b|physician assistant|\bpa-c\b/i.test(j.title);
const isRn = (j) => !isNp(j) && (cats(j).some((c) => /utilization|case management|cdi|nurse|tele|triage/i.test(c)) || /\brn\b|registered nurse|lpn|lvn|utilization|case manager|triage|clinical documentation|cdi|telehealth|telenursing|nurse/i.test(j.title));

const rn = recent.filter(isRn);
const np = recent.filter(isNp);

const tok = (s) => new Set(titleKey(s).split(' ').filter(Boolean));
const jac = (a, b) => { const A = tok(a), B = tok(b); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };
const blocks = new Map();
for (const [i, r] of api.entries()) { const k = employerKey(r.employer); if (!k) continue; if (!blocks.has(k)) blocks.set(k, []); blocks.get(k).push(i); }

const matches = rn.map((j) => {
  const hits = (blocks.get(employerKey(j.company_name)) || []).map((i) => api[i]).filter((c) => jac(j.title, c.title) >= 0.7);
  return { j, hits };
});
const matched = matches.filter((m) => m.hits.length);
const strict = matched.filter((m) => m.hits.some((h) => h.work.mode === 'remote'));
const bySource = {};
for (const m of matched) for (const h of m.hits) bySource[h.source] = (bySource[h.source] || 0) + 1;
const direct = rn.filter((j) => !j.imported);
const directMatched = matched.filter((m) => !m.j.imported);

const lag = recent.map((j) => (new Date(j.published_at) - new Date(j.created_at)) / 864e5).filter(Number.isFinite);
const lags = lag.slice().sort((a, b) => a - b);
console.log(JSON.stringify({
  total: jobs.length,
  states: jobs.reduce((a, j) => (a[j.state] = (a[j.state] || 0) + 1, a), {}),
  imported: jobs.filter((j) => j.imported).length,
  published: published.length,
  recent_published: recent.length,
  rn: rn.length,
  np: np.length,
  matched: matched.length,
  matched_pct: Math.round((matched.length / rn.length) * 100),
  matched_strict: strict.length,
  unmatched: rn.length - matched.length,
  by_source: bySource,
  direct_rn: direct.length,
  direct_matched: directMatched.length,
  direct_unmatched: direct.length - directMatched.length,
  median_publish_lag_days: lags.length ? lags[Math.floor(lags.length / 2)].toFixed(1) : null,
  created_in_window: published.filter((j) => j.created_at && new Date(j.created_at).getTime() >= cut).length,
  published_in_window: recent.length
}, null, 2));
