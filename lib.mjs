import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const API_URL = process.env.SEARCHAPI_API_URL || 'https://www.searchapi.io/api/v1/search';

export function getApiKey() {
  if (process.env.SEARCHAPI_API_KEY) return process.env.SEARCHAPI_API_KEY.trim();
  const file = process.env.SEARCHAPI_ENV_FILE || '.env';
  if (fs.existsSync(file)) {
    const line = fs.readFileSync(file, 'utf8').split('\n').find((l) => /^\s*(?:export\s+)?SEARCHAPI_API_KEY\s*=/.test(l));
    if (line) return line.replace(/^\s*(?:export\s+)?SEARCHAPI_API_KEY\s*=\s*/, '').trim().replace(/^["']|["']$/g, '');
  }
  return '';
}

export function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

export function shortHash(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
}

export function sample(arr, n) {
  if (!Array.isArray(arr) || n >= arr.length) return arr.slice();
  const step = arr.length / n;
  return Array.from({ length: n }, (_, i) => arr[Math.floor(i * step)]);
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class ApiError extends Error {
  constructor(status, body, params) {
    super(`SearchApi ${status}: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`);
    this.status = status;
    this.body = body;
    this.params = params;
  }
}

const RETRYABLE = new Set([429, 500, 502, 504, 503]);

export async function search(params, { key = getApiKey(), timeoutMs = 100_000, retries = 3 } = {}) {
  if (!key) throw new Error('Missing SEARCHAPI_API_KEY (env or .env)');
  const url = new URL(API_URL);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const text = await res.text();
      let body;
      try { body = JSON.parse(text); } catch { body = text; }
      if (!res.ok) {
        const err = new ApiError(res.status, body, params);
        if (RETRYABLE.has(res.status) && attempt < retries) {
          const retryAfter = Number(res.headers.get('retry-after'));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(30_000, 1500 * 2 ** attempt);
          await sleep(wait);
          lastErr = err;
          continue;
        }
        throw err;
      }
      return { body, ms: Date.now() - started, url: url.toString() };
    } catch (e) {
      lastErr = e;
      const retryable = e instanceof ApiError ? RETRYABLE.has(e.status) : true;
      if (attempt < retries && retryable) { await sleep(Math.min(30_000, 1500 * 2 ** attempt)); continue; }
      throw e;
    }
  }
  throw lastErr;
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function appendJsonl(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(row) + '\n');
}

// ---- dates -------------------------------------------------------------
const UNIT_MS = { minute: 60e3, hour: 3600e3, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 };

export function parseRelativeDate(text, now = Date.now()) {
  if (!text) return null;
  const m = String(text).match(/(\d+)\s*(minute|hour|day|week|month|year)s?\s*ago/i);
  if (!m) return null;
  return new Date(now - Number(m[1]) * UNIT_MS[m[2].toLowerCase()]).toISOString();
}

export function toIsoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ---- location ----------------------------------------------------------
export const US_STATES = new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '));

const US_STATE_NAMES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO',
  connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID',
  illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA',
  maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
  tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA',
  'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC'
};

function stateFrom(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const up = t.toUpperCase();
  if (US_STATES.has(up)) return up;
  return US_STATE_NAMES[t.toLowerCase()] || null;
}

export function parseLocation(raw, { city, state, country } = {}) {
  if (city || state) return { raw: raw || null, city: city || null, state: state || null, country: country || (state ? 'US' : null) };
  const text = String(raw || '').trim();
  if (!text) return { raw: null, city: null, state: null, country: null };
  const cleanCity = (v) => String(v || '').replace(/^remote(?:\s+in|\s+-|,)?\s*/i, '').trim() || null;
  const parts = text.split(',').map((s) => s.trim());
  if (parts.length >= 2) {
    const last = parts[parts.length - 1].replace(/\s+\d{4,}.*$/, '').trim();
    const lastState = stateFrom(last);
    if (lastState) return { raw: text, city: cleanCity(parts[0]), state: lastState, country: 'US' };
    if (/^(United States|USA|US|Remote|Anywhere)$/i.test(last)) {
      const firstState = stateFrom(parts[0]);
      return { raw: text, city: firstState ? null : cleanCity(parts[0]), state: firstState, country: 'US' };
    }
  }
  const only = stateFrom(text);
  if (only) return { raw: text, city: null, state: only, country: 'US' };
  if (/^(remote|anywhere)$/i.test(text)) return { raw: text, city: null, state: null, country: 'US' };
  return { raw: text, city: cleanCity(text), state: null, country: null };
}

// ---- money -------------------------------------------------------------
const SYMBOL_CURRENCY = { '$': 'USD', '£': 'GBP', '€': 'EUR', '₹': 'INR', 'C$': 'CAD', 'A$': 'AUD' };

