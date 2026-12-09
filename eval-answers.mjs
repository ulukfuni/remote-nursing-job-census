// Pipeline-consistency evals: the files a refresh writes (jobs.json,
// report.json) must agree with an independent recomputation from raw/.
// Offline, deterministic, no keys. Catches stale/missing outputs and
// wiring errors between the collector, analyzer, and server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const { loadRecords, dedupe, fuzzyComponents, windowFilter, computeMetrics, firstPartyMetrics, loadFirstParty } = await import('./analyze.mjs');
const { employerKey, titleKey, stateKey } = await import('./lib.mjs');
const { trimJob, boardCheck } = await import('./tools.mjs');

let n = 0;
function test(name, fn) { fn(); n++; console.log(`ok ${n} - ${name}`); }

// ---- fixture sweep: documented shapes, fixed window ---------------------------
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'census-eval-'));
for (const [engine, file] of [['google_jobs', 'google'], ['indeed_jobs', 'indeed'], ['linkedin_jobs', 'linkedin'], ['ziprecruiter_jobs', 'zip']]) {
  const dir = path.join(dataDir, 'raw', engine, 'remote-registered-nurse');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'fixtures', `${file}.json`), path.join(dir, 'p1.json'));
}
fs.mkdirSync(path.join(dataDir, 'raw', 'first_party'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'fixtures', 'jobboardly.json'), path.join(dataDir, 'raw', 'first_party', 'jobboardly.json'));

const NOW = new Date('2026-12-05T12:00:00.000Z').getTime();
const records = loadRecords(dataDir);
const { kept: inWindow } = windowFilter(records, { now: NOW });
const remoteRows = inWindow.filter((r) => r.work.mode === 'remote');

// Independent strict count: same key formula, separate aggregation path.
const strictKeys = new Set(
  remoteRows.map((r) => `${employerKey(r.employer)}|${titleKey(r.title)}|${stateKey(r.location)}`)
);

// What the server writes after a sweep.
const jobs = records.map(trimJob);
fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify(jobs));
const strict = computeMetrics(records, { mode: 'strict', root: dataDir, now: NOW });
const loose = computeMetrics(records, { mode: 'loose', root: dataDir, now: NOW });
const firstParty = firstPartyMetrics(records, dataDir, { now: NOW, days: 7 });
const report = { strict, loose, first_party: firstParty };
fs.writeFileSync(path.join(dataDir, 'report.json'), JSON.stringify(report));
const readJobs = JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8'));
const readReport = JSON.parse(fs.readFileSync(path.join(dataDir, 'report.json'), 'utf8'));

test('jobs.json carries no descriptions', () => {
  assert.ok(readJobs.length > 0);
  assert.ok(readJobs.every((r) => !('description' in r)), 'descriptions must never be stored');
});

test('every job row is linkable and attributable', () => {
  for (const r of readJobs) {
    assert.ok(r.title, 'title');
    assert.ok(r.url, `url for ${r.title}`);
    assert.ok(r.source, `source for ${r.title}`);
    assert.ok(r.work, `work mode for ${r.title}`);
  }
});

test('jobs.json covers every raw row', () => {
  assert.equal(readJobs.length, records.length);
});

test('report strict counts match independent recomputation', () => {
  assert.equal(readReport.strict.totals.remote_rows, remoteRows.length);
  assert.equal(readReport.strict.totals.remote_jobs, strictKeys.size);
  assert.equal(readReport.strict.totals.remote_jobs, dedupe(remoteRows, 'strict').size);
});

test('report fuzzy count matches second pass', () => {
  const inclusive = inWindow.filter((r) => r.work.mode === 'remote' || r.work.mode === 'likely_remote');
  assert.equal(readReport.strict.broad.fuzzy_jobs, fuzzyComponents(inclusive, 0.75));
});

test('report requests match raw files on disk', () => {
  assert.equal(readReport.strict.requests.pages, 4);
});

test('board RN job matches sweep rows end to end', async () => {
  const board = loadFirstParty(dataDir, { now: NOW });
  assert.ok(board && board.kind === 'jobboardly');
  const prev = process.env.CENSUS_DATA_DIR;
  process.env.CENSUS_DATA_DIR = dataDir; // absolute: used as-is
  try {
    const out = await boardCheck(ROOT, { title: 'Remote Utilization Review RN', employer: 'Novant Health' });
    assert.equal(out.live, true);
    assert.equal(out.matched, true);
    assert.equal(out.matches[0].source, 'google_jobs');
  } finally {
    if (prev === undefined) delete process.env.CENSUS_DATA_DIR;
    else process.env.CENSUS_DATA_DIR = prev;
  }
});

fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${n} eval tests passed`);
