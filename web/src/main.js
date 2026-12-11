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
      ? `Verified remote: deduped by employer + title + state — ${fmt(t.remote_jobs)} distinct jobs from ${fmt(t.remote_rows)} postings. Fuzzy LinkedIn rows left out.`
      : `Wider net: verified postings plus likely-remote LinkedIn rows, merged to ${fmt(m.broad.fuzzy_jobs)} possible jobs. An upper bound — expect some duds.`;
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
    code.textContent = SHORT[e] || e;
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
    code.textContent = SHORT[e] || e;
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
    th.textContent = String(pair).split('+').map((e) => SHORT[e.trim()] || e.trim()).join(' + ');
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
    [fp.rn_in_window, 'RN jobs this week'],
    [fp.matched + ` (${fp.matched_pct}%)`, 'also on big job sites'],
    [fp.unmatched + ` (${fp.unmatched_pct}%)`, 'only on this board'],
    [money(fp.median_annual_usd), 'board median pay'],
    [fp.publish_lag_median + ' days', 'typical posting delay'],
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
  const cats = $('list-categories');
  if (cats) {
    cats.replaceChildren();
    for (const [name, n] of fp.top_categories || []) {
      const li = document.createElement('li');
      const kk = document.createElement('span');
      kk.textContent = name;
      const vv = document.createElement('span');
      vv.textContent = fmt(n);
      li.append(kk, vv);
      cats.append(li);
    }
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
    ['postings that name a license', `${fmt(lic.rows_with_signal)} (${lic.rows_with_signal_pct}%)`],
    ['multistate / compact mentions', fmt(lic.compact_mentions)],
    ...Object.entries(lic.states)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([st, n]) => [`${st} license named`, fmt(n)])
  ]);
  facts(
    'list-employment',
    Object.entries(m.employment)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => [k === 'unspecified' ? 'schedule not listed' : k, fmt(v)])
  );
  facts('list-requests', [
    ['searches run', fmt(m.requests.pages)],
    ['postings opened', fmt(m.requests.details)],
    ['total requests', fmt(m.requests.total)]
  ]);
  const d = snapshot.details || {};
  facts('list-details', [
    ['LinkedIn checked / showed pay', `${fmt(d.linkedin?.sampled)} / ${d.linkedin?.salary_disclosure_pct ?? 0}%`],
    ['ZipRecruiter checked / still live', `${fmt(d.ziprecruiter?.sampled)} / ${fmt(d.ziprecruiter?.active)}`],
    ['Google listings with ratings', `${fmt(d.google_listing?.with_ratings)}/${fmt(d.google_listing?.sampled)}`]
  ]);
}

function render() {
  renderHeadline();
  renderViz();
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
let liveBackend = true; // false on a static host: /api/* unreachable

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
  if (!liveBackend) {
    const note = $('jobs-count');
    if (note) note.textContent = 'Live search runs on the server-backed dashboard — the snapshot findings below stand alone.';
    return;
  }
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
      ? `Showing ${fmt(rows.length)} of ${fmt(liveJobs.length)} postings`
      : 'No sweep yet — run the local server and sweep to fill this table.';
  }
}

async function loadJobs() {
  try {
    const res = await fetch('/api/jobs');
    const data = res.ok ? await res.json() : null;
    liveJobs = Array.isArray(data) ? data : [];
    setSweepLive(res.ok && Array.isArray(data));
  } catch {
    liveJobs = [];
    setSweepLive(false);
  }
  renderJobs();
}

function setSweepLive(ok) {
  liveBackend = ok;
  const filters = document.querySelector('#sweep .filters');
  if (filters) filters.hidden = !ok;
  const wrap = document.querySelector('#sweep .table-wrap');
  if (wrap) wrap.hidden = !ok;
}

