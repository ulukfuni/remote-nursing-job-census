#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  readJson, writeJson, parseLocation, parseMoneyText, toIsoDate, parseRelativeDate,
  annualize, workMode, employerKey, titleKey, stateKey, domainOf, extractLicense
} from './lib.mjs';
import { QUERIES, WINDOW_DAYS } from './queries.mjs';

const OUT = path.resolve(process.argv[2] || '.data');
const ENGINES = ['google_jobs', 'indeed_jobs', 'linkedin_jobs', 'ziprecruiter_jobs'];

// ---------- normalizers ----------
const NORMALIZERS = {
  google_jobs(job, base) {
    const de = job.detected_extensions || {};
    const ext = job.extensions || [];
    const postedText = de.posted_at || ext.find((e) => /\b(?:ago|just posted|today)\b/i.test(e)) || '';
    const salaryText = de.salary || ext.find((e) => /\d/.test(e) && /(?:a|per)\s+(?:year|hour|month|week|day)|hourly|yearly|annual/i.test(e)) || '';
    const parsed = salaryText ? parseMoneyText(salaryText) : null;
    if (parsed && !parsed.currency) parsed.currency = 'USD';
    const wfh = typeof de.work_from_home === 'boolean'
      ? de.work_from_home
      : ext.some((e) => /^work from home$/i.test(e)) ? true : null;
    const schedule = de.schedule || ext.find((e) => /^(?:full|part)[- ]time$|^contract$|^temporary$|^per diem$/i.test(e)) || '';
    return {
      ...base,
      source_id: job.job_id,
      title: job.title || '',
      employer: job.company_name || '',
      location: parseLocation(job.location),
      description: job.description || '',
      remote_flag: wfh,
      is_hybrid: null,
      employment: schedule,
      salary_text: salaryText,
      salary: parsed,
      posted_at: parseRelativeDate(postedText, new Date(base.fetched_at).getTime()) || null,
      posted_text: postedText,
      url: job.apply_link || job.sharing_link || '',
      apply_url: job.apply_link || '',
      requirements: (job.job_highlights || []).flatMap((h) => h.items || []),
      benefits: []
    };
  },
  indeed_jobs(job, base) {
    return {
      ...base,
      source_id: job.job_id,
      title: job.title || '',
      employer: job.company_name || '',
      location: parseLocation(job.location, job),
      description: job.description || '',
      remote_flag: typeof job.is_remote === 'boolean' ? job.is_remote : null,
      is_hybrid: typeof job.is_hybrid === 'boolean' ? job.is_hybrid : null,
      employment: (job.job_types || []).join(', '),
      salary_text: job.salary?.text || '',
      salary: job.salary ? {
        ...job.salary,
        ...annualize(job.salary.min ?? null, job.salary.max ?? null, job.salary.period)
      } : null,
      posted_at: toIsoDate(job.date) || parseRelativeDate(job.posted_at, new Date(base.fetched_at).getTime()) || null,
      posted_text: job.posted_at || '',
      url: job.link || '',
      apply_url: job.apply_link || '',
      requirements: job.requirements || [],
      benefits: job.benefits || []
    };
  },
  linkedin_jobs(job, base) {
    return {
      ...base,
      source_id: job.job_id,
      title: job.title || '',
      employer: job.company_name || '',
      location: parseLocation(job.location),
      description: '',
      remote_flag: null,
      is_hybrid: null,
      employment: '',
      salary_text: '',
      salary: null,
      posted_at: toIsoDate(job.date) || parseRelativeDate(job.posted_at, new Date(base.fetched_at).getTime()) || null,
      posted_text: job.posted_at || '',
      url: job.link || '',
      apply_url: job.link || '',
      requirements: [],
      benefits: [],
      card_label: job.benefits || ''
    };
  },
  ziprecruiter_jobs(job, base) {
    return {
      ...base,
      source_id: job.job_id,
      title: job.title || '',
      employer: job.company_name || '',
      location: parseLocation(job.location, job),
      description: job.description || '',
      remote_flag: typeof job.is_remote === 'boolean' ? job.is_remote : null,
      is_hybrid: typeof job.is_hybrid === 'boolean' ? job.is_hybrid : null,
      employment: (job.job_types || []).join(', '),
      salary_text: job.salary?.text || '',
      salary: job.salary ? {
        ...job.salary,
        annual_min: job.salary.annual_min ?? annualize(job.salary.min ?? null, job.salary.max ?? null, job.salary.period).annual_min,
        annual_max: job.salary.annual_max ?? annualize(job.salary.min ?? null, job.salary.max ?? null, job.salary.period).annual_max
      } : null,
      posted_at: toIsoDate(job.iso_date) || parseRelativeDate(job.posted_at, new Date(base.fetched_at).getTime()) || null,
      posted_text: job.posted_at || '',
      url: job.link || '',
      apply_url: job.apply_link || '',
      requirements: [],
      benefits: job.benefits || []
    };
  }
};

