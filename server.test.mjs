// Offline server tests: spawn server.mjs on an ephemeral port, exercise
// snapshot tools without a key, then live search against a mocked SearchApi.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

// ---- mock SearchApi -------------------------------------------------------
function mockSearchApi() {
  const srv = http.createServer((req, res) => {
    const body = {
      search_metadata: { status: 'Success', created_at: '2026-12-05T12:00:00Z' },
      search_parameters: {},
      jobs: [
        { job_id: 'm1', title: 'Remote Utilization Review RN', company_name: 'Novant Health', location: 'Charlotte, NC', description: 'Fully remote role, must NOT be stored.', detected_extensions: { work_from_home: true, posted_at: '1 day ago', salary: '$80,000 - $95,000 a year' }, apply_link: 'https://example.com/a' },
        { job_id: 'm2', title: 'Telehealth Registered Nurse', company_name: 'Included Health', location: 'Remote', description: 'Virtual care role.', is_remote: true, date: '2026-12-04', link: 'https://example.com/b' }
      ],
      pagination: {}
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

function startServer(env = {}) {
  const child = spawn(process.execPath, ['server.mjs', '--port', '0'], {
    cwd: ROOT,
    env: { ...process.env, ...env }
  });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout: ' + err)), 10000);
    child.stdout.on('data', (d) => {
      const m = String(d).match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]) }); }
    });
    child.on('exit', (c) => reject(new Error(`server exited ${c}: ${err}`)));
  });
}

async function call(port, method, p, body) {
  const text = body === undefined ? null : JSON.stringify(body);
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: text ? { 'content-type': 'application/json' } : {},
    body: text
  });
  return { status: res.status, json: await res.json() };
}

// ---- no-key server ---------------------------------------------------------
const { child: c1, port: p1 } = await startServer({ SEARCHAPI_API_KEY: '' });

{
  const { status, json } = await call(p1, 'GET', '/api/tools');
  assert.equal(status, 200);
  assert.equal(json.tools.length, 5);
  assert.ok(json.tools.find((t) => t.name === 'ask'));
  assert.ok(json.tools.every((t) => t.name && t.description && t.parameters));
  console.log(`ok ${++n} - GET /api/tools lists 5 tools incl. ask`);
}

{
  const { status, json } = await call(p1, 'GET', '/api/snapshot');
  assert.equal(status, 200);
  assert.equal(json.strict.totals.remote_jobs, 484);
  console.log(`ok ${++n} - GET /api/snapshot serves published counts`);
}

{
  const { status, json } = await call(p1, 'GET', '/api/status');
  assert.equal(status, 200);
  assert.equal(json.key_configured, false);
  console.log(`ok ${++n} - GET /api/status reports key off, no leak`);
}

{
  const { status, json } = await call(p1, 'POST', '/api/tools/snapshot_stats', { mode: 'broad' });
  assert.equal(status, 200);
  assert.equal(json.result.jobs, 746);
  console.log(`ok ${++n} - snapshot_stats broad returns 746`);
}

{
  const { status, json } = await call(p1, 'POST', '/api/tools/board_check', { title: 'Remote Utilization Review RN', employer: 'Novant Health' });
  assert.equal(status, 200);
  assert.equal(json.result.live, false);
  assert.equal(json.result.rn_in_window, 40);
  console.log(`ok ${++n} - board_check falls back to snapshot stats without .data`);
}

{
  const { status } = await call(p1, 'POST', '/api/tools/search_jobs', { q: 'remote rn' });
  assert.equal(status, 503);
  console.log(`ok ${++n} - search_jobs without key answers 503`);
}

{
  const { status } = await call(p1, 'POST', '/api/tools/nope', {});
  assert.equal(status, 404);
  console.log(`ok ${++n} - unknown tool answers 404`);
}

{
  const { status, json } = await call(p1, 'POST', '/api/tools/ask', { question: 'how many?' });
  assert.equal(status, 503);
  console.log(`ok ${++n} - ask without LLM key answers 503`);
}

{
  const { status, json } = await call(p1, 'GET', '/api/status');
  assert.equal(status, 200);
  assert.equal(json.llm_configured, false);
  console.log(`ok ${++n} - status reports llm off`);
}

c1.kill();

// ---- keyed server against mock ----------------------------------------------
const mock = await mockSearchApi();
const mockPort = mock.address().port;
const { child: c2, port: p2 } = await startServer({
  SEARCHAPI_API_KEY: 'test-key',
  SEARCHAPI_API_URL: `http://127.0.0.1:${mockPort}/api/v1/search`
});

