// Static explorer: renders the committed snapshot. No keys, no network
// beyond fetching the local JSON + fonts.
const DATA_URL = 'data/snapshot-2026-12-05.json';
const ENGINES = ['google_jobs', 'indeed_jobs', 'linkedin_jobs', 'ziprecruiter_jobs'];

const $ = (id) => document.getElementById(id);
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
const money = (n) => (n == null ? '—' : '$' + Number(n).toLocaleString('en-US'));

let snapshot = null;
let mode = 'strict'; // 'strict' | 'broad' (broad = loose section + fuzzy count)
const section = () => (mode === 'strict' ? snapshot.strict : snapshot.loose);

function setMode(next) {
  mode = next;
  for (const [id, m] of [['mode-strict', 'strict'], ['mode-broad', 'broad']]) {
    const el = $(id);
    const on = m === mode;
    el.classList.toggle('active', on);
    el.setAttribute('aria-pressed', String(on));
  }
  render();
}

function td(text) {
  const el = document.createElement('td');
  el.textContent = text;
  return el;
}

function renderHeadline() {
  const m = section();
  const t = m.totals;
  const jobs = mode === 'strict' ? t.remote_jobs : m.broad.fuzzy_jobs;
  const rows = mode === 'strict' ? t.remote_rows : m.broad.rows;
  $('stat-jobs').textContent = fmt(jobs);
  $('stat-rows').textContent = fmt(rows);
  $('stat-sources').textContent = String(
    ENGINES.filter((e) => (m.per_source[e]?.remote_rows ?? 0) > 0).length
  );
  $('stat-pay').textContent = money(t.median_annual_usd);
  $('count-strict').textContent = fmt(snapshot.strict.totals.remote_jobs);
  $('count-broad').textContent = fmt(snapshot.loose.broad.fuzzy_jobs);
  $('stamp-date').textContent = 'SNAPSHOT ' + String(m.snapshot).slice(0, 10);
  $('universe-note').textContent =
    mode === 'strict'
      ? `Strict universe: normalized employer + title + state. ${fmt(t.remote_jobs)} clusters from ${fmt(t.remote_rows)} rows; query-implied LinkedIn rows excluded.`
      : `Broad universe: strict rows plus query-implied LinkedIn rows, fuzzy-merged (title Jaccard ≥ 0.75, compatible location) to ${fmt(m.broad.fuzzy_jobs)} clusters. Treat as an upper bound.`;
}

function renderFreshness() {
  const body = document.querySelector('#tbl-fresh tbody');
  body.replaceChildren();
  const f = section().freshness;
  for (const e of ENGINES) {
    const r = f[e];
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.scope = 'row';
    const code = document.createElement('code');
    code.textContent = e;
    th.append(code);
    tr.append(th, td(fmt(r.total)), td(fmt(r.in_window)), td(fmt(r.undated)), td(fmt(r.older)));
    body.append(tr);
  }
}

function renderCoverage() {
  const m = section();
  const body = document.querySelector('#tbl-coverage tbody');
  body.replaceChildren();
  for (const e of ENGINES) {
    const s = m.per_source[e];
    const jobs = mode === 'strict' ? s.remote_clusters : m.broad.source_clusters[e];
    const uniq = mode === 'strict' ? m.totals.source_unique[e] : m.broad.source_unique[e];
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.scope = 'row';
    const code = document.createElement('code');
    code.textContent = e;
    th.append(code);
    tr.append(
      th,
      td(fmt(s.rows)),
      td(fmt(s.remote_rows)),
      td(fmt(jobs)),
      td(fmt(uniq)),
      td(s.salary_disclosure_pct + '%'),
      td(money(s.median_annual_usd))
    );
    body.append(tr);
  }
  const over = mode === 'strict' ? m.overlap : m.broad.overlap;
  const ob = document.querySelector('#tbl-overlap tbody');
  ob.replaceChildren();
  for (const [pair, n] of Object.entries(over)) {
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.scope = 'row';
    th.textContent = pair;
    tr.append(th, td(fmt(n)));
    ob.append(tr);
  }
}

function renderBars(listId, entries, query) {
  const ol = $(listId);
  ol.replaceChildren();
  const q = query.trim().toLowerCase();
  const max = Math.max(1, ...entries.map(([, n]) => n));
  let shown = 0;
  for (const [name, n] of entries) {
    if (q && !name.toLowerCase().includes(q)) continue;
    if (shown >= 15) break;
    shown++;
    const li = document.createElement('li');
    const nm = document.createElement('span');
    nm.className = 'name';
    nm.textContent = name;
    nm.title = name;
    const num = document.createElement('span');
    num.className = 'n';
    num.textContent = fmt(n);
    const bar = document.createElement('span');
    bar.className = 'bar';
    bar.style.setProperty('--w', Math.round((n / max) * 100) + '%');
    li.append(nm, num, bar);
    ol.append(li);
  }
  if (!shown) {
    const li = document.createElement('li');
    li.textContent = 'No matches.';
    ol.append(li);
  }
}

