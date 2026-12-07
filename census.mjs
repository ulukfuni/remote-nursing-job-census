#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { QUERIES, ENGINES } from './queries.mjs';
import { search, getApiKey, slugify, shortHash, sleep, sample, writeJson, appendJsonl } from './lib.mjs';

const args = parseArgs(process.argv.slice(2));
const OUT = path.resolve(args.out || '.data');
const DELAY = Number(args.delay ?? 350);
const MAX_PAGES = args['max-pages'] ? Number(args['max-pages']) : null;
const FORCE = Boolean(args.force);
const PLAN = Boolean(args.plan);
const DETAILS = Boolean(args.details);
const DETAIL_CAP = Number(args['detail-cap'] || 50);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const [k, inline] = a.slice(2).split('=');
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}

function buildTasks() {
  const tasks = [];
  for (const q of QUERIES) {
    for (const e of ENGINES) {
      const pages = MAX_PAGES ?? e.maxPages;
      for (let page = 1; page <= pages; page++) {
        tasks.push({
          engine: e.engine,
          query: q.q,
          querySlug: q.slug,
          page,
          baseParams: { engine: e.engine, q: q.q, ...e.params },
          file: path.join(OUT, 'raw', e.engine, q.slug, `p${page}.json`)
        });
      }
    }
  }
  return tasks;
}

function estimate(tasks) {
  const byEngine = {};
  for (const t of tasks) byEngine[t.engine] = (byEngine[t.engine] || 0) + 1;
  const total = tasks.length;
  const cost = (per1000) => `$${((total / 1000) * per1000).toFixed(2)}`;
  console.log(`plan: ${total} requests`);
  for (const [k, v] of Object.entries(byEngine)) console.log(`  ${k}: ${v}`);
  console.log(`estimated spend at $4/1k: ${cost(4)} | at $2/1k: ${cost(2)}`);
  console.log(`hourly ceiling on a 10k plan (20%): 2,000 requests`);
  console.log(`sequence time at ${DELAY}ms/request: ${((total * (DELAY + 1200)) / 60000).toFixed(1)} min (assumes 1.2s/request)`);
}

async function runPage(task, key) {
  if (!FORCE && fs.existsSync(task.file)) return { skipped: true };
  const params = { ...task.baseParams, page: task.page };
  if (task.engine === 'indeed_jobs' || task.engine === 'google_jobs') delete params.page;
  if (task.engine === 'google_jobs' && task.page > 1) params.next_page_token = task.token;
  const { body, ms } = await search(params, { key });
  writeJson(task.file, body);
  appendJsonl(path.join(OUT, 'manifest.jsonl'), {
    engine: task.engine, q: task.query, page: task.page, ms,
    status: body?.search_metadata?.status ?? null,
    total_results: body?.search_information?.total_results ?? null,
    file: path.relative(OUT, task.file),
    fetched_at: new Date().toISOString()
  });
  return { body, ms };
}

