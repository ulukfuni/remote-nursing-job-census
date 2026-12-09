#!/usr/bin/env node
// Offline smoke test for the explorer: stubs DOM + fetch, imports main.js,
// asserts the published headline numbers render in both modes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

function makeEl() {
  const listeners = {};
  const el = {
    children: [],
    style: { setProperty: () => {} },
    scrollIntoView: () => {},
    remove: () => {},
    classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false },
    textContent: '',
    value: '',
    hidden: true,
    scope: '',
    title: '',
    setAttribute: () => {},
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
  createElement: () => makeEl()
};

const json = JSON.parse(fs.readFileSync(path.join(here, 'public', 'data', 'snapshot-2026-12-05.json'), 'utf8'));
globalThis.fetch = async () => ({ ok: true, json: async () => json });
globalThis.document.querySelectorAll = () => [];

await import('./src/main.js');
const { routeQuery, cleanQuery } = await import('./src/assistant.js');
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

test('router: pay questions use salary_stats', () => {
  const r = routeQuery('which engine discloses pay best?');
  assert.equal(r.tool, 'salary_stats');
  assert.equal(r.args.mode, 'strict');
});

test('router: live wording uses search_jobs with cleaned query', () => {
  const r = routeQuery('please find me remote RN jobs');
  assert.equal(r.tool, 'search_jobs');
  assert.ok(r.args.q.length > 0 && r.args.q.length <= 80);
  assert.ok(!/^(please|find)/i.test(r.args.q));
});

test('router: counts default to snapshot_stats, broad keyword wins', () => {
  assert.equal(routeQuery('how many strict remote postings?').tool, 'snapshot_stats');
  assert.equal(routeQuery('broad universe totals', 'strict').args.mode, 'broad');
});

test('router: empty live query falls back to default', () => {
  const r = routeQuery('search', 'broad');
  assert.equal(r.tool, 'search_jobs');
  assert.equal(r.args.q, 'remote registered nurse');
  assert.equal(cleanQuery('x'.repeat(200)).length, 80);
});


test('chat streams tool events and deltas to a sourced answer', async () => {
  const enc = new TextEncoder();
  const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
  const frames = [
    sse({ eventSkip: 0 }),
    'event: tool\ndata: ' + JSON.stringify({ tool: 'snapshot_stats', args: { mode: 'strict' } }) + '\n\n',
    'event: tool_result\ndata: ' + JSON.stringify({ tool: 'snapshot_stats', ok: true }) + '\n\n',
    'event: delta\ndata: ' + JSON.stringify({ text: '48' }) + '\n\n',
    'event: delta\ndata: ' + JSON.stringify({ text: '4' }) + '\n\n',
    'event: done\ndata: ' + JSON.stringify({ answer: '484', trace: [{ tool: 'snapshot_stats', args: {}, ok: true }], searches: 0, mode: 'strict' }) + '\n\n'
  ];
  const { callToolStream } = await import('./src/chat.js');
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/status')) return { ok: false };
    return {
      ok: true,
      body: new ReadableStream({
        start(c) {
          for (const f of frames) c.enqueue(enc.encode(f));
          c.close();
        }
      })
    };
  };
  const result = await callToolStream('how many?');
  assert.equal(result.answer, '484');
  assert.equal(result.trace.length, 1);
  assert.equal(result.trace[0].tool, 'snapshot_stats');
  assert.equal(result.searches, 0);
  assert.ok(byId.get('thread').children.length > 0);
});

await new Promise((r) => setTimeout(r, 50));
console.log(`\n${n} explorer tests passed`);
