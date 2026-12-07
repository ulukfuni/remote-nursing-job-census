#!/usr/bin/env node
// One direct request to the Nurse Remotely (Jobboardly) public feed.
// Not a SearchApi request; it is the first-party comparison source.
import fs from 'node:fs';
import path from 'node:path';

const url = 'https://www.nurseremotely.com/jobs.json';
const out = process.argv[2] || '.data/raw/first_party/nurseremotely.json';

const res = await fetch(url, { headers: { 'user-agent': 'remote-nursing-census/1.0' } });
if (!res.ok) throw new Error(`board feed ${res.status}`);
const jobs = await res.json();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(jobs));
console.log(`saved ${jobs.length} board jobs to ${out}`);