function renderGeo() {
  const m = section();
  renderBars(
    'list-states',
    Object.entries(m.states).sort((a, b) => b[1] - a[1]),
    $('q-state').value
  );
  renderBars('list-employers', m.top_employers, $('q-employer').value);
}

function renderBoard() {
  const fp = snapshot.first_party;
  const grid = $('board-grid');
  grid.replaceChildren();
  if (!fp) {
    grid.textContent = 'No board comparison in this snapshot.';
    return;
  }
  const cells = [
    [fp.rn_in_window, 'RN-type in window'],
    [fp.matched + ` (${fp.matched_pct}%)`, 'matched by APIs'],
    [fp.unmatched + ` (${fp.unmatched_pct}%)`, 'not surfaced'],
    [money(fp.median_annual_usd), 'board median pay'],
    [fp.publish_lag_median + ' days', 'median publish lag'],
    [fp.imported + ' / ' + fp.direct, 'imported / direct']
  ];
  for (const [v, k] of cells) {
    const div = document.createElement('div');
    div.className = 'cell';
    const vv = document.createElement('span');
    vv.className = 'v';
    vv.textContent = v ?? '—';
    const kk = document.createElement('span');
    kk.className = 'k';
    kk.textContent = k;
    div.append(vv, kk);
    grid.append(div);
  }
  const ul = $('list-unmatched');
  ul.replaceChildren();
  for (const t of fp.unmatched_titles || []) {
    const li = document.createElement('li');
    li.textContent = t;
    ul.append(li);
  }
}

function renderFinePrint() {
  const m = section();
  const facts = (id, rows) => {
    const ul = $(id);
    ul.replaceChildren();
    for (const [k, v] of rows) {
      const li = document.createElement('li');
      const kk = document.createElement('span');
      kk.textContent = k;
      const vv = document.createElement('span');
      vv.textContent = v;
      li.append(kk, vv);
      ul.append(li);
    }
  };
  const lic = m.licensure;
  facts('list-licence', [
    ['rows with licence signal', `${fmt(lic.rows_with_signal)} (${lic.rows_with_signal_pct}%)`],
    ['compact / NLC mentions', fmt(lic.compact_mentions)],
    ...Object.entries(lic.states)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([st, n]) => [`state named: ${st}`, fmt(n)])
  ]);
  facts(
    'list-employment',
    Object.entries(m.employment)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => [k, fmt(v)])
  );
  facts('list-requests', [
    ['search requests', fmt(m.requests.pages)],
    ['detail requests', fmt(m.requests.details)],
    ['total', fmt(m.requests.total)]
  ]);
  const d = snapshot.details || {};
  facts('list-details', [
    ['LinkedIn sampled / disclosed', `${fmt(d.linkedin?.sampled)} / ${d.linkedin?.salary_disclosure_pct ?? 0}%`],
    ['Zip sampled / still active', `${fmt(d.ziprecruiter?.sampled)} / ${fmt(d.ziprecruiter?.active)}`],
    ['Google listings with ratings', `${fmt(d.google_listing?.with_ratings)}/${fmt(d.google_listing?.sampled)}`]
  ]);
}

function render() {
  renderHeadline();
  renderFreshness();
  renderCoverage();
  renderGeo();
  renderBoard();
  renderFinePrint();
  bootJobs();
  bootEmbed();
}

async function boot() {
  $('mode-strict').addEventListener('click', () => setMode('strict'));
  $('mode-broad').addEventListener('click', () => setMode('broad'));
  $('q-state').addEventListener('input', renderGeo);
  $('q-employer').addEventListener('input', renderGeo);
  try {
    const res = await fetch(DATA_URL);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    snapshot = await res.json();
  } catch {
    $('load-error').hidden = false;
    return;
  }
  // Guard: explorer must show the published numbers.
  const strictJobs = snapshot?.strict?.totals?.remote_jobs;
  if (strictJobs !== 484) {
    $('load-error').hidden = false;
    $('load-error').textContent = `Unexpected snapshot: strict remote_jobs is ${strictJobs}, expected 484. Re-run sync-data from results/.`;
    return;
  }
  render();
}

boot();

// ---- live jobs ---------------------------------------------------------------
let liveJobs = [];

function jobMatches(r) {
  const q = ($('f-q').value || '').trim().toLowerCase();
  if (q && !((r.title || '') + ' ' + (r.employer || '')).toLowerCase().includes(q)) return false;
  const src = $('f-source').value || '';
  if (src && r.source !== src) return false;
  const st = ($('f-state').value || '').trim().toUpperCase();
  if (st && (r.state || '').toUpperCase() !== st) return false;
  if ($('f-remote') && $('f-remote').checked && r.work !== 'remote') return false;
  return true;
}

