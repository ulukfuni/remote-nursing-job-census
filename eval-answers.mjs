// Answer evals: scripted mock-LLM cases through the real ask() loop with
// real local tools, plus a grounding checker with negative controls.
// Offline, deterministic, no API keys. Fails the build on ungrounded answers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Offline mocks first: lib.mjs reads SEARCHAPI_API_URL at import time.
process.env.SEARCHAPI_API_KEY = 'test-key';
process.env.TOOL_DELAY_MS = '10';
const mockSearch = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    search_metadata: { status: 'Success', created_at: new Date().toISOString() },
    search_parameters: {},
    jobs: [
      {
        job_id: 'e1', title: 'Remote Utilization Review RN', company_name: 'Novant Health',
        location: 'Charlotte, NC', description: 'Fully remote.',
        detected_extensions: { work_from_home: true, posted_at: '1 day ago', salary: '$80,000 - $95,000 a year' },
        apply_link: 'https://example.com/apply-1'
      }
    ],
    pagination: {}
  }));
});
await new Promise((r) => mockSearch.listen(0, '127.0.0.1', r));
process.env.SEARCHAPI_API_URL = `http://127.0.0.1:${mockSearch.address().port}/api/v1/search`;

const { snapshotStats, salaryStats, boardCheck, searchJobs } = await import('./tools.mjs');
const { ask } = await import('./llm.mjs');

let n = 0;
function test(name, fn) { fn(); n++; console.log(`ok ${n} - ${name}`); }
async function atest(name, fn) { await fn(); n++; console.log(`ok ${n} - ${name}`); }

// ---- grounding checker ------------------------------------------------------
// Every significant number, every URL, and the source label in the answer
// must be backed by the tool outputs the loop actually saw.
export function checkGrounding(answer, outputs) {
  const violations = [];
  const raw = JSON.stringify(outputs);
  const text = raw.replace(/,/g, '').replace(/\$/g, '');
  for (const m of String(answer).matchAll(/\$?(\d[\d,]*)(k)?(%?)/gi)) {
    const digits = m[1].replace(/,/g, '');
    const significant = m[3] === '%' || m[0].includes('$') || m[2] || digits.length >= 3;
    if (!significant) continue;
    const val = m[2] ? String(Number(digits) * 1000) : digits;
    if (!text.includes(val)) violations.push(`number ${m[0]} not grounded in tool output`);
  }
  for (const u of String(answer).match(/https?:\/\/[^\s)>\]]+/g) || []) {
    if (!raw.includes(u)) violations.push(`url ${u} not grounded in tool output`);
  }
  if (!/snapshot|live|20\d\d-\d\d-\d\d/i.test(answer)) {
    violations.push('answer names no source (snapshot/live/date)');
  }
  return { ok: violations.length === 0, violations };
}

function scripted(responses) {
  let i = 0;
  return async () => {
    if (i >= responses.length) throw new Error('mock LLM script exhausted');
    return responses[i++];
  };
}

const runTool = async (name, args) => ({
  snapshot_stats: (a) => snapshotStats(ROOT, a),
  salary_stats: (a) => salaryStats(ROOT, a),
  board_check: (a) => boardCheck(ROOT, a),
  search_jobs: (a) => searchJobs(a)
}[name](args));

// ---- checker unit tests (negative controls) -----------------------------------
test('checker passes a grounded answer', () => {
  const r = checkGrounding('484 strict remote postings (snapshot 2026-12-05).', [{ jobs: 484, snapshot: '2026-12-05T00:00:00Z' }]);
  assert.deepEqual(r, { ok: true, violations: [] });
});

test('checker rejects an invented count', () => {
  const r = checkGrounding('There are 999 jobs (snapshot 2026-12-05).', [{ jobs: 484 }]);
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('999')));
});

test('checker rejects an invented link', () => {
  const r = checkGrounding('Apply at https://evil.example/x (snapshot).', [{ jobs: 1 }]);
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('https://evil.example/x')));
});

test('checker rejects an unlabeled answer', () => {
  const r = checkGrounding('484 postings.', [{ jobs: 484 }]);
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('source')));
});

test('checker ignores small generic numbers', () => {
  const r = checkGrounding('Top 3 employers (snapshot).', [{ jobs: 484 }]);
  assert.equal(r.ok, true);
});

