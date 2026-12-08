#!/usr/bin/env node
// Copies the committed snapshot(s) into web/public/data so the explorer
// always renders the published numbers. No .data/, no secrets, no network.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const dest = path.resolve(here, '..', 'public', 'data');
fs.mkdirSync(dest, { recursive: true });

const files = fs.readdirSync(path.join(root, 'results')).filter((f) => f.endsWith('.json'));
if (!files.length) {
  console.error('sync-data: no results/*.json found');
  process.exit(1);
}
for (const f of files) {
  fs.copyFileSync(path.join(root, 'results', f), path.join(dest, f));
  console.log(`sync-data: results/${f} -> web/public/data/${f}`);
}