function renderJobs() {
  const body = document.querySelector('#tbl-jobs tbody');
  if (!body) return;
  body.replaceChildren();
  const rows = liveJobs.filter(jobMatches).slice(0, 200);
  for (const r of rows) {
    const tr = document.createElement('tr');
    const link = document.createElement('a');
    link.href = r.url || '#';
    link.textContent = r.title || '(untitled)';
    if (String(r.url || '').startsWith('http')) { link.target = '_blank'; link.rel = 'noopener'; }
    const c0 = document.createElement('td');
    c0.append(link);
    const loc = [r.city, r.state].filter(Boolean).join(', ');
    const cells = [r.employer || '', loc, r.salary_text || '', r.posted_text || (r.posted_at || '').slice(0, 10), r.source || ''];
    tr.append(c0);
    for (const text of cells) {
      const d = document.createElement('td');
      if (text === r.source) {
        const code = document.createElement('code');
        code.textContent = text;
        d.append(code);
      } else d.textContent = text;
      tr.append(d);
    }
    body.append(tr);
  }
  const count = $('jobs-count');
  if (count) {
    count.textContent = liveJobs.length
      ? `Showing ${fmt(rows.length)} of ${fmt(liveJobs.length)} live postings`
      : 'No live sweep yet — run one to fill this table.';
  }
}

async function loadJobs() {
  try {
    const res = await fetch('/api/jobs');
    const data = res.ok ? await res.json() : null;
    liveJobs = Array.isArray(data) ? data : [];
  } catch {
    liveJobs = [];
  }
  renderJobs();
}

async function pollRefresh() {
  const status = $('sweep-status'), go = $('sweep-go');
  if (!status || !go) return;
  let st = null;
  try {
    const res = await fetch('/api/refresh');
    if (res.ok) st = await res.json();
  } catch { /* static host without server */ }
  if (!st) {
    status.textContent = 'Snapshot only — run `npm run serve` for live sweeps.';
    return;
  }
  if (st.status === 'running') {
    go.disabled = true;
    status.textContent = 'Sweep running… this takes a few minutes.';
    setTimeout(() => { pollRefresh().then(loadJobs); }, 5000);
  } else if (st.status === 'done') {
    go.disabled = false;
    const when = st.finishedAt ? new Date(st.finishedAt).toISOString().slice(0, 16).replace('T', ' ') : '';
    status.textContent = `Last sweep ${when}: ${fmt(st.jobs)} jobs from ${fmt(st.requests)} requests.` +
      (st.nextAllowedInSec > 0 ? ` Next sweep in ${fmt(st.nextAllowedInSec)}s.` : ' Next sweep available now.');
  } else if (st.status === 'error') {
    go.disabled = false;
    status.textContent = 'Last sweep failed: ' + (st.error || 'unknown error');
  } else {
    go.disabled = false;
    status.textContent = st.nextAllowedInSec > 0
      ? `Next sweep available in ${fmt(st.nextAllowedInSec)}s.`
      : 'No live sweep yet — run one to fill this table.';
  }
}

// Embed mode: ?embed=1 makes the page report its height so the parent
// iframe can size itself instead of showing an inner scrollbar.
function bootEmbed() {
  try {
    if (typeof location === 'undefined' || !/embed=1/.test(location.search || '')) return;
    if (typeof parent === 'undefined' || typeof ResizeObserver === 'undefined') return;
    if (!document.body || typeof document.body.scrollHeight !== 'number') return;
    const send = () => {
      try { parent.postMessage({ type: 'census-height', height: document.body.scrollHeight }, '*'); } catch { /* noop */ }
    };
    new ResizeObserver(send).observe(document.body);
    send();
  } catch { /* static page must never break on embed plumbing */ }
}

function bootJobs() {
  const go = $('sweep-go');
  if (!go) return;
  go.addEventListener('click', async () => {
    go.disabled = true;
    $('sweep-status').textContent = 'Starting sweep…';
    try {
      const res = await fetch('/api/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        $('sweep-status').textContent = data.error || `Refresh failed (HTTP ${res.status}).`;
        go.disabled = false;
        return;
      }
      pollRefresh();
    } catch {
      $('sweep-status').textContent = 'Tool server not reachable. Run `npm run serve`.';
      go.disabled = false;
    }
  });
  for (const id of ['f-q', 'f-source', 'f-state', 'f-remote']) {
    const el = $(id);
    if (el) el.addEventListener('input', renderJobs);
  }
  loadJobs().then(pollRefresh);
}