function currencyOf(text) {
  for (const [sym, cur] of Object.entries(SYMBOL_CURRENCY)) {
    if (String(text).includes(sym)) return cur;
  }
  return null;
}

function periodOf(text) {
  const t = String(text).toLowerCase();
  if (/\b(hour|hr|hourly)\b/.test(t)) return 'hourly';
  if (/\b(day|daily)\b/.test(t)) return 'daily';
  if (/\b(week|weekly)\b/.test(t)) return 'weekly';
  if (/\b(month|monthly)\b/.test(t)) return 'monthly';
  if (/\b(year|yr|annual|annually|yearly)\b/.test(t)) return 'yearly';
  return null;
}

const ANNUAL_MULTIPLIER = { hourly: 2080, daily: 260, weekly: 52, monthly: 12, yearly: 1 };

export function annualize(min, max, period) {
  const m = ANNUAL_MULTIPLIER[period];
  if (!m) return { annual_min: null, annual_max: null };
  return {
    annual_min: min == null ? null : Math.round(min * m),
    annual_max: max == null ? null : Math.round(max * m)
  };
}

export function parseMoneyText(text) {
  const raw = String(text || '');
  if (!raw.trim()) return null;
  const nums = [...raw.matchAll(/(?:\$|£|€|₹)?\s*([\d,]+(?:\.\d+)?)\s*(k)?/gi)]
    .map((m) => Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!nums.length) return null;
  const period = periodOf(raw);
  const currency = currencyOf(raw);
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return { min, max: nums.length > 1 ? max : min, period, currency, text: raw.trim(), ...annualize(min, nums.length > 1 ? max : min, period) };
}

// ---- remote ------------------------------------------------------------
const POSITIVE_REMOTE = /\b(remote|work from home|wfh|telehealth|telework|virtual|work remotely)\b/i;
const NEGATIVE_REMOTE = /\b(no remote|not remote|remote is not|on[- ]?site only|in[- ]?office only|must be on[- ]?site)\b/i;

export function workMode(record, { query = '' } = {}) {
  const text = `${record.title || ''} ${record.description || ''}`;
  if (NEGATIVE_REMOTE.test(text)) return { mode: 'on_site', why: 'negative_text' };
  if (record.remote_flag === true) return { mode: 'remote', why: 'engine_flag' };
  if (record.is_hybrid === true) return { mode: 'hybrid', why: 'engine_flag' };
  if (POSITIVE_REMOTE.test(text)) return { mode: /hybrid/i.test(text) ? 'hybrid' : 'remote', why: 'text_match' };
  if (record.remote_flag === false) return { mode: 'on_site', why: 'engine_flag' };
  if (/\b(remote|telehealth|telenursing|work from home)\b/i.test(query)) return { mode: 'likely_remote', why: 'query_text' };
  return { mode: 'unknown', why: 'no_signal' };
}

// Heuristic only: finds state abbreviations near licence words, plus compact/NLC mentions.
export function extractLicense(text) {
  const t = String(text || '');
  const states = new Set();
  for (const m of t.matchAll(/\b([A-Z]{2})\s+(?:RN\s+)?licen[cs](?:e|ure)\b/g)) if (US_STATES.has(m[1])) states.add(m[1]);
  for (const m of t.matchAll(/licen[cs]ed\s+in\s+([A-Z]{2})\b/g)) if (US_STATES.has(m[1])) states.add(m[1]);
  return {
    states: [...states],
    compact: /\b(compact\s+(?:state|license|licensure)|NLC|multistate|multi[- ]state)\b/i.test(t)
  };
}

// ---- dedupe keys -------------------------------------------------------
const LEGAL_SUFFIXES = new Set(['inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'pc', 'pa', 'the', 'and', 'of', 'for', 'at']);
const GENERIC_EMPLOYER_WORDS = new Set(['health', 'healthcare', 'hospital', 'hospitals', 'medical', 'center', 'centers', 'centre', 'centres', 'system', 'systems', 'group', 'services', 'solutions', 'care', 'network']);

export function employerKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !LEGAL_SUFFIXES.has(w) && !GENERIC_EMPLOYER_WORDS.has(w))
    .join(' ');
}

export function titleKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\brn\b/g, 'registered nurse')
    .replace(/\b(remote|work from home|wfh|fully remote|hybrid)\b/g, ' ')
    .replace(/\b(full|part)[ -]?time\b/g, ' ')
    .replace(/\b(day|night|evening|weekend)\s+shift\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stateKey(loc) {
  return loc?.state || loc?.country || '';
}

export function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
