#!/usr/bin/env node
// Jobs dashboard server. Dependency-free (node:http only).
// One button (POST /api/refresh) runs the full census sweep server-side;
// the SearchApi key stays server-side (env or .env) and is never exposed.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TOOL_DEFS, snapshotStats, salaryStats, boardCheck, budgetStatus, budgetCheck, dataRoot, refreshCaps, refreshEstimate, trimJob } from './tools.mjs';
import { loadFirstParty, loadRecords } from './analyze.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const ROOT = path.resolve(args.root || HERE);
const PORT = Number(args.port ?? process.env.PORT ?? 3000);
const HOST = args.host || process.env.HOST || '127.0.0.1';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '';
const RATE_PER_MIN = Math.max(1, Number(process.env.TOOL_RATE_PER_MIN ?? 30));
const BODY_MAX = 64 * 1024;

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

// ---- per-IP sliding-window rate limit --------------------------------------
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60e3);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > RATE_PER_MIN;
}

// ---- helpers -----------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const FRAME_ANCESTORS = process.env.FRAME_ANCESTORS || '';

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  // Buffers (static files) go out raw; objects are JSON. Never stringify a Buffer.
  const out = Buffer.isBuffer(body) ? body : typeof body === 'string' ? body : JSON.stringify(body);
  const headers = { 'content-type': type, 'content-length': Buffer.byteLength(out), ...extra };
  if (FRAME_ANCESTORS && String(type).startsWith('text/html')) {
    headers['content-security-policy'] = 'frame-ancestors ' + FRAME_ANCESTORS;
  }
  res.writeHead(status, headers);
  res.end(out);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_MAX) {
        reject(Object.assign(new Error('Request body too large'), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function boardKind() {
  try {
    const b = loadFirstParty(dataRoot(ROOT));
    return b ? b.kind : false;
  } catch {
    return false;
  }
}

function serveStatic(reqPath, res) {
  const dist = path.join(ROOT, 'web', 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    send(res, 404, { error: 'Explorer not built. Run `npm --prefix web run build` first.' });
    return;
  }
  let rel = decodeURIComponent(reqPath.slice(1) || 'index.html');
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(dist, rel));
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    send(res, 404, { error: 'Not found' });
    return;
  }
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}

// ---- dispatch ------------------------------------------------------------------
const handlers = {
  snapshot_stats: (a) => snapshotStats(ROOT, a),
  salary_stats: (a) => salaryStats(ROOT, a),
  board_check: (a) => boardCheck(ROOT, a)
};

// ---- refresh: one button, one rate-limited sweep --------------------------------
let refresh = { status: 'idle', startedAt: null, finishedAt: null, requests: null, jobs: null, error: null };

function refreshStatus() {
  const caps = refreshCaps();
  const now = Date.now();
  const nextAllowedInSec = refresh.finishedAt
    ? Math.max(0, Math.ceil((refresh.finishedAt + caps.minIntervalSec * 1000 - now) / 1000))
    : 0;
  return { ...refresh, minIntervalSec: caps.minIntervalSec, nextAllowedInSec };
}

function runChild(script, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: ROOT, env: process.env });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ code: code ?? 1, err: err.slice(-500) }));
    refresh.child = child;
  });
}

function countRawPages(dir) {
  let n = 0;
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.json')) n++;
    }
  };
  try { walk(path.join(dir, 'raw')); } catch { /* no sweep yet */ }
  return n;
}

async function startRefresh() {
  if (!process.env.SEARCHAPI_API_KEY) {
    const err = new Error('SEARCHAPI_API_KEY not configured on this server');
    err.code = 503;
    throw err;
  }
  if (refresh.status === 'running') {
    const err = new Error('A sweep is already running');
    err.code = 409;
    throw err;
  }
  const caps = refreshCaps();
  if (refresh.finishedAt && Date.now() - refresh.finishedAt < caps.minIntervalSec * 1000) {
    const err = new Error(`Rate limited: next sweep in ${refreshStatus().nextAllowedInSec}s`);
    err.code = 429;
    throw err;
  }
  // Charge the worst case up front against the hourly SearchApi budget.
  budgetCheck(refreshEstimate());
  refresh = { status: 'running', startedAt: Date.now(), finishedAt: null, requests: null, jobs: null, error: null, child: null };
  const dir = dataRoot(ROOT);
  const delay = String(caps.delayMs);
  const sweepArgs = ['census.mjs', '--out', dir, '--delay', delay];
  if (caps.maxPages) sweepArgs.push('--max-pages', String(caps.maxPages));
  const timer = setTimeout(() => {
    try { refresh.child?.kill('SIGKILL'); } catch { /* already exited */ }
  }, caps.timeoutMs);
  if (timer.unref) timer.unref();
  (async () => {
    try {
      const sweep = await runChild(sweepArgs[0], sweepArgs.slice(1));
      if (sweep.code !== 0) throw new Error(`census failed: ${sweep.err || 'exit ' + sweep.code}`);
      const analysis = await runChild('analyze.mjs', [dir]);
      if (analysis.code !== 0) throw new Error(`analyze failed: ${analysis.err || 'exit ' + analysis.code}`);
      const records = loadRecords(dir).map(trimJob);
      fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify(records));
      refresh.requests = countRawPages(dir);
      refresh.jobs = records.length;
      refresh.status = 'done';
    } catch (e) {
      refresh.status = 'error';
      refresh.error = e.message || 'Refresh failed';
    } finally {
      clearTimeout(timer);
      refresh.finishedAt = Date.now();
      refresh.child = null;
    }
  })();
  return refreshStatus();
}

