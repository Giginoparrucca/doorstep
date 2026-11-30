import '../lib/log-scrub.mjs'; // Round 67 Phase 6 — every log line is scrubbed (load first)
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { handleOnboardingStop } from './_onboarding-stop.js';
import { supportWhatsappHtml } from './_support-contact.js';
import { rejectInvalidEnvironment, SUPABASE_URL, APP_BASE_URL, HOST_CONSOLE_URL, rejectDemoIntegration, SUPPORT_CONTACTS } from './_environment.js';
import { runTrialReminderPass } from './_trial-reminders.js';
import { sendHostEmail, hostAccountEmail } from './_notify-host.js';
// api/send-arrival-reminders.js — Round 32 arrival reminder, Round 36
// filing reminder, Round 46 storage purge.
//
// One Vercel cron slot serves THREE independent passes:
//
//   PASS A · arrival reminder (Round 32)
//     Fires the morning before tomorrow's arrivals so hosts can send each
//     guest their unique booking link. Reads ota_reservations, sends a
//     digest email per property, stamps ota_reservations.arrival_reminder_sent_at.
//
//   PASS B · filing reminder (Round 36)
//     Fires the morning after arrivals so hosts don't miss the 24-hour
//     Alloggiati Web filing deadline. Reads checkins (real guests who
//     completed check-in), sends a *count-only* digest per property (never
//     guest names, document numbers, or DOB — that would be exactly the
//     unencrypted-PII-over-email practice the Garante's April 2026 note
//     criticises), stamps checkins.filing_reminder_sent_at.
//
//   PASS C · storage purge (Round 46)
//     Drains public.storage_purge_queue by calling Supabase's Storage API
//     DELETE endpoint. The queue is filled by the 02:00 UTC SQL purge
//     (purge_old_data_cron → purge_old_id_photos + enqueue_orphan_documents).
//     SQL cannot DELETE storage.objects (storage.protect_delete() rejects
//     it); we moved file deletion out of SQL in Round 46.
//
// Structural independence: PASS C must run even when RESEND_API_KEY is
// missing (A and B then self-skip), is NOT subject to the per-property
// local-hour gate (storage cleanup is property-independent and runs once
// per invocation), and a failure in any one pass does not block the
// others. Pass outcomes are reported side-by-side in the response.
//
// Cron entry (see vercel.json): the job runs once a day at 05:00 UTC —
// that lands 06:00-07:00 across most European timezones. Hobby's 2-cron
// limit is the reason all three passes share this endpoint instead of C
// living in its own file with its own schedule. The ical-sync cron at
// 04:00 UTC is the other half of the Hobby 2-cron allowance.
//
// Auth: Vercel cron adds `Authorization: Bearer <CRON_SECRET>` — we compare
// against process.env.CRON_SECRET. Manual invocations by anyone else are
// rejected with 401.
//
// Env vars required:
//   CRON_SECRET                  — shared with Vercel cron
//   SUPABASE_URL                 — defaults to the project URL (public)
//   SUPABASE_SERVICE_ROLE_KEY    — server-only key that bypasses RLS
//                                  (writes need it to stamp *_sent_at
//                                  regardless of caller, and PASS C hits
//                                  the Storage API with it)
// Optional:
//   RESEND_API_KEY               — https://resend.com/api-keys (passes A+B
//                                  self-skip when missing; PASS C runs)
//   REMINDER_FROM   default "WelcomeBnB <notifiche@welcomebnb.it>"
//   APP_BASE_URL    default "https://app.welcomebnb.it" (also used by
//                                  PASS A to build the guest link)
//   HOST_CONSOLE_URL default "https://app.welcomebnb.it/host-console.html"

const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const RESEND_KEY  = process.env.RESEND_API_KEY;
const CRON_SECRET = process.env.CRON_SECRET;

const REMINDER_FROM =
  process.env.REMINDER_FROM || 'WelcomeBnB <notifiche@welcomebnb.it>';

