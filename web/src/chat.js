// Guided chat panel: rule-based router -> /api/tools/* -> templated answers.
// Snapshot tools work on any static host; search_jobs needs `npm run serve`.
import { routeQuery } from './assistant.js';

const $ = (id) => document.getElementById(id);
const API = '/api/tools';
let llmOn = false;
const history = []; // last exchanges, sent back for follow-ups
function remember(role, content) {
  history.push({ role, content: String(content).slice(0, 300) });
  while (history.length > 6) history.shift();
}
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
const money = (n) => (n == null ? '—' : '$' + Number(n).toLocaleString('en-US'));

function mode() {
  return $('mode-broad')?.classList.contains('active') ? 'broad' : 'strict';
}

function bubble(who, badge) {
  const div = document.createElement('div');
  div.className = 'msg ' + who;
  if (badge) {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = badge;
    div.append(b);
  }
  const body = document.createElement('div');
  body.className = 'body';
  div.append(body);
  $('thread').append(div);
  div.scrollIntoView({ block: 'nearest' });
  return body;
}

function say(text, badge) {
  const body = bubble('bot', badge || 'snapshot 2026-12-05');
  body.textContent = text;
}

async function callTool(name, toolArgs) {
  let res;
  try {
    res = await fetch(`${API}/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(toolArgs)
    });
  } catch {
    throw { hint: 'Tool server not reachable. Run `npm run serve`, then rebuild or use `npm run explorer`.' };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 503) throw { hint: 'Live search needs SEARCHAPI_API_KEY on the server. Snapshot answers still work.' };
    if (res.status === 429) throw { hint: data.error || 'Budget or rate limit hit — try again later.' };
    throw { hint: data.error || `Tool failed (HTTP ${res.status}).` };
  }
  return data.result;
}

function renderSnapshot(r) {
  const lines = [
    `${fmt(r.jobs)} unique postings from ${fmt(r.rows)} rows (${r.mode}).`,
    `In-window rows: ${fmt(r.in_window)} · undated excluded: ${fmt(r.undated)} · older: ${fmt(r.older_excluded)}.`,
    'Top states: ' + r.top_states.slice(0, 5).map(([s, n]) => `${s} ${fmt(n)}`).join(' · ') + '.',
    'Top employers: ' + r.top_employers.slice(0, 3).map(([e, n]) => `${e} ${fmt(n)}`).join(' · ') + '.'
  ];
  say(lines.join('\n'), `snapshot 2026-12-05 · ${r.mode}`);
  $('chat-status').textContent = `Snapshot ${String(r.snapshot).slice(0, 10)} · ${r.mode} · 0 live requests`;
}

function renderSalary(r) {
  const table = document.createElement('table');
  table.className = 'mini';
  const rows = Object.entries(r.per_source).map(
    ([e, s]) => `<tr><td><code>${e}</code></td><td>${s.salary_disclosure_pct}%</td><td>${money(s.median_annual_usd)}</td></tr>`
  );
  table.innerHTML = `<thead><tr><th>Source</th><th>Disclosed</th><th>Median</th></tr></thead><tbody>${rows.join('')}</tbody>`;
  const body = bubble('bot', 'snapshot 2026-12-05');
  const p = document.createElement('p');
  p.textContent = r.note;
  body.append(p, table);
}

function renderSearch(r) {
  const body = bubble('bot', `live · ${r.requests} request${r.requests === 1 ? '' : 's'}`);
  const p = document.createElement('p');
  p.textContent = r.cards.length
    ? `${r.cards.length} live result${r.cards.length === 1 ? '' : 's'} for “${r.q}”. Links go to the original postings.`
    : `No live results for “${r.q}”. Try fewer words or another engine.`;
  body.append(p);
  const grid = document.createElement('div');
  grid.className = 'cards';
  for (const c of r.cards.slice(0, 12)) {
    const a = document.createElement('a');
    a.className = 'card';
    a.href = c.url || '#';
    a.rel = 'noopener';
    a.target = '_blank';
    const h = document.createElement('strong');
    h.textContent = c.title;
    const sub = document.createElement('span');
    sub.textContent = [c.employer, [c.city, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = [c.work, c.salary_text, c.posted_text].filter(Boolean).join(' · ');
    a.append(h, sub, meta);
    grid.append(a);
  }
  body.append(grid);
  if (r.cards.length > 12) {
    const more = document.createElement('p');
    more.textContent = `+ ${r.cards.length - 12} more (same query via API).`;
    body.append(more);
  }
  $('chat-status').textContent = `Live SearchApi · ${r.requests} request(s) this answer`;
}

function renderBoard(r) {
  if (!r.live) {
    say(`Board snapshot: ${fmt(r.rn_in_window)} RN-type in window, ${fmt(r.matched)} matched, ${fmt(r.unmatched)} not surfaced. Live title match needs .data on the server.`, 'snapshot 2026-12-05');
    if ((r.unmatched_titles || []).length) {
      const body = bubble('bot', 'snapshot 2026-12-05');
      const p = document.createElement('p');
      p.textContent = 'Unsurfaced examples:';
      const ul = document.createElement('ul');
      for (const t of r.unmatched_titles.slice(0, 5)) {
        const li = document.createElement('li');
        li.textContent = t;
        ul.append(li);
      }
      body.append(p, ul);
    }
    return;
  }
  say(r.matched
    ? `Surfaced — ${r.matches.length} API-side match(es) for that title + employer.`
    : 'Not surfaced — no API row matched that title + employer (Jaccard ≥ 0.7).', 'board check');
  if (r.matched) {
    const body = bubble('bot', 'board check');
    const ul = document.createElement('ul');
    for (const m of r.matches) {
      const li = document.createElement('li');
      li.textContent = `${m.title} — ${m.employer}${m.posted_at ? ' (' + m.posted_at.slice(0, 10) + ')' : ''}`;
      ul.append(li);
    }
    body.append(ul);
  }
}

function renderAsk(r) {
  const live = r.trace.some((t) => t.tool === 'search_jobs');
  const body = bubble('bot', live ? 'AI · live tools' : 'AI · snapshot + tools');
  const p = document.createElement('p');
  p.textContent = r.answer;
  body.append(p);
  const trace = document.createElement('p');
  trace.className = 'trace';
  trace.textContent = `trace: ${r.trace.map((t) => t.tool).join(' → ') || 'no tools'} · ${r.searches} live request(s)`;
  body.append(trace);
  $('chat-status').textContent = live
    ? `AI answer · ${r.searches} live request(s)`
    : 'AI answer · snapshot tools · 0 live requests';
}

// Streaming ask with a non-stream fallback for older servers.
export async function callToolStream(question) {
  let res;
  try {
    res = await fetch(`${API}/ask/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question, mode: mode(), history: history.slice(0, -1) })
    });
  } catch {
    throw { hint: 'Tool server not reachable. Run `npm run serve`, then rebuild or use `npm run explorer`.' };
  }
  if (!res.ok || !res.body) {
    const result = await callTool('ask', { question, mode: mode(), history: history.slice(0, -1) });
    return result;
  }
  const streamBubble = bubble('bot', 'AI · thinking…');
  const p = document.createElement('p');
  streamBubble.append(p);
  const trace = [];
  let text = '';
  let searches = 0;
  let rmode = mode();
  const decoder = new TextDecoder();
  let buf = '';
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buf.indexOf('\n\n')) !== -1) {
      const raw = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      let ev = '', payload = '';
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) payload += line.slice(5).trim();
      }
      if (!payload) continue;
      let data;
      try { data = JSON.parse(payload); } catch { continue; }
      if (ev === 'delta' && typeof data.text === 'string') {
        text += data.text;
        p.textContent = text;
      } else if (ev === 'tool') {
        trace.push({ tool: data.tool, args: data.args || {} });
        streamBubble.firstChild.textContent = `AI · ${data.tool}…`;
      } else if (ev === 'tool_result') {
        const t = trace.find((t) => t.tool === data.tool && t.ok === undefined);
        if (t) t.ok = data.ok;
        if (data.tool === 'search_jobs' && data.ok) searches++;
      } else if (ev === 'done') {
        searches = data.searches ?? searches;
        rmode = data.mode || rmode;
        text = data.answer || text;
      } else if (ev === 'error') {
        throw { hint: data.error || 'Ask failed.' };
      }
    }
  }
  streamBubble.remove();
  if (!text) throw { hint: 'Empty stream. Try the non-stream ask or a narrower question.' };
  return { answer: text, trace, searches, mode: rmode };
}