function cors(req, res) {
  if (!ALLOWED_ORIGIN) return;
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGIN === '*' || (origin && origin === ALLOWED_ORIGIN)) {
    res.setHeader('access-control-allow-origin', ALLOWED_ORIGIN === '*' ? '*' : origin);
    res.setHeader('vary', 'Origin');
  }
}

async function handleApi(req, res, url) {
  cors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, ALLOWED_ORIGIN ? {
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type'
    } : {});
    res.end();
    return;
  }
  const ip = req.socket.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    send(res, 429, { error: `Rate limit exceeded (${RATE_PER_MIN}/min per IP).` });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/tools') {
    send(res, 200, { tools: TOOL_DEFS });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/snapshot') {
    const file = path.join(ROOT, 'results', 'snapshot-2026-12-05.json');
    if (!fs.existsSync(file)) { send(res, 404, { error: 'Snapshot not found' }); return; }
    send(res, 200, fs.readFileSync(file, 'utf8'));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/status') {
    send(res, 200, {
      snapshot: '2026-12-05',
      key_configured: Boolean(process.env.SEARCHAPI_API_KEY),
      board_live: boardKind(),
      refresh: refreshStatus(),
      budget: budgetStatus(),
      rate_per_min_per_ip: RATE_PER_MIN
    });
    return;
  }
  if (url.pathname === '/api/refresh') {
    if (req.method === 'GET') {
      send(res, 200, refreshStatus());
      return;
    }
    if (req.method === 'POST') {
      try {
        await readBody(req).catch(() => '{}');
        send(res, 202, await startRefresh());
      } catch (e) {
        const status = Number.isInteger(e.code) && e.code >= 400 && e.code < 600 ? e.code : 500;
        send(res, status, { error: e.message || 'Refresh failed' });
      }
      return;
    }
    send(res, 405, { error: 'Method not allowed' });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/jobs') {
    const file = path.join(dataRoot(ROOT), 'jobs.json');
    if (!fs.existsSync(file)) {
      send(res, 404, { error: 'No live sweep yet. POST /api/refresh to run one.' });
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(file, 'utf8'));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/report') {
    const file = path.join(dataRoot(ROOT), 'report.json');
    if (!fs.existsSync(file)) {
      send(res, 404, { error: 'No live sweep yet. POST /api/refresh to run one.' });
      return;
    }
    send(res, 200, fs.readFileSync(file, 'utf8'));
    return;
  }
  const m = url.pathname.match(/^\/api\/tools\/([a-z_]+)$/);
  if (req.method === 'POST' && m) {
    const def = TOOL_DEFS.find((t) => t.name === m[1]);
    if (!def) { send(res, 404, { error: `Unknown tool ${m[1]}` }); return; }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      send(res, e.code === 413 ? 413 : 400, { error: 'Invalid JSON body' });
      return;
    }
    const toolArgs = body?.arguments ?? body ?? {};
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await handlers[def.name](toolArgs);
      send(res, 200, { tool: def.name, result });
    } catch (e) {
      const status = Number.isInteger(e.code) && e.code >= 400 && e.code < 600 ? e.code : 500;
      send(res, status, { error: e.message || 'Tool failed' });
    }
    return;
  }
  send(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'Internal error' });
    });
    return;
  }
  if (req.method !== 'GET') { send(res, 405, { error: 'Method not allowed' }); return; }
  serveStatic(url.pathname, res);
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  console.log(`census-tools listening on http://127.0.0.1:${addr.port} root=${ROOT} key=${process.env.SEARCHAPI_API_KEY ? 'on' : 'off'} board=${boardKind() || 'off'}`);
});