export default async function handler(req, res) {
  if (rejectInvalidEnvironment(res)) return;
  if (rejectDemoIntegration(res, 'scheduled_notifications')) return;
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'GET or POST only' });
  }

  // Round 51 Phase 5 — public opt-out link from onboarding nudge emails
  // (/api/onboarding-stop rewrite). Authorized by its HMAC signature, not by
  // CRON_SECRET; GET only shows a confirmation, POST opts out.
  if (new URL(req.url, 'http://x').searchParams.get('onboarding_stop') === '1') {
    if (!SERVICE_KEY) return res.status(500).json({ error: 'SUPABASE_SERVICE_ROLE_KEY not set' });
    return handleOnboardingStop(req, res, { serviceKey: SERVICE_KEY, patch: async (path, body, prefer) => {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { method: 'PATCH', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Prefer: prefer }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`PATCH ${r.status}`);
      return r.json();
    } });
  }

  const auth = req.headers['authorization'] || '';
  const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!CRON_SECRET) return res.status(500).json({ error: 'CRON_SECRET env var not set' });
  if (provided !== CRON_SECRET) return res.status(401).json({ error: 'Unauthorized' });

  if (!SERVICE_KEY) return res.status(500).json({ error: 'SUPABASE_SERVICE_ROLE_KEY not set' });
  // Round 46 — RESEND_API_KEY is no longer a hard requirement at the
  // handler level. PASS C (storage purge) does not use Resend; passes
  // A + B self-skip when the key is missing. That way a Resend outage
  // never blocks the GDPR-relevant file deletion pass.

  // ?force=1 skips the local-hour gate. ?dry=1 sends no email, writes
  // no marker, and (PASS C) deletes nothing. ?pass=arrival|filing|storage
  // runs only one of the three passes; omit for all three.
  const url = new URL(req.url, 'http://x');
  const force  = url.searchParams.get('force') === '1';
  const dry    = url.searchParams.get('dry')   === '1';
  const passOnly = url.searchParams.get('pass') || '';
  const runArrival = passOnly === '' || passOnly === 'arrival';
  const runFiling  = passOnly === '' || passOnly === 'filing';
  const runStorage = passOnly === '' || passOnly === 'storage';
  const runTrial   = passOnly === '' || passOnly === 'trial';

  const nowUTC = new Date();
  let props;
  try {
    props = await pgrestGET(
      // Round 37.6 — host_language too, so the digest renders in EN or IT.
      'properties?select=id,name,reminder_email,timezone,reminder_hour,welcome_message,host_language&' +
      'reminder_email=not.is.null&deleted_at=is.null',
    );
  } catch (e) {
    return res.status(500).json({ error: 'Load properties failed', detail: String(e) });
  }

  const perProperty = [];
  let totalArrivalSent = 0;
  let totalFilingSent  = 0;

  for (const p of props) {
    const tz = p.timezone || 'Europe/Rome';
    const local = localParts(nowUTC, tz);
    // Hourly job (Vercel Pro, 6 Nov 2026): each property is sent at the hour
    // its host chose (reminder_hour, local time, default 7), so the time no
    // longer moves with summer/winter time. A missed hourly run is caught up
    // during the next 3 hours; the *_sent_at markers prevent duplicates.
    if (!force && !reminderDue(local.hour, p.reminder_hour)) {
      perProperty.push({ property_id: p.id, skipped: `local_hour=${local.hour}` });
      continue;
    }

    const tomorrow  = addDaysISO(local.dateISO,  1);
    const yesterday = addDaysISO(local.dateISO, -1);

    const arrivalOutcome = runArrival
      ? await runArrivalPass(p, tomorrow, dry).catch(e => ({ error: 'arrival pass exception: ' + String(e) }))
      : { skipped: 'pass filter' };
    const filingOutcome = runFiling
      ? await runFilingPass(p, yesterday, dry).catch(e => ({ error: 'filing pass exception: ' + String(e) }))
      : { skipped: 'pass filter' };

    totalArrivalSent += arrivalOutcome.sent || 0;
    totalFilingSent  += filingOutcome.sent  || 0;

    perProperty.push({
      property_id: p.id,
      name: p.name,
      local_date: local.dateISO,
      local_hour: local.hour,
      arrival: arrivalOutcome,
      filing:  filingOutcome,
    });
  }

  // PASS C — storage purge. Independent of Resend, the per-property
  // loop, and the local-hour gate. Runs once per invocation. A failure
  // here must NOT change the status code of the whole call (passes A
  // and B may have already succeeded) — runStoragePurgePass itself
  // never throws out of its body.
  const storagePurge = runStorage
    ? await runTestCleanup(dry)
    : { skipped: 'pass filter' };

  // PASS D — Round 72 trial reminders (09:00 Rome + catch-up; nothing
  // before launch). Never changes the status code of the call.
  const trialReminders = runTrial
    ? await runTrialReminderPass({ now: nowUTC, force, dry, appOrigin: APP_BASE_URL, support: SUPPORT_CONTACTS, deps: trialDeps() })
        .catch(e => ({ error: 'trial pass exception: ' + String(e && e.message || e).slice(0, 200) }))
    : { skipped: 'pass filter' };

  // One-line summary for the Vercel log. Counts only — never paths
  // (they are guest document filenames).
  console.log(
    `[reminders] props=${props.length} arrival_sent=${totalArrivalSent} filing_sent=${totalFilingSent} ` +
    `storage_queued=${storagePurge.queued || 0} storage_deleted=${storagePurge.deleted || 0} ` +
    `storage_failed=${storagePurge.failed || 0} dry=${!!dry}`
  );

  return res.status(200).json({
    ok: true,
    total_properties: props.length,
    total_arrival_sent: totalArrivalSent,
    total_filing_sent:  totalFilingSent,
    per_property: perProperty,
    storagePurge,
    trialReminders,
    dry_run: !!dry,
  });
}

