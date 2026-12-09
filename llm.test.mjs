// Offline unit tests for the LLM loop: injected complete/runTool, no network.
import assert from 'node:assert/strict';
import { ask, complete, toProviderTools, llmConfig } from './llm.mjs';

let n = 0;
function test(name, fn) { fn(); n++; console.log(`ok ${n} - ${name}`); }
async function atest(name, fn) { await fn(); n++; console.log(`ok ${n} - ${name}`); }

test('toProviderTools excludes ask', () => {
  const defs = [{ name: 'ask' }, { name: 'snapshot_stats' }];
  const out = toProviderTools(defs);
  assert.equal(out.length, 1);
  assert.equal(out[0].function.name, 'snapshot_stats');
});

await atest('ask validates input', async () => {
  const runTool = async () => ({});
  await assert.rejects(() => ask({ question: '' }, { runTool }), /non-empty/);
  await assert.rejects(() => ask({ question: 'hi', mode: 'wide' }, { runTool }), /strict or broad/);
});

await atest('ask runs tool then answers', async () => {
  const calls = [];
  const completeFn = async () => {
    calls.push(1);
    if (calls.length === 1) {
      return { content: '', toolCalls: [{ id: '1', name: 'snapshot_stats', args: { mode: 'strict' } }] };
    }
    return { content: '484 strict postings.', toolCalls: [] };
  };
  const seen = [];
  const out = await ask({ question: 'how many?' }, {
    toolDefs: [{ name: 'snapshot_stats' }],
    runTool: async (name, args) => { seen.push([name, args]); return { jobs: 484 }; },
    complete: completeFn
  });
  assert.equal(out.answer, '484 strict postings.');
  assert.deepEqual(seen, [['snapshot_stats', { mode: 'strict' }]]);
  assert.equal(out.trace.length, 1);
  assert.equal(out.searches, 0);
});

await atest('ask caps search calls per answer', async () => {
  let searchCalls = 0;
  const out = await ask({ question: 'search live rn jobs' }, {
    cfg: { ...llmConfig(), maxIterations: 6, maxSearchCalls: 2 },
    toolDefs: [{ name: 'search_jobs' }],
    complete: async () => ({ content: '', toolCalls: [{ id: 'x', name: 'search_jobs', args: { q: 'rn' } }] }),
    runTool: async () => { searchCalls++; return { cards: [] }; }
  });
  assert.equal(searchCalls, 2);
  assert.ok(out.trace.length > 2, 'capped calls still traced');
  assert.match(out.answer, /narrower|steps/);
});

await atest('ask surfaces tool errors to the model', async () => {
  const contents = [];
  const out = await ask({ question: 'pay?' }, {
    toolDefs: [{ name: 'salary_stats' }],
    complete: async ({ messages }) => {
      const last = messages[messages.length - 1];
      if (last.role === 'tool') {
        contents.push(last.content);
        return { content: 'Pay data unavailable.', toolCalls: [] };
      }
      return { content: '', toolCalls: [{ id: '1', name: 'salary_stats', args: {} }] };
    },
    runTool: async () => { throw new Error('boom'); }
  });
  assert.match(contents[0], /boom/);
  assert.equal(out.answer, 'Pay data unavailable.');
});

await atest('complete without key answers 503, no key leaked', async () => {
  let called = false;
  await assert.rejects(
    () => complete({ messages: [], tools: [] }, { fetchImpl: async () => { called = true; }, cfg: { ...llmConfig(), apiKey: '' } }),
    (e) => { assert.equal(e.code, 503); return true; }
  );
  assert.equal(called, false);
});


await atest('completeStream parses split chunks and forwards deltas', async () => {
  const { completeStream } = await import('./llm.mjs');
  const enc = new TextEncoder();
  const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
  const frames = [
    sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: '7', function: { name: 'snap' } }] } }]}),
    sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"mode":' } }] } }]}),
    sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"strict"}' } }] } }]}),
    'data: [DONE]\n\n'
  ];
  // split mid-frame to prove chunk-boundary parsing
  const bytes = frames.map((f) => enc.encode(f));
  const halves = [];
  for (const b of bytes) {
    const mid = Math.max(1, Math.floor(b.length / 2));
    halves.push(b.slice(0, mid), b.slice(mid));
  }
  let i = 0;
  const body = new ReadableStream({
    pull(c) {
      if (i < halves.length) c.enqueue(halves[i++]);
      else c.close();
    }
  });
  const deltas = [];
  const out = await completeStream({ messages: [], tools: [] }, {
    fetchImpl: async () => ({ ok: true, status: 200, body }),
    cfg: { ...llmConfig(), apiKey: 'x' },
    onDelta: (t) => deltas.push(t)
  });
  assert.deepEqual(out.toolCalls, [{ id: '7', name: 'snap', args: { mode: 'strict' } }]);
  assert.equal(out.content, '');
  assert.deepEqual(deltas, []);
});

await atest('completeStream forwards content tokens', async () => {
  const { completeStream } = await import('./llm.mjs');
  const enc = new TextEncoder();
  const deltas = [];
  const body = new ReadableStream({
    start(c) {
      c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"48"}}]}\n\n'));
      c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"4"}}]}\n\ndata: [DONE]\n\n'));
      c.close();
    }
  });
  const out = await completeStream({ messages: [], tools: [] }, {
    fetchImpl: async () => ({ ok: true, status: 200, body }),
    cfg: { ...llmConfig(), apiKey: 'x' },
    onDelta: (t) => deltas.push(t)
  });
  assert.equal(out.content, '484');
  assert.deepEqual(deltas, ['48', '4']);
  assert.deepEqual(out.toolCalls, []);
});

await atest('ask emits tool, tool_result, delta in order', async () => {
  const events = [];
  let calls = 0;
  const ret = await ask({ question: 'hi' }, {
    toolDefs: [{ name: 'snapshot_stats' }],
    runTool: async () => ({ jobs: 1 }),
    complete: async () => (++calls === 1
      ? { content: '', toolCalls: [{ id: '1', name: 'snapshot_stats', args: {} }] }
      : { content: 'one job.', toolCalls: [] }),
    onEvent: (e) => events.push(e.type)
  });
  assert.equal(ret.answer, 'one job.');
  assert.deepEqual(events, ['tool', 'tool_result', 'delta']);
});

console.log(`\n${n} llm tests passed`);
