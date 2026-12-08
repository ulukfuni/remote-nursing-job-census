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

console.log(`\n${n} llm tests passed`);