// ══════════════════════════════════════════════════════════════════════
// PASS A · arrival reminder — Round 32 logic, unchanged behaviour.
// Round 46 — self-skip when Resend is missing so PASS C can still run.
// ══════════════════════════════════════════════════════════════════════
async function runArrivalPass(p, tomorrow, dry) {
  if (!RESEND_KEY) return { skipped: 'RESEND_API_KEY not set' };
  let reservations;
  try {
    // Round 45 Step 4 — covered_by_reservation_id=is.null so a
    // covered OTA echo doesn't trigger a second reminder for the same
    // direct booking. The direct row is the one the host acts on.
    reservations = await pgrestGET(
      `ota_reservations?property_id=eq.${p.id}` +
      `&entry_type=eq.reservation&status=eq.active&is_test=eq.false` +
      `&deleted_at=is.null` +
      `&covered_by_reservation_id=is.null` +
      `&arrival_reminder_sent_at=is.null` +
      `&checkin_date=eq.${tomorrow}` +
      `&select=id,platform,guest_name,checkin_date,checkout_date,booking_code`,
    );
  } catch (e) {
    return { error: 'reservations query failed: ' + String(e) };
  }
  if (reservations.length === 0) return { tomorrow, matched: 0 };

  // Skip reservations whose guest already completed check-in.
  const codes = reservations.map(r => r.booking_code).filter(Boolean);
  let checkedInCodes = new Set();
  if (codes.length > 0) {
    const inList = codes.map(c => `"${escForIn(c)}"`).join(',');
    try {
      const rows = await pgrestGET(
        `checkins?property_id=eq.${p.id}` +
        `&is_test=eq.false&deleted_at=is.null` +
        `&booking_code=in.(${inList})&select=booking_code`,
      );
      checkedInCodes = new Set(rows.map(r => r.booking_code));
    } catch (_) { /* non-fatal — err on the side of sending */ }
  }
  const toSend = reservations.filter(r => !checkedInCodes.has(r.booking_code));
  if (toSend.length === 0) {
    return { tomorrow, matched: reservations.length, sent: 0, note: 'all already checked in' };
  }

  const lang = _hostLang(p);
  const propLabel = p.name || (lang === 'it' ? 'la tua struttura' : 'your property');
  const subject = lang === 'it'
    ? `Arrivi domani presso ${propLabel}: ${toSend.length} prenotazione${toSend.length === 1 ? '' : 'i'}`
    : `Arriving tomorrow at ${propLabel}: ${toSend.length} reservation${toSend.length === 1 ? '' : 's'}`;
  const html = renderArrivalHTML(p, toSend, lang);
  const sendResult = await sendEmail(p.reminder_email, subject, html, dry);
  if (!sendResult.ok) {
    return { tomorrow, matched: reservations.length, sent: 0, error: sendResult.error };
  }
  if (dry) return { tomorrow, matched: reservations.length, sent: 0, dry_run: true };

  const ids = toSend.map(r => `"${r.id}"`).join(',');
  try {
    await pgrestPATCH(
      `ota_reservations?id=in.(${ids})`,
      { arrival_reminder_sent_at: new Date().toISOString() },
    );
    return { tomorrow, matched: reservations.length, sent: toSend.length };
  } catch (e) {
    return { tomorrow, matched: reservations.length, sent: 0, error: 'mark-sent failed: ' + String(e) };
  }
}