async function pollRefresh() {
  const status = $('sweep-status');
  if (!status) return;
  let st = null;
  try {
    const res = await fetch('/api/refresh');
    if (res.ok) st = await res.json();
  } catch { /* static host without server */ }
  if (!st) {
    status.textContent = 'Snapshot only — live search runs on the server-backed dashboard.';
    return;
  }
  if (st.status === 'running') {
    status.textContent = 'Sweep running… this takes a few minutes.';
    setTimeout(() => { pollRefresh().then(loadJobs); }, 5000);
  } else if (st.status === 'done') {
    const when = st.finishedAt ? new Date(st.finishedAt).toISOString().slice(0, 16).replace('T', ' ') : '';
    status.textContent = `Last sweep ${when}: ${fmt(st.jobs)} jobs from ${fmt(st.requests)} requests.`;
  } else if (st.status === 'error') {
    status.textContent = 'Last sweep failed: ' + (st.error || 'unknown error');
  } else {
    status.textContent = 'No live sweep yet — showing the published snapshot below.';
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
  for (const id of ['f-q', 'f-source', 'f-state', 'f-remote']) {
    const el = $(id);
    if (el) el.addEventListener('input', renderJobs);
  }
  loadJobs().then(pollRefresh);
}

// ---- data viz (SVG, no dependencies; tables stay the source of truth) ---------
const SVGNS = 'http://www.w3.org/2000/svg';
const SHORT = { google_jobs: 'Google', indeed_jobs: 'Indeed', linkedin_jobs: 'LinkedIn', ziprecruiter_jobs: 'ZipRecruiter' };

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function svgText(x, y, str, cls = '') {
  const t = svgEl('text', { x, y, class: ('lbl ' + cls).trim() });
  t.textContent = str;
  return t;
}

function renderFunnel() {
  const host = $('viz-funnel');
  if (!host) return;
  host.replaceChildren();
  const m = section();
  const t = m.totals;
  const raw = t.rows + m.window.undated + m.window.older_excluded;
  const steps = mode === 'strict'
    ? [['postings collected', raw], ['posted in the last 7 days', t.rows], ['flagged remote', t.remote_rows], ['verified remote jobs', t.remote_jobs]]
    : [['postings collected', raw], ['posted in the last 7 days', t.rows], ['possibly remote', t.inclusive_rows], ['possible jobs, overlaps merged', m.broad.fuzzy_jobs]];
  const max = Math.max(1, ...steps.map(([, v]) => v));
  const W = 560, rowH = 46, labelW = 150, valW = 70;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${steps.length * rowH + 8}`, role: 'img', 'aria-label': 'Funnel from postings collected to verified jobs' });
  steps.forEach(([label, v], i) => {
    const g = svgEl('g', { class: 'frow' });
    g.append(svgText(0, i * rowH + 28, label));
    const w = Math.max(8, Math.round(((W - labelW - valW) * v) / max));
    const bar = svgEl('rect', { x: labelW, y: i * rowH + 8, width: w, height: 26, rx: 4, class: 'bar s' + (i % 4) });
    g.append(bar);
    g.append(svgText(labelW + w + 10, i * rowH + 28, fmt(v), 'val'));
    svg.append(g);
  });
  host.append(svg);
}

function renderFreshnessViz() {
  const host = $('viz-fresh');
  if (!host) return;
  host.replaceChildren();
  const f = section().freshness;
  const W = 560, rowH = 40, labelW = 110;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${ENGINES.length * rowH + 8}`, role: 'img', 'aria-label': 'Freshness stacked by job site' });
  ENGINES.forEach((e, i) => {
    const r = f[e];
    const total = Math.max(1, r.total);
    const segs = [[r.in_window, 'seg-ok'], [r.undated, 'seg-warn'], [r.older, 'seg-old']];
    const g = svgEl('g', { class: 'frow' });
    g.append(svgText(0, i * rowH + 25, SHORT[e] || e));
    let x = labelW;
    for (const [v, cls] of segs) {
      const w = Math.round(((W - labelW - 44) * v) / total);
      if (w > 0) g.append(svgEl('rect', { x, y: i * rowH + 8, width: w, height: 22, class: 'seg ' + cls }));
      x += w;
    }
    g.append(svgText(x + 8, i * rowH + 25, fmt(r.total), 'val'));
    svg.append(g);
  });
  host.append(svg);
  const legend = document.createElement('div');
  legend.className = 'legend';
  legend.innerHTML = '<span><i class="sw seg-ok"></i>posted ≤7 days ago</span><span><i class="sw seg-warn"></i>no date shown</span><span><i class="sw seg-old"></i>older than 7 days</span>';
  host.append(legend);
}

function renderShareViz() {
  const host = $('viz-share');
  if (!host) return;
  host.replaceChildren();
  const t = section().totals;
  const entries = Object.entries(t.clusters_by_source_count).sort((a, b) => a[0] - b[0]);
  const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
  const jobs = mode === 'strict' ? t.remote_jobs : t.inclusive_jobs;
  const R = 70, C = 2 * Math.PI * R;
  const svg = svgEl('svg', { viewBox: '0 0 200 170', role: 'img', 'aria-label': 'Verified jobs by number of job sites' });
  let off = 25;
  entries.forEach(([k, v], i) => {
    const len = (v / total) * C;
    const c = svgEl('circle', {
      cx: 100, cy: 78, r: R, fill: 'none', 'stroke-width': 26,
      class: 'ring s' + (i % 4),
      'stroke-dasharray': `${Math.max(0, len - 2)} ${C}`,
      'stroke-dashoffset': -off, transform: 'rotate(-90 100 78)'
    });
    svg.append(c);
    off += len;
  });
  const num = svgText(100, 74, fmt(jobs), 'big');
  num.setAttribute('text-anchor', 'middle');
  const cap = svgText(100, 94, mode === 'strict' ? 'verified jobs' : 'possible jobs', 'cap');
  cap.setAttribute('text-anchor', 'middle');
  svg.append(num, cap);
  host.append(svg);
  const legend = document.createElement('div');
  legend.className = 'legend';
  legend.innerHTML = entries.map(([k, v], i) =>
    `<span><i class="sw s${i % 4}"></i>${k === '1' ? '1 site' : k + ' sites'} · ${fmt(v)}</span>`).join('');
  host.append(legend);
}

function renderPayViz() {
  const host = $('viz-pay');
  if (!host) return;
  host.replaceChildren();
  const m = section();
  const W = 560, rowH = 40, labelW = 110;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${ENGINES.length * rowH + 8}`, role: 'img', 'aria-label': 'Pay transparency by job site' });
  ENGINES.forEach((e, i) => {
    const s = m.per_source[e];
    const g = svgEl('g', { class: 'frow' });
    g.append(svgText(0, i * rowH + 25, SHORT[e] || e));
    const w = Math.round(((W - labelW - 170) * s.salary_disclosure_pct) / 100);
    g.append(svgEl('rect', { x: labelW, y: i * rowH + 8, width: Math.max(2, w), height: 22, rx: 4, class: 'bar s' + (i % 4) }));
    g.append(svgText(labelW + Math.max(2, w) + 8, i * rowH + 25, `${s.salary_disclosure_pct}% · ${money(s.median_annual_usd)}`, 'val'));
    svg.append(g);
  });
  host.append(svg);
}

function renderViz() {
  renderFunnel();
  renderFreshnessViz();
  renderShareViz();
  renderPayViz();
}
