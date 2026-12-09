// Server-side LLM loop over the census tools. Provider-agnostic:
// any OpenAI-compatible chat-completions endpoint. Dependency-free.
// Keys stay server-side; the browser only sees POST /api/tools/ask.
export function llmConfig() {
  return {
    apiKey: process.env.LLM_API_KEY || '',
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
    maxTokens: Math.max(64, Number(process.env.LLM_MAX_TOKENS ?? 500)),
    maxIterations: 6,
    maxSearchCalls: 3,
    timeoutMs: 60_000
  };
}

export const ASK_SYSTEM = [
  'You answer questions about the 2026-12-05 remote nursing job census for a Nurse Remotely audience.',
  'Rules:',
  '- Ground every count in snapshot_stats; label strict (484 postings) vs broad (746 fuzzy-merged).',
  '- Ground pay claims in salary_stats; medians describe disclosed postings only, not the market.',
  '- Say whether an answer is snapshot (2026-12-05) or live (search_jobs just ran).',
  '- Recommend only jobs returned by tools, with their url. Never invent postings.',
  '- Keep answers under 150 words with the key number first.'
].join('\n');

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-6)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 500) }));
}

export async function complete({ messages, tools }, { fetchImpl = fetch, cfg = llmConfig() } = {}) {
  if (!cfg.apiKey) {
    const err = new Error('LLM_API_KEY not configured on this server');
    err.code = 503;
    throw err;
  }
  let res;
  try {
    res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model, messages, tools, max_tokens: cfg.maxTokens }),
      signal: AbortSignal.timeout(cfg.timeoutMs)
    });
  } catch (e) {
    const err = new Error(`LLM request failed: ${e.message || e}`);
    err.code = 502;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`LLM provider HTTP ${res.status}`);
    err.code = res.status === 401 ? 500 : 502;
    throw err;
  }
  const body = await res.json().catch(() => ({}));
  const msg = body.choices?.[0]?.message;
  if (!msg) {
    const err = new Error('LLM provider returned no message');
    err.code = 502;
    throw err;
  }
  return {
    content: msg.content || '',
    toolCalls: (msg.tool_calls || []).map((tc) => ({
      id: tc.id,
      name: tc.function?.name,
      args: JSON.parse(tc.function?.arguments || '{}')
    }))
  };
}

// Streaming variant: forwards provider tokens via onDelta, accumulates
// tool calls across chunks, returns the same shape as complete().
export async function completeStream({ messages, tools }, { fetchImpl = fetch, cfg = llmConfig(), onDelta = () => {} } = {}) {
  if (!cfg.apiKey) {
    const err = new Error('LLM_API_KEY not configured on this server');
    err.code = 503;
    throw err;
  }
  let res;
  try {
    res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model, messages, tools, stream: true }),
      signal: AbortSignal.timeout(cfg.timeoutMs)
    });
  } catch (e) {
    const err = new Error(`LLM request failed: ${e.message || e}`);
    err.code = 502;
    throw err;
  }
  if (!res.ok || !res.body) {
    const err = new Error(`LLM provider HTTP ${res.status}`);
    err.code = res.status === 401 ? 500 : 502;
    throw err;
  }
  const byIndex = new Map();
  let content = '';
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
      for (const line of raw.split('\n')) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let ev;
        try { ev = JSON.parse(payload); } catch { continue; }
        const delta = ev.choices?.[0]?.delta;
        if (!delta) continue;
        if (typeof delta.content === 'string' && delta.content) {
          content += delta.content;
          onDelta(delta.content);
        }
        for (const tc of delta.tool_calls || []) {
          const acc = byIndex.get(tc.index ?? 0) || { id: '', name: '', args: '' };
          acc.id += tc.id || '';
          acc.name += tc.function?.name || '';
          acc.args += tc.function?.arguments || '';
          byIndex.set(tc.index ?? 0, acc);
        }
      }
    }
  }
  const toolCalls = [...byIndex.values()]
    .filter((a) => a.name)
    .map((a) => {
      let args = {};
      try { args = JSON.parse(a.args || '{}'); } catch { /* keep {} */ }
      return { id: a.id, name: a.name, args };
    });
  return { content, toolCalls };
}

export function toProviderTools(toolDefs) {
  return toolDefs
    .filter((t) => t.name !== 'ask')
    .map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

// The loop. complete/runTool/toolDefs injected for offline tests.
export async function ask({ question, mode = 'strict', history = [] } = {}, deps = {}) {
  if (!question || typeof question !== 'string' || !question.trim() || question.length > 500) {
    const err = new Error('question must be a non-empty string up to 500 characters');
    err.code = 400;
    throw err;
  }
  if (!['strict', 'broad'].includes(mode)) {
    const err = new Error(`mode must be strict or broad, got ${JSON.stringify(mode)}`);
    err.code = 400;
    throw err;
  }
  const cfg = deps.cfg || llmConfig();
  const completeFn = deps.complete || ((m) => complete(m, { cfg }));
  const emit = deps.onEvent || (() => {});
  const runTool = deps.runTool;
  if (typeof runTool !== 'function') throw Object.assign(new Error('runTool missing'), { code: 500 });
  const toolDefs = deps.toolDefs || [];
  const providerTools = toProviderTools(toolDefs);

  const messages = [
    { role: 'system', content: ASK_SYSTEM },
    ...sanitizeHistory(history),
    { role: 'user', content: `[universe: ${mode}] ${question.trim()}` }
  ];
  const trace = [];
  let searches = 0;
  for (let i = 0; i < cfg.maxIterations; i++) {
    // eslint-disable-next-line no-await-in-loop
    const { content, toolCalls } = await completeFn({ messages, tools: providerTools });
    if (!toolCalls.length) {
      const answer = content || 'No answer returned.';
      emit({ type: 'delta', text: answer });
      return { answer, trace, searches, mode };
    }
    for (const tc of toolCalls.slice(0, 4)) {
      let result;
      let ok = true;
      emit({ type: 'tool', tool: tc.name, args: tc.args || {} });
      if (tc.name === 'search_jobs' && searches >= cfg.maxSearchCalls) {
        result = { error: 'Search budget for this answer reached; answer from tools used so far.' };
        ok = false;
      } else {
        try {
          // eslint-disable-next-line no-await-in-loop
          result = await runTool(tc.name, tc.args || {});
          if (tc.name === 'search_jobs') searches++;
        } catch (e) {
          result = { error: e.message || 'Tool failed' };
          ok = false;
        }
      }
      emit({ type: 'tool_result', tool: tc.name, ok });
      trace.push({ tool: tc.name, args: tc.args || {}, ok });
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) } }] });
      messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result).slice(0, 4000) });
    }
    if (content) return { answer: content, trace, searches, mode };
  }
  const answer = 'I gathered tool results but ran out of steps; try a narrower question.';
  emit({ type: 'delta', text: answer });
  return { answer, trace, searches, mode };
}