// ══════════════════════════════════════════════════════════════════════
// PASS B · filing reminder — Round 36.
// Guests who checked in yesterday, still not marked filed on Alloggiati.
// Digest is COUNT-ONLY: no guest names, document numbers, or dates of
// birth appear in the email. That is the specific practice the Garante's
// April 2026 note criticised — and doing it as the processor would be
// worse than a host doing it. Hosts open the host console (already
// authenticated) to see who needs filing.
// ══════════════════════════════════════════════════════════════════════
async function runFilingPass(p, yesterday, dry) {
  if (!RESEND_KEY) return { skipped: 'RESEND_API_KEY not set' };
  let checkins;
  try {
    checkins = await pgrestGET(
      `checkins?property_id=eq.${p.id}` +
      `&is_test=eq.false&deleted_at=is.null` +
      // "not filed" — the receipt-upload flow flips alloggiati_status to
      // 'filed'; anything else (usually 'pending') still needs filing.
      `&alloggiati_status=neq.filed` +
      `&filing_reminder_sent_at=is.null` +
      `&arrival_date=eq.${yesterday}` +
      `&select=id`,
    );
  } catch (e) {
    return { error: 'filing query failed: ' + String(e) };
  }
  if (checkins.length === 0) return { yesterday, matched: 0 };

  const lang = _hostLang(p);
  const propLabel = p.name || (lang === 'it' ? 'la tua struttura' : 'your property');
  const subject = lang === 'it'
    ? `Promemoria invio Alloggiati — ${checkins.length} ospit${checkins.length === 1 ? 'e' : 'i'} arrivat${checkins.length === 1 ? 'o' : 'i'} ieri presso ${propLabel}`
    : `Filing reminder — ${checkins.length} guest${checkins.length === 1 ? '' : 's'} arrived yesterday at ${propLabel}`;
  const html = renderFilingHTML(p, yesterday, checkins.length, lang);
  const sendResult = await sendEmail(p.reminder_email, subject, html, dry);
  if (!sendResult.ok) {
    return { yesterday, matched: checkins.length, sent: 0, error: sendResult.error };
  }
  if (dry) return { yesterday, matched: checkins.length, sent: 0, dry_run: true };

  const ids = checkins.map(r => `"${r.id}"`).join(',');
  try {
    await pgrestPATCH(
      `checkins?id=in.(${ids})`,
      { filing_reminder_sent_at: new Date().toISOString() },
    );
    return { yesterday, matched: checkins.length, sent: checkins.length };
  } catch (e) {
    return { yesterday, matched: checkins.length, sent: 0, error: 'mark-sent failed: ' + String(e) };
  }
}

