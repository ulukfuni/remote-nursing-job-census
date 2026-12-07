import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadFirstParty, firstPartyMetrics, fuzzyComponents } from './analyze.mjs';

let n = 0;
function test(name, fn) { fn(); n++; console.log(`ok ${n} - ${name}`); }

const FIXED_NOW = new Date('2026-12-05T12:00:00.000Z').getTime();
const DAYS = 7;
const CUTOFF = FIXED_NOW - DAYS * 864e5;

// helper to create temp root with optional admin/public fixtures
function makeRoot({ admin = null, feed = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'census-fp-'));
  const dir = path.join(root, 'raw', 'first_party');
  fs.mkdirSync(dir, { recursive: true });
  if (admin) fs.writeFileSync(path.join(dir, 'jobboardly.json'), JSON.stringify(admin));
  if (feed) fs.writeFileSync(path.join(dir, 'nurseremotely.json'), JSON.stringify(feed));
  return root;
}

const adminFixture = JSON.parse(fs.readFileSync('fixtures/jobboardly.json', 'utf8'));
const publicFixture = JSON.parse(fs.readFileSync('fixtures/nurseremotely.json', 'utf8'));

// ---------- loadFirstParty: admin shape ----------
{
  const root = makeRoot({ admin: adminFixture });
  const board = loadFirstParty(root, { now: FIXED_NOW, days: DAYS });

  test('loadFirstParty: admin kind and feed length', () => {
    assert.equal(board.kind, 'jobboardly');
    assert.equal(board.feed.length, 6);
  });

  test('loadFirstParty: active filters draft and expired', () => {
    // 101,102,103,106 are published and not expired; 104 draft, 105 expired
    assert.equal(board.active.length, 4);
    assert.ok(board.active.every((j) => j.state === 'published'));
    assert.ok(board.active.every((j) => !j.expires_at || new Date(j.expires_at).getTime() > FIXED_NOW));
  });

  test('loadFirstParty: recent filters to 7-day window', () => {
    // 101,102,103 within window; 106 older, 104 draft, 105 expired
    assert.equal(board.recent.length, 3);
    assert.equal(board.records.length, 3);
    const ids = board.records.map((r) => r.source_id).sort();
    assert.deepEqual(ids, ['101', '102', '103']);
  });

  test('loadFirstParty: admin categories as strings', () => {
    const r101 = board.records.find((r) => r.source_id === '101');
    assert.deepEqual(r101.categories, ['Registered Nurse', 'Utilization Review']);
  });

  test('loadFirstParty: admin salary_min/max/schedule annualized', () => {
    const r101 = board.records.find((r) => r.source_id === '101');
    assert.equal(r101.salary.min, 80000);
    assert.equal(r101.salary.max, 95000);
    assert.equal(r101.salary.period, 'yearly');
    assert.equal(r101.salary.annual_min, 80000);
    assert.equal(r101.salary.annual_max, 95000);
    assert.match(r101.salary_text, /\$80,000/);
  });

  test('loadFirstParty: strips html from description', () => {
    const r101 = board.records.find((r) => r.source_id === '101');
    assert.equal(r101.description, 'Remote nursing utilization review role.');
    assert.ok(!r101.description.includes('<p>'));
  });

  test('loadFirstParty: location US detection and remote flag', () => {
    const r101 = board.records.find((r) => r.source_id === '101');
    assert.equal(r101.location.country, 'US');
    assert.equal(r101.remote_flag, true);
    assert.equal(r101.is_hybrid, false);
  });

  test('loadFirstParty: prefers admin when both present', () => {
    const root2 = makeRoot({ admin: adminFixture, feed: publicFixture });
    const b2 = loadFirstParty(root2, { now: FIXED_NOW, days: DAYS });
    assert.equal(b2.kind, 'jobboardly');
    fs.rmSync(root2, { recursive: true, force: true });
  });

  fs.rmSync(root, { recursive: true, force: true });
}

