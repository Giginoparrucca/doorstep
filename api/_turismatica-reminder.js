// Round 81 Phase 4 — monthly Turismatica reminder for Umbria hosts
// (PLAN_round81_umbria_turismatica.md). Runs in the daily cron (/api/ical-sync,
// 04:00 UTC). On the 1st of the month (Europe/Rome) it emails the owner of every
// non-deleted property with region 'Umbria' that had at least one submitted,
// non-test, non-deleted check-in overlapping the previous month: the month's files
// are ready in Export, upload one file per day in date order, submit by the 5th.
//
//   - No guest data, no counts, no attachments: the daily opening/occupied values
//     are confirmed by the host in the dialog, so files are never built here.
//   - Once per property per month: a row in public.turismatica_reminders is claimed
//     before sending (unique property + month). A failed send releases the claim, so
//     the 2nd or 3rd of the month retries it; a sent reminder is never repeated.
//   - Logs: counts only, never an address.
//   - WelcomeBnB never uploads to Turismatica (SPID-only portal, no API).
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { SUPABASE_URL, APP_BASE_URL } from './_environment.js';
import { sendHostEmail, hostAccountEmail } from './_notify-host.js';

export const SEND_DAYS = Object.freeze([1, 2, 3]); // the 1st; the 2nd and 3rd only retry failures

export function romeDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
// The month before the Rome date `ymd`: { month: first day, first, last } as YYYY-MM-DD.
export function previousMonth(ymd) {
  const [y, m] = ymd.split('-').map(Number);
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const first = `${py}-${String(pm).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(py, pm, 0)).toISOString().slice(0, 10);
  return { month: first, first, last };
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function reminderEmail(lang, { month, propertyName, propertyId, base = APP_BASE_URL }) {
  const en = lang === 'en';
  const [y, m] = month.split('-').map(Number);
  const label = new Intl.DateTimeFormat(en ? 'en-GB' : 'it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
  const next = new Intl.DateTimeFormat(en ? 'en-GB' : 'it-IT', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m, 1)));
  const url = `${base}/host-console.html?notify_prop=${encodeURIComponent(propertyId)}&open=export`;
  const name = esc(propertyName || '');
  if (en) return {
    subject: `WelcomeBnB · Turismatica: the ${label} files are ready`,
    html: `<p>Hello,</p><p>the Turismatica files for <b>${esc(label)}</b> for «${name}» are ready in WelcomeBnB → Export.</p>`
      + `<ol><li>Open Export and download the month's files (check opening days and occupied rooms).</li><li>On Turismatica, upload one file per day, in date order.</li><li>Submit the monthly communication by ${esc(next)} 5th.</li></ol>`
      + `<p><a href="${esc(url)}">Open Export</a></p><p>WelcomeBnB does not send data to Turismatica: you upload the files on the portal with SPID.</p>`,
  };
  return {
    subject: `WelcomeBnB · Turismatica: i file di ${label} sono pronti`,
    html: `<p>Ciao,</p><p>i file Turismatica di <b>${esc(label)}</b> per «${name}» sono pronti in WelcomeBnB → Esporta.</p>`
      + `<ol><li>Apri Esporta e scarica i file del mese (controlla i giorni di apertura e le camere occupate).</li><li>Su Turismatica carica un file per giorno, in ordine di data.</li><li>Fai la comunicazione mensile entro il 5 ${esc(next)}.</li></ol>`
      + `<p><a href="${esc(url)}">Apri Esporta</a></p><p>WelcomeBnB non invia i dati a Turismatica: i file li carichi tu sul portale con SPID.</p>`,
  };
}

