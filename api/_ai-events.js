// Round 80 — record AI model events and email the admins (PLAN_round80_ai_model_resilience.md).
//
// public.ai_model_events (service role only): kind, model, short reason code,
// whether this row sent an email, time. No guest data, no prompt or reply text.
// Email: to every address in public.admin_users, read now (never stored in code,
// settings or logs), at most one email per kind + model + reason per 24 hours.
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { SUPABASE_URL } from './_environment.js';
import { sendHostEmail } from './_notify-host.js';

export const EVENT_KINDS = Object.freeze(['backup_used', 'check_failed', 'check_ok', 'retirement_soon']);
const EMAIL_KINDS = new Set(['backup_used', 'check_failed', 'retirement_soon']);
const THROTTLE_MS = 24 * 3600 * 1000;

export function alertEmail(kind, { model, reason, backup, retires }) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const m = esc(model), r = esc(reason), b = esc(backup), d = esc(retires);
  if (kind === 'backup_used') return {
    subject: 'WelcomeBnB · modello AI di riserva in uso / AI backup model in use',
    html: `<p><b>IT</b> — Il modello AI principale (${m}) non risponde (${r}). Scansione documenti, chat e lettura delibere usano ora il modello di riserva (${b}): gli ospiti non vedono errori. Serve aggiornare il modello principale.</p>`
      + `<p><b>EN</b> — The main AI model (${m}) is failing (${r}). Document scan, chat and the tax-rule reader now use the backup model (${b}); guests see no error. The main model needs updating.</p>`,
  };
  if (kind === 'check_failed') return {
    subject: 'WelcomeBnB · controllo giornaliero AI fallito / daily AI check failed',
    html: `<p><b>IT</b> — Il controllo giornaliero del modello ${m} è fallito (${r}). Se è il modello principale, il modello di riserva prende il suo posto; se falliscono entrambi, scansione e chat non funzionano.</p>`
      + `<p><b>EN</b> — Today's check of model ${m} failed (${r}). If it is the main model the backup takes over; if both fail, scan and chat stop working.</p>`,
  };
  return {
    subject: 'WelcomeBnB · modello AI in ritiro / AI model retiring',
    html: `<p><b>IT</b> — Anthropic ritirerà il modello ${m} il ${d}. Va sostituito prima di quella data.</p>`
      + `<p><b>EN</b> — Anthropic will retire model ${m} on ${d}. It must be replaced before then.</p>`,
  };
}

export async function recordAiEvent(kind, details = {}, deps = {}) {
  if (!EVENT_KINDS.includes(kind)) throw new Error('unknown ai event kind');
  const key = deps.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const f = deps.fetchImpl || fetch, send = deps.sendEmail || sendHostEmail, now = deps.now || (() => Date.now());
  if (!key) return { recorded: false, emailed: 0 };
  const headers = { ...supabaseAuthHeaders(key), 'Content-Type': 'application/json' };
  const rest = (p, init = {}) => f(`${SUPABASE_URL}/rest/v1/${p}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const model = String(details.model || '').slice(0, 80), reason = String(details.reason || '').slice(0, 60);
  let emailed = 0;
  if (EMAIL_KINDS.has(kind) && details.email !== false) {
    const since = new Date(now() - THROTTLE_MS).toISOString();
    const recent = await rest(`ai_model_events?kind=eq.${kind}&model=eq.${encodeURIComponent(model)}&reason=eq.${encodeURIComponent(reason)}&emailed=eq.true&created_at=gte.${encodeURIComponent(since)}&select=id&limit=1`).then(r => (r.ok ? r.json() : [{}])).catch(() => [{}]);
    if (!recent.length) {
      const admins = await rest('admin_users?select=email').then(r => (r.ok ? r.json() : [])).catch(() => []);
      const { subject, html } = alertEmail(kind, details);
      for (const a of admins) {
        const to = String(a && a.email || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) continue;
        const out = await send(to, subject, html).catch(() => ({ ok: false }));
        if (out && out.ok) emailed++;
      }
    }
  }
  const ins = await rest('ai_model_events', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ kind, model, reason: reason || null, emailed: emailed > 0 }) }).catch(() => null);
  if (kind !== 'check_ok') console.warn('[ai-models]', kind, model, reason, emailed ? `emailed ${emailed}` : 'not emailed');
  return { recorded: !!(ins && ins.ok), emailed };
}

// callClaude's onBackup: one event (and at most one email a day) per primary + reason.
export function onAiBackup({ primary, backup, reason }) {
  return recordAiEvent('backup_used', { model: primary, reason, backup });
}

// Round 80 Phase 3 — admin «AI models» box: status and a test alert email.
// Reads use the service role; the admin gate and audit are in admin-host-health.
export async function handleAiModelsAction(action, deps = {}) {
  const { configuredModels, PROFILES } = await import('../lib/ai-models.mjs');
  const { primary, backup } = configuredModels(deps.env || process.env);
  if (action === 'ai_models_read') {
    const events = await deps.get('ai_model_events?select=kind,model,reason,emailed,created_at&order=created_at.desc&limit=30').catch(() => null);
    return { status: 200, body: {
      primary, backup,
      models: Object.entries(PROFILES).map(([id, p]) => ({ id, label: p.label, retires: p.retires || null, role: id === primary ? 'primary' : id === backup ? 'backup' : null })),
      events: Array.isArray(events) ? events : null,
    } };
  }
  if (action === 'ai_models_test_alert') {
    const admins = await deps.get('admin_users?select=email').catch(() => []);
    const send = deps.sendEmail || sendHostEmail;
    const subject = 'WelcomeBnB · email di prova degli avvisi AI / AI alert test email';
    const html = `<p><b>IT</b> — Questa è un'email di prova: gli avvisi sui modelli AI (modello di riserva in uso, controllo giornaliero fallito, modello in ritiro) arriveranno a questo indirizzo. Modello principale: ${primary}; riserva: ${backup}.</p>`
      + `<p><b>EN</b> — This is a test: AI model alerts (backup in use, daily check failed, model retiring) will arrive at this address. Main model: ${primary}; backup: ${backup}.</p>`;
    let sent = 0, tried = 0;
    for (const a of Array.isArray(admins) ? admins : []) {
      const to = String(a && a.email || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) continue;
      tried++;
      const out = await send(to, subject, html).catch(() => ({ ok: false }));
      if (out && out.ok) sent++;
    }
    return { status: sent ? 200 : 502, body: { sent, tried }, audit: { sent, tried } };
  }
  return { status: 400, body: { error: 'Unknown action' } };
}