// ---------- loadFirstParty: public feed shape ----------
{
  const root = makeRoot({ feed: publicFixture });
  const board = loadFirstParty(root, { now: FIXED_NOW, days: DAYS });

  test('loadFirstParty: public feed kind and parsing', () => {
    assert.equal(board.kind, 'public_feed');
    assert.equal(board.feed.length, 3);
    assert.equal(board.records.length, 3);
  });

  test('loadFirstParty: public categories as objects', () => {
    const r = board.records.find((r) => r.title === 'Remote Utilization Review RN');
    assert.deepEqual(r.categories, ['Registered Nurse', 'Utilization Review']);
  });

  test('loadFirstParty: public salary in cents converted to dollars', () => {
    const r = board.records.find((r) => r.title === 'Remote Utilization Review RN');
    assert.equal(r.salary.min, 80000);
    assert.equal(r.salary.max, 95000);
    assert.equal(r.salary.period, 'yearly');
    assert.equal(r.salary.annual_min, 80000);
    assert.equal(r.salary.currency, 'USD');
  });

  test('loadFirstParty: public company.name maps to employer', () => {
    const r = board.records.find((r) => r.title === 'Remote Utilization Review RN');
    assert.equal(r.employer, 'Novant Health');
  });

  test('loadFirstParty: public strips html description', () => {
    const r = board.records.find((r) => r.title === 'Remote Utilization Review RN');
    assert.equal(r.description, 'Remote nursing utilization review role.');
  });

  test('loadFirstParty: returns null when no files', () => {
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'census-empty-'));
    assert.equal(loadFirstParty(emptyRoot, { now: FIXED_NOW, days: DAYS }), null);
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  });

  fs.rmSync(root, { recursive: true, force: true });
}

// ---------- firstPartyMetrics ----------
{
  // Use admin fixture for metrics; create synthetic apiRecords
  const root = makeRoot({ admin: adminFixture });

  // apiRecords: two entries, one matches Novant Health RN, other is unrelated
  const apiRecords = [
    {
      employer: 'Novant Health, Inc.',
      title: 'Remote Utilization Review RN',
      work: { mode: 'remote' },
      location: { state: 'NC', city: 'Charlotte', country: 'US' },
      posted_at: '2026-12-03T11:00:00.000Z',
      fetched_at: '2026-12-05T12:00:00.000Z',
      source: 'linkedin_jobs',
    },
    {
      employer: 'Unrelated Health',
      title: 'Remote Case Manager RN',
      work: { mode: 'remote' },
      location: { state: 'TX', city: 'Austin', country: 'US' },
      posted_at: '2026-12-02T10:00:00.000Z',
      fetched_at: '2026-12-05T12:00:00.000Z',
      source: 'indeed_jobs',
    },
  ];

  const m = firstPartyMetrics(apiRecords, root, { now: FIXED_NOW, days: DAYS });

  test('firstPartyMetrics: rn/np split', () => {
    // admin recent has 2 RN (101,102) + 1 NP (103)
    assert.equal(m.rn_in_window, 2);
    assert.equal(m.np_in_window, 1);
    assert.equal(m.in_window, 3);
  });

  test('firstPartyMetrics: state counts and draft_pending', () => {
    // feed has 5 published, 1 draft
    assert.deepEqual(m.state_counts, { published: 5, draft: 1 });
    assert.equal(m.draft_pending, 1);
  });

  test('firstPartyMetrics: imported vs direct', () => {
    // recent: 101 imported true, 102 false, 103 true => imported 2, direct 1
    assert.equal(m.imported, 2);
    assert.equal(m.direct, 1);
  });

  test('firstPartyMetrics: publish lag median -2.5 days', () => {
    // 101: -2.5, 102: -2.5, 103: -2.5 => median -2.5
    assert.equal(m.publish_lag_median, -2.5);
  });

  test('firstPartyMetrics: matched/unmatched via employer+title Jaccard >=0.7', () => {
    // Only Novant Health matches; Included Health board job title "Telehealth Registered Nurse" vs api "Remote Case Manager RN" Jaccard <0.7 => no match
    assert.equal(m.matched, 1);
    assert.equal(m.unmatched, 1);
    assert.equal(m.matched_pct, 50);
    assert.equal(m.unmatched_pct, 50);
  });

  test('firstPartyMetrics: by_source counts overlapping', () => {
    assert.equal(m.by_source['linkedin_jobs'], 1);
  });

  test('firstPartyMetrics: salary disclosure and median', () => {
    // RN jobs: 101 80-95k, 102 70-85k => midpoints 87500, 77500 => median ~82500
    assert.equal(m.salary_disclosed, 2);
    assert.equal(m.salary_disclosure_pct, 100);
    assert.equal(m.median_annual_usd, 82500);
  });

  test('firstPartyMetrics: returns null when no board file', () => {
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'census-empty2-'));
    assert.equal(firstPartyMetrics(apiRecords, emptyRoot, { now: FIXED_NOW, days: DAYS }), null);
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  });

  fs.rmSync(root, { recursive: true, force: true });
}

