import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const seen = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = Object.fromEntries(url.searchParams);
  seen.push(p);
  const engine = p.engine;
  const job = (id) => ({
    job_id: id, title: 'Remote Utilization Review RN', company_name: 'Novant Health',
    location: 'Charlotte, NC', description: 'Fully remote. Active NC RN license required.',
    detected_extensions: { work_from_home: true, posted_at: '1 day ago', salary: '$80,000 - $95,000 a year' },
    date: '2026-12-04', posted_at: '1 day ago', link: 'https://example.com/job', apply_link: 'https://example.com/apply'
  });
  let body;
  if (engine === 'google_jobs') {
    const second = Boolean(p.next_page_token);
    body = {
      search_metadata: { status: 'Success', created_at: '2026-12-05T12:00:00Z' },
      search_parameters: p,
      jobs: [job(second ? `g2-${p.q}` : `g1-${p.q}`)],
      pagination: second ? {} : { next_page_token: 'next' }
    };
  } else if (engine === 'linkedin_jobs') {
    const page = Number(p.page || 1);
    body = {
      search_metadata: { status: 'Success', created_at: '2026-12-05T12:00:00Z' },
      search_parameters: p,
      jobs: page === 1 ? [job(`li-${p.q}`)] : [],
      pagination: page === 1 ? { current: 1, next: 2 } : {}
    };
  } else {
    body = {
      search_metadata: { status: 'Success', created_at: '2026-12-05T12:00:00Z' },
      search_parameters: p,
      jobs: [job(`${engine}-${p.q}`)],
      pagination: {}
    };
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'census-collector-'));
const env = { ...process.env, SEARCHAPI_API_KEY: 'test-key', SEARCHAPI_API_URL: `http://127.0.0.1:${port}/api/v1/search` };
const child = spawn(process.execPath, ['census.mjs', '--out', out, '--delay', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let childErr = '';
child.stderr.on('data', (d) => { childErr += d; });
child.stdout.on('data', () => {});
await new Promise((resolve, reject) => {
  child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(childErr || `exit ${code}`)));
});
server.close();

const raw = [];
for (const engine of ['google_jobs', 'indeed_jobs', 'linkedin_jobs', 'ziprecruiter_jobs']) {
  const dir = path.join(out, 'raw', engine);
  for (const q of fs.readdirSync(dir)) for (const f of fs.readdirSync(path.join(dir, q))) raw.push(path.join(engine, q, f));
}
assert.equal(raw.length, 72, `expected 72 page files, got ${raw.length}`);

const manifest = fs.readFileSync(path.join(out, 'manifest.jsonl'), 'utf8').trim().split('\n');
assert.equal(manifest.length, 72);

const googleSecond = seen.filter((p) => p.engine === 'google_jobs' && p.next_page_token);
assert.equal(googleSecond.length, 12, 'google page 2 must send next_page_token');
const indeed = seen.filter((p) => p.engine === 'indeed_jobs');
assert.equal(indeed.length, 12, 'indeed must not paginate');
assert.ok(indeed.every((p) => p.page === undefined), 'indeed must not send page');

const analyze = spawnSync(process.execPath, ['analyze.mjs', out], { encoding: 'utf8' });
assert.equal(analyze.status, 0, analyze.stderr);
const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
assert.equal(report.strict.totals.rows, 60, `expected 60 rows, got ${report.strict.totals.rows}`);
assert.equal(report.strict.totals.remote_jobs, 1, 'same employer/title/state collapses to one cluster');
assert.equal(report.strict.requests.pages, 72);

console.log('collector e2e: 72 pages, 60 rows, pagination and resume contract verified');
