#!/usr/bin/env node
// Chatbot tool server. Dependency-free (node:http only).
// The SearchApi key stays server-side: set SEARCHAPI_API_KEY in the
// environment or launch with `node --env-file-if-exists=.env server.mjs`.
// Keyed tools answer 503 when no key is configured; snapshot tools always work.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_DEFS, snapshotStats, salaryStats, boardCheck, searchJobs, budgetStatus } from './tools.mjs';
import { dataRoot } from './tools.mjs';
import { loadFirstParty } from './analyze.mjs';
import { ask, llmConfig, complete, completeStream } from './llm.mjs';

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

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(text) });
  res.end(text);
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
async function runLocalTool(name, toolArgs) {
  if (name === 'ask') {
    const err = new Error('Nested ask calls are not allowed');
    err.code = 400;
    throw err;
  }
  const fn = {
    snapshot_stats: (a) => snapshotStats(ROOT, a),
    salary_stats: (a) => salaryStats(ROOT, a),
    board_check: (a) => boardCheck(ROOT, a),
    search_jobs: (a) => searchJobs(a)
  }[name];
  if (!fn) {
    const err = new Error(`Unknown tool ${name}`);
    err.code = 404;
    throw err;
  }
  return fn(toolArgs);
}

const handlers = {
  snapshot_stats: (a) => snapshotStats(ROOT, a),
  salary_stats: (a) => salaryStats(ROOT, a),
  board_check: (a) => boardCheck(ROOT, a),
  search_jobs: (a) => searchJobs(a),
  ask: (a) => ask(a, { toolDefs: TOOL_DEFS, runTool: runLocalTool })
};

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
      llm_configured: Boolean(process.env.LLM_API_KEY || llmConfig().apiKey),
      llm_model: process.env.LLM_API_KEY ? llmConfig().model : null,
      board_live: boardKind(),
      budget: budgetStatus(),
      rate_per_min_per_ip: RATE_PER_MIN
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/tools/ask/stream') {
    let sbody;
    try {
      sbody = JSON.parse(await readBody(req));
    } catch (e) {
      send(res, e.code === 413 ? 413 : 400, { error: 'Invalid JSON body' });
      return;
    }
    const sargs = sbody?.arguments ?? sbody ?? {};
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    const sendEv = (type, data) => {
      try { res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* client gone */ }
    };
    let closed = false;
    req.on('close', () => { closed = true; });
    const cfg = llmConfig();
    sendEv('start', { mode: sargs.mode || 'strict' });
    try {
      const completeWithFallback = async (m) => {
        const onDelta = (text) => { if (!closed) sendEv('delta', { text }); };
        try {
          return await completeStream(m, { fetchImpl: fetch, cfg, onDelta });
        } catch (e) {
          if (e.code === 503 || closed) throw e;
          const r = await complete(m, { cfg });
          onDelta(r.content);
          return r;
        }
      };
      const result = await ask(sargs, {
        toolDefs: TOOL_DEFS,
        runTool: runLocalTool,
        cfg,
        complete: completeWithFallback,
        onEvent: (ev) => { if (!closed && (ev.type === 'tool' || ev.type === 'tool_result')) sendEv(ev.type, ev); }
      });
      if (!closed) sendEv('done', result);
    } catch (e) {
      if (!closed) sendEv('error', { error: e.message || 'Ask failed' });
    }
    res.end();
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
