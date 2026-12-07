#!/usr/bin/env node
// Offline pipeline demo: builds a tiny raw tree from fixtures/ and runs the analyzer.
// No API keys, no network. The output is a pipeline check, not the published snapshot.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'census-demo-'));
const fixtures = [
  ['google_jobs', 'google.json'],
  ['indeed_jobs', 'indeed.json'],
  ['linkedin_jobs', 'linkedin.json'],
  ['ziprecruiter_jobs', 'zip.json']
];

for (const [engine, file] of fixtures) {
  const dir = path.join(root, 'raw', engine, 'remote-registered-nurse');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join('fixtures', file), path.join(dir, 'p1.json'));
}

const run = spawnSync(process.execPath, ['analyze.mjs', root], { stdio: 'inherit' });
if (run.status !== 0) process.exit(run.status ?? 1);

fs.copyFileSync(path.join(root, 'report.md'), 'demo-report.md');
console.log('wrote demo-report.md (fixture data, not the published snapshot)');
fs.rmSync(root, { recursive: true, force: true });