async function doctor() {
  const key = getApiKey();
  if (!key) {
    console.error('No key. Put SEARCHAPI_API_KEY in the environment or .env.');
    console.error('  cp .env.example .env  # then add SEARCHAPI_API_KEY');
    process.exit(2);
  }
  const res = await fetch('https://www.searchapi.io/api/v1/me', { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) {
    console.error(`Key check failed: HTTP ${res.status}. ${(await res.text()).slice(0, 200)}`);
    process.exit(res.status === 401 ? 3 : 1);
  }
  const body = await res.json();
  const a = body.account || {};
  const u = body.api_usage || {};
  console.log(`account: ${a.remaining_searches ?? '?'} of ${a.monthly_allowance ?? '?'} searches remaining (${a.current_month_usage ?? '?'} used)`);
  console.log(`hour: ${u.searches_this_hour ?? '?'} / ${u.hourly_rate_limit ?? '?'} requests`);
  estimate(buildTasks());
}

async function sweep() {
  const tasks = buildTasks();
  if (args.doctor) { await doctor(); return; }
  if (PLAN) { estimate(tasks); return; }
  const key = getApiKey();
  if (!key) {
    console.error('Missing SEARCHAPI_API_KEY. Put it in the environment or .env as SEARCHAPI_API_KEY=...');
    process.exit(2);
  }
  let done = 0, skipped = 0, failed = 0, requests = 0;
  for (const task of tasks) {
    if (task.skip) { skipped++; continue; }
    try {
      let result;
      if (task.engine === 'google_jobs' && task.page > 1) {
        const prev = findPrevGoogle(task);
        task.token = prev?.pagination?.next_page_token;
        if (!task.token) { skipped++; continue; }
      }
      result = await runPage(task, key);
      if (result.skipped) { skipped++; continue; }
      requests++;
      done++;
      const n = result.body?.jobs?.length ?? 0;
      const next = task.engine === 'google_jobs'
        ? Boolean(result.body?.pagination?.next_page_token)
        : task.engine === 'linkedin_jobs'
          ? Boolean(result.body?.pagination?.next)
          : task.engine === 'ziprecruiter_jobs'
            ? Boolean(result.body?.pagination?.next)
            : false;
      console.log(`ok ${task.engine} ${task.querySlug} p${task.page} jobs=${n} ${result.ms}ms`);
      if (!next || n === 0) {
        // mark the remaining preplanned pages for this query+engine as done
        for (const t of tasks) if (t.engine === task.engine && t.querySlug === task.querySlug && t.page > task.page) t.skip = true;
      }
      await sleep(DELAY);
    } catch (e) {
      failed++;
      console.error(`FAIL ${task.engine} ${task.querySlug} p${task.page}: ${e.message}`);
      writeJson(path.join(OUT, 'errors', `${task.engine}-${task.querySlug}-p${task.page}.json`), { error: String(e.message), params: task.baseParams, at: new Date().toISOString() });
      if (e instanceof Error && /Invalid API key|401/.test(e.message)) process.exit(3);
      await sleep(Math.min(30_000, 2000 * 2 ** Math.min(failed, 4)));
    }
  }
  console.log(`sweep done: ${done} fetched, ${skipped} skipped, ${failed} failed, ${requests} billed-success candidates`);
  if (DETAILS) await details(key);
}

function findPrevGoogle(task) {
  const prevFile = path.join(OUT, 'raw', 'google_jobs', task.querySlug, `p${task.page - 1}.json`);
  if (!fs.existsSync(prevFile)) return null;
  try { return JSON.parse(fs.readFileSync(prevFile, 'utf8')); } catch { return null; }
}

function loadRaw(engine) {
  const dir = path.join(OUT, 'raw', engine);
  const rows = [];
  if (!fs.existsSync(dir)) return rows;
  for (const query of fs.readdirSync(dir)) {
    const qdir = path.join(dir, query);
    if (!fs.statSync(qdir).isDirectory()) continue;
    for (const f of fs.readdirSync(qdir).filter((x) => x.endsWith('.json')).sort()) {
      try { rows.push({ query, file: path.join(qdir, f), body: JSON.parse(fs.readFileSync(path.join(qdir, f), 'utf8')) }); } catch {}
    }
  }
  return rows;
}

function uniqJobs(engine) {
  const seen = new Map();
  for (const { body, query } of loadRaw(engine)) {
    for (const j of body?.jobs || []) {
      const id = j.job_id;
      if (!id) continue;
      if (!seen.has(id)) seen.set(id, { job: j, queries: new Set() });
      seen.get(id).queries.add(query);
    }
  }
  return [...seen.values()];
}

async function details(key) {
  const plan = [];
  for (const { job } of sample(uniqJobs('linkedin_jobs'), DETAIL_CAP)) {
    plan.push({ engine: 'linkedin_job_details', id: job.job_id, params: { engine: 'linkedin_job_details', job_id: job.job_id } });
  }
  for (const { job } of sample(uniqJobs('ziprecruiter_jobs'), DETAIL_CAP)) {
    plan.push({ engine: 'ziprecruiter_job', id: job.job_id, params: { engine: 'ziprecruiter_job', job_id: job.job_id } });
  }
  for (const { job } of sample(uniqJobs('google_jobs'), DETAIL_CAP)) {
    plan.push({ engine: 'google_jobs_listing', id: job.job_id, params: { engine: 'google_jobs_listing', job_id: job.job_id } });
  }
  console.log(`detail plan: ${plan.length} requests`);
  for (const p of plan) {
    const file = path.join(OUT, 'raw', 'details', p.engine, `${shortHash(p.id)}.json`);
    if (!FORCE && fs.existsSync(file)) continue;
    try {
      const { body } = await search(p.params, { key });
      writeJson(file, body);
      appendJsonl(path.join(OUT, 'manifest.jsonl'), {
        kind: 'detail', engine: p.engine, id: p.id, file: path.relative(OUT, file), fetched_at: new Date().toISOString()
      });
      console.log(`detail ok ${p.engine} ${p.id}`);
    } catch (e) {
      console.error(`detail FAIL ${p.engine} ${p.id}: ${e.message}`);
    }
    await sleep(DELAY);
  }
}

await sweep();