// ── Email transport ─────────────────────────────────────────────────────
async function sendEmail(to, subject, html, dry) {
  if (dry) return { ok: true, dry: true };
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: REMINDER_FROM, to: [to], subject, html }),
    });
    if (!r.ok) return { ok: false, error: `resend http ${r.status}: ${await r.text().catch(() => '')}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'resend fetch failed: ' + String(e) };
  }
}

// ── Time helpers ─────────────────────────────────────────────────────────
export const REMINDER_CATCH_UP_HOURS = 3;
// Due at the chosen local hour and for a few hours after (catch-up).
export function reminderDue(localHour, reminderHour) {
  const h = Number.isInteger(reminderHour) && reminderHour >= 6 && reminderHour <= 21 ? reminderHour : 7;
  return localHour >= h && localHour <= h + REMINDER_CATCH_UP_HOURS;
}
function localParts(dt, tz) {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hour12: false,
  });
  const parts = Object.fromEntries(dtf.formatToParts(dt).map(p => [p.type, p.value]));
  return {
    dateISO: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour === '24' ? '0' : parts.hour),
  };
}
function addDaysISO(dateISO, days) {
  const [y, m, d] = dateISO.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + days * 86400000;
  const dd = new Date(t);
  const pad = n => String(n).padStart(2, '0');
  return `${dd.getUTCFullYear()}-${pad(dd.getUTCMonth() + 1)}-${pad(dd.getUTCDate())}`;
}
function escForIn(s) {
  return String(s).replace(/"/g, '\\"');
}

// ── PostgREST via service role (bypasses RLS) ────────────────────────────
function pgrestGET(path) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      Accept: 'application/json',
    },
  }).then(async r => {
    if (!r.ok) throw new Error(`GET ${path} → ${r.status} ${await r.text()}`);
    return r.json();
  });
}
function pgrestPATCH(path, body) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: 'PATCH',
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(body),
  }).then(async r => {
    if (!r.ok) throw new Error(`PATCH ${path} → ${r.status} ${await r.text()}`);
    return true;
  });
}
function trialDeps() {
  return {
    get: pgrestGET,
    state: async (userId, nowIso) => {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/billing_access_state`, { method: 'POST',
        headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ p_user: userId, p_now: nowIso }) });
      if (!r.ok) throw new Error(`state ${r.status}`);
      return r.json();
    },
    patch: async (path, body, prefer) => {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { method: 'PATCH',
        headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Prefer: prefer || 'return=minimal' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`PATCH ${path.split('?')[0]} ${r.status}`);
      return prefer === 'return=representation' ? r.json() : true;
    },
    post: async (table, row) => {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, { method: 'POST',
        headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(row) });
      if (!r.ok) throw new Error(`POST ${table} ${r.status}`);
      return true;
    },
    userEmail: hostAccountEmail,
    lang: async userId => {
      const [p] = await pgrestGET(`properties?owner_id=eq.${encodeURIComponent(userId)}&deleted_at=is.null&select=host_language&order=created_at.asc&limit=1`).catch(() => []);
      return p?.host_language || 'it';
    },
    send: sendHostEmail,
  };
}

function pgrestDELETE(path) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: 'DELETE',
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      Prefer: 'return=minimal',
    },
  }).then(async r => {
    if (!r.ok) throw new Error(`DELETE ${path} → ${r.status} ${await r.text()}`);
    return true;
  });
}

// ══════════════════════════════════════════════════════════════════════
// PASS C · storage purge (Round 46)
//
// Drain public.storage_purge_queue by calling Supabase's Storage API
// DELETE endpoint. Independent of the per-property loop and of Resend
// (so a Resend outage never blocks file deletion). Guarantees:
//
//   - Must NEVER throw out of its body. A thrown error here would
//     short-circuit the handler's response to passes A/B that already
//     succeeded. Every network call is wrapped.
//   - The queue table allows bucket 'documents', bucket 'receipts' only
//     with reason 'receipt_5y' (Round 76: Alloggiati receipts deleted 5
//     years after filing, Annex B), and bucket 'entry-media' only with
//     reason 'entry_step_removed' (Round 78: check-in step photos/videos). The same rule is applied again in JS
//     (purgeQueueRowAllowed) so no other receipt can reach the Storage API.
//   - On HTTP 2xx, the queue rows for those paths are deleted. A path
//     that no longer exists in storage counts as done — the Storage API
//     accepts missing prefixes without erroring.
//   - On failure, attempts is incremented and last_error stamped (500
//     char cap). After 5 attempts the row is left in place for manual
//     inspection; it will no longer be picked up (attempts<5 filter).
// ══════════════════════════════════════════════════════════════════════
export function purgeQueueRowAllowed(r) {
  return !!r && typeof r.path === 'string' && !!r.path &&
    (r.bucket === 'documents' || (r.bucket === 'receipts' && r.reason === 'receipt_5y')
      // Round 78: files of deleted/replaced check-in steps (host media, not guest data).
      || (r.bucket === 'entry-media' && r.reason === 'entry_step_removed'));
}