// ---------- fuzzyComponents ----------
{
  test('fuzzyComponents: merges same employer + Jaccard >=0.75 + compatible location', () => {
    const recs = [
      { employer: 'Novant Health, Inc.', title: 'Remote Utilization Review RN', location: { state: 'NC', city: 'Charlotte' } },
      { employer: 'Novant Health', title: 'Utilization Review Registered Nurse', location: { state: 'NC', city: 'Charlotte' } },
    ];
    // Title normalization: both become "utilization review registered nurse" => Jaccard 1.0, same employer key, same state/city => merge => 1 component
    assert.equal(fuzzyComponents(recs, 0.75), 1);
  });

  test('fuzzyComponents: does not merge different states', () => {
    const recs = [
      { employer: 'Novant Health', title: 'Remote Utilization Review RN', location: { state: 'NC', city: 'Charlotte' } },
      { employer: 'Novant Health', title: 'Remote Utilization Review RN', location: { state: 'TX', city: 'Charlotte' } },
    ];
    assert.equal(fuzzyComponents(recs, 0.75), 2);
  });

  test('fuzzyComponents: merges when one location missing', () => {
    const recs = [
      { employer: 'Novant Health', title: 'Remote Utilization Review RN', location: { state: 'NC', city: '' } },
      { employer: 'Novant Health', title: 'Utilization Review Registered Nurse', location: { state: '', city: '' } },
    ];
    assert.equal(fuzzyComponents(recs, 0.75), 1);
  });

  test('fuzzyComponents: does not merge different cities', () => {
    const recs = [
      { employer: 'Novant Health', title: 'Remote Utilization Review RN', location: { state: 'NC', city: 'Charlotte' } },
      { employer: 'Novant Health', title: 'Remote Utilization Review RN', location: { state: 'NC', city: 'Raleigh' } },
    ];
    assert.equal(fuzzyComponents(recs, 0.75), 2);
  });

  test('fuzzyComponents: does not merge low Jaccard', () => {
    const recs = [
      { employer: 'Novant Health', title: 'Remote Utilization Review RN', location: { state: 'NC', city: 'Charlotte' } },
      { employer: 'Novant Health', title: 'Telehealth Registered Nurse', location: { state: 'NC', city: 'Charlotte' } },
    ];
    // "utilization review registered nurse" vs "telehealth registered nurse" Jaccard ~0.33 => not merge
    assert.equal(fuzzyComponents(recs, 0.75), 2);
  });

  test('fuzzyComponents: does not merge different employers', () => {
    const recs = [
      { employer: 'Novant Health', title: 'Remote Utilization Review RN', location: { state: 'NC', city: 'Charlotte' } },
      { employer: 'Atrium Health', title: 'Remote Utilization Review RN', location: { state: 'NC', city: 'Charlotte' } },
    ];
    assert.equal(fuzzyComponents(recs, 0.75), 2);
  });

  test('fuzzyComponents: threshold boundary 0.75', () => {
    // Title tokens after normalization: create pair with Jaccard exactly 0.75
    // Need 3 of 4 tokens overlap: Jaccard 3/(4+4-3)=3/5=0.6 not 0.75. Use 3/ (3+4-3)=3/4=0.75
    // "remote utilization review rn" normalizes to 3 tokens? Let's actually test using function: titleKey -> check.
    // Simpler: use titles that we know produce 0.75: "A B C" vs "A B C D" Jaccard 0.75? tokens 3 vs 4 overlap 3 => 3/4=0.75.
    // Construct via raw titles that normalize to those tokens.
    const recs = [
      { employer: 'Test Health', title: 'A B C', location: { state: 'NC', city: '' } },
      { employer: 'Test Health', title: 'A B C D', location: { state: 'NC', city: '' } },
    ];
    assert.equal(fuzzyComponents(recs, 0.75), 1);
    assert.equal(fuzzyComponents(recs, 0.76), 2);
  });
}

console.log(`\n${n} tests passed`);
