// Round 80 — AI model resilience (PLAN_round80_ai_model_resilience.md).
//
// One place for the Claude models the server uses, each with the request
// settings it accepts (its «profile»), and one helper that sends a request to
// the primary model and, when that model is retired, unknown or unavailable,
// sends the same request once to the backup with the backup's own settings.
//
// Why not «always the newest model»: models change which settings they accept
// (claude-sonnet-5-5 needs thinking {type:'between_tools'} to answer without
// thinking, which every other model rejects) and how they answer. A model is
// used only when it has a profile here, written and tested deliberately.
//
// Switching without new code: Vercel variables AI_MODEL_PRIMARY / AI_MODEL_BACKUP
// may name another model that has a profile; any other value is ignored (logged).
// `retires`: Anthropic's announced retirement date (YYYY-MM-DD) when known; the
// daily check (Round 80 Phase 2) warns 60 days ahead. Update when announced.

export const PROFILES = Object.freeze({
  // Current Sonnet (Nov 2026). Thinking off: between_tools (accepted at effort
  // high or below; default effort is high). Vision, PDF documents, web search.
  'claude-sonnet-5-5': Object.freeze({
    label: 'Claude Sonnet 5.5',
    retires: null,
    webSearch: 'web_search_20260209',
    apply: body => ({ ...body, thinking: { type: 'between_tools' } }),
  }),
  // Current Opus. Its thinking cannot be turned off (disabled → 400); low effort
  // keeps it short. Same inputs and web search tool. About twice the price per
  // token of the Sonnet: used only as the backup, while the primary fails.
  'claude-opus-5-5': Object.freeze({
    label: 'Claude Opus 5.5',
    retires: null,
    webSearch: 'web_search_20260209',
    apply: body => ({ ...body, output_config: { ...(body.output_config || {}), effort: 'low' } }),
  }),
});

export const DEFAULT_PRIMARY = 'claude-sonnet-5-5';
export const DEFAULT_BACKUP = 'claude-opus-5-5';

// The models in use, with any valid Vercel override applied.
export function configuredModels(env = process.env, warn = console.warn) {
  const pick = (name, fallback) => {
    const v = String(env[name] || '').trim();
    if (!v) return fallback;
    if (PROFILES[v]) return v;
    warn(`[ai-models] ${name}=${v} has no profile; using ${fallback}`);
    return fallback;
  };
  const primary = pick('AI_MODEL_PRIMARY', DEFAULT_PRIMARY);
  let backup = pick('AI_MODEL_BACKUP', DEFAULT_BACKUP);
  if (backup === primary) backup = primary === DEFAULT_BACKUP ? DEFAULT_PRIMARY : DEFAULT_BACKUP;
  return { primary, backup };
}

// A request body for one model: the caller's base body (no model, no thinking,
// no effort) plus the model's own settings; the web search tool gets the
// version this model accepts.
export function bodyFor(model, base) {
  const p = PROFILES[model];
  if (!p) throw new Error('No profile for ' + model);
  const out = p.apply({ ...base, model });
  if (Array.isArray(base.tools)) out.tools = base.tools.map(t => (t && t.name === 'web_search' ? { ...t, type: p.webSearch } : t));
  return out;
}

// When does the backup take over? The primary is gone (404 / a 400 about the
// model itself) or unavailable (429 after the provider's own handling, 500, 503,
// 529, or no answer at all). A 400 about the request (e.g. a bad image) or 401/403
// would fail the same way on the backup, so it is returned as is.
export function backupReason(status, errorText) {
  if (status === 0) return 'unreachable';
  if (status === 404) return 'model_not_found';
  if (status === 429) return 'rate_limited';
  if (status === 500 || status === 502 || status === 503 || status === 504) return 'unavailable';
  if (status === 529) return 'overloaded';
  if (status === 400) {
    const t = String(errorText || '');
    if (/not_found_error/.test(t) || (/"model"|model:|for this model|does not support|not supported|retired|deprecated/i.test(t) && !/web.?search/i.test(t))) return 'model_rejected';
  }
  return null;
}

