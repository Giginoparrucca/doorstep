// Round 84 Phase 4 — referral qualification and rewards, run from the existing
// ten-minute Alloggiati tick AFTER the receipt collector (no new cron, no filing
// call). PLAN_round84_referrals.md.
//
// 1. public.referral_qualify(): a referral qualifies on the referred host's first
//    real, live check-in filed by automatic filing with its Police receipt (the
//    database checks filing_method AND the immutable autofile log row). Round 88
//    (audit WBNB-Y010): in the same transaction it queues the two e-mails in
//    public.referral_notifications, so a mail hiccup or a stop half-way no longer
//    loses them.
// 2. Every tick sends the e-mails that are due (claimed atomically: two ticks
//    never take the same one): an alert to Daniele («Referral qualificato: …») and
//    an e-mail to the referrer («Hai guadagnato 2 mesi gratuiti»), in the host's
//    language. A failure is retried after 10 min, 30 min, 2 h, 6 h, 24 h, then
//    shown as «failed» in Ops → Referral («Riprova»). No address → «no_address»
//    at once. One mail-service idempotency key per notification, so a retry after
//    a lost reply is not delivered twice. No guest data, no address in logs.
// 3. public.referral_apply_rewards(): before the launch every reward stays
//    banked («mesi gratuiti accumulati»); after it the months are added to the
//    trial or paid period.
import { SUPABASE_URL, APP_BASE_URL } from './_environment.js';
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { sendHostEmail, hostAccountEmail } from './_notify-host.js';
import { DEFAULT_ALERT_EMAIL } from './_referral-request.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function referrerEmail(lang, { friend, launched, consoleUrl }) {
  const it = lang !== 'en';
  const subject = it ? 'Hai guadagnato 2 mesi gratuiti su WelcomeBnB' : 'You earned 2 free months on WelcomeBnB';
  const where = it
    ? (launched ? 'Sono già stati aggiunti al tuo abbonamento.' : 'Li trovi tra i tuoi mesi gratuiti accumulati, nella card «Invita un host» della console.')
    : (launched ? 'They have already been added to your subscription.' : 'You will find them among your accumulated free months, in the «Invite a host» card of the console.');
  const html = `<p>${it ? 'Ciao,' : 'Hello,'}</p>`
    + `<p>${it ? `<strong>${esc(friend)}</strong> usa WelcomeBnB grazie al tuo invito e il suo primo ospite è stato inviato ad Alloggiati in automatico.`
               : `<strong>${esc(friend)}</strong> joined WelcomeBnB through your invitation and their first guest was sent to Alloggiati automatically.`}</p>`
    + `<p>${it ? 'Hai guadagnato <strong>2 mesi gratuiti</strong> (e 2 anche per chi hai invitato).' : 'You earned <strong>2 free months</strong> (and so did the host you invited).'} ${where}</p>`
    + `<p><a href="${esc(consoleUrl)}">${it ? 'Apri la console' : 'Open the console'}</a></p>`
    + `<p>${it ? 'Grazie per il passaparola!' : 'Thank you for spreading the word!'}</p>`;
  return { subject, html };
}

// An error CODE for the notification row (never the address or the provider's text).
export function mailErrorCode(out) {
  const m = /resend http (\d{3})/.exec(String(out && out.error || ''));
  if (m) return 'resend_http_' + m[1];
  if (out && /no resend key/.test(String(out.error))) return 'no_mail_key';
  return 'send_error';
}

