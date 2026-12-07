#!/usr/bin/env node
// Pull every job (all states) from the Jobboardly Management API.
// Key: JOBBOARDLY_API_KEY in env or .env.
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://api.jobboardly.com/v1';
const OUT = path.resolve(process.argv[2] || '.data/raw/first_party');
const PER = 50;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getKey() {
  if (process.env.JOBBOARDLY_API_KEY) return process.env.JOBBOARDLY_API_KEY.trim();
  const file = process.env.JOBBOARDLY_ENV_FILE || '.env';
  if (!fs.existsSync(file)) return '';
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => /^\s*(?:export\s+)?JOBBOARDLY_API_KEY\s*=/.test(l));
  return line ? line.replace(/^\s*(?:export\s+)?JOBBOARDLY_API_KEY\s*=\s*/, '').trim().replace(/^["']|["']$/g, '') : '';
}

const key = getKey();
if (!key) {
  console.error('Missing JOBBOARDLY_API_KEY (env or .env)');
  process.exit(2);
}

async function fetchPage(page, retries = 3) {
  const url = `${BASE}/jobs?per=${PER}&page=${page}`;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    if (res.ok) return body;
    if ([429, 500, 502, 503, 504].includes(res.status) && attempt < retries) {
      await sleep(1500 * 2 ** attempt);
      continue;
    }
    throw new Error(`Jobboardly ${res.status}: ${typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body).slice(0, 200)}`);
  }
}

fs.mkdirSync(path.join(OUT, 'jobboardly', 'pages'), { recursive: true });
const first = await fetchPage(1);
const totalPages = first.meta.total_pages;
const totalCount = first.meta.total_count;
const jobs = [...first.jobs];
fs.writeFileSync(path.join(OUT, 'jobboardly', 'pages', 'p1.json'), JSON.stringify(first, null, 2));
console.log(`page 1/${totalPages}: ${first.jobs.length} jobs (total ${totalCount})`);

for (let page = 2; page <= totalPages; page++) {
  const body = await fetchPage(page);
  fs.writeFileSync(path.join(OUT, 'jobboardly', 'pages', `p${page}.json`), JSON.stringify(body, null, 2));
  jobs.push(...body.jobs);
  console.log(`page ${page}/${totalPages}: ${body.jobs.length} jobs`);
  await sleep(250);
}

fs.writeFileSync(path.join(OUT, 'jobboardly.json'), JSON.stringify(jobs, null, 2));
const byState = {};
for (const j of jobs) byState[j.state] = (byState[j.state] || 0) + 1;
const excluded = jobs.filter((j) => j.exclude_from_feeds).length;
console.log(`saved ${jobs.length} jobs to ${path.join(OUT, 'jobboardly.json')}`);
console.log('states', JSON.stringify(byState));
console.log('exclude_from_feeds', excluded);