export function loadRecords(root = OUT) {
  const records = [];
  for (const engine of ENGINES) {
    const dir = path.join(root, 'raw', engine);
    if (!fs.existsSync(dir)) continue;
    for (const querySlug of fs.readdirSync(dir)) {
      const qdir = path.join(dir, querySlug);
      if (!fs.statSync(qdir).isDirectory()) continue;
      for (const file of fs.readdirSync(qdir).filter((f) => f.endsWith('.json'))) {
        let body;
        try { body = readJson(path.join(qdir, file)); } catch { continue; }
        if (!body || !Array.isArray(body.jobs)) continue;
        const base = {
          source: engine,
          query: querySlug,
          fetched_at: body.search_metadata?.created_at || new Date().toISOString(),
          raw_file: path.join(engine, querySlug, file)
        };
        for (const job of body.jobs) {
          const rec = NORMALIZERS[engine](job, base);
          if (!rec.source_id || !rec.title) continue;
          rec.work = workMode(rec, { query: body.search_parameters?.q || querySlug });
          rec.license = extractLicense(`${rec.title} ${rec.description}`);
          records.push(rec);
        }
      }
    }
  }
  return records;
}

export function dedupe(records, mode = 'strict') {
  const clusters = new Map();
  for (const rec of records) {
    const key = mode === 'strict'
      ? `${employerKey(rec.employer) || domainOf(rec.apply_url)}|${titleKey(rec.title)}|${stateKey(rec.location)}`
      : `${titleKey(rec.title)}|${stateKey(rec.location)}`;
    if (!clusters.has(key)) clusters.set(key, { key, records: [], sources: new Set(), queries: new Set() });
    const c = clusters.get(key);
    c.records.push(rec);
    c.sources.add(rec.source);
    c.queries.add(rec.query);
  }
  return clusters;
}