export async function runStoragePurgePass(dry, onlyPaths = null, deps = {}) {
  const get = deps.get || pgrestGET, del = deps.del || pgrestDELETE, doFetch = deps.fetch || fetch;
  const bump = deps.bump || _bumpQueueAttempts;
  const out = { queued: 0, deleted: 0, failed: 0, dry: !!dry };
  let queueRows;
  try {
    queueRows = await get(
      'storage_purge_queue?bucket=in.(documents,receipts,entry-media)' +
      '&attempts=lt.5' +
      (onlyPaths ? '&path=in.(' + encodeURIComponent(onlyPaths.map(p => JSON.stringify(p)).join(',')) + ')' : '') +
      '&select=id,bucket,path,reason,attempts' +
      '&order=queued_at.asc&limit=1000'
    );
  } catch (e) {
    out.error = 'queue read failed: ' + String(e).slice(0, 300);
    return out;
  }
  const safeRows = (queueRows || []).filter(purgeQueueRowAllowed);
  out.queued = safeRows.length;
  if (safeRows.length === 0) return out;
  if (dry) return out;

  for (const bucket of ['documents', 'receipts', 'entry-media']) {
    const rows = safeRows.filter(r => r.bucket === bucket);
    if (!rows.length) continue;
    // Supabase bulk-remove — DELETE /storage/v1/object/<bucket> with body
    // { prefixes: [...] }. One request handles the whole batch.
    let httpRes;
    try {
      httpRes = await doFetch(`${SUPABASE_URL}/storage/v1/object/${bucket}`, {
        method: 'DELETE',
        headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: rows.map(r => r.path) }),
      });
    } catch (e) {
      out.failed += rows.length;
      out.error = 'storage DELETE fetch failed: ' + String(e).slice(0, 300);
      await bump(rows, 'fetch failed: ' + String(e)).catch(() => {});
      continue;
    }
    if (!httpRes.ok) {
      const bodyText = await httpRes.text().catch(() => '');
      out.failed += rows.length;
      out.error = `storage DELETE http ${httpRes.status}: ${bodyText.slice(0, 200)}`;
      await bump(rows, `http ${httpRes.status}: ${bodyText}`).catch(() => {});
      continue;
    }
    // 2xx: drop the queue rows. If this cleanup fails, the files are
    // still gone from storage; the next pass retries the same paths and
    // the Storage API treats a missing-prefix delete as success.
    try {
      await del(`storage_purge_queue?id=in.(${rows.map(x => `"${x.id}"`).join(',')})`);
    } catch (e) {
      console.warn('[storage-purge] queue cleanup failed (files were deleted):', String(e).slice(0, 300));
      out.cleanup_warning = 'queue rows not removed';
    }
    out.deleted += rows.length;
  }
  return out;
}

// Group the batch by current attempts value and PATCH each group once.
// PostgREST can't INCREMENT server-side, so we SET attempts to curr+1
// based on what we read. There are at most 5 distinct values (0-4),
// so this is at most 5 PATCH calls regardless of batch size.
async function _bumpQueueAttempts(rows, errMsg) {
  const errTrunc = String(errMsg || '').slice(0, 500);
  const byAttempts = new Map();
  for (const r of rows) {
    const k = r.attempts || 0;
    if (!byAttempts.has(k)) byAttempts.set(k, []);
    byAttempts.get(k).push(r.id);
  }
  for (const [curr, grp] of byAttempts) {
    const grpIds = grp.map(x => `"${x}"`).join(',');
    try {
      await pgrestPATCH(
        `storage_purge_queue?id=in.(${grpIds})&attempts=eq.${curr}`,
        { attempts: curr + 1, last_error: errTrunc },
      );
    } catch (e) {
      console.warn('[storage-purge] attempts bump failed:', String(e).slice(0, 200));
    }
  }
}

