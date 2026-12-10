#!/usr/bin/env node
// Offline smoke test for the explorer: stubs DOM + fetch, imports main.js,
// asserts the published headline numbers render in both modes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

function makeEl(tag = 'div') {
  const listeners = {};
  const el = {
    tag,
    attrs: {},
    children: [],
    scrollHeight: 1800,
    style: { setProperty: () => {} },
    scrollIntoView: () => {},
    remove: () => {},
    classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false },
    textContent: '',
    value: '',
    hidden: true,
    scope: '',
    title: '',
    setAttribute: (k, v) => { el.attrs[k] = String(v); },
    getAttribute: (k) => el.attrs[k],
    append: (...kids) => { el.children.push(...kids); },
    get firstChild() { return el.children[0]; },
    replaceChildren: () => { el.children = []; },
    addEventListener: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
    _fire: (ev) => { for (const fn of listeners[ev] || []) fn(); }
  };
  return el;
}

const byId = new Map();
const byQuery = new Map();
globalThis.document = {
  getElementById: (id) => {
    if (!byId.has(id)) byId.set(id, makeEl());
    return byId.get(id);
  },
  querySelector: (sel) => {
    if (!byQuery.has(sel)) byQuery.set(sel, makeEl());
    return byQuery.get(sel);
  },
  createElement: (t) => makeEl(t),
  createElementNS: (ns, t) => makeEl(t)
};

const json = JSON.parse(fs.readFileSync(path.join(here, 'public', 'data', 'snapshot-2026-12-05.json'), 'utf8'));
const JOBS = [
  { title: 'Remote Utilization Review RN', employer: 'Novant Health', city: 'Charlotte', state: 'NC', salary_text: '$80,000 - $95,000 a year', posted_at: '2026-12-04T00:00:00.000Z', posted_text: '1 day ago', source: 'google_jobs', query: 'remote-rn', url: 'https://example.com/a', work: 'remote', employment: 'Full-time' },
  { title: 'Telehealth Registered Nurse', employer: 'Included Health', city: null, state: null, salary_text: '', posted_at: null, posted_text: '2 days ago', source: 'indeed_jobs', query: 'telehealth-nurse', url: 'https://example.com/b', work: 'remote', employment: '' },
  { title: 'Registered Nurse - Med Surg', employer: 'Atrium Health', city: 'Charlotte', state: 'NC', salary_text: '', posted_at: null, posted_text: '5 days ago', source: 'indeed_jobs', query: 'remote-rn', url: 'https://example.com/c', work: 'on_site', employment: '' }
];
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/api/jobs')) return { ok: true, json: async () => JOBS };
  if (u.includes('/api/refresh')) return { ok: true, json: async () => ({ status: 'done', requests: 48, jobs: 3, finishedAt: Date.now(), nextAllowedInSec: 0 }) };
  return { ok: true, json: async () => json };
};
globalThis.document.querySelectorAll = () => [];
globalThis.document.body = makeEl();
globalThis.document.body.scrollHeight = 1800;
const posted = [];
globalThis.location = { search: '?embed=1' };
globalThis.parent = { postMessage: (...a) => { posted.push(a); } };
globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; } observe() { this.cb(); } };

await import('./src/main.js');
await new Promise((r) => setTimeout(r, 50)); // let boot() finish

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

test('strict headlines render published counts', () => {
  assert.equal(byId.get('stat-jobs').textContent, '484');
  assert.equal(byId.get('count-strict').textContent, '484');
  assert.equal(byId.get('count-broad').textContent, '746');
});

test('strict coverage + freshness tables populated', () => {
  assert.equal(byQuery.get('#tbl-fresh tbody').children.length, 4);
  assert.equal(byQuery.get('#tbl-coverage tbody').children.length, 4);
  assert.ok(byQuery.get('#tbl-overlap tbody').children.length > 0);
});

test('geo, board, fine print populated', () => {
  assert.ok(byId.get('list-states').children.length > 0);
  assert.ok(byId.get('list-employers').children.length > 0);
  assert.equal(byId.get('board-grid').children.length, 6);
  assert.equal(byId.get('list-unmatched').children.length, (json.first_party.unmatched_titles || []).length);
  assert.ok(byId.get('list-licence').children.length > 0);
});