export async function runReferralTick(deps = {}) {
  const f = deps.fetchImpl || fetch, key = deps.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const send = deps.send || sendHostEmail, ownerEmail = deps.ownerEmail || hostAccountEmail;
  const alertTo = deps.alertEmail || process.env.ADMIN_ALERT_EMAIL || DEFAULT_ALERT_EMAIL;
  const base = deps.appBaseUrl || APP_BASE_URL || 'https://app.welcomebnb.it';
  const counts = { qualified: 0, alerts_sent: 0, referrer_mails_sent: 0, mail_failed: 0, no_address: 0, applied: 0, prelaunch: null };
  // Due times use the database clock (rows are stamped by it); tests may set one.
  const clock = deps.now ? { p_now: new Date(deps.now()).toISOString() } : {};
  if (!key) return { ...counts, error: 'no_service_key' };
  const headers = { ...supabaseAuthHeaders(key), 'Content-Type': 'application/json', Accept: 'application/json' };
  const rpc = async (fn, args) => { const r = await f(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) }); if (!r.ok) throw new Error(fn + ' ' + r.status); return r.json(); };
  const get = p => f(`${SUPABASE_URL}/rest/v1/${p}`, { headers }).then(r => (r.ok ? r.json() : [])).catch(() => []);
  const label = async uid => {
    const c = (await get(`host_contacts?user_id=eq.${encodeURIComponent(uid)}&select=full_name,email&limit=1`))[0];
    return (c && (c.full_name || c.email)) || String(uid).slice(0, 8);
  };
  let applied = null;
  try {
    const newly = await rpc('referral_qualify', { p_user: null });
    try { applied = await rpc('referral_apply_rewards', { p_now: new Date(deps.now ? deps.now() : Date.now()).toISOString(), p_actor: 'system' }); }
    catch (e) { counts.apply_error = e.message; }
    const launched = !!(applied && applied.prelaunch === false);
    counts.prelaunch = applied ? !!applied.prelaunch : null; counts.applied = applied ? applied.applied || 0 : 0;
    counts.qualified = Array.isArray(newly) ? newly.length : 0;
    // Round 88: send what is due — this run's new e-mails and earlier retries.
    const due = await rpc('referral_notifications_claim', { p_limit: 20, ...clock });
    for (const n of Array.isArray(due) ? due : []) {
      const finish = (outcome, error = null) => rpc('referral_notification_finish', { p_id: n.id, p_outcome: outcome, p_error: error, ...clock }).catch(() => null);
      try {
        const ref = (await get(`referrals?id=eq.${encodeURIComponent(n.referral_id)}&select=referrer_user_id,referred_user_id,first_name,contact_id`))[0];
        if (!ref) { counts.mail_failed++; await finish('failed', 'referral_missing'); continue; }
        const opts = { idempotencyKey: `wbnb-referral-notification-${n.id}` };
        let out;
        if (n.kind === 'admin_alert') {
          const contact = ref.contact_id ? (await get(`host_contacts?id=eq.${encodeURIComponent(ref.contact_id)}&select=full_name,email`))[0] : null;
          const byLabel = await label(ref.referrer_user_id);
          const friendLabel = (contact && (contact.full_name || contact.email)) || await label(ref.referred_user_id);
          out = await send(alertTo, `Referral qualificato: ${byLabel} +2 mesi, ${friendLabel} +2 mesi`,
            `<p>Referral qualificato (primo invio automatico ad Alloggiati con ricevuta).</p><p>Segnalatore: <strong>${esc(byLabel)}</strong> +2 mesi<br>Invitato: <strong>${esc(friendLabel)}</strong> +2 mesi</p>`
            + `<p>${launched ? 'Mesi applicati all’abbonamento.' : 'Mesi accumulati: verranno aggiunti al lancio.'}</p><p><a href="${esc(base)}/admin.html?tab=ops">Apri Ops → Referral</a></p>`, opts).catch(() => ({ ok: false }));
          if (out && out.ok) counts.alerts_sent++;
        } else {
          const to = await ownerEmail(ref.referrer_user_id).catch(() => null);
          if (!to) { counts.no_address++; await finish('no_address'); continue; }
          const lang = ((await get(`properties?owner_id=eq.${encodeURIComponent(ref.referrer_user_id)}&deleted_at=is.null&select=host_language&order=created_at.asc&limit=1`))[0] || {}).host_language === 'en' ? 'en' : 'it';
          const m = referrerEmail(lang, { friend: ref.first_name || (lang === 'en' ? 'A host' : 'Un host'), launched, consoleUrl: `${base}/host-console.html?open=referral` });
          out = await send(to, m.subject, m.html, opts).catch(() => ({ ok: false }));
          if (out && out.ok) counts.referrer_mails_sent++;
        }
        if (out && out.ok) await finish('sent');
        else { counts.mail_failed++; await finish('failed', mailErrorCode(out)); }
      } catch (_) { counts.mail_failed++; await finish('failed', 'send_error'); }
    }
  } catch (e) { counts.error = e.message; }
  console.log('[referral-tick]', JSON.stringify(counts)); // counts only, never a name or an address
  return counts;
}