// ── Email templates ──────────────────────────────────────────────────────
function esc(s) {
  return String(s == null ? '' : s).replace(/[<>&"']/g, c =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Round 37.6 — the host picks EN or IT in the console; that pref is
// stored on the property. Clamp to the two supported values, default
// 'it' to match the console's own default (Italian pilot).
function _hostLang(property) {
  const v = property && property.host_language;
  return v === 'en' ? 'en' : 'it';
}

function renderArrivalHTML(property, rows, lang) {
  const isIT = lang === 'it';
  const T = isIT ? {
    yourProp:  'la tua struttura',
    heading:   (n) => `Arrivi domani presso ${n}`,
    intro:     'Invia a ciascun ospite il suo link di prenotazione così può completare il check-in prima dell\'arrivo.',
    guest:     'Ospite',
    guestLink: 'Link ospite:',
    noCode:    'Nessun codice prenotazione ancora — apri la prenotazione dal dashboard per generarne uno.',
    footer:    'Inviato da WelcomeBnB · puoi disattivare i promemoria cancellando il campo "email promemoria" nelle impostazioni della proprietà.',
  } : {
    yourProp:  'your property',
    heading:   (n) => `Arriving tomorrow at ${n}`,
    intro:     'Send each guest their unique booking link so they can complete check-in before arrival.',
    guest:     'Guest',
    guestLink: 'Guest link:',
    noCode:    'No booking code yet — open the reservation in the dashboard to generate one.',
    footer:    'Sent by WelcomeBnB · you can turn reminders off by clearing the "reminder email" field in Property settings.',
  };
  const propName = esc(property.name || T.yourProp);
  const list = rows.map(r => {
    // Round 45 Step 4 — 'direct' bookings get a proper localised label
    // instead of the raw string 'direct' appearing in the host's email.
    const platform = ({
      airbnb: 'Airbnb',
      booking: 'Booking.com',
      vrbo: 'Vrbo',
      direct: isIT ? 'Diretta' : 'Direct',
    })[r.platform]
      || (r.platform || (isIT ? 'Prenotazione' : 'Reservation'));
    const guest = r.guest_name ? esc(r.guest_name) : T.guest;
    const link = r.booking_code
      ? `${APP_BASE_URL}/?b=${encodeURIComponent(r.booking_code)}&p=${encodeURIComponent(property.id)}`
      : null;
    const shareUrl = `${APP_BASE_URL}/host-console.html?notify_prop=${encodeURIComponent(property.id)}&open=share&booking=${encodeURIComponent(r.booking_code || '')}`;
    const shareLabel = isIT ? 'Prepara messaggio' : 'Prepare message';
    const linkBlock = link
      ? `<p style="margin:8px 0 0;">
           ${T.guestLink}
           <a href="${esc(link)}" style="color:#005BFF;font-family:monospace;font-size:13px;">${esc(link)}</a>
         </p>`
      : `<p style="margin:8px 0 0;color:#6B7A90;font-size:13px;"><em>${T.noCode}</em></p>`;
    return `
      <div style="border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px;margin-bottom:10px;">
        <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#005BFF;font-weight:600;">${esc(platform)}</div>
        <div style="font-weight:600;margin-top:4px;">${guest} · ${esc(r.checkin_date)} → ${esc(r.checkout_date)}</div>
        ${linkBlock}
        ${link ? `<p><a href="${esc(shareUrl)}">${shareLabel}</a></p>` : ''}
      </div>`;
  }).join('');

  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#061A3D;">
      <h2 style="margin:0 0 6px;font-size:20px;">${T.heading(propName)}</h2>
      <p style="margin:0 0 16px;color:#6B7A90;">${T.intro}</p>
      ${list}
      ${supportWhatsappHtml(lang)}
      <p style="margin:20px 0 0;color:#6B7A90;font-size:12px;">${T.footer}</p>
    </div>`;
}

// Round 36 filing-reminder template. Deliberately terse — one action,
// no guest personal data anywhere in the body.
function renderFilingHTML(property, yesterday, count, lang) {
  const isIT = lang === 'it';
  const link = HOST_CONSOLE_URL;
  const T = isIT ? {
    yourProp: 'la tua struttura',
    heading:  (n) => `Promemoria invio Alloggiati — ${n}`,
    body:     (c) => `<strong>${c}</strong> ospit${c === 1 ? 'e' : 'i'} ${c === 1 ? 'è arrivato' : 'sono arrivati'} ieri (${esc(yesterday)}) e ${c === 1 ? 'non è' : 'non sono'} ancora ${c === 1 ? 'stato segnato' : 'stati segnati'} come inviat${c === 1 ? 'o' : 'i'} su Alloggiati Web.`,
    tulps:    'La normativa italiana (TULPS art. 109) impone di trasmettere i dati dei clienti ad Alloggiati Web entro 24 ore dall\'arrivo — la scadenza è vicina o già trascorsa.',
    cta:      'Apri console host',
    howHead:  (c) => `Come segnare come inviat${c === 1 ? 'o' : 'i'}`,
    step1:    'Vai su <strong>Dati Check-in</strong> nella console host.',
    step2:    'Clicca <strong>Vedi</strong> sulla riga dell\'ospite.',
    step3:    'Nella sezione <strong>Invio Alloggiati</strong>, carica il PDF della ricevuta (consigliato — conservato 5 anni come prova) oppure usa <em>Segna come inviato senza ricevuta</em> se la ricevuta non è disponibile.',
    footer:   'Inviato da WelcomeBnB · una volta che un ospite è segnato come inviato, il promemoria si ferma per quell\'ospite. Disattiva tutti i promemoria cancellando l\'email promemoria nelle impostazioni della proprietà.',
  } : {
    yourProp: 'your property',
    heading:  (n) => `Filing reminder — ${n}`,
    body:     (c) => `<strong>${c}</strong> ${c === 1 ? 'guest' : 'guests'} checked in yesterday (${esc(yesterday)}) and ${c === 1 ? 'has' : 'have'} not been marked as filed on Alloggiati Web yet.`,
    tulps:    'Italian law (TULPS art. 109) requires transmitting guest data to Alloggiati Web within 24 hours of arrival — that deadline is close or has passed.',
    cta:      'Open host console',
    howHead:  (c) => `How to mark ${c === 1 ? 'them' : 'each of them'} filed`,
    step1:    'Go to <strong>Check-in Data</strong> in the host console.',
    step2:    'Click <strong>View</strong> on the guest\'s row.',
    step3:    'In the <strong>Alloggiati filing</strong> section, either upload the receipt PDF (recommended — kept 5 years as proof) or use <em>Mark filed without receipt</em> if a receipt isn\'t available.',
    footer:   'Sent by WelcomeBnB · once a guest is marked as filed, this reminder stops for that guest. Turn off all reminders by clearing the "reminder email" field in Property settings.',
  };
  const propName = esc(property.name || T.yourProp);
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#061A3D;">
      <h2 style="margin:0 0 6px;font-size:20px;">${T.heading(propName)}</h2>
      <p style="margin:0 0 12px;">${T.body(count)}</p>
      <p style="margin:0 0 16px;color:#6B7A90;">${T.tulps}</p>
      <p style="margin:0 0 16px;">
        <a href="${esc(link)}" style="display:inline-block;background:#005BFF;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600;">${T.cta}</a>
      </p>
      <p style="margin:0 0 8px;font-weight:600;">${T.howHead(count)}</p>
      <ol style="margin:0 0 16px 18px;padding:0;color:#374151;font-size:14px;line-height:1.55;">
        <li>${T.step1}</li>
        <li>${T.step2}</li>
        <li>${T.step3}</li>
      </ol>
      ${supportWhatsappHtml(lang)}
      <p style="margin:20px 0 0;color:#6B7A90;font-size:12px;">${T.footer}</p>
    </div>`;
}

// Reused by the existing ten-minute autofile tick. No new cron or API.
export async function runTestCleanup(dry) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/purge_onboarding_tests`, {
      method: 'POST', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_dry_run: !!dry }), signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`test purge ${r.status}`);
    const tests = await r.json();
    return { ...(await runStoragePurgePass(dry)), tests };
  } catch (e) {
    // Storage remains independent even if a migration or test purge fails.
    return { ...(await runStoragePurgePass(dry)), test_error: e.message };
  }
}
