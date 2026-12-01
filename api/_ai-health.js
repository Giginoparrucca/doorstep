// Round 80 Phase 2 — daily AI model check (PLAN_round80_ai_model_resilience.md).
// Runs in the daily cron (/api/ical-sync, 04:00 UTC) before the calendar sync.
//
//   1. Each configured model (primary and backup) gets a tiny request (a few
//      tokens, no guest data). A refusal of the model (retired, unknown) or an
//      outage is recorded as check_failed and emailed the same day.
//   2. A model whose announced retirement date (lib/ai-models.mjs `retires`) is
//      within 60 days is recorded as retirement_soon and emailed (once a day).
//   3. Events older than 90 days are deleted.
// Bounded: both models are checked in parallel, each request has a 20 s limit.
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { SUPABASE_URL } from './_environment.js';
import { configuredModels, bodyFor, PROFILES } from '../lib/ai-models.mjs';
import { recordAiEvent } from './_ai-events.js';

export const WARN_DAYS = 60;
export const KEEP_DAYS = 90;

export function daysUntil(date, nowMs) {
  const t = Date.parse(String(date) + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.ceil((t - nowMs) / 86400000) : null;
}

export async function runAiModelCheck(deps = {}) {
  const env = deps.env || process.env, f = deps.fetchImpl || fetch, record = deps.record || recordAiEvent;
  const now = deps.now || (() => Date.now()), apiKey = deps.apiKey || process.env.ANTHROPIC_API_KEY;
  const key = deps.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const profiles = deps.profiles || PROFILES;
  const { primary, backup } = configuredModels(env);
  const results = {};
  await Promise.all([primary, backup].map(async model => {
    let reason = null;
    if (!apiKey) reason = 'no_api_key';
    else {
      try {
        const r = await f('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify(bodyFor(model, { max_tokens: 64, messages: [{ role: 'user', content: 'Health check: reply with OK.' }] })),
          signal: AbortSignal.timeout(20000),
        });
        if (!r.ok) {
          const t = await r.text().catch(() => '');
          reason = r.status === 404 || /not_found_error/.test(t) ? 'model_not_found' : 'http_' + r.status;
        }
      } catch (_) { reason = 'unreachable'; }
    }
    results[model] = reason ? 'failed' : 'ok';
    await record(reason ? 'check_failed' : 'check_ok', { model, reason: reason || null }).catch(() => {});
    const days = profiles[model] && profiles[model].retires ? daysUntil(profiles[model].retires, now()) : null;
    if (days !== null && days <= WARN_DAYS) {
      results[model + ':retires_in_days'] = days;
      await record('retirement_soon', { model, reason: 'in_' + Math.max(days, 0) + '_days', retires: profiles[model].retires }).catch(() => {});
    }
  }));
  if (key) {
    const cutoff = new Date(now() - KEEP_DAYS * 86400000).toISOString();
    await f(`${SUPABASE_URL}/rest/v1/ai_model_events?created_at=lt.${encodeURIComponent(cutoff)}`, { method: 'DELETE', headers: { ...supabaseAuthHeaders(key), Prefer: 'return=minimal' } }).catch(() => {});
  }
  return { primary, backup, results };
}
