// Round 84 Phase 2 — public «Richiedi accesso» from a host's referral link
// (PLAN_round84_referrals.md). Mounted on /api/guest through the
// /api/referral-request rewrite (no new function).
//
// POST { code, name, email, phone, website (honeypot), lang }
// The database decides (public.referral_request, service role only): a valid
// active code, no self-referral, nobody who is already a host account or a
// contact; otherwise one host_contacts row (source referral, stage lead,
// referred_by) + one referral (requested). The answer is the SAME generic
// success in every one of those cases, so the page never reveals whether an
// address already has an account. Only malformed input (fixable by the
// person) and too many attempts get their own message.
//
// One alert e-mail to ADMIN_ALERT_EMAIL (default the admin Gmail) for a new
// request only: name, e-mail, phone, who referred, link to the contact in
// admin. No guest data exists here; nothing is logged but counts/outcomes.
import { SUPABASE_URL, APP_BASE_URL } from './_environment.js';
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { takeAll, addressKey } from './_rate-limit.js';
import { sendHostEmail } from './_notify-host.js';

export const DEFAULT_ALERT_EMAIL = 'welcomebnbadmin@gmail.com';
export const LIMITS = Object.freeze({ address_hour: 5, address_day: 20, code_day: 30 });

const MESSAGES = {
  it: {
    ok: 'Grazie! Abbiamo ricevuto la tua richiesta. Ti contatteremo presto per attivare il tuo accesso.',
    invalid: 'Controlla nome ed e-mail (e il telefono, se indicato) e riprova.',
    rate: 'Troppi tentativi. Riprova più tardi.',
    unavailable: 'Servizio momentaneamente non disponibile. Riprova tra poco.',
  },
  en: {
    ok: 'Thank you! We have received your request. We will contact you soon to activate your access.',
    invalid: 'Please check your name and e-mail (and phone, if given) and try again.',
    rate: 'Too many attempts. Please try again later.',
    unavailable: 'Service temporarily unavailable. Please try again shortly.',
  },
};

export function defaultReferralDeps() {
  return {
    fetch: globalThis.fetch,
    supabaseUrl: SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    sendEmail: sendHostEmail,
    alertEmail: process.env.ADMIN_ALERT_EMAIL || DEFAULT_ALERT_EMAIL,
    appBaseUrl: APP_BASE_URL || 'https://app.welcomebnb.it',
    take: takeAll,
    log: (...a) => console.warn(...a),
  };
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const GENERIC_OK = lang => ({ ok: true, message: (MESSAGES[lang] || MESSAGES.it).ok });

export async function handleReferralRequest(req, res, deps = defaultReferralDeps()) {
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const lang = body.lang === 'en' ? 'en' : 'it';
  const M = MESSAGES[lang];
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  if (!deps.serviceKey || !deps.supabaseUrl) return res.status(503).json({ ok: false, error: 'unavailable', message: M.unavailable });

  const code = clean(body.code, 16).toUpperCase();
  const name = clean(body.name, 200), email = clean(body.email, 254), phone = clean(body.phone, 40);
  // Honeypot: a filled hidden field is a bot. Same answer, nothing done.
  if (clean(body.website, 200)) return res.status(200).json(GENERIC_OK(lang));
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || (phone && !/^[+0-9 ().\-]{6,40}$/.test(phone))) {
    return res.status(400).json({ ok: false, error: 'invalid_input', message: M.invalid });
  }
  const addr = addressKey(req, deps.serviceKey);
  const limited = await deps.take([
    { scope: 'referral_req_ip_h', key: addr, windowSeconds: 3600, limit: LIMITS.address_hour, onFailure: 'bounded' },
    { scope: 'referral_req_ip_d', key: addr, windowSeconds: 86400, limit: LIMITS.address_day, onFailure: 'bounded' },
    { scope: 'referral_req_code', key: 'code:' + (code || 'none'), windowSeconds: 86400, limit: LIMITS.code_day, onFailure: 'bounded' },
  ], { fetch: deps.fetch, serviceKey: deps.serviceKey });
  if (!limited.ok) return res.status(429).json({ ok: false, error: 'rate_limited', message: M.rate });

  const rpc = (fn, args) => deps.fetch(`${deps.supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { ...supabaseAuthHeaders(deps.serviceKey), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(args),
  });
  let out;
  try {
    const r = await rpc('referral_request', { p_code: code, p_name: name, p_email: email, p_phone: phone || null });
    if (!r.ok) throw new Error('referral_request ' + r.status);
    out = await r.json();
  } catch (e) {
    deps.log('[referral_request] failed:', e.message);
    return res.status(503).json({ ok: false, error: 'unavailable', message: M.unavailable });
  }
  const outcome = out && out.outcome;
  deps.log('[referral_request] outcome:', outcome); // outcome only: no name, e-mail or phone
  if (outcome === 'invalid_input') return res.status(400).json({ ok: false, error: 'invalid_input', message: M.invalid });
  if (outcome === 'created') {
    try { await sendAlert(deps, { name, email, phone, referrerUserId: out.referrer_user_id, contactId: out.contact_id }); }
    catch (e) { deps.log('[referral_request] alert failed:', e.message); }
  }
  return res.status(200).json(GENERIC_OK(lang));
}

// Who referred: the referrer's contact name, else their account e-mail.
async function referrerLabel(deps, userId) {
  const get = path => deps.fetch(`${deps.supabaseUrl}/rest/v1/${path}`, { headers: { ...supabaseAuthHeaders(deps.serviceKey), Accept: 'application/json' } })
    .then(r => (r.ok ? r.json() : [])).catch(() => []);
  const c = (await get(`host_contacts?user_id=eq.${encodeURIComponent(userId)}&select=full_name,email&limit=1`))[0];
  if (c && (c.full_name || c.email)) return [c.full_name, c.email].filter(Boolean).join(' · ');
  const p = (await get(`properties?owner_id=eq.${encodeURIComponent(userId)}&deleted_at=is.null&select=name&order=created_at.asc&limit=1`))[0];
  return p?.name ? 'host of ' + p.name : 'host ' + String(userId).slice(0, 8);
}

export async function sendAlert(deps, { name, email, phone, referrerUserId, contactId }) {
  const by = await referrerLabel(deps, referrerUserId);
  const link = `${deps.appBaseUrl}/admin.html`; // Utenti (first tab) lists the new contact with «Segnalato da»
  const subject = `Nuova richiesta di accesso (referral) — ${name}`;
  const html = `<p>Nuova richiesta di accesso tramite link referral.</p><table cellpadding="4">` +
    `<tr><td>Nome</td><td><strong>${esc(name)}</strong></td></tr><tr><td>E-mail</td><td>${esc(email)}</td></tr>` +
    `<tr><td>Telefono</td><td>${esc(phone || '—')}</td></tr><tr><td>Segnalato da</td><td>${esc(by)}</td></tr></table>` +
    `<p><a href="${esc(link)}" style="display:inline-block;padding:10px 16px;background:#005BFF;color:#fff;border-radius:6px;text-decoration:none;">Apri Utenti in admin</a></p>`;
  const sent = await deps.sendEmail(deps.alertEmail, subject, html);
  if (!sent || !sent.ok) throw new Error('alert e-mail not sent');
}