{
  const { status, json } = await call(p2, 'POST', '/api/tools/search_jobs', { q: 'remote rn', engines: ['google_jobs'], maxPages: 1 });
  assert.equal(status, 200);
  assert.equal(json.result.requests, 1);
  assert.equal(json.result.cards.length, 2);
  assert.ok(json.result.cards.every((c) => !('description' in c)), 'cards must not carry descriptions');
  assert.ok(json.result.cards.every((c) => c.title && c.url && c.work));
  console.log(`ok ${++n} - search_jobs returns trimmed cards via mock engine`);
}

{
  const { status } = await call(p2, 'POST', '/api/tools/search_jobs', { q: '' });
  assert.equal(status, 400);
  console.log(`ok ${++n} - search_jobs validates q`);
}

c2.kill();

// ---- mock LLM: ask loop runs offline -----------------------------------------
function sse(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}
function mockLlm() {
  let calls = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls++;
      let stream = false;
      try { stream = JSON.parse(body).stream === true; } catch { /* keep false */ }
      if (!stream) {
        const msg = calls === 1
          ? { tool_calls: [{ id: '1', type: 'function', function: { name: 'snapshot_stats', arguments: '{"mode":"strict"}' } }] }
          : { content: '484 strict remote postings.' };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: msg }] }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (calls % 2 === 1) {
        res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: '1', function: { name: 'snapshot_stats' } }] } }] }));
        res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"mode":"strict"}' } }] } }] }));
      } else {
        res.write(sse({ choices: [{ delta: { content: '484' } }] }));
        res.write(sse({ choices: [{ delta: { content: ' strict postings.' } }] }));
      }
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls: () => calls })));
}

function parseSse(text) {
  const events = [];
  for (const chunk of text.split('\n\n')) {
    let ev = '', payload = '';
    for (const line of chunk.split('\n')) {
      if (line.startsWith('event:')) ev = line.slice(6).trim();
      else if (line.startsWith('data:')) payload += line.slice(5).trim();
    }
    if (ev && payload) events.push({ event: ev, data: JSON.parse(payload) });
  }
  return events;
}

const { srv: llm, calls: llmCalls } = await mockLlm();
const llmPort = llm.address().port;
const { child: c3, port: p3 } = await startServer({
  SEARCHAPI_API_KEY: '',
  LLM_API_KEY: 'test-llm',
  LLM_BASE_URL: `http://127.0.0.1:${llmPort}`
});

{
  const { status, json } = await call(p3, 'GET', '/api/status');
  assert.equal(status, 200);
  assert.equal(json.llm_configured, true);
  console.log(`ok ${++n} - status reports llm on (model only)`);
}

{
  const { status, json } = await call(p3, 'POST', '/api/tools/ask', { question: 'how many strict postings?' });
  assert.equal(status, 200);
  assert.equal(json.tool, 'ask');
  assert.equal(json.result.answer, '484 strict remote postings.');
  assert.equal(json.result.trace.length, 1);
  assert.equal(json.result.trace[0].tool, 'snapshot_stats');
  assert.equal(llmCalls(), 2);
  console.log(`ok ${++n} - ask loops tool then answers via mock LLM`);
}