// ---- loop integration cases ---------------------------------------------------
const collected = [];
const recordingRunTool = async (name, args) => {
  const result = await runTool(name, args);
  collected.push({ tool: name, result });
  return result;
};

await atest('eval: headline count is grounded', async () => {
  collected.length = 0;
  const complete = scripted([
    { content: '', toolCalls: [{ id: '1', name: 'snapshot_stats', args: { mode: 'strict' } }] },
    { content: '484 strict remote postings (snapshot 2026-12-05).', toolCalls: [] }
  ]);
  const out = await ask({ question: 'how many strict postings?' }, {
    toolDefs: [{ name: 'snapshot_stats' }], runTool: recordingRunTool, complete
  });
  assert.equal(collected.length, 1);
  const check = checkGrounding(out.answer, collected.map((c) => c.result));
  assert.deepEqual(check.violations, [], check.violations.join('; '));
  assert.equal(check.ok, true);
});

await atest('eval: pay claim is grounded', async () => {
  collected.length = 0;
  const complete = scripted([
    { content: '', toolCalls: [{ id: '1', name: 'salary_stats', args: { mode: 'strict' } }] },
    { content: 'Indeed discloses 97% with median $88,400 (snapshot 2026-12-05).', toolCalls: [] }
  ]);
  const out = await ask({ question: 'which engine discloses pay best?' }, {
    toolDefs: [{ name: 'salary_stats' }], runTool: recordingRunTool, complete
  });
  const check = checkGrounding(out.answer, collected.map((c) => c.result));
  assert.deepEqual(check.violations, [], check.violations.join('; '));
});

await atest('eval: live recommendation links a real card', async () => {
  collected.length = 0;
  const complete = scripted([
    { content: '', toolCalls: [{ id: '1', name: 'search_jobs', args: { q: 'remote rn' } }] },
    { content: 'Live: Remote Utilization Review RN — https://example.com/apply-1 (live).', toolCalls: [] }
  ]);
  const out = await ask({ question: 'search live remote rn jobs' }, {
    toolDefs: [{ name: 'search_jobs' }], runTool: recordingRunTool, complete
  });
  assert.ok(out.searches >= 1);
  const check = checkGrounding(out.answer, collected.map((c) => c.result));
  assert.deepEqual(check.violations, [], check.violations.join('; '));
});

await atest('eval: board verdict matches live data', async () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'census-eval-'));
  fs.mkdirSync(path.join(dataDir, 'raw', 'first_party'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'raw', 'google_jobs', 'remote-registered-nurse'), { recursive: true });
  const board = [{
    id: 1, state: 'published', title: 'Remote Utilization Review RN', company_name: 'Novant Health',
    location_type: 'remote', location_limits: ['US'], arrangement: 'Full-time',
    categories: ['Registered Nurse'], salary_min: 80000, salary_max: 95000,
    salary_schedule: 'yearly', salary_currency: 'USD',
    published_at: iso(now - 864e5), created_at: iso(now - 432e5), expires_at: iso(now + 2592e6),
    imported: true, plain_description: 'x', url: 'https://example.com/1', application_link: 'https://example.com/a1'
  }];
  fs.writeFileSync(path.join(dataDir, 'raw', 'first_party', 'jobboardly.json'), JSON.stringify(board));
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
  const prev = process.env.CENSUS_DATA_DIR;
  process.env.CENSUS_DATA_DIR = dataDir;
  try {
    collected.length = 0;
    const complete = scripted([
      { content: '', toolCalls: [{ id: '1', name: 'board_check', args: { title: 'Remote Utilization Review RN', employer: 'Novant Health' } }] },
      { content: 'Surfaced: matched Novant Health on google_jobs (live).', toolCalls: [] }
    ]);
    const out = await ask({ question: 'was this board job surfaced?' }, {
      toolDefs: [{ name: 'board_check' }], runTool: recordingRunTool, complete
    });
    assert.equal(collected[0].result.matched, true);
    const check = checkGrounding(out.answer, collected.map((c) => c.result));
    assert.deepEqual(check.violations, [], check.violations.join('; '));
  } finally {
    if (prev === undefined) delete process.env.CENSUS_DATA_DIR;
    else process.env.CENSUS_DATA_DIR = prev;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

mockSearch.close();
console.log(`\n${n} eval tests passed`);