export async function runTurismaticaReminders(deps = {}) {
  const f = deps.fetchImpl || fetch, key = deps.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const now = deps.now || (() => Date.now()), send = deps.send || sendHostEmail, ownerEmail = deps.ownerEmail || hostAccountEmail;
  const today = romeDate(now());
  const day = Number(today.slice(8));
  if (!SEND_DAYS.includes(day)) return { due: false };
  if (!key) return { due: true, error: 'no_service_key' };
  const headers = { ...supabaseAuthHeaders(key), 'Content-Type': 'application/json' };
  const rest = (p, init = {}) => f(`${SUPABASE_URL}/rest/v1/${p}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const { month, first, last } = previousMonth(today);
  const counts = { month, properties: 0, inactive: 0, already: 0, sent: 0, failed: 0 };
  const pr = await rest('properties?region=eq.Umbria&deleted_at=is.null&select=id,name,owner_id,host_language');
  if (!pr.ok) { counts.error = 'properties_read'; console.warn('[turismatica-reminder]', JSON.stringify(counts)); return counts; }
  for (const p of await pr.json()) {
    counts.properties++;
    const act = await rest(`checkins?property_id=eq.${p.id}&submitted_at=not.is.null&is_test=not.is.true&deleted_at=is.null&arrival_date=lte.${last}&departure_date=gt.${first}&select=id&limit=1`);
    const rows = act.ok ? await act.json() : null;
    if (!rows) { counts.failed++; continue; }
    if (!rows.length) { counts.inactive++; continue; }
    // Claim the month first: a second run (or a parallel one) gets nothing back.
    const claim = await rest('turismatica_reminders?on_conflict=property_id,month', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify({ property_id: p.id, month }) });
    const claimed = claim.ok ? await claim.json() : null;
    if (!claimed) { counts.failed++; continue; }
    if (!claimed.length) { counts.already++; continue; }
    const release = () => rest(`turismatica_reminders?property_id=eq.${p.id}&month=eq.${month}`, { method: 'DELETE' }).catch(() => {});
    const to = p.owner_id ? await ownerEmail(p.owner_id).catch(() => null) : null;
    if (!to) { counts.failed++; await release(); continue; }
    const { subject, html } = reminderEmail(p.host_language === 'en' ? 'en' : 'it', { month, propertyName: p.name, propertyId: p.id });
    const out = await send(to, subject, html).catch(() => ({ ok: false }));
    if (out && out.ok) counts.sent++;
    else { counts.failed++; await release(); }
  }
  console.log('[turismatica-reminder]', JSON.stringify(counts)); // counts only, never an address
  return counts;
}

// Admin «Turismatica reminder» box (Ops): status, and a test send to ONE property's
// owner (ignores activity, records nothing in turismatica_reminders). The admin gate
// and audit are in admin-host-health.
export async function handleTurismaticaAction(action, body, deps = {}) {
  const get = deps.get, send = deps.send || sendHostEmail, ownerEmail = deps.ownerEmail || hostAccountEmail;
  if (action === 'turismatica_reminder_read') {
    const props = await get('properties?region=eq.Umbria&deleted_at=is.null&select=id,name,host_language&order=name.asc').catch(() => []);
    const sent = await get('turismatica_reminders?select=property_id,month,sent_at&order=month.desc&limit=200').catch(() => []);
    const lastBy = {};
    for (const r of Array.isArray(sent) ? sent : []) if (!lastBy[r.property_id]) lastBy[r.property_id] = r;
    return { status: 200, body: { properties: (Array.isArray(props) ? props : []).map(p => ({ id: p.id, name: p.name, language: p.host_language === 'en' ? 'en' : 'it', last_month: lastBy[p.id] ? lastBy[p.id].month : null, last_sent_at: lastBy[p.id] ? lastBy[p.id].sent_at : null })) } };
  }
  if (action === 'turismatica_reminder_test') {
    const id = String(body && body.property_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { status: 400, body: { error: 'property_id required' } };
    const rows = await get(`properties?id=eq.${id}&region=eq.Umbria&deleted_at=is.null&select=id,name,owner_id,host_language`).catch(() => []);
    const p = Array.isArray(rows) ? rows[0] : null;
    if (!p) return { status: 404, body: { error: 'Umbria property not found' } };
    const to = p.owner_id ? await ownerEmail(p.owner_id).catch(() => null) : null;
    if (!to) return { status: 502, body: { sent: 0 }, audit: { sent: 0 } };
    const { month } = previousMonth(romeDate(deps.now ? deps.now() : Date.now()));
    const { subject, html } = reminderEmail(p.host_language === 'en' ? 'en' : 'it', { month, propertyName: p.name, propertyId: p.id });
    const out = await send(to, '[TEST] ' + subject, html).catch(() => ({ ok: false }));
    const ok = !!(out && out.ok);
    return { status: ok ? 200 : 502, body: { sent: ok ? 1 : 0, month }, audit: { sent: ok ? 1 : 0, month } };
  }
  return { status: 400, body: { error: 'Unknown action' } };
}
