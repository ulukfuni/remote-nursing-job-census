// Offline server tests: spawn server.mjs on ephemeral ports, exercise the
// dashboard API without keys, then a full refresh against a mocked SearchApi.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };

// Minimal serve root: snapshot data plus a synthetic web/dist so tests do not
// depend on Vite having been built first (web/dist is gitignored).
const serveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'census-serve-root-'));
fs.cpSync(path.join(ROOT, 'results'), path.join(serveRoot, 'results'), { recursive: true });
fs.mkdirSync(path.join(serveRoot, 'web', 'dist'), { recursive: true });
fs.writeFileSync(
  path.join(serveRoot, 'web', 'dist', 'index.html'),
  '<!doctype html><html lang="en"><body><h2 id="h-live">Search the jobs</h2></body></html>'
);

// ---- mock SearchApi: one dated, paid job for every engine -------------------
function mockSearchApi() {
  const srv = http.createServer((req, res) => {
    const body = {
      search_metadata: { status: 'Success', created_at: new Date().toISOString() },
      search_parameters: {},
      jobs: [{
        job_id: 'm1', title: 'Remote Utilization Review RN', company_name: 'Novant Health',
        location: 'Charlotte, NC', description: 'Fully remote, must NOT be stored.',
        job_types: ['Full-time'],
        salary: { min: 40, max: 50, period: 'hourly', currency: 'USD', text: '$40 - $50 an hour' },
        date: new Date().toISOString().slice(0, 10),
        detected_extensions: { work_from_home: true, posted_at: '1 day ago', salary: '$80,000 - $95,000 a year' },
        apply_link: 'https://example.com/a', link: 'https://example.com/b'
      }],
      pagination: {}
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

function startServer(env = {}, root = ROOT) {
  const child = spawn(process.execPath, ['server.mjs', '--root', root, '--port', '0'], {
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
  return { status: res.status, json: await res.json().catch(() => ({})), res };
}

// ---- keyless server: snapshot tools work, live ones refuse -------------------
const { child: c1, port: p1 } = await startServer({ SEARCHAPI_API_KEY: '' }, serveRoot);

await test('GET /api/tools lists 3 dashboard tools', async () => {
  const { status, json } = await call(p1, 'GET', '/api/tools');
  assert.equal(status, 200);
  assert.deepEqual(json.tools.map((t) => t.name).sort(), ['board_check', 'salary_stats', 'snapshot_stats']);
});

await test('GET / serves the built dashboard HTML intact', async () => {
  const res = await fetch(`http://127.0.0.1:${p1}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.ok(html.includes('id="h-live"'), 'dashboard serves the live sweep section');
  assert.ok(!html.includes('"type":"Buffer"'), 'static bytes must not be JSON-stringified');
});

await test('GET /api/snapshot serves published counts', async () => {
  const { status, json } = await call(p1, 'GET', '/api/snapshot');
  assert.equal(status, 200);
  assert.equal(json.strict.totals.remote_jobs, 484);
});

await test('GET /api/status reports key off, refresh idle', async () => {
  const { status, json } = await call(p1, 'GET', '/api/status');
  assert.equal(status, 200);
  assert.equal(json.key_configured, false);
  assert.equal(json.board_live, false);
  assert.equal(json.refresh.status, 'idle');
});

await test('board_check falls back to snapshot stats without .data', async () => {
  const { status, json } = await call(p1, 'POST', '/api/tools/board_check', { title: 'x', employer: 'y' });
  assert.equal(status, 200);
  assert.equal(json.result.live, false);
  assert.equal(json.result.rn_in_window, 40);
});

await test('refresh without key answers 503', async () => {
  const { status } = await call(p1, 'POST', '/api/refresh', {});
  assert.equal(status, 503);
});

await test('jobs/report answer 404 before any sweep', async () => {
  // CENSUS_DATA_DIR unset here: default .data is absent in the repo checkout.
  const jobs = await call(p1, 'GET', '/api/jobs');
  assert.equal(jobs.status, 404);
});

await test('unknown tool answers 404', async () => {
  const { status } = await call(p1, 'POST', '/api/tools/nope', {});
  assert.equal(status, 404);
});

c1.kill();

// ---- keyed server: full refresh against the mock ------------------------------
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'census-refresh-'));
fs.mkdirSync(path.join(dataDir, 'raw', 'first_party'), { recursive: true });
fs.writeFileSync(path.join(dataDir, 'raw', 'first_party', 'jobboardly.json'), JSON.stringify([{
  id: 1, state: 'published', title: 'Remote Utilization Review RN', company_name: 'Novant Health',
  location_type: 'remote', location_limits: ['US'], arrangement: 'Full-time',
  categories: ['Registered Nurse'], salary_min: 80000, salary_max: 95000,
  salary_schedule: 'yearly', salary_currency: 'USD',
  published_at: iso(now - 864e5), created_at: iso(now - 432e5), expires_at: iso(now + 2592e6),
  imported: true, plain_description: 'x', url: 'https://example.com/1', application_link: 'https://example.com/a1'
}]));

const mock = await mockSearchApi();
const { child: c2, port: p2 } = await startServer({
  SEARCHAPI_API_KEY: 'test-key',
  SEARCHAPI_API_URL: `http://127.0.0.1:${mock.address().port}/api/v1/search`,
  CENSUS_DATA_DIR: dataDir,
  REFRESH_DELAY_MS: '0',
  REFRESH_MAX_PAGES: '1',
  REFRESH_MIN_INTERVAL_SEC: '3600'
});

await test('refresh runs the sweep then analyzes', async () => {
  const started = await call(p2, 'POST', '/api/refresh', {});
  assert.equal(started.status, 202);
  assert.equal(started.json.status, 'running');
  const again = await call(p2, 'POST', '/api/refresh', {});
  assert.equal(again.status, 409);
  let st;
  const deadline = Date.now() + 90000;
  for (;;) {
    st = (await call(p2, 'GET', '/api/refresh')).json;
    if (st.status === 'done' || st.status === 'error') break;
    if (Date.now() > deadline) throw new Error('refresh timed out: ' + JSON.stringify(st));
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(st.status, 'done', st.error || '');
  assert.ok(st.requests > 0);
  assert.ok(st.jobs > 0);
});

await test('jobs serves trimmed rows without descriptions', async () => {
  const { status, json } = await call(p2, 'GET', '/api/jobs');
  assert.equal(status, 200);
  assert.ok(Array.isArray(json) && json.length > 0);
  assert.ok(json.every((c) => !('description' in c)), 'rows must not carry descriptions');
  assert.ok(json.every((c) => c.title && c.url && c.source && c.work));
});

await test('report serves fresh metrics', async () => {
  const { status, json } = await call(p2, 'GET', '/api/report');
  assert.equal(status, 200);
  assert.ok(json.strict.totals.rows > 0);
});

await test('second refresh is rate limited', async () => {
  const { status, json } = await call(p2, 'POST', '/api/refresh', {});
  assert.equal(status, 429);
  assert.ok(json.error.includes('Rate limited'));
});

await test('board_check matches live sweep rows', async () => {
  const { status, json } = await call(p2, 'POST', '/api/tools/board_check', { title: 'Remote Utilization Review RN', employer: 'Novant Health' });
  assert.equal(status, 200);
  assert.equal(json.result.live, true);
  assert.equal(json.result.matched, true);
  assert.equal(json.result.matches[0].source, 'google_jobs');
});

c2.kill();
mock.close();
fs.rmSync(dataDir, { recursive: true, force: true });

await test('frame-ancestors scopes embedding when set', async () => {
  const { child, port } = await startServer({ FRAME_ANCESTORS: 'https://www.nurseremotely.com https://nurseremotely.com' }, serveRoot);
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.headers.get('content-security-policy'), 'frame-ancestors https://www.nurseremotely.com https://nurseremotely.com');
  const api = await fetch(`http://127.0.0.1:${port}/api/status`);
  assert.equal(api.headers.get('content-security-policy'), null);
  child.kill();
  const { child: c2, port: p2 } = await startServer({}, serveRoot);
  const open = await fetch(`http://127.0.0.1:${p2}/`);
  assert.equal(open.headers.get('content-security-policy'), null);
  c2.kill();
});

// ---- CORS stays opt-in ----------------------------------------------------------
await test('CORS absent, reflected, preflight', async () => {
  const { child, port } = await startServer({ ALLOWED_ORIGIN: 'https://example.com' });
  const plain = await fetch(`http://127.0.0.1:${port}/api/status`);
  assert.equal(plain.headers.get('access-control-allow-origin'), null);
  const allowed = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { origin: 'https://example.com' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://example.com');
  const preflight = await fetch(`http://127.0.0.1:${port}/api/tools/board_check`, { method: 'OPTIONS', headers: { origin: 'https://example.com' } });
  assert.equal(preflight.status, 204);
  child.kill();
});

fs.rmSync(serveRoot, { recursive: true, force: true });

console.log(`\n${n} server tests passed`);