// Send `base` to the primary; on a backup reason send it once to the backup.
// Returns { response, model, backupUsed, reason }. `response` is the fetch
// Response of the model that answered (or the last failure); a stream is never
// consumed here, so streaming callers can still stream.
// Round 83: a primary that never answers no longer holds the whole function
// until its time limit — after `primaryTimeoutMs` without a response (headers;
// a stream that has started is never cut) the request is aborted and the backup
// is asked. Defaults: 20 s for a stream, 45 s otherwise.
export const PRIMARY_TIMEOUT_MS = Object.freeze({ stream: 20000, plain: 45000 });
// Audit WBNB-Y008: the same limit covers each whole attempt, not only the
// headers — an error body, and for a plain (non-stream) answer the whole body,
// are read within it (and handed back as a fresh Response, so callers read
// them as before). The backup gets its own attempt with the same limit, and the
// alert callback is waited for at most `notifyTimeoutMs` (it keeps running).
// Worst case: 2 × limit + notifyTimeoutMs. A stream that has started is
// returned untouched: never cut, never retried (no duplicate guest answer).
export const NOTIFY_TIMEOUT_MS = 3000;
export async function callClaude({ base, apiKey, fetchImpl = fetch, env = process.env, onBackup = null, version = '2023-06-01', primaryTimeoutMs = null, notifyTimeoutMs = NOTIFY_TIMEOUT_MS }) {
  const { primary, backup } = configuredModels(env);
  const send = (model, signal) => fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': version },
    body: JSON.stringify(bodyFor(model, base)),
    ...(signal ? { signal } : {}),
  });
  const stream = !!(base && base.stream);
  const limit = primaryTimeoutMs || (stream ? PRIMARY_TIMEOUT_MS.stream : PRIMARY_TIMEOUT_MS.plain);
  const fresh = (r, body) => new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
  // One bounded attempt → { response, errorText } or { error: 'timeout'|'unreachable' }.
  const attempt = async model => {
    const ctl = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(Object.assign(new Error('timeout'), { timeout: true })); }, limit); });
    deadline.catch(() => {});
    let r;
    try { r = await Promise.race([send(model, ctl.signal), deadline]); }
    catch (e) { clearTimeout(timer); return { error: e && e.timeout ? 'timeout' : 'unreachable' }; }
    try {
      if (!r.ok) {
        let text = '';
        try { text = await Promise.race([r.text(), deadline]); } catch (_) { text = ''; }
        return { response: fresh(r, text), errorText: text };
      }
      if (stream) return { response: r };
      try { return { response: fresh(r, await Promise.race([r.arrayBuffer(), deadline])) }; }
      catch (e) { return { error: e && e.timeout ? 'timeout' : 'unreachable' }; }
    } finally { clearTimeout(timer); }
  };
  const one = await attempt(primary);
  const first = one.response || null;
  const reason = one.error || (first && !first.ok ? backupReason(first.status, one.errorText) : null);
  if (!reason) return { response: first, model: primary, backupUsed: false, reason: null };
  const two = await attempt(backup);
  const second = two.response || null;
  if (onBackup) {
    let t;
    try {
      const note = Promise.resolve().then(() => onBackup({ primary, backup, reason, backupOk: !!(second && second.ok) }));
      note.catch(() => {});
      await Promise.race([note, new Promise(r => { t = setTimeout(r, notifyTimeoutMs); })]);
    } catch (_) {} finally { clearTimeout(t); }
  }
  if (second) return { response: second, model: backup, backupUsed: true, reason };
  if (first) return { response: first, model: primary, backupUsed: false, reason };
  throw new Error('AI service unreachable');
}

// Round 80 Phase 2 — the daily check: a tiny request to ONE model, no backup
// (the point is to learn whether this model answers). No guest data.
export async function pingModel(model, { apiKey, fetchImpl = fetch, version = '2023-06-01', timeoutMs = 20000 } = {}) {
  const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': version },
    body: JSON.stringify(bodyFor(model, { max_tokens: 64, messages: [{ role: 'user', content: 'Health check: reply with OK.' }] })),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { ok: r.ok, status: r.status, text: r.ok ? '' : await r.text().catch(() => '') };
}