{
  const res = await fetch(`http://127.0.0.1:${p3}/api/tools/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'how many strict postings?' })
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const events = parseSse(await res.text());
  assert.deepEqual(events.map((e) => e.event), ['start', 'tool', 'tool_result', 'delta', 'delta', 'done']);
  assert.equal(events.find((e) => e.event === 'tool').data.tool, 'snapshot_stats');
  const done = events.find((e) => e.event === 'done').data;
  assert.equal(done.answer, '484 strict postings.');
  assert.equal(done.trace.length, 1);
  console.log(`ok ${++n} - ask/stream emits tool events and token deltas`);
}

c3.kill();

// ---- live board: temp .data with board export + raw API sweep ----------------
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'census-data-'));
fs.mkdirSync(path.join(dataDir, 'raw', 'first_party'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'raw', 'google_jobs', 'remote-registered-nurse'), { recursive: true });
fs.writeFileSync(path.join(dataDir, 'raw', 'first_party', 'jobboardly.json'), JSON.stringify([
  {
    id: 1, state: 'published', title: 'Remote Utilization Review RN', company_name: 'Novant Health',
    location_type: 'remote', location_limits: ['US'], arrangement: 'Full-time',
    categories: ['Registered Nurse'], salary_min: 80000, salary_max: 95000,
    salary_schedule: 'yearly', salary_currency: 'USD',
    published_at: iso(now - 864e5), created_at: iso(now - 432e5), expires_at: iso(now + 2592e6),
    imported: true, plain_description: 'x', url: 'https://example.com/1', application_link: 'https://example.com/a1'
  },
  {
    id: 2, state: 'published', title: 'Nurse Practitioner - Telehealth', company_name: 'Teladoc Health',
    location_type: 'remote', location_limits: ['US'], arrangement: 'Full-time',
    categories: ['Nurse Practitioner'], salary_min: 110000, salary_max: 130000,
    salary_schedule: 'yearly', salary_currency: 'USD',
    published_at: iso(now - 864e5), created_at: iso(now - 432e5), expires_at: iso(now + 2592e6),
    imported: true, plain_description: 'x', url: 'https://example.com/2', application_link: 'https://example.com/a2'
  }
]));
fs.writeFileSync(
  path.join(dataDir, 'raw', 'google_jobs', 'remote-registered-nurse', 'p1.json'),
  JSON.stringify({
    search_metadata: { status: 'Success', created_at: iso(now) },
    search_parameters: { engine: 'google_jobs', q: 'remote registered nurse' },
    jobs: [{
      job_id: 'g1', title: 'Remote Utilization Review RN', company_name: 'Novant Health',
      location: 'Charlotte, NC', description: 'Fully remote.',
      detected_extensions: { work_from_home: true, posted_at: '1 day ago', salary: '$80,000 - $95,000 a year' },
      apply_link: 'https://example.com/apply'
    }],
    pagination: {}
  })
);

const { child: c4, port: p4 } = await startServer({ SEARCHAPI_API_KEY: '', CENSUS_DATA_DIR: dataDir });

{
  const { status, json } = await call(p4, 'GET', '/api/status');
  assert.equal(status, 200);
  assert.equal(json.board_live, 'jobboardly');
  console.log(`ok ${++n} - status reports live board kind`);
}

{
  const { status, json } = await call(p4, 'POST', '/api/tools/board_check', { title: 'Remote Utilization Review RN', employer: 'Novant Health' });
  assert.equal(status, 200);
  assert.equal(json.result.live, true);
  assert.equal(json.result.rn_in_window, 1);
  assert.equal(json.result.matched, true);
  assert.equal(json.result.matches[0].source, 'google_jobs');
  assert.ok(!('description' in json.result.matches[0]));
  console.log(`ok ${++n} - board_check matches board job against live API rows`);
}

{
  const { status, json } = await call(p4, 'POST', '/api/tools/board_check', { title: 'Staff Nurse', employer: 'Unknown Clinic' });
  assert.equal(status, 200);
  assert.equal(json.result.matched, false);
  console.log(`ok ${++n} - board_check reports unmatched cleanly`);
}

// Board export without a raw sweep degrades to board-only, not snapshot.
fs.rmSync(path.join(dataDir, 'raw', 'google_jobs'), { recursive: true, force: true });
{
  const { status, json } = await call(p4, 'POST', '/api/tools/board_check', { title: 'Remote Utilization Review RN', employer: 'Novant Health' });
  assert.equal(status, 200);
  assert.equal(json.result.live, 'board-only');
  assert.equal(json.result.matched, null);
  assert.equal(json.result.board_matches.length, 1);
  console.log(`ok ${++n} - board_check degrades to board-only without raw sweep`);
}

c4.kill();
fs.rmSync(dataDir, { recursive: true, force: true });

{
  const { child: c5, port: p5 } = await startServer({ ALLOWED_ORIGIN: 'https://example.com' });
  const plain = await fetch(`http://127.0.0.1:${p5}/api/status`);
  assert.equal(plain.headers.get('access-control-allow-origin'), null);
  console.log(`ok ${++n} - no CORS headers without Origin match`);
  const allowed = await fetch(`http://127.0.0.1:${p5}/api/status`, { headers: { origin: 'https://example.com' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://example.com');
  console.log(`ok ${++n} - CORS reflects allowed origin`);
  const preflight = await fetch(`http://127.0.0.1:${p5}/api/tools/ask`, { method: 'OPTIONS', headers: { origin: 'https://example.com' } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
  console.log(`ok ${++n} - preflight answers 204`);
  c5.kill();
}

llm.close();
mock.close();
console.log(`\n${n} server tests passed`);