async function answer(text) {
  const q = text.trim();
  if (!q) return;
  const mine = bubble('user');
  mine.textContent = q;
  remember('user', q);
  if (llmOn) {
    try {
      const result = await callToolStream(q);
      renderAsk(result);
      remember('assistant', result.answer);
    } catch (e) {
      say(e.hint || 'Something went wrong.', 'error');
    }
    return;
  }
  const { tool, args } = routeQuery(q, mode());
  try {
    const result = await callTool(tool, args);
    if (tool === 'snapshot_stats') renderSnapshot(result);
    else if (tool === 'salary_stats') renderSalary(result);
    else if (tool === 'search_jobs') renderSearch(result);
  } catch (e) {
    say(e.hint || 'Something went wrong.', 'error');
  }
}

async function probeLlm() {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) return;
    const st = await res.json();
    llmOn = st.llm_configured === true;
    if (llmOn) $('chat-status').textContent = `AI answers on (${st.llm_model || 'model'}) · snapshot + live tools`;
  } catch { /* static host without server: guided mode */ }
}

function boot() {
  if (!$('chat-form')) return;
  probeLlm();
  const hello = bubble('bot', 'snapshot 2026-12-05');
  hello.textContent = 'I answer from the published snapshot — counts, pay, freshness — or search live jobs when the tool server runs. Try a chip below.';
  $('chat-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = $('chat-input');
    answer(input.value);
    input.value = '';
  });
  document.querySelectorAll('#chat .chips button[data-q]').forEach((b) =>
    b.addEventListener('click', () => answer(b.dataset.q)));
  const focusBtn = document.querySelector('#chat .chips button[data-focus]');
  if (focusBtn) focusBtn.addEventListener('click', () => {
    document.querySelector('#chat details.board-form').open = true;
    $('board-title').focus();
  });
  $('board-go').addEventListener('click', async () => {
    const title = $('board-title').value.trim();
    const employer = $('board-employer').value.trim();
    if (!title || !employer) { say('Board check needs both a title and an employer.', 'error'); return; }
    const mine = bubble('user');
    mine.textContent = `Board check: ${title} — ${employer}`;
    try {
      renderBoard(await callTool('board_check', { title, employer }));
    } catch (e) {
      say(e.hint || 'Something went wrong.', 'error');
    }
  });
}

boot();