function cityKey(city) {
  return String(city || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\b(area|metro|metropolitan)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleJaccard(a, b) {
  const A = new Set(titleKey(a).split(' ').filter(Boolean));
  const B = new Set(titleKey(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

// Second-pass merge for cross-source duplicates that strict keys miss
// (full state names, "Anywhere" vs a city, punctuation in titles).
export function fuzzyComponents(records, threshold = 0.75) {
  const n = records.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
  const blocks = new Map();
  records.forEach((r, i) => {
    const e = employerKey(r.employer);
    if (!e) return;
    if (!blocks.has(e)) blocks.set(e, []);
    blocks.get(e).push(i);
  });
  const compatible = (a, b) => {
    if (a.location.state && b.location.state && a.location.state !== b.location.state) return false;
    const ca = cityKey(a.location.city), cb = cityKey(b.location.city);
    if (ca && cb && ca !== cb) return false;
    return true;
  };
  for (const idx of blocks.values()) {
    for (let i = 0; i < idx.length; i++) {
      for (let j = i + 1; j < idx.length; j++) {
        const a = records[idx[i]], b = records[idx[j]];
        if (compatible(a, b) && titleJaccard(a.title, b.title) >= threshold) union(idx[i], idx[j]);
      }
    }
  }
  return new Set(records.map((_, i) => find(i))).size;
}

function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

function midpoint(rec) {
  const s = rec.salary;
  if (!s) return null;
  if (Number.isFinite(s.annual_min) && Number.isFinite(s.annual_max)) return (s.annual_min + s.annual_max) / 2;
  return Number.isFinite(s.annual_min) ? s.annual_min : null;
}

function isSalaryDisclosed(rec) {
  const s = rec.salary;
  return Boolean(s && (Number.isFinite(s.annual_min) || Number.isFinite(s.min) || s.text));
}

export function windowFilter(records, { days = WINDOW_DAYS, now = null } = {}) {
  const times = records.map((r) => new Date(r.fetched_at).getTime()).filter(Number.isFinite);
  const end = now ?? (times.length ? Math.max(...times) : Date.now());
  const cutoff = end - days * 864e5;
  const kept = [], undated = [], older = [];
  for (const r of records) {
    const t = r.posted_at ? new Date(r.posted_at).getTime() : NaN;
    if (!Number.isFinite(t)) { undated.push(r); continue; }
    if (t >= cutoff) kept.push(r); else older.push(r);
  }
  return { kept, undated, older, now: end, cutoff };
}

export function computeMetrics(records, { mode = 'strict', root = OUT, windowDays = WINDOW_DAYS, now = null } = {}) {
  const w = windowFilter(records, { days: windowDays, now });
  const inWindow = w.kept;
  const clusters = dedupe(records, mode);
  const remoteRecords = inWindow.filter((r) => r.work.mode === 'remote');
  const inclusiveRecords = inWindow.filter((r) => r.work.mode === 'remote' || r.work.mode === 'likely_remote');
  const remoteClusters = dedupe(remoteRecords, mode);
  const inclusiveClusters = dedupe(inclusiveRecords, mode);
  const inclusiveList = [...inclusiveClusters.values()];
  const broadSourceUnique = {};
  const broadSourceClusters = {};
  for (const engine of ENGINES) {
    broadSourceUnique[engine] = inclusiveList.filter((c) => c.sources.size === 1 && c.sources.has(engine)).length;
    broadSourceClusters[engine] = inclusiveList.filter((c) => c.sources.has(engine)).length;
  }
  const broadOverlap = {};
  for (const a of ENGINES) for (const b of ENGINES) if (a < b) broadOverlap[`${a}+${b}`] = inclusiveList.filter((c) => c.sources.has(a) && c.sources.has(b)).length;
  const broadByCount = {};
  for (const c of inclusiveList) broadByCount[c.sources.size] = (broadByCount[c.sources.size] || 0) + 1;
  const broad = {
    rows: inclusiveRecords.length,
    jobs: inclusiveList.length,
    fuzzy_jobs: fuzzyComponents(inclusiveRecords, 0.75),
    source_unique: broadSourceUnique,
    source_clusters: broadSourceClusters,
    overlap: broadOverlap,
    by_source_count: broadByCount
  };

  const freshness = {};
  for (const engine of ENGINES) {
    freshness[engine] = {
      total: records.filter((r) => r.source === engine).length,
      in_window: inWindow.filter((r) => r.source === engine).length,
      undated: w.undated.filter((r) => r.source === engine).length,
      older: w.older.filter((r) => r.source === engine).length
    };
  }

  const perSource = {};
  for (const engine of ENGINES) {
    const rows = inWindow.filter((r) => r.source === engine);
    const remote = remoteRecords.filter((r) => r.source === engine);
    const inclusive = inclusiveRecords.filter((r) => r.source === engine);
    const ids = new Set(rows.map((r) => r.source_id));
    const clustersFor = [...remoteClusters.values()].filter((c) => c.sources.has(engine));
    const disclosed = remote.filter(isSalaryDisclosed);
    perSource[engine] = {
      rows: rows.length,
      unique_ids: ids.size,
      duplicate_rows: rows.length - ids.size,
      remote_rows: remote.length,
      likely_rows: inclusive.length - remote.length,
      inclusive_rows: inclusive.length,
      remote_clusters: clustersFor.length,
      salary_disclosed: disclosed.length,
      salary_disclosure_pct: remote.length ? Math.round((disclosed.length / remote.length) * 100) : 0,
      median_annual_usd: median(disclosed.map(midpoint).filter((x) => x && x > 20000))
    };
  }

  const clusterList = [...remoteClusters.values()];
  const sourceCounts = {};
  for (const c of clusterList) sourceCounts[c.sources.size] = (sourceCounts[c.sources.size] || 0) + 1;
  const sourceUnique = {};
  for (const engine of ENGINES) sourceUnique[engine] = clusterList.filter((c) => c.sources.size === 1 && c.sources.has(engine)).length;

  const overlap = {};
  for (const a of ENGINES) for (const b of ENGINES) if (a < b) {
    const n = clusterList.filter((c) => c.sources.has(a) && c.sources.has(b)).length;
    overlap[`${a}+${b}`] = n;
  }

  const states = {};
  for (const c of clusterList) {
    const st = c.records[0].location?.state;
    if (st) states[st] = (states[st] || 0) + 1;
  }

  const employers = {};
  for (const c of clusterList) {
    const e = c.records[0].employer || 'Unknown';
    employers[e] = (employers[e] || 0) + 1;
  }

  // Marginal yield in fixed query order (query that first surfaced the cluster).
  const seen = new Set();
  const perQuery = QUERIES.map((q) => {
    const inQuery = clusterList.filter((c) => c.queries.has(q.slug));
    let newClusters = 0;
    for (const c of inQuery) if (!seen.has(c.key)) { seen.add(c.key); newClusters++; }
    return { query: q.q, slug: q.slug, clusters: inQuery.length, new_clusters: newClusters };
  });

  const salaryRecords = remoteRecords.filter(isSalaryDisclosed).map(midpoint).filter((x) => x && x > 20000);

  const requests = countRequests(root);
  const licenseRows = remoteRecords.filter((r) => r.license && (r.license.states.length || r.license.compact));
  const licenseStates = {};
  for (const r of remoteRecords) for (const st of r.license?.states || []) licenseStates[st] = (licenseStates[st] || 0) + 1;
  const employment = {};
  for (const r of remoteRecords) {
    const e = (r.employment || '').toLowerCase();
    const label = /per diem/.test(e) ? 'per diem' : /part/.test(e) ? 'part-time' : /contract|temporary/.test(e) ? 'contract' : /full/.test(e) ? 'full-time' : 'unspecified';
    employment[label] = (employment[label] || 0) + 1;
  }

  return {
    snapshot: new Date(w.now).toISOString(),
    window: { days: windowDays, cutoff: new Date(w.cutoff).toISOString(), undated: w.undated.length, older_excluded: w.older.length },
    mode,
    requests,
    totals: {
      rows: inWindow.length,
      undated: w.undated.length,
      older_excluded: w.older.length,
      remote_rows: remoteRecords.length,
      likely_rows: inclusiveRecords.length - remoteRecords.length,
      inclusive_rows: inclusiveRecords.length,
      unique_jobs: clusters.size,
      remote_jobs: clusterList.length,
      inclusive_jobs: inclusiveClusters.size,
      clusters_by_source_count: sourceCounts,
      source_unique: sourceUnique,
      salary_disclosed: remoteRecords.filter(isSalaryDisclosed).length,
      salary_disclosure_pct: remoteRecords.length ? Math.round((remoteRecords.filter(isSalaryDisclosed).length / remoteRecords.length) * 100) : 0,
      median_annual_usd: median(salaryRecords)
    },
    freshness,
    per_source: perSource,
    broad,
    overlap,
    states,
    top_employers: Object.entries(employers).sort((a, b) => b[1] - a[1]).slice(0, 20),
    per_query: perQuery,
    mode_breakdown: countBy(inWindow.map((r) => r.work.mode)),
    licensure: {
      rows_with_signal: licenseRows.length,
      rows_with_signal_pct: remoteRecords.length ? Math.round((licenseRows.length / remoteRecords.length) * 100) : 0,
      rows_with_description: remoteRecords.filter((r) => r.description).length,
      signal_pct_of_described: (() => { const d = remoteRecords.filter((r) => r.description).length; return d ? Math.round((licenseRows.length / d) * 100) : 0; })(),
      compact_mentions: remoteRecords.filter((r) => r.license?.compact).length,
      states: licenseStates
    },
    employment,
    query_source_breakdown: countBy(inWindow.map((r) => `${r.source}:${r.work.mode}`))
  };
}

function countBy(arr) {
  const out = {};
  for (const x of arr) out[x] = (out[x] || 0) + 1;
  return out;
}

function countRequests(root) {
  let pages = 0, details = 0;
  for (const engine of ENGINES) {
    const dir = path.join(root, 'raw', engine);
    if (!fs.existsSync(dir)) continue;
    for (const q of fs.readdirSync(dir)) {
      const qd = path.join(dir, q);
      if (fs.statSync(qd).isDirectory()) pages += fs.readdirSync(qd).filter((f) => f.endsWith('.json')).length;
    }
  }
  const dd = path.join(root, 'raw', 'details');
  if (fs.existsSync(dd)) for (const e of fs.readdirSync(dd)) details += fs.readdirSync(path.join(dd, e)).filter((f) => f.endsWith('.json')).length;
  return { pages, details, total: pages + details };
}

export function loadDetails(root = OUT) {
  const base = path.join(root, 'raw', 'details');
  const out = { linkedin_job_details: [], ziprecruiter_job: [], google_jobs_listing: [] };
  if (!fs.existsSync(base)) return out;
  for (const engine of Object.keys(out)) {
    const dir = path.join(base, engine);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      try { out[engine].push(readJson(path.join(dir, f))); } catch {}
    }
  }
  return out;
}

export function detailMetrics(root = OUT) {
  const d = loadDetails(root);
  const li = d.linkedin_job_details.map((x) => x.job).filter(Boolean);
  const liPay = li.map((j) => parseMoneyText(j.salary)).filter(Boolean);
  const applicants = li.map((j) => j.applicants).filter((x) => Number.isFinite(x));
  const zip = d.ziprecruiter_job.map((x) => x.job).filter(Boolean);
  const zipPay = zip.filter((j) => j.salary && (Number.isFinite(j.salary.annual_min) || Number.isFinite(j.salary.min)));
  const g = d.google_jobs_listing;
  const gRated = g.filter((x) => Array.isArray(x.ratings) && x.ratings.length);
  const ratingSources = {};
  for (const x of gRated) for (const r of x.ratings) ratingSources[r.source] = (ratingSources[r.source] || 0) + 1;
  return {
    linkedin: {
      sampled: li.length,
      salary_disclosed: liPay.length,
      salary_disclosure_pct: li.length ? Math.round((liPay.length / li.length) * 100) : 0,
      median_annual_usd: median(liPay.map((p) => p.annual_min).filter((x) => x && x > 20000)),
      applicants_reported: applicants.length,
      applicants_median: median(applicants),
      applicants_under_25: li.filter((j) => j.applicants_range === 'under_25').length,
      applicants_over_200: li.filter((j) => j.applicants_range === 'over_200').length,
      seniority: countBy(li.map((j) => j.seniority_level).filter(Boolean))
    },
    ziprecruiter: {
      sampled: zip.length,
      active: zip.filter((j) => j.is_active === true).length,
      inactive: zip.filter((j) => j.is_active === false).length,
      salary_disclosed: zipPay.length,
      salary_disclosure_pct: zip.length ? Math.round((zipPay.length / zip.length) * 100) : 0
    },
    google_listing: {
      sampled: g.length,
      with_ratings: gRated.length,
      coverage_pct: g.length ? Math.round((gRated.length / g.length) * 100) : 0,
      sources: ratingSources
    }
  };
}

// ---------- first-party board (Nurse Remotely / Jobboardly) ----------
function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function salaryFromBoard(s) {
  const min = s?.minimum?.cents != null ? s.minimum.cents / 100 : null;
  const max = s?.maximum?.cents != null ? s.maximum.cents / 100 : null;
  if (min == null && max == null) return { salary: null, text: '' };
  const period = s?.schedule || null;
  const currency = s?.minimum?.currency_iso || s?.maximum?.currency_iso || null;
  const text = [min, max].filter((x) => x != null).map((x) => `$${x.toLocaleString()}`).join(' - ') + (period ? ` ${period}` : '');
  return { salary: { min, max, period, currency, text, ...annualize(min, max, period) }, text };
}

function salaryFromAdmin(j) {
  const min = j.salary_min ?? null;
  const max = j.salary_max ?? null;
  if (min == null && max == null) return { salary: null, text: '' };
  const period = j.salary_schedule || null;
  const currency = j.salary_currency || null;
  const text = [min, max].filter((x) => x != null).map((x) => `$${Number(x).toLocaleString()}`).join(' - ') + (period ? ` ${period}` : '');
  return { salary: { min, max, period, currency, text, ...annualize(min, max, period) }, text };
}

export function loadFirstParty(root = OUT, { now = Date.now(), days = WINDOW_DAYS } = {}) {
  const adminFile = path.join(root, 'raw', 'first_party', 'jobboardly.json');
  const feedFile = path.join(root, 'raw', 'first_party', 'nurseremotely.json');
  const isAdmin = fs.existsSync(adminFile);
  const file = isAdmin ? adminFile : feedFile;
  if (!fs.existsSync(file)) return null;
  const feed = readJson(file);
  const cutoff = now - days * 864e5;

  if (isAdmin) {
    const published = feed.filter((j) => j.state === 'published' && (!j.expires_at || new Date(j.expires_at).getTime() > now));
    const recent = published.filter((j) => j.published_at && new Date(j.published_at).getTime() >= cutoff);
    const records = recent.map((j) => {
      const limits = j.location_limits || [];
      const isUs = limits.includes('US') || limits.includes('United States');
      const { salary, text } = salaryFromAdmin(j);
      const categories = (j.categories || []).map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean);
      return {
        source: 'jobboardly',
        source_id: String(j.id),
        title: j.title || '',
        employer: j.company_name || '',
        location: { raw: 'Remote', city: null, state: null, country: isUs ? 'US' : null },
        description: stripHtml(j.plain_description || j.html_description || ''),
        remote_flag: j.location_type === 'remote',
        is_hybrid: j.location_type === 'hybrid',
        employment: j.arrangement || '',
        salary,
        salary_text: text,
        posted_at: j.published_at ? new Date(j.published_at).toISOString() : null,
        created_at: j.created_at ? new Date(j.created_at).toISOString() : null,
        state: j.state,
        imported: Boolean(j.imported),
        url: j.url || '',
        apply_url: j.application_link || '',
        categories,
        benefits: [],
        work: { mode: j.location_type === 'remote' ? 'remote' : j.location_type === 'hybrid' ? 'hybrid' : 'unknown', why: 'board_remote' }
      };
    });
    return { feed, active: published, recent, records, kind: 'jobboardly' };
  }

  const active = feed.filter((j) => !j.expires_at || new Date(j.expires_at).getTime() > now);
  const recent = active.filter((j) => j.published_at && new Date(j.published_at).getTime() >= cutoff);
  const records = recent.map((j) => {
    const limits = j.location_limits || [];
    const isUs = limits.includes('US') || limits.includes('United States');
    const { salary, text } = salaryFromBoard(j.salary);
    const categories = (j.categories || []).map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean);
    const description = stripHtml(j.description?.html);
    return {
      source: 'nurseremotely',
      source_id: j.links?.self?.split('/').filter(Boolean).pop() || `${j.title}-${j.published_at}`,
      title: j.title || '',
      employer: j.company?.name || '',
      location: { raw: 'Remote', city: null, state: null, country: isUs ? 'US' : null },
      description,
      remote_flag: true,
      is_hybrid: false,
      employment: j.arrangement || '',
      salary,
      salary_text: text,
      posted_at: j.published_at ? new Date(j.published_at).toISOString() : null,
      url: j.links?.self || '',
      apply_url: j.application_link || j.application?.url || '',
      categories,
      benefits: [],
      work: { mode: 'remote', why: 'board_remote' }
    };
  });
  return { feed, active, recent, records, kind: 'public_feed' };
}

const NP_RE = /nurse practitioner|\bnp\b|physician assistant|\bpa-c\b/i;
const RN_RE = /\brn\b|registered nurse|lpn|lvn|utilization|case manager|triage|clinical documentation|cdi|telehealth|telenursing|nurse/i;

function isNp(record) {
  return record.categories.some((c) => /nurse practitioner/i.test(c)) || NP_RE.test(record.title);
}
function isRn(record) {
  return !isNp(record) && (record.categories.some((c) => /utilization|case management|cdi|nurse|tele|triage/i.test(c)) || RN_RE.test(record.title));
}

export function firstPartyMetrics(apiRecords, root = OUT, { now = Date.now(), days = WINDOW_DAYS } = {}) {
  const board = loadFirstParty(root, { now, days });
  if (!board) return null;
  const rn = board.records.filter(isRn);
  const np = board.records.filter(isNp);
  const inWindow = windowFilter(apiRecords, { days, now }).kept;
  const api = [...inWindow, ...windowFilter(apiRecords, { days, now }).undated];

  const blocks = new Map();
  for (const [i, r] of api.entries()) {
    const k = employerKey(r.employer);
    if (!k) continue;
    if (!blocks.has(k)) blocks.set(k, []);
    blocks.get(k).push(i);
  }

  const matches = [];
  for (const rec of rn) {
    const k = employerKey(rec.employer);
    const hits = (blocks.get(k) || [])
      .map((idx) => api[idx])
      .filter((cand) => titleJaccard(rec.title, cand.title) >= 0.7);
    matches.push({ rec, hits });
  }

  const matched = matches.filter((m) => m.hits.length);
  const bySource = {};
  for (const m of matched) for (const h of m.hits) bySource[h.source] = (bySource[h.source] || 0) + 1;
  const strictMatched = matched.filter((m) => m.hits.some((h) => h.work.mode === 'remote'));
  const salaries = rn.map(midpoint).filter((x) => Number.isFinite(x) && x > 20000);
  const stateCounts = board.kind === 'jobboardly' ? countBy(board.feed.map((j) => j.state)) : null;
  const imported = board.kind === 'jobboardly' ? board.recent.filter((r) => r.imported).length : null;
  const createdInWindow = board.kind === 'jobboardly'
    ? board.feed.filter((j) => j.state === 'published' && j.created_at && new Date(j.created_at).getTime() >= now - days * 864e5).length
    : null;
  const lags = board.kind === 'jobboardly'
    ? board.recent.map((r) => (new Date(r.published_at) - new Date(r.created_at)) / 864e5).filter(Number.isFinite)
    : [];
  const lagMedian = median(lags);

  return {
    kind: board.kind,
    state_counts: stateCounts,
    draft_pending: stateCounts ? (stateCounts.draft || 0) + (stateCounts.pending || 0) : null,
    imported,
    direct: imported == null ? null : board.recent.length - imported,
    created_in_window: createdInWindow,
    publish_lag_median: lagMedian == null ? null : Math.round(lagMedian * 10) / 10,
    feed_total: board.feed.length,
    active: board.active.length,
    in_window: board.records.length,
    rn_in_window: rn.length,
    np_in_window: np.length,
    matched: matched.length,
    matched_pct: rn.length ? Math.round((matched.length / rn.length) * 100) : 0,
    matched_strict: strictMatched.length,
    unmatched: rn.length - matched.length,
    unmatched_pct: rn.length ? Math.round(((rn.length - matched.length) / rn.length) * 100) : 0,
    by_source: bySource,
    salary_disclosed: rn.filter((r) => r.salary && Number.isFinite(r.salary.annual_min)).length,
    salary_disclosure_pct: rn.length ? Math.round((rn.filter((r) => r.salary && Number.isFinite(r.salary.annual_min)).length / rn.length) * 100) : 0,
    median_annual_usd: (() => { const m = median(salaries); return m == null ? null : Math.round(m); })(),
    top_categories: Object.entries(rn.flatMap((r) => r.categories).reduce((acc, c) => { acc[c] = (acc[c] || 0) + 1; return acc; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 10),
    unmatched_titles: matches.filter((m) => !m.hits.length).map((m) => `${m.rec.title} — ${m.rec.employer}`).slice(0, 15)
  };
}

export function renderMarkdown(m, details = null, firstParty = null) {
  const t = m.totals;
  const L = [];
  const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '—');
  L.push(`# Remote nursing job census — snapshot ${m.snapshot.slice(0, 10)}`);
  L.push('');
  L.push(`**${t.remote_jobs}** unique remote nursing postings (strict) from **${t.remote_rows}** remote rows.`);
  L.push(`Counting query-implied remote rows as well: **${t.inclusive_jobs}** unique postings from **${t.inclusive_rows}** rows, or **${m.broad.fuzzy_jobs}** after fuzzy cross-source merge.`);
  L.push(`Window: ${m.window.days} days ending ${m.snapshot.slice(0, 10)}. Undated rows excluded: ${m.window.undated}. Older rows excluded: ${m.window.older_excluded}.`);
  L.push(`Across **${m.requests.pages}** search requests and **${m.requests.details}** detail requests.`);
  L.push('');
  L.push('## Requests');
  L.push('');
  L.push('| metric | value |');
  L.push('|---|---:|');
  L.push(`| search requests | ${m.requests.pages} |`);
  L.push(`| detail requests | ${m.requests.details} |`);
  L.push(`| total | ${m.requests.total} |`);
  L.push(`| unique jobs per 1,000 requests | ${m.requests.total ? Math.round((t.remote_jobs / m.requests.total) * 1000) : '—'} |`);
  L.push('');
  L.push('## Freshness');
  L.push('');
  L.push('| source | rows returned | in 7-day window | undated | older |');
  L.push('|---|---:|---:|---:|---:|');
  for (const [engine, f] of Object.entries(m.freshness)) L.push(`| ${engine} | ${f.total} | ${f.in_window} | ${f.undated} | ${f.older} |`);
  L.push('');
  L.push('## Source coverage');
  L.push('');
  L.push('| source | rows | remote | likely | strict jobs | source-unique | pay disclosed | median annual (USD) |');
  L.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const [engine, s] of Object.entries(m.per_source)) {
    L.push(`| ${engine} | ${s.rows} | ${s.remote_rows} | ${s.likely_rows} | ${s.remote_clusters} | ${t.source_unique[engine]} | ${s.salary_disclosure_pct}% | ${s.median_annual_usd ? '$' + s.median_annual_usd.toLocaleString() : '—'} |`);
  }
  L.push('');
  L.push('## Overlap (strict remote jobs)');
  L.push('');
  L.push('| pair | shared jobs |');
  L.push('|---|---:|');
  for (const [pair, n] of Object.entries(m.overlap)) L.push(`| ${pair} | ${n} |`);
  L.push('');
  L.push('## Jobs by number of sources');
  L.push('');
  L.push('| sources | jobs |');
  L.push('|---|---:|');
  for (const [n, c] of Object.entries(m.totals.clusters_by_source_count)) L.push(`| ${n} | ${c} |`);
  L.push('');
  L.push('## Broad universe (query-implied included)');
  L.push('');
  L.push(`| metric | value |`);
  L.push('|---|---:|');
  L.push(`| rows | ${m.broad.rows} |`);
  L.push(`| clusters (strict key) | ${m.broad.jobs} |`);
  L.push(`| fuzzy-merged clusters | ${m.broad.fuzzy_jobs} |`);
  L.push('');
  L.push('| source | rows | clusters | source-unique |');
  L.push('|---|---:|---:|---:|');
  for (const engine of ENGINES) {
    L.push(`| ${engine} | ${m.per_source[engine]?.inclusive_rows ?? '—'} | ${m.broad.source_clusters[engine]} | ${m.broad.source_unique[engine]} |`);
  }
  L.push('');
  L.push('| pair | shared jobs |');
  L.push('|---|---:|');
  for (const [pair, n] of Object.entries(m.broad.overlap)) L.push(`| ${pair} | ${n} |`);
  L.push('');
  L.push('## Top employers');
  L.push('');
  L.push('| employer | jobs |');
  L.push('|---|---:|');
  for (const [e, n] of m.top_employers.slice(0, 15)) L.push(`| ${e} | ${n} |`);
  L.push('');
  L.push('## Top states');
  L.push('');
  L.push('| state | jobs |');
  L.push('|---|---:|');
  for (const [st, n] of Object.entries(m.states).sort((a, b) => b[1] - a[1]).slice(0, 15)) L.push(`| ${st} | ${n} |`);
  L.push('');
  L.push('## Licensure signals (strict remote rows)');
  L.push('');
  L.push(`- rows naming a state licence or compact/NLC: **${m.licensure.rows_with_signal}** (${m.licensure.rows_with_signal_pct}% of strict remote rows, ${m.licensure.signal_pct_of_described}% of rows with a description)`);
  L.push(`- rows mentioning compact / NLC / multistate: **${m.licensure.compact_mentions}**`);
  const lic = Object.entries(m.licensure.states).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (lic.length) {
    L.push('');
    L.push('| state named | rows |');
    L.push('|---|---:|');
    for (const [st, n] of lic) L.push(`| ${st} | ${n} |`);
  }
  L.push('');
  L.push('## Employment type (strict remote rows)');
  L.push('');
  L.push('| type | rows |');
  L.push('|---|---:|');
  for (const [k, v] of Object.entries(m.employment).sort((a, b) => b[1] - a[1])) L.push(`| ${k} | ${v} |`);
  L.push('');
  L.push('## Query yield (marginal unique jobs, strict)');
  L.push('');
  L.push('| query | jobs | new unique |');
  L.push('|---|---:|---:|');
  for (const q of m.per_query) L.push(`| ${q.query} | ${q.clusters} | ${q.new_clusters} |`);
  L.push('');
  if (details) {
    L.push('## Detail sample');
    L.push('');
    L.push('| check | value |');
    L.push('|---|---:|');
    L.push(`| LinkedIn details sampled | ${details.linkedin.sampled} |`);
    L.push(`| LinkedIn salary disclosed | ${details.linkedin.salary_disclosure_pct}% |`);
    if (details.linkedin.median_annual_usd) L.push(`| LinkedIn median annual (USD) | $${details.linkedin.median_annual_usd.toLocaleString()} |`);
    L.push(`| LinkedIn applicants reported | ${details.linkedin.applicants_reported} (median ${details.linkedin.applicants_median ?? '—'}) |`);
    L.push(`| LinkedIn under 25 applicants | ${details.linkedin.applicants_under_25} |`);
    L.push(`| LinkedIn over 200 applicants | ${details.linkedin.applicants_over_200} |`);
    L.push(`| Zip details sampled | ${details.ziprecruiter.sampled} |`);
    L.push(`| Zip still active | ${details.ziprecruiter.active} |`);
    L.push(`| Zip salary disclosed | ${details.ziprecruiter.salary_disclosure_pct}% |`);
    L.push(`| Google listings with employer ratings | ${details.google_listing.with_ratings}/${details.google_listing.sampled} (${details.google_listing.coverage_pct}%) |`);
    L.push('');
    if (Object.keys(details.google_listing.sources).length) {
      L.push('| review source | ratings |');
      L.push('|---|---:|');
      for (const [src, n] of Object.entries(details.google_listing.sources).sort((a, b) => b[1] - a[1])) L.push(`| ${src} | ${n} |`);
      L.push('');
    }
  }
  if (firstParty) {
    L.push(firstParty.kind === 'jobboardly' ? '## First-party board (Jobboardly API)' : '## First-party board (Nurse Remotely feed)');
    L.push('');
    L.push('| metric | value |');
    L.push('|---|---:|');
    L.push(`| jobs in board | ${firstParty.feed_total} |`);
    if (firstParty.kind === 'jobboardly') {
      L.push(`| published | ${firstParty.active} |`);
      L.push(`| draft + pending | ${firstParty.draft_pending} |`);
      L.push(`| imported / direct (in window) | ${firstParty.imported} / ${firstParty.direct} |`);
      L.push(`| created in 7-day window | ${firstParty.created_in_window} |`);
      L.push(`| median publish lag | ${firstParty.publish_lag_median} days |`);
    } else {
      L.push(`| active jobs in feed | ${firstParty.active} |`);
    }
    L.push(`| published in 7-day window | ${firstParty.in_window} |`);
    L.push(`| RN-type in window | ${firstParty.rn_in_window} |`);
    L.push(`| NP/PA in window | ${firstParty.np_in_window} |`);
    L.push(`| RN-type matched by any API | ${firstParty.matched} (${firstParty.matched_pct}%) |`);
    L.push(`| matched by strict remote API | ${firstParty.matched_strict} |`);
    L.push(`| RN-type not surfaced by APIs | ${firstParty.unmatched} (${firstParty.unmatched_pct}%) |`);
    L.push(`| board pay disclosed | ${firstParty.salary_disclosure_pct}% |`);
    if (firstParty.median_annual_usd) L.push(`| board median annual (USD) | $${firstParty.median_annual_usd.toLocaleString()} |`);
    L.push('');
    L.push('| matched by source (overlapping) | rows |');
    L.push('|---|---:|');
    for (const [src, n] of Object.entries(firstParty.by_source).sort((a, b) => b[1] - a[1])) L.push(`| ${src} | ${n} |`);
    L.push('');
    if (firstParty.top_categories.length) {
      L.push('| board category | RN-type jobs |');
      L.push('|---|---:|');
      for (const [c, n] of firstParty.top_categories) L.push(`| ${c} | ${n} |`);
      L.push('');
    }
  }
  L.push('## Work-mode breakdown (all rows)');
  L.push('');
  for (const [mode, n] of Object.entries(m.mode_breakdown).sort((a, b) => b[1] - a[1])) L.push(`- ${mode}: ${n}`);
  L.push('');
  return L.join('\n');
}

if (process.argv[1] && process.argv[1].endsWith('analyze.mjs')) {
  const records = loadRecords(OUT);
  const strict = computeMetrics(records, { mode: 'strict', root: OUT });
  const loose = computeMetrics(records, { mode: 'loose', root: OUT });
  const details = detailMetrics(OUT);
  const firstParty = firstPartyMetrics(records, OUT, { now: new Date(strict.snapshot).getTime() });
  const report = { strict, loose, details, first_party: firstParty };
  writeJson(path.join(OUT, 'report.json'), report);
  fs.writeFileSync(path.join(OUT, 'report.md'), renderMarkdown(strict, details, firstParty));
  console.log(`records=${records.length} remote=${strict.totals.remote_rows} unique(strict)=${strict.totals.remote_jobs} unique(loose)=${loose.totals.remote_jobs}`);
  console.log(`wrote ${path.join(OUT, 'report.json')} and report.md`);
}
