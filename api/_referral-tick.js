// Round 84 Phase 4 — referral qualification and rewards, run from the existing
// ten-minute Alloggiati tick AFTER the receipt collector (no new cron, no filing
// call). PLAN_round84_referrals.md.
//
// 1. public.referral_qualify(): a referral qualifies on the referred host's first
//    real, live check-in filed by automatic filing with its Police receipt (the
//    database checks filing_method AND the immutable autofile log row). It returns
//    only the referrals that qualified in THIS run, so each e-mail goes once.
// 2. For each: an alert to Daniele («Referral qualificato: …») and an e-mail to
//    the referrer («Hai guadagnato 2 mesi gratuiti»), in the host's language. No
//    guest data, no address in logs.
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

export async function runReferralTick(deps = {}) {
  const f = deps.fetchImpl || fetch, key = deps.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const send = deps.send || sendHostEmail, ownerEmail = deps.ownerEmail || hostAccountEmail;
  const alertTo = deps.alertEmail || process.env.ADMIN_ALERT_EMAIL || DEFAULT_ALERT_EMAIL;
  const base = deps.appBaseUrl || APP_BASE_URL || 'https://app.welcomebnb.it';
  const counts = { qualified: 0, alerts_sent: 0, referrer_mails_sent: 0, mail_failed: 0, applied: 0, prelaunch: null };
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
    for (const q of Array.isArray(newly) ? newly : []) {
      counts.qualified++;
      const refRow = (await get(`referrals?id=eq.${encodeURIComponent(q.referral_id)}&select=contact_id`))[0];
      const contact = refRow && refRow.contact_id ? (await get(`host_contacts?id=eq.${encodeURIComponent(refRow.contact_id)}&select=full_name,email`))[0] : null;
      const byLabel = await label(q.referrer_user_id);
      const friendLabel = (contact && (contact.full_name || contact.email)) || await label(q.referred_user_id);
      const alert = await send(alertTo, `Referral qualificato: ${byLabel} +2 mesi, ${friendLabel} +2 mesi`,
        `<p>Referral qualificato (primo invio automatico ad Alloggiati con ricevuta).</p><p>Segnalatore: <strong>${esc(byLabel)}</strong> +2 mesi<br>Invitato: <strong>${esc(friendLabel)}</strong> +2 mesi</p>`
        + `<p>${launched ? 'Mesi applicati all’abbonamento.' : 'Mesi accumulati: verranno aggiunti al lancio.'}</p><p><a href="${esc(base)}/admin.html?tab=ops">Apri Ops → Referral</a></p>`).catch(() => ({ ok: false }));
      if (alert && alert.ok) counts.alerts_sent++; else counts.mail_failed++;
      const to = await ownerEmail(q.referrer_user_id).catch(() => null);
      const lang = ((await get(`properties?owner_id=eq.${encodeURIComponent(q.referrer_user_id)}&deleted_at=is.null&select=host_language&order=created_at.asc&limit=1`))[0] || {}).host_language === 'en' ? 'en' : 'it';
      const m = referrerEmail(lang, { friend: q.first_name || (lang === 'en' ? 'A host' : 'Un host'), launched, consoleUrl: `${base}/host-console.html?open=referral` });
      const out = to ? await send(to, m.subject, m.html).catch(() => ({ ok: false })) : { ok: false };
      if (out && out.ok) counts.referrer_mails_sent++; else counts.mail_failed++;
    }
  } catch (e) { counts.error = e.message; }
  console.log('[referral-tick]', JSON.stringify(counts)); // counts only, never a name or an address
  return counts;
}