test('broad mode switches to fuzzy count', () => {
  byId.get('mode-broad')._fire('click');
  assert.equal(byId.get('stat-jobs').textContent, '746');
  byId.get('mode-strict')._fire('click');
  assert.equal(byId.get('stat-jobs').textContent, '484');
});

test('state filter narrows list', () => {
  byId.get('q-state').value = 'TX';
  byId.get('q-state')._fire('input');
  assert.equal(byId.get('list-states').children.length, 1);
  byId.get('q-state').value = '';
  byId.get('q-state')._fire('input');
  assert.ok(byId.get('list-states').children.length > 1);
});


test('jobs table renders live rows with links', () => {
  const rows = byQuery.get('#tbl-jobs tbody').children;
  assert.equal(rows.length, 3);
  const firstLink = rows[0].children[0].children[0];
  assert.equal(firstLink.textContent, 'Remote Utilization Review RN');
  assert.equal(firstLink.href, 'https://example.com/a');
  assert.match(byId.get('jobs-count').textContent, /Showing 3 of 3/);
});

test('jobs filters narrow by text, source, and remoteness', () => {
  byId.get('f-q').value = 'telehealth';
  byId.get('f-q')._fire('input');
  assert.equal(byQuery.get('#tbl-jobs tbody').children.length, 1);
  byId.get('f-q').value = '';
  byId.get('f-q')._fire('input');
  byId.get('f-source').value = 'indeed_jobs';
  byId.get('f-source')._fire('input');
  assert.equal(byQuery.get('#tbl-jobs tbody').children.length, 2);
  byId.get('f-source').value = '';
  byId.get('f-source')._fire('input');
  byId.get('f-state').value = 'NC';
  byId.get('f-state')._fire('input');
  assert.equal(byQuery.get('#tbl-jobs tbody').children.length, 2);
  byId.get('f-state').value = '';
  byId.get('f-state')._fire('input');
  byId.get('f-remote').checked = true;
  byId.get('f-remote')._fire('input');
  assert.equal(byQuery.get('#tbl-jobs tbody').children.length, 2);
  byId.get('f-remote').checked = false;
  byId.get('f-remote')._fire('input');
  assert.equal(byQuery.get('#tbl-jobs tbody').children.length, 3);
});

test('status reflects the last sweep (read-only panel)', () => {
  assert.match(byId.get('sweep-status').textContent, /48/);
  assert.match(byId.get('sweep-status').textContent, /Last sweep/);
});

await new Promise((r) => setTimeout(r, 50));


test('embed mode reports height to the parent frame', () => {
  assert.ok(posted.length > 0);
  assert.equal(posted[0][0].type, 'census-height');
  assert.equal(posted[0][0].height, 1800);
});

const svgOf = (id) => byId.get(id).children[0];
const groups = (svg) => svg.children.filter((c) => c.tag === 'g');
const rects = (g) => g.children.filter((c) => c.tag === 'rect' || c.tag === 'circle');

test('funnel shows 4 shrinking steps ending at 484', () => {
  const rows = groups(svgOf('viz-funnel'));
  assert.equal(rows.length, 4);
  const widths = rows.map((g) => Number(g.children.find((c) => c.tag === 'rect').attrs.width));
  assert.ok(widths[0] >= widths[1] && widths[1] >= widths[2] && widths[2] >= widths[3]);
  assert.equal(rows[3].children[2].textContent, '484');
});

test('freshness stacks 4 engines with in-window/undated/older', () => {
  const rows = groups(svgOf('viz-fresh'));
  assert.equal(rows.length, 4);
  for (const g of rows) assert.ok(rects(g).length >= 1);
});

test('share donut splits jobs by source count', () => {
  const svg = svgOf('viz-share');
  assert.equal(svg.children.filter((c) => c.tag === 'circle').length, 2);
  const texts = svg.children.filter((c) => c.tag === 'text').map((t) => t.textContent);
  assert.ok(texts.includes('484'));
});

test('pay bars cover all engines with medians', () => {
  const rows = groups(svgOf('viz-pay'));
  assert.equal(rows.length, 4);
  assert.match(rows[1].children[2].textContent, /97%.*88,400/);
});

test('viz follows the broad toggle', () => {
  byId.get('mode-broad')._fire('click');
  const rows = groups(svgOf('viz-funnel'));
  assert.equal(rows[3].children[2].textContent, '746');
  byId.get('mode-strict')._fire('click');
});

await new Promise((r) => setTimeout(r, 50));
console.log(`\n${n} explorer tests passed`);
