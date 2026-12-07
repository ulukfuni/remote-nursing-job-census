import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMoneyText, employerKey, titleKey, workMode, parseLocation, annualize, getApiKey } from './lib.mjs';
import { loadRecords, computeMetrics, dedupe } from './analyze.mjs';

let n = 0;
function test(name, fn) { fn(); n++; console.log(`ok ${n} - ${name}`); }

test('money: yearly range', () => {
  const m = parseMoneyText('$120,000 - $150,000 a year');
  assert.equal(m.min, 120000); assert.equal(m.max, 150000); assert.equal(m.period, 'yearly'); assert.equal(m.currency, 'USD');
});

test('money: hourly range annualizes', () => {
  const m = parseMoneyText('$54.00/hr - $84.00/hr');
  assert.equal(m.min, 54); assert.equal(m.max, 84); assert.equal(m.period, 'hourly');
  assert.equal(m.annual_min, 112320); assert.equal(m.annual_max, 174720);
});

test('money: pound', () => {
  const m = parseMoneyText('£58,000 a year');
  assert.equal(m.currency, 'GBP'); assert.equal(m.annual_min, 58000);
});

test('money: K suffix', () => {
  const m = parseMoneyText('$80K–$95K a year');
  assert.equal(m.min, 80000); assert.equal(m.max, 95000);
});

test('employer key strips legal and generic words', () => {
  assert.equal(employerKey('Novant Health, Inc.'), 'novant');
  assert.equal(employerKey('Novant Health'), 'novant');
  assert.equal(employerKey('Atrium Health & Wellness LLC'), 'atrium wellness');
});

test('title key normalizes RN and drops remote/shift noise', () => {
  assert.equal(titleKey('Remote Utilization Review RN'), 'utilization review registered nurse');
  assert.equal(titleKey('Registered Nurse (Remote) - Utilization Review'), 'registered nurse utilization review');
  assert.equal(titleKey('RN Case Manager - Day Shift'), 'registered nurse case manager');
});

test('location parsing', () => {
  assert.deepEqual(parseLocation('Charlotte, NC'), { raw: 'Charlotte, NC', city: 'Charlotte', state: 'NC', country: 'US' });
  assert.equal(parseLocation('Remote').state, null);
  assert.equal(parseLocation('Remote in Charlotte, NC').city, 'Charlotte');
});

test('work mode prefers explicit negative text over flag', () => {
  assert.equal(workMode({ title: 'RN', description: 'on-site only', remote_flag: true }).mode, 'on_site');
  assert.equal(workMode({ title: 'RN', description: '', remote_flag: true }).mode, 'remote');
  assert.equal(workMode({ title: 'Remote RN', description: '' }).mode, 'remote');
  assert.equal(workMode({ title: 'RN', description: '' }).mode, 'unknown');
});

test('key file accepts export and comments', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'census-key-')), 'searchapi.env');
  fs.writeFileSync(f, '# comment\nexport SEARCHAPI_API_KEY="abc123"\n');
  const old = process.env.SEARCHAPI_ENV_FILE;
  process.env.SEARCHAPI_ENV_FILE = f;
  const oldKey = process.env.SEARCHAPI_API_KEY;
  delete process.env.SEARCHAPI_API_KEY;
  assert.equal(getApiKey(), 'abc123');
  if (old) process.env.SEARCHAPI_ENV_FILE = old; else delete process.env.SEARCHAPI_ENV_FILE;
  if (oldKey) process.env.SEARCHAPI_API_KEY = oldKey;
});

test('annualize', () => {
  assert.deepEqual(annualize(40, 50, 'hourly'), { annual_min: 83200, annual_max: 104000 });
  assert.deepEqual(annualize(5000, 6000, 'monthly'), { annual_min: 60000, annual_max: 72000 });
});

// integration: build a raw tree from the documented fixtures
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'census-test-'));
for (const [engine, file] of [['google_jobs', 'google'], ['indeed_jobs', 'indeed'], ['linkedin_jobs', 'linkedin'], ['ziprecruiter_jobs', 'zip']]) {
  const dir = path.join(root, 'raw', engine, 'remote-registered-nurse');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join('fixtures', `${file}.json`), path.join(dir, 'p1.json'));
}

const records = loadRecords(root);
const strict = computeMetrics(records, { mode: 'strict' });

test('loads every fixture row', () => assert.equal(records.length, 5));
test('filters remote rows', () => assert.equal(strict.totals.remote_rows, 4));
test('merges the same job across google and zip', () => {
  assert.equal(strict.totals.remote_jobs, 3);
  assert.equal(strict.totals.clusters_by_source_count['2'], 1);
});
test('counts source-unique jobs', () => {
  assert.equal(strict.totals.source_unique.indeed_jobs, 1);
  assert.equal(strict.totals.source_unique.linkedin_jobs, 1);
  assert.equal(strict.totals.source_unique.google_jobs, 0);
});
test('computes pay disclosure and median', () => {
  assert.equal(strict.per_source.google_jobs.salary_disclosure_pct, 100);
  assert.equal(strict.per_source.ziprecruiter_jobs.salary_disclosure_pct, 100);
  assert.equal(strict.per_source.linkedin_jobs.salary_disclosure_pct, 0);
  assert.ok(strict.totals.median_annual_usd >= 80000);
});
test('loose dedupe is not smaller than strict in this fixture', () => {
  const loose = computeMetrics(records, { mode: 'loose' });
  assert.ok(loose.totals.remote_jobs <= strict.totals.remote_jobs);
});

console.log(`\n${n} tests passed`);
