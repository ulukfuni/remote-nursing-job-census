// Pure query router for the chat panel: free text -> {tool, args}.
// No DOM, no fetch, fully unit-testable. Board checks need structured
// fields, so they live in a dedicated form, not free text.
export function cleanQuery(text) {
  return String(text || '')
    .replace(/^(please\s+)?(search(\s+for)?|find(\s+me)?|look\s+for|show\s+me)\b\s*/i, '')
    .replace(/\s+(jobs?|roles?|positions?|openings?)\s*$/i, '')
    .trim()
    .slice(0, 80);
}

export function routeQuery(text, mode = 'strict') {
  const t = String(text || '').toLowerCase();
  const m = /\bbroad\b/.test(t) ? 'broad' : mode;
  if (/(pay|salary|salaries|median|disclos|compensat|how much)/.test(t)) {
    return { tool: 'salary_stats', args: { mode: m } };
  }
  if (/(live|fresh|current|search|find|hiring|look for|opening|newest)/.test(t)) {
    const q = cleanQuery(text);
    return { tool: 'search_jobs', args: { q: q || 'remote registered nurse' } };
  }
  return { tool: 'snapshot_stats', args: { mode: m } };
}

// One-line answer templates. Full numbers come from tool results.
export function headlineAnswer(result) {
  return `${result.jobs.toLocaleString('en-US')} unique postings from ` +
    `${result.rows.toLocaleString('en-US')} rows ` +
    `(${result.mode}, snapshot ${String(result.snapshot).slice(0, 10)}).`;
}
