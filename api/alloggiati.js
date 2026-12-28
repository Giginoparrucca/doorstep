import '../lib/log-scrub.mjs'; // Round 67 Phase 6 — every log line is scrubbed (load first)
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { handleAlloggiatiSupport, redactSupport } from './_alloggiati-support.js';
import { auditAfter } from './_admin-audit.js';
import { createFilingEvidence } from './_alloggiati-evidence.js';
import { runTestCleanup } from './send-arrival-reminders.js';
import { rejectInvalidEnvironment, SUPABASE_URL, SUPABASE_ANON_KEY, APP_BASE_URL, SUPPORT_CONTACTS } from './_environment.js';
// api/alloggiati.js — Round 44 Phase 0.5
//
// Consolidated Alloggiati Web endpoint. Action-routed to stay under
// Vercel Hobby's 12-function cap. Every action requires a host bearer
// JWT and confirms the caller owns the given property_id before
// touching the credentials row.
//
// Actions
// -------
//   POST   ?action=status    { property_id }       → { configured, verified_at, wskey_expires_at, last_error }
//   POST   ?action=save      { property_id, utente, password, wskey, consent }
//                                                  → { configured: true, saved_at }
//   POST   ?action=verify    { property_id }       → { verified, verified_at?, token_expires_at?, error?, error_code? }
//   POST   ?action=validate  { property_id, rows[] } → { ok, overall, per_row[] }
//   POST   ?action=send      { property_id, rows[{line,checkin_ids[]}] }
//                                                  → { ok, filed_count, receipt_path, receipt_missing?, per_row[] }
//   POST   ?action=delete    { property_id }       → { configured: false }
//
// Security
// --------
// - No client ever receives plaintext credentials. `status` never even
//   returns the ciphertext.
// - The `host_alloggiati_credentials` table is service_role-only (see
//   Round 44 migration): every read/write in this file uses the
//   SERVICE_ROLE_KEY and the endpoint itself is the only trusted path.
// - `save` requires `consent: true` and stamps the row (no separate
//   consent field yet — the presence of any row implies consent was
//   given at save time; a future audit-log addition can capture the
//   timestamp and IP if compliance calls for it).
// - Property ownership is checked against `properties.owner_id`. Admin
//   viewers cannot save credentials on behalf of a host.

import { applyCors } from './_cors.js';
import { createRequire } from 'node:module';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { encryptCredentials, decryptCredentials } from './_alloggiati-crypto.js';
import {
  generateToken,
  authenticationTest,
  test as soapTest,
  send as soapSend,
  listaAppartamenti,
} from './_alloggiati-soap.js';
import { notifyHostAutofileAlert, sendHostEmail, hostAccountEmail } from './_notify-host.js';
import { runNudgePass, readinessReport } from './_onboarding-nudges.js';
import { collectReceipts } from './_alloggiati-receipts.js';
import { runReferralTick } from './_referral-tick.js';

// Round 49 Phase 1 — the Alloggiati reference tables, line builder,
// autofileDueAt timing function and every lookup helper live in a
// shared lib so the auto-filer tick (Round 49 Part 4) runs the exact
// same bytes the browser Export panel runs. CommonJS lib loaded via
// createRequire because the package is "type":"module" and the lib
// uses an IIFE + module.exports dual to also run under <script src>
// in host-console.html. Byte-identity enforced by
// scripts/golden-cross-check.mjs. The function budget is unchanged.
const AllogRecords = createRequire(import.meta.url)('../lib/alloggiati-records.js');


const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// ── auth + property ownership check ─────────────────────────────────
async function callerIsAdmin(jwt) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/is_admin`, { method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: '{}' });
    return r.ok && (await r.json()) === true;
  } catch (_) { return false; }
}

async function resolveHostAndProperty(req, propertyId, opts = {}) {
  if (!propertyId || typeof propertyId !== 'string') {
    return { error: { status: 400, body: { error: 'property_id required' } } };
  }
  const authHeader = req.headers['authorization'] || req.headers['Authorization'];
  const jwt = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!jwt) return { error: { status: 401, body: { error: 'Missing bearer token' } } };

  let hostId = null;
  try {
    const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` },
    });
    if (!userRes.ok) return { error: { status: 401, body: { error: 'Invalid token' } } };
    const user = await userRes.json();
    hostId = user?.id;
    if (!hostId) return { error: { status: 401, body: { error: 'Invalid token' } } };
  } catch (_) {
    return { error: { status: 401, body: { error: 'Auth check failed' } } };
  }

  // Ownership check via service_role — properties has RLS but the
  // endpoint enforces its own boundary rather than relying on the
  // caller's JWT alone.
  try {
    const propRes = await fetch(
      `${SUPABASE_URL}/rest/v1/properties?id=eq.${encodeURIComponent(propertyId)}&select=id,owner_id&limit=1`,
      { headers: { ...supabaseAuthHeaders(SERVICE_KEY) } },
    );
    if (!propRes.ok) return { error: { status: 500, body: { error: 'Property lookup failed' } } };
    const rows = await propRes.json();
    const prop = Array.isArray(rows) && rows[0];
    if (!prop) return { error: { status: 404, body: { error: 'Property not found' } } };
    if (prop.owner_id !== hostId) {
      // An admin viewing a host's console may read the connection status
      // (read-only metadata); every other action stays owner-only.
      if (opts.allowAdmin && await callerIsAdmin(jwt)) return { hostId, propertyId, admin: true };
      return { error: { status: 403, body: { error: 'Not the property owner' } } };
    }
    return { hostId, propertyId };
  } catch (_) {
    return { error: { status: 500, body: { error: 'Property lookup failed' } } };
  }
}

async function sbGet(pathAndQuery) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    headers: { ...supabaseAuthHeaders(SERVICE_KEY), Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`sbGet ${res.status}: ${await res.text().catch(() => '')}`);
  return res.json();
}
// Response-style read used by the alert helpers (maybeFireDailyAlerts,
// _fireRowAlert). Round 70 found it was never defined in this file: every
// daily and row alert threw a ReferenceError that the callers' try/catch
// swallowed, so no Alloggiati alert was ever sent.
async function pgrestGET(pathAndQuery) {
  return fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    headers: { ...supabaseAuthHeaders(SERVICE_KEY), Accept: 'application/json' },
  });
}
async function sbUpsert(table, body, onConflict) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`,
    {
      method: 'POST',
      headers: {
        ...supabaseAuthHeaders(SERVICE_KEY),
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=representation',
      },
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) throw new Error(`sbUpsert ${res.status}: ${await res.text().catch(() => '')}`);
  return res.json();
}
async function sbDelete(pathAndQuery) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method: 'DELETE',
    headers: { ...supabaseAuthHeaders(SERVICE_KEY) },
  });
  if (!res.ok) throw new Error(`sbDelete ${res.status}: ${await res.text().catch(() => '')}`);
  return true;
}
// Round 44 Phase 1 hotfix — use PATCH for partial updates on rows
// that already exist. Can't rely on sbUpsert here: Postgres checks
// NOT NULL constraints on the pre-INSERT row BEFORE ON CONFLICT can
// redirect to UPDATE, so an upsert body missing credentials_enc
// always fails 23502 even when a row for property_id exists.
// Round 85 — service-role RPC (send reservations). Throws on any non-2xx.
async function rpcCall(fn, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`rpc ${fn} ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
  return res.json().catch(() => null);
}

async function sbPatch(pathAndQuery, body) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method: 'PATCH',
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`sbPatch ${res.status}: ${await res.text().catch(() => '')}`);
  return true;
}

// ── Round 49 Phase 3 — autofile tick helpers ────────────────────────
//
// runAutofileTick(res) is the entry point for every pg_cron fire. It
// walks the properties that have alloggiati_autofile_mode in
// (dry_run,live), has a 45-second budget (the cron is every 10 min
// and Vercel caps the function at 60s), and for each one picks the
// due rows + builds lines via the shared record builder + files them
// (dry_run → SOAP Test only; live → Test + Send + stamp + deferred receipt).
// Every claim/success/failure is logged into alloggiati_filing_log
// via the SECURITY DEFINER log_alloggiati_filing RPC.
//
// IMPORTANT: nothing here calls applyCors() or resolveHostAndProperty
// — the tick's auth is a constant-time compare of x-cron-secret and
// its "actor" is the autofile tick itself (null in the audit log).

function _timingSafeStringCompare(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  // timingSafeEqual throws if lengths differ; pad the shorter side so
  // the compare still runs in constant time against the fixed want.
  if (bufA.length !== bufB.length) {
    // Still compare equal-length buffers so a length mismatch doesn't
    // early-return; the result is already false.
    const pad = Buffer.alloc(Math.max(bufA.length, bufB.length));
    bufA.copy(pad);
    const bufB2 = Buffer.alloc(pad.length);
    bufB.copy(bufB2);
    timingSafeEqual(pad, bufB2);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

const AUTOFILE_TICK_BUDGET_MS = 45_000; // leave 15s headroom under Vercel's 60s cap
const AUTOFILE_MAX_PROPS_PER_TICK = 25;  // Hobby safety net; most ticks process 1-3

async function runAutofileTick(res, testCleanup, opts = {}) {
  const started = Date.now();
  const receipts = await collectReceipts({ budgetMs: 12000 });
  // Round 90 — before anything else, on every property (not only those with a guest due).
  let staleClaims;
  try { staleClaims = await releaseStaleClaims(); } catch (e) { staleClaims = { error: String(e.message || e).slice(0, 120) }; }
  const summary = {
    receipts,
    stale_claims: staleClaims,
    testCleanup,
    properties_processed: 0,
    properties_skipped_budget: 0,
    rows_filed: 0,
    rows_dry_run: 0,
    rows_past_window: 0,
    group_blocked: 0,
    tick_errors: 0,
  };

  let props;
  try {
    props = await sbGet(
      'properties?alloggiati_autofile_mode=in.(dry_run,live)' +
      '&deleted_at=is.null' +
      '&select=id,name,owner_id,alloggiati_autofile_mode,checkin_time,timezone,host_language,alloggiati_autofile_alerts,alloggiati_apartment_id'
    );
  } catch (e) {
    console.error('[autofile_tick] property load failed:', e.message);
    return res.status(500).json({ error: 'property_load_failed', detail: e.message });
  }
  if (!Array.isArray(props)) props = [];
  // (Round 70: no early return — the alerts-only pass below still runs.)

  // Join: only properties with a verified credential row are eligible.
  const idsList = props.map(p => `"${p.id}"`).join(',');
  let verifiedIds = new Set();
  if (props.length > 0) try {
    const credRows = await sbGet(
      `host_alloggiati_credentials?property_id=in.(${encodeURIComponent(idsList)})` +
      '&verified_at=not.is.null&select=property_id'
    );
    for (const c of credRows) verifiedIds.add(c.property_id);
  } catch (e) {
    console.error('[autofile_tick] cred lookup failed:', e.message);
    return res.status(500).json({ error: 'cred_load_failed', detail: e.message });
  }
  const eligible = props.filter(p => verifiedIds.has(p.id));

  for (const prop of eligible) {
    if (Date.now() - started > AUTOFILE_TICK_BUDGET_MS) {
      summary.properties_skipped_budget += (eligible.length - summary.properties_processed - summary.properties_skipped_budget);
      break;
    }
    if (summary.properties_processed >= AUTOFILE_MAX_PROPS_PER_TICK) break;
    try {
      const perProp = await processPropertyAutofile(prop);
      summary.properties_processed++;
      summary.rows_filed       += perProp.rows_filed || 0;
      summary.rows_dry_run     += perProp.rows_dry_run || 0;
      summary.rows_past_window += perProp.rows_past_window || 0;
      summary.group_blocked    += perProp.group_blocked || 0;
      summary.tick_errors      += perProp.errors || 0;
    } catch (e) {
      console.error('[autofile_tick]', prop.id, 'crashed:', e.message);
      summary.tick_errors++;
    }
    // Round 49 Phase 5 — property-level time-of-day alerts fire
    // independently of whether this tick had rows to process. The
    // helper dedup's internally via properties.alloggiati_autofile_
    // alerts jsonb (keyed by alert kind + Rome date).
    try { await maybeFireDailyAlerts(prop, null); }
    catch (e) { console.warn('[autofile_tick]', prop.id, 'alerts failed:', e.message); }
  }

  // Round 70 — alerts-only pass for every other property with unfiled
  // guests in the last 30 days (autofile off, dry-run/live without verified
  // credentials): last-evening, window-closed and 09:00 alerts plus the
  // past_portal_window stamp. Never Test/Send. Same tick, no new cron.
  try {
    const handled = new Set(eligible.map(p => p.id));
    const since = _romeYmd(new Date(Date.now() - 30 * 86400000));
    const pending = await sbGet(
      'checkins?is_test=eq.false&deleted_at=is.null&autofile_excluded=eq.false' +
      '&alloggiati_status=not.in.(filed,filing,correction)' +
      `&arrival_date=gte.${since}&select=property_id&limit=2000`
    );
    const otherIds = [...new Set((pending || []).map(r => r.property_id))].filter(id => id && !handled.has(id));
    if (otherIds.length > 0) {
      const others = await sbGet(
        `properties?id=in.(${encodeURIComponent(otherIds.map(id => `"${id}"`).join(','))})&deleted_at=is.null` +
        '&select=id,name,owner_id,alloggiati_autofile_mode,checkin_time,timezone,host_language,alloggiati_autofile_alerts,alloggiati_apartment_id'
      );
      for (const prop of others || []) {
        if (Date.now() - started > AUTOFILE_TICK_BUDGET_MS) break;
        try { await maybeFireDailyAlerts(prop, null, { alertsOnly: true }); summary.properties_alerts_only = (summary.properties_alerts_only || 0) + 1; }
        catch (e) { console.warn('[autofile_tick]', prop.id, 'alerts-only failed:', e.message); }
      }
    }
  } catch (e) { console.warn('[autofile_tick] alerts-only pass failed:', e.message); }

  // Round 51 Phase 5 — onboarding nudge emails (switch ONBOARDING_NUDGES).
  try { summary.onboarding_nudges = await runOnboardingNudges(opts.nudgeForce || null); }
  catch (e) { summary.onboarding_nudges = { error: e.message }; console.warn('[autofile_tick] onboarding nudges failed:', e.message); }

  // Round 84 — referral qualification and rewards. Runs after the receipt
  // collector (top of this tick) so a receipt attached now counts; never files.
  try { summary.referrals = await runReferralTick(); }
  catch (e) { summary.referrals = { error: e.message }; console.warn('[autofile_tick] referral step failed:', e.message); }

  return res.status(200).json({ ok: true, ...summary, elapsed_ms: Date.now() - started });
}

async function nudgePatch(pathAndQuery, body, prefer) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, { method: 'PATCH', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Prefer: prefer || 'return=minimal' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`nudgePatch ${r.status}: ${await r.text().catch(() => '')}`);
  return prefer === 'return=representation' ? r.json() : true;
}
async function sbInsert(table, body) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, { method: 'POST', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`sbInsert ${r.status}`);
  return true;
}
function runOnboardingNudges(force) {
  return runNudgePass({ mode: String(process.env.ONBOARDING_NUDGES || 'off').trim(), force, appOrigin: APP_BASE_URL, serviceKey: SERVICE_KEY, support: SUPPORT_CONTACTS,
    deps: { get: sbGet, patch: nudgePatch, post: sbInsert, userEmail: hostAccountEmail, send: sendHostEmail } });
}

function _romeDateYmd(date) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Rome',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date);
    const g = (t) => parts.find(p => p.type === t)?.value;
    return `${g('year')}-${g('month')}-${g('day')}`;
  } catch (_e) {
    return date.toISOString().slice(0, 10);
  }
}

async function processPropertyAutofile(prop) {
  const isDry = prop.alloggiati_autofile_mode === 'dry_run';
  const summary = { rows_filed: 0, rows_dry_run: 0, rows_past_window: 0, group_blocked: 0, errors: 0 };

  const now = new Date();
  const today = _romeDateYmd(now);
  const yesterday = _romeDateYmd(new Date(now.getTime() - 86400000));

  // Candidate rows: not yet filed, not excluded, arrival in today or
  // yesterday Rome. The autofile_excluded + alloggiati_status filters
  // are the same bar claim_autofile_rows uses, so the two can't
  // disagree.
  let candidates;
  try {
    candidates = await sbGet(
      `checkins?property_id=eq.${encodeURIComponent(prop.id)}` +
      '&is_test=eq.false&deleted_at=is.null&autofile_excluded=eq.false' +
      '&alloggiati_status=not.in.(filed,filing,correction,uncertain)' +
      `&arrival_date=in.(${today},${yesterday})` +
      '&select=*&order=booking_code.asc.nullslast,guest_type.asc,submitted_at.asc'
    );
  } catch (e) {
    console.error('[autofile_tick]', prop.id, 'candidate load failed:', e.message);
    summary.errors++;
    return summary;
  }
  if (!Array.isArray(candidates) || candidates.length === 0) return summary;

  // Mark past-portal-window rows (autofileDueAt returns null when the
  // arrival+1 23:59 Rome window has elapsed). These rows get an alert
  // and are excluded from the batch — the host must file manually.
  const dueNow = [];
  const pastWindow = [];
  for (const row of candidates) {
    // Round 92: a guest refused for the account type is retried once a day,
    // not every ten minutes (the late-window rules below still apply).
    // Phase 3: once a flat is chosen for the property they go out on the next run.
    if (['apartment_manager_account', 'apartment_not_chosen'].includes(row.autofile_last_error) && !prop.alloggiati_apartment_id && row.autofile_last_attempt_at
      && now.getTime() - Date.parse(row.autofile_last_attempt_at) < APARTMENT_ACCOUNT_RETRY_MS
      && AllogRecords.autofileDueAt(row, { checkin_time: prop.checkin_time }, now) !== null) continue;
    const dueAt = AllogRecords.autofileDueAt(row, { checkin_time: prop.checkin_time }, now);
    if (dueAt === null) { pastWindow.push(row); continue; }
    if (dueAt.getTime() <= now.getTime()) dueNow.push(row);
  }

  if (pastWindow.length > 0) {
    const ids = pastWindow.map(r => `"${r.id}"`).join(',');
    try {
      await sbPatch(
        `checkins?id=in.(${encodeURIComponent(ids)})`,
        {
          autofile_last_attempt_at: new Date().toISOString(),
          autofile_last_error: 'past_portal_window',
        },
      );
    } catch (e) { console.warn('[autofile_tick] past-window stamp failed:', e.message); }
    summary.rows_past_window += pastWindow.length;
  }

  if (dueNow.length === 0) return summary;

  // 26 Dec 2026 (Trullo Verde Ulivo): wait for the whole declared party. A
  // leader who declared N people while fewer are registered is not sent alone
  // (its members, arriving minutes later, could no longer be sent without it);
  // the booking waits until everyone is in, or until 21:00 Rome on the last day
  // of the portal window, then whoever is registered is sent.
  {
    const codes = Array.from(new Set(dueNow.map(r => r.booking_code).filter(Boolean)));
    if (codes.length > 0) {
      let partyRows = null;
      try {
        partyRows = await sbGet(
          `checkins?property_id=eq.${encodeURIComponent(prop.id)}` +
          `&booking_code=in.(${encodeURIComponent(codes.map(b => `"${b}"`).join(','))})` +
          '&is_test=eq.false&deleted_at=is.null&select=id,booking_code,guest_type,party_size,alloggiati_status,autofile_excluded,arrival_date&limit=1000'
        );
      } catch (e) { console.warn('[autofile_tick] party lookup failed:', e.message); }
      // A failed lookup is not an empty (complete) party: a booking whose own
      // due rows do not prove it complete waits (until the same 21:00 fallback),
      // with a visible error, and is retried on the next tick.
      const lookupFailed = !Array.isArray(partyRows);
      const incomplete = new Set(lookupFailed
        ? codes.filter(c => !partyCompleteFromRows(dueNow.filter(r => r.booking_code === c)))
        : partyIncompleteCodes(partyRows));
      // A companion registered after the candidate read is in the roster but
      // not in this tick's batch: never send the stale subset; the next tick
      // reads the whole party again.
      if (!lookupFailed) {
        const candidateIds = new Set(candidates.map(r => r.id));
        const stale = new Set(partyRows.filter(r => r.id && !candidateIds.has(r.id) && !r.autofile_excluded &&
          !['filed', 'filing', 'correction', 'uncertain'].includes(r.alloggiati_status) &&
          (r.arrival_date === today || r.arrival_date === yesterday)).map(r => r.booking_code));
        if (stale.size > 0) {
          const before = dueNow.length;
          dueNow.splice(0, dueNow.length, ...dueNow.filter(r => !stale.has(r.booking_code)));
          summary.party_roster_changed = (summary.party_roster_changed || 0) + (before - dueNow.length);
          if (dueNow.length === 0) return summary;
        }
      }
      if (incomplete.size > 0) {
        // 28 Dec 2026: one deadline per booking, from its leader row (one-night
        // stays wait at most 2 hours — the 6-hour rule; longer stays until 21:00).
        const waitUntil = new Map();
        for (const code of incomplete) {
          const rows = dueNow.filter(r => r.booking_code === code);
          const lead = rows.find(r => ['single', 'head', 'group'].includes(r.guest_type)) || rows[0];
          if (!lead) continue;
          let until = AllogRecords.partyWaitUntil ? AllogRecords.partyWaitUntil(lead, { checkin_time: prop.checkin_time }) : null;
          if (!until && AllogRecords.portalWindowCloseAt) {
            const close = AllogRecords.portalWindowCloseAt(lead.arrival_date);
            if (close) until = new Date(close.getTime() - PARTY_WAIT_MARGIN_MS);
          }
          waitUntil.set(code, until);
        }
        const waiting = dueNow.filter(r => {
          if (!incomplete.has(r.booking_code)) return false;
          const until = waitUntil.get(r.booking_code);
          return !until || now.getTime() < until.getTime();
        });
        if (waiting.length) {
          const held = new Set(waiting.map(r => r.id));
          dueNow.splice(0, dueNow.length, ...dueNow.filter(r => !held.has(r.id)));
          summary.party_waiting = (summary.party_waiting || 0) + waiting.length;
          if (lookupFailed) {
            summary.errors++;
            try {
              await sbPatch(`checkins?id=in.(${encodeURIComponent(waiting.map(r => `"${r.id}"`).join(','))})`,
                { autofile_last_attempt_at: new Date().toISOString(), autofile_last_error: 'party_lookup_failed' });
            } catch (e) { console.warn('[autofile_tick] party-lookup stamp failed:', e.message); }
          }
        }
        if (dueNow.length === 0) return summary;
      }
    }
  }

  // Group integrity: for each booking_code, check whether ANY row of
  // that booking (even one outside today/yesterday or filtered out
  // above) is already filed. A new familiare added after a reopen must
  // not be auto-filed in isolation — the portal would see a familiare
  // without its capofamiglia in the same batch.
  const bookingCodes = Array.from(new Set(dueNow.map(r => r.booking_code).filter(Boolean)));
  const filedBookings = new Set();
  if (bookingCodes.length > 0) {
    const bcIn = bookingCodes.map(b => `"${b}"`).join(',');
    try {
      const filedRows = await sbGet(
        `checkins?property_id=eq.${encodeURIComponent(prop.id)}` +
        `&booking_code=in.(${encodeURIComponent(bcIn)})` +
        '&alloggiati_status=eq.filed&deleted_at=is.null&select=booking_code&limit=500'
      );
      for (const fr of filedRows) filedBookings.add(fr.booking_code);
    } catch (e) { console.warn('[autofile_tick] filed-booking lookup failed:', e.message); }
  }

  const toFile = [];
  const blocked = [];
  for (const row of dueNow) {
    if (row.booking_code && filedBookings.has(row.booking_code)) blocked.push(row);
    else toFile.push(row);
  }

  if (blocked.length > 0) {
    const ids = blocked.map(r => `"${r.id}"`).join(',');
    try {
      await sbPatch(
        `checkins?id=in.(${encodeURIComponent(ids)})`,
        {
          autofile_last_attempt_at: new Date().toISOString(),
          autofile_last_error: 'group_already_filed',
          autofile_attempts: null, // we don't increment on this guard — not a retry
        },
      );
      // Note: null overwrites to NULL in PostgREST; we want to leave attempts
      // alone instead. Re-stamp just the two targeted columns.
      await sbPatch(
        `checkins?id=in.(${encodeURIComponent(ids)})`,
        {
          autofile_last_attempt_at: new Date().toISOString(),
          autofile_last_error: 'group_already_filed',
        },
      );
    } catch (e) { console.warn('[autofile_tick] group_already_filed stamp failed:', e.message); }
    summary.group_blocked += blocked.length;
  }

  if (toFile.length === 0) return summary;

  // Round 92 Phase 3 — an apartment-manager account sends per portal flat:
  // each booking goes with the flat of its first guest (room flat, else the
  // property's). A booking with no flat chosen is held and the host told; one
  // flat per run (others go on the next ten-minute run).
  let apartmentId = null;
  try {
    const apt = await loadApartmentContext(prop.id);
    if (apt.apartments) {
      const flatOfBooking = new Map();
      for (const r of toFile) { const k = r.booking_code || r.id; if (!flatOfBooking.has(k)) flatOfBooking.set(k, apt.flatOf(r)); }
      const flatOf = r => flatOfBooking.get(r.booking_code || r.id) || null;
      const noFlat = toFile.filter(r => !flatOf(r));
      if (noFlat.length) {
        try {
          await sbPatch(`checkins?id=in.(${encodeURIComponent(noFlat.map(r => `"${r.id}"`).join(','))})`,
            { autofile_last_attempt_at: new Date().toISOString(), autofile_last_error: 'apartment_not_chosen' });
        } catch (e) { console.warn('[autofile_tick] apartment_not_chosen stamp failed:', e.message); }
        await maybeFireApartmentAccountAlert(prop);
        summary.errors += noFlat.length;
      }
      const withFlat = toFile.filter(r => flatOf(r));
      if (!withFlat.length) return summary;
      apartmentId = flatOf(withFlat[0]);
      toFile.splice(0, toFile.length, ...withFlat.filter(r => flatOf(r) === apartmentId));
    }
  } catch (e) {
    console.warn('[autofile_tick]', prop.id, 'apartment context failed:', e.message);
    summary.errors++;
    return summary;
  }

  // Build lines via the shared record builder. Any builder warning
  // means the Alloggiati portal would reject the line (unresolved
  // state code, missing comune, etc.) — don't claim or send; stamp
  // the row and move on. The host will see autofile_last_error in
  // the console (Phase 4 UI) and know to fix the field.
  const evidence = createFilingEvidence({persist: logFiling, propertyId: prop.id, trigger: isDry ? 'autofile_dry_run' : 'autofile', checkinIds: toFile.map(row=>row.id), secrets: toFile.flatMap(row=>[row.name,row.surname,row.document_number])});
  const { lines, rowMeta, warnings } = await evidence.run('local_build', async()=>AllogRecords.buildBatch(toFile));
  evidence.setRows(lines, rowMeta.map(row=>[row.checkin_id]));
  if (warnings.length) await evidence.record('local_validation','failure',{source:'application_validation',error_code:'builder_warning',warnings});
  // Map warnings back to row ids via rowMeta's idx (1-based line index).
  const warningRowIdxs = new Set();
  for (const w of warnings) {
    const m = w.match(/Row\s+(\d+):/);
    if (m) warningRowIdxs.add(Number(m[1]));
  }
  // A booking is filed as a group: its members need their leader in the
  // same batch. When one row fails our check, hold back its whole group
  // (stamped group_member_invalid) and keep the other groups going, instead
  // of sending a leaderless member the portal rejects with the whole batch.
  const groupKeyOf = id => {
    const row = toFile.find(r => r.id === id);
    return row && row.booking_code ? 'b:' + row.booking_code : 'i:' + id;
  };
  const warnGroups = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (warningRowIdxs.has(i + 1)) warnGroups.add(groupKeyOf(rowMeta[i].checkin_id));
  }
  const okIndices = [];
  const warnIndices = [];
  const heldIndices = [];
  for (let i = 0; i < lines.length; i++) {
    if (warningRowIdxs.has(i + 1)) warnIndices.push(i);
    else if (warnGroups.has(groupKeyOf(rowMeta[i].checkin_id))) heldIndices.push(i);
    else okIndices.push(i);
  }
  if (heldIndices.length > 0) {
    const heldIds = heldIndices.map(i => rowMeta[i].checkin_id).filter(Boolean).map(x => `"${x}"`).join(',');
    if (heldIds) {
      try {
        await sbPatch(
          `checkins?id=in.(${encodeURIComponent(heldIds)})`,
          {
            autofile_last_attempt_at: new Date().toISOString(),
            autofile_last_error: 'group_member_invalid',
          },
        );
      } catch (e) { console.warn('[autofile_tick] group-member stamp failed:', e.message); }
    }
    summary.group_blocked += heldIndices.length;
  }
  if (warnIndices.length > 0) {
    const warnIds = warnIndices.map(i => rowMeta[i].checkin_id).filter(Boolean).map(x => `"${x}"`).join(',');
    if (warnIds) {
      try {
        await sbPatch(
          `checkins?id=in.(${encodeURIComponent(warnIds)})`,
          {
            autofile_last_attempt_at: new Date().toISOString(),
            autofile_last_error: 'builder_warning',
          },
        );
      } catch (e) { console.warn('[autofile_tick] builder-warning stamp failed:', e.message); }
    }
    summary.errors += warnIndices.length;
  }
  if (okIndices.length === 0) return summary;

  const okLines = okIndices.map(i => lines[i]);
  const okCheckinIds = okIndices.map(i => rowMeta[i].checkin_id).filter(Boolean);

  evidence.setRows(okLines, okCheckinIds.map(id=>[id]));
  // A durable Send-start marker survives a process crash or audit outage.
  // Any subsequent automatic run must require manual review for those rows.
  if (!isDry) {
    const sendMarkers = await sbGet(`alloggiati_filing_log?property_id=eq.${encodeURIComponent(prop.id)}&outcome=eq.evidence_send_started&checkin_ids=ov.${encodeURIComponent('{'+okCheckinIds.join(',')+'}')}&select=checkin_ids&limit=1`);
    if (sendMarkers.length) {
      await pauseAutofileRows(prop.id, okCheckinIds, 'prior_send_requires_review');
      await evidence.record('send_guard','failure',{source:'application_safety_guard',error_code:'prior_send_requires_review',message:'A previous Send started. Confirm its portal result before any repeat filing.'});
      summary.errors += okCheckinIds.length;
      return summary;
    }
  }
  // Load + decrypt credentials once per property.
  let creds;
  try {
    creds = await evidence.run('credentials', async () => {
    const credRows = await sbGet(
      `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(prop.id)}` +
      '&select=credentials_enc,credentials_nonce,enc_key_id&limit=1'
    );
    if (!Array.isArray(credRows) || !credRows[0]) throw new Error('no credentials row');
    return decryptCredentials(credRows[0]);
    });
  } catch (e) {
    console.error('[autofile_tick]', prop.id, 'cred load/decrypt failed:', e.message);
    await logFiling({
      propertyId: prop.id, trigger: isDry ? 'autofile_dry_run' : 'autofile',
      checkinIds: okCheckinIds, outcome: 'cred_error',
      errorCode: 'cred_error', errorDetail: evidence.redact(e.message),
    });
    summary.errors++;
    return summary;
  }

  // Mint token
  let token;
  try {
    token = (await evidence.run('authentication', options=>generateToken(creds, options))).token;
  } catch (e) {
    const bumped = await _bumpAttempts(okCheckinIds, 'generate_token_failed', e.message);
    await maybeFireFailuresAlert(prop, bumped);
    await logFiling({
      propertyId: prop.id, trigger: isDry ? 'autofile_dry_run' : 'autofile',
      checkinIds: okCheckinIds, outcome: 'cred_error',
      errorCode: e.code || 'generate_token_failed', errorDetail: evidence.redact(e.message),
    });
    summary.errors++;
    return summary;
  }

  // Dry-run path: SOAP Test only. No claim, no stamp, no receipt — the
  // tick only writes the audit log entry and the per-row attempt
  // timestamp so a daily digest (Phase 5) can summarise outcomes.
  if (isDry) {
    try {
      const testOutcome = await evidence.run('test', options=>soapTest({ utente: creds.utente, token, rows: okLines, apartmentId }, options));
      const rejected = !testOutcome.overall?.ok ? okLines.length : (testOutcome.perRow || []).filter(r => !r.ok).length;
      await logFiling({
        propertyId: prop.id, trigger: 'autofile_dry_run',
        checkinIds: okCheckinIds,
        outcome: rejected === 0 ? 'test_all_ok' : `test_rejected_${rejected}`,
        errorCode: null, errorDetail: null,
      });
      const idsList = okCheckinIds.map(x => `"${x}"`).join(',');
      await sbPatch(
        `checkins?id=in.(${encodeURIComponent(idsList)})`,
        { autofile_last_attempt_at: new Date().toISOString(), autofile_last_error: rejected === 0 ? null : 'dry_run_rejected' },
      );
      summary.rows_dry_run += okLines.length;
      return summary;
    } catch (e) {
      const bumped = await _bumpAttempts(okCheckinIds, 'test_failed', e.message);
      await maybeFireFailuresAlert(prop, bumped);
      await logFiling({
        propertyId: prop.id, trigger: 'autofile_dry_run',
        checkinIds: okCheckinIds, outcome: 'test_error',
        errorCode: e.code || 'test_error', errorDetail: evidence.redact(e.message),
      });
      summary.errors++;
      return summary;
    }
  }

  // Live path: claim rows atomically via the Phase 2 SECURITY DEFINER
  // function. If some rows aren't claimable (status changed between
  // the candidate load and now), file only the ones we got.
  let claimed;
  try {
    claimed = await evidence.run('claim', async () => {
    const claimRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/claim_autofile_rows`, {
      method: 'POST',
      headers: {
        ...supabaseAuthHeaders(SERVICE_KEY),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_property: prop.id, p_ids: okCheckinIds }),
    });
    if (!claimRes.ok) throw new Error(`claim ${claimRes.status}: ${await claimRes.text().catch(() => '')}`);
    const claimedBody = await claimRes.json();
    // RPC returning setof uuid comes back as [{claim_autofile_rows: uuid}] OR [uuid]
    return (Array.isArray(claimedBody) ? claimedBody : []).map(x => typeof x === 'string' ? x : (x?.claim_autofile_rows || x?.id || null)).filter(Boolean);
    });
  } catch (e) {
    console.error('[autofile_tick]', prop.id, 'claim failed:', e.message);
    await logFiling({
      propertyId: prop.id, trigger: 'autofile',
      checkinIds: okCheckinIds, outcome: 'claim_failed',
      errorCode: 'claim_failed', errorDetail: evidence.redact(e.message),
    });
    summary.errors++;
    return summary;
  }
  if (claimed.length === 0) {
    // Nothing to do this tick — the rows raced out from under us.
    return summary;
  }
  const claimedSet = new Set(claimed);
  const batchLines = [];
  const batchCheckinIds = [];
  for (let i = 0; i < okCheckinIds.length; i++) {
    if (claimedSet.has(okCheckinIds[i])) {
      batchLines.push(okLines[i]);
      batchCheckinIds.push(okCheckinIds[i]);
    }
  }

  evidence.setRows(batchLines, batchCheckinIds.map(id=>[id]));

  // SOAP Test → Send → deferred receipt. Same Round 44 safety order the host
  // manual send uses: refuse to Send if Test rejects any row.
  try {
    let testOutcome = await evidence.run('test', options=>soapTest({ utente: creds.utente, token, rows: batchLines, apartmentId }, options));
    let anyRejected = !testOutcome.overall?.ok || (testOutcome.perRow || []).some(r => !r.ok);
    // Per-row rejections: release only the rejected rows' groups and Test the
    // remaining groups again. Send still happens only for a batch whose own
    // Test passed in full (the Round 44 safety order is unchanged).
    const perRow = Array.isArray(testOutcome.perRow) ? testOutcome.perRow : [];
    if (anyRejected && perRow.length === batchCheckinIds.length && perRow.some(r => r.ok)) {
      const badGroups = new Set(batchCheckinIds.filter((id, i) => !perRow[i].ok).map(groupKeyOf));
      const keep = batchCheckinIds.map((id, i) => i).filter(i => !badGroups.has(groupKeyOf(batchCheckinIds[i])));
      if (keep.length > 0) {
        const dropIds = batchCheckinIds.filter((id, i) => !keep.includes(i));
        await _releaseClaimAndStamp(dropIds, 'test_rejected');
        await maybeFireRejectionAlert(prop, dropIds);
        await logFiling({
          propertyId: prop.id, trigger: 'autofile',
          checkinIds: dropIds, outcome: 'test_rejected',
          errorCode: 'validation_failed',
          errorDetail: redactSupport(perRow.map((r, i) => ({ ...r, checkinId: batchCheckinIds[i] })).filter(r => !r.ok).slice(0, 5).map(r => [r.checkinId, r.erroreDes || r.code, r.erroreDet].filter(Boolean).join(': ')).join(' | '), toFile.map(row => row.document_number)),
        });
        summary.errors += dropIds.length;
        const keptLines = keep.map(i => batchLines[i]);
        const keptIds = keep.map(i => batchCheckinIds[i]);
        batchLines.length = 0; batchLines.push(...keptLines);
        batchCheckinIds.length = 0; batchCheckinIds.push(...keptIds);
        evidence.setRows(batchLines, batchCheckinIds.map(id=>[id]));
        testOutcome = await evidence.run('test', options=>soapTest({ utente: creds.utente, token, rows: batchLines, apartmentId }, options));
        anyRejected = !testOutcome.overall?.ok || (testOutcome.perRow || []).some(r => !r.ok);
      }
    }
    if (anyRejected) {
      await _releaseClaimAndStamp(batchCheckinIds, 'test_rejected');
      await maybeFireRejectionAlert(prop, batchCheckinIds);
      await logFiling({
        propertyId: prop.id, trigger: 'autofile',
        checkinIds: batchCheckinIds, outcome: 'test_rejected',
        errorCode: 'validation_failed',
        errorDetail: redactSupport((testOutcome.perRow || []).map((r, i) => ({ ...r, checkinId: batchCheckinIds[i] })).filter(r => !r.ok).slice(0, 5).map(r => [r.checkinId, r.erroreDes || r.code, r.erroreDet].filter(Boolean).join(': ')).join(' | '), toFile.map(row => row.document_number)),
      });
      summary.errors += batchCheckinIds.length;
      return summary;
    }
  } catch (e) {
    if (e.code === 'apartment_manager_account') {
      // Round 92: not a transport fault and not the guests' data — the account
      // type. Marked once, not retried every ten minutes, one alert a day.
      await _releaseClaimAndStamp(batchCheckinIds, 'apartment_manager_account');
      try { await sbPatch(`host_alloggiati_credentials?property_id=eq.${encodeURIComponent(prop.id)}`, { account_kind: 'apartments' }); }
      catch (err) { console.warn('[autofile_tick] account kind stamp failed:', err.message); }
      await maybeFireApartmentAccountAlert(prop);
      await logFiling({ propertyId: prop.id, trigger: 'autofile', checkinIds: batchCheckinIds,
        outcome: 'apartment_account_unsupported', errorCode: 'apartment_manager_account', errorDetail: evidence.redact(e.message) });
      summary.errors += batchCheckinIds.length;
      return summary;
    }
    await _releaseClaimAndStamp(batchCheckinIds, 'test_transport_error');
    const bumped = await _bumpAttempts(batchCheckinIds, 'test_transport_error', e.message);
    await maybeFireFailuresAlert(prop, bumped);
    await logFiling({
      propertyId: prop.id, trigger: 'autofile',
      checkinIds: batchCheckinIds, outcome: 'test_transport_error',
      errorCode: e.code || 'test_error', errorDetail: evidence.redact(e.message),
    });
    summary.errors += batchCheckinIds.length;
    return summary;
  }

  let sendOutcome;
  // Round 85 — from here the outcome can only be filed or uncertain: a stale
  // reservation is never put back in the queue once Send has started.
  try { await rpcCall('mark_send_started', { p_property: prop.id, p_ids: batchCheckinIds }); }
  catch (e) {
    await _releaseClaimAndStamp(batchCheckinIds, 'send_start_not_recorded');
    console.warn('[autofile_tick]', prop.id, 'mark_send_started failed:', e.message);
    summary.errors += batchCheckinIds.length;
    return summary;
  }
  try {
    sendOutcome = await evidence.run('send', options=>soapSend({ utente: creds.utente, token, rows: batchLines, apartmentId }, options));
  } catch (e) {
    if (e.sendUncertain) await pauseAutofileRows(prop.id, batchCheckinIds, 'send_result_uncertain');
    else await _releaseClaimAndStamp(batchCheckinIds, e.code || 'send_not_started');
    const bumped = await _bumpAttempts(batchCheckinIds, 'send_transport_error', e.message);
    await maybeFireFailuresAlert(prop, bumped);
    await logFiling({
      propertyId: prop.id, trigger: 'autofile',
      checkinIds: batchCheckinIds, outcome: 'send_transport_error',
      errorCode: e.code || 'send_error', errorDetail: evidence.redact(e.message),
    });
    summary.errors += batchCheckinIds.length;
    return summary;
  }
  if (!sendOutcome.overall.ok || (sendOutcome.perRow || []).some(r => !r.ok)) {
    await pauseAutofileRows(prop.id, batchCheckinIds, 'send_result_requires_review');
    await maybeFireRejectionAlert(prop, batchCheckinIds);
    await logFiling({
      propertyId: prop.id, trigger: 'autofile',
      checkinIds: batchCheckinIds, outcome: 'send_rejected',
      errorCode: sendOutcome.overall.code || 'portal_rejected',
      errorDetail: evidence.redact(sendOutcome.overall.erroreDes || 'portal rejected after test passed'),
    });
    summary.errors += batchCheckinIds.length;
    return summary;
  }

  // Receipts are available only after the filing day. The existing tick
  // collects them separately; successful filing must not wait for a PDF.
  const filedAt = new Date();
  const filedAtIso = filedAt.toISOString();
  const receiptPath = null;

  // Stamp rows filed. The lock trigger allows filing → filed with no
  // sensitive-column change, so this UPDATE lands cleanly.
  try {
    const idsList = batchCheckinIds.map(x => `"${x}"`).join(',');
    // Round 84: record that WelcomeBnB filed these automatically (referral
    // qualification reads it; hosts can never write this value).
    const patch = { alloggiati_status: 'filed', filed_at: filedAtIso, receipt_path: null, filing_method: 'portal_autofile', late_pec_sent_on: null,
      send_claim_token: null, send_claim_prev_status: null, send_started_at: null };
    if (receiptPath) patch.receipt_path = receiptPath;
    await sbPatch(
      `checkins?id=in.(${encodeURIComponent(idsList)})&property_id=eq.${encodeURIComponent(prop.id)}`,
      patch,
    );
    // Reset autofile tracking columns on success — attempt counters
    // from an earlier failed round shouldn't carry across a success.
    await sbPatch(
      `checkins?id=in.(${encodeURIComponent(idsList)})`,
      { autofile_attempts: 0, autofile_last_attempt_at: new Date().toISOString(), autofile_last_error: null, autofile_claimed_at: null },
    );
  } catch (e) {
    console.error('[autofile_tick] stamp failed (filing done, DB desync):', e.message);
    await evidence.failure('stamp', e, 'application_database');
    await logFiling({
      propertyId: prop.id, trigger: 'autofile',
      checkinIds: batchCheckinIds, outcome: 'stamp_desync',
      errorCode: 'stamp_desync', errorDetail: evidence.redact(e.message), receiptPath,
    });
    summary.errors += batchCheckinIds.length;
    return summary;
  }

  await logFiling({
    propertyId: prop.id, trigger: 'autofile',
    checkinIds: batchCheckinIds, outcome: 'filed',
    receiptPath,
  });
  summary.rows_filed += batchCheckinIds.length;
  return summary;
}

async function _bumpAttempts(ids, lastError, detail) {
  if (!ids || ids.length === 0) return [];
  const idsList = ids.map(x => `"${x}"`).join(',');
  try {
    // Round 49 Phase 5 — bump_autofile_attempts(uuid[]) is a SECURITY
    // DEFINER function that atomically increments autofile_attempts
    // and returns the new value per id, so the tick can see which
    // rows just crossed the 3-failure threshold without a read+write
    // race. The last_error + last_attempt_at stamp is a separate
    // PATCH; order doesn't matter because the trigger allows both.
    const bumpRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/bump_autofile_attempts`, {
      method: 'POST',
      headers: {
        ...supabaseAuthHeaders(SERVICE_KEY),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_ids: ids }),
    });
    let bumped = [];
    if (bumpRes.ok) {
      const body = await bumpRes.json();
      bumped = Array.isArray(body) ? body.map(r => ({ id: r.id, attempts: r.attempts })) : [];
    } else {
      console.warn('[autofile_tick] bump RPC', bumpRes.status, await bumpRes.text().catch(() => ''));
    }
    await sbPatch(
      `checkins?id=in.(${encodeURIComponent(idsList)})`,
      {
        autofile_last_attempt_at: new Date().toISOString(),
        autofile_last_error: (lastError || 'error') + (detail ? ': ' + String(detail).slice(0, 120) : ''),
      },
    );
    return bumped;
  } catch (e) {
    console.warn('[autofile_tick] _bumpAttempts failed:', e.message);
    return [];
  }
}

async function _releaseClaimAndStamp(ids, lastError) {
  if (!ids || ids.length === 0) return;
  const idsList = ids.map(x => `"${x}"`).join(',');
  try {
    await sbPatch(
      `checkins?id=in.(${encodeURIComponent(idsList)})`,
      {
        alloggiati_status: 'pending',
        autofile_claimed_at: null,
        autofile_last_attempt_at: new Date().toISOString(),
        autofile_last_error: lastError,
      },
    );
  } catch (e) {
    console.warn('[autofile_tick] _releaseClaimAndStamp failed:', e.message);
  }
}

// ── Round 49 Phase 5 — alerts ────────────────────────────────────────
//
// Three property-level alerts dedup'd via properties.alloggiati_
// autofile_alerts jsonb (key = kind, value = Rome yyyy-mm-dd):
//   • 09:00 overdue — anything due and unfiled, first run after 09:00
//     Rome, once/day.
//   • 18:00 heads-up — ota_reservations arriving today with no check-
//     in row, first run after 18:00 Rome, once/day. Count only, no
//     booking codes (Round 36 PASS B rule).
//   • Dry-run digest — "tonight we would have filed N guests, X
//     rejected", for properties in dry_run mode, once/day (first run
//     after 09:00 Rome).
// And one row-level alert with its own 24h cooldown on
// checkins.autofile_last_alert_at:
//   • 3 consecutive failures — fired when autofile_attempts crosses 3.
//
// All messages are PII-free: counts, booking codes (never names) and
// error codes only.

function _romeYmd(d) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(d);
    const g = (t) => parts.find(p => p.type === t)?.value;
    return `${g('year')}-${g('month')}-${g('day')}`;
  } catch (_e) { return d.toISOString().slice(0, 10); }
}
function _romeHour(d) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Rome', hour: '2-digit', hour12: false,
    }).formatToParts(d);
    const h = parts.find(p => p.type === 'hour')?.value || '0';
    return Number(h === '24' ? '0' : h);
  } catch (_e) { return d.getUTCHours(); }
}

// Round 70 — error codes that mean the portal (or the way to it) failed,
// not the data. With one of these as a row's last error on the last
// evening, the closing alert adds the PEC emergency route (D.M. 7/1/2013).
const PORTAL_OUTAGE_ERRORS = new Set(['generate_token_failed', 'test_transport_error', 'send_transport_error',
  'send_not_started', 'send_result_uncertain', 'test_error', 'send_error', 'timeout']);
// Window-closed alerts only for groups that became late recently; older
// late rows are marked silently so the first run after deploy (or a long
// pause) does not send one message per historical booking.
const LATE_ALERT_LOOKBACK_MS = 48 * 3600 * 1000;

async function maybeFireDailyAlerts(prop, perTickCounts, opts = {}) {
  const now = new Date();
  const todayRome = _romeYmd(now);
  const yesterdayRome = _romeYmd(new Date(now.getTime() - 86400000));
  const hourRome = _romeHour(now);
  const alertsState = (prop.alloggiati_autofile_alerts && typeof prop.alloggiati_autofile_alerts === 'object')
    ? prop.alloggiati_autofile_alerts : {};
  const toStamp = {}; // what we'll write back if we fire anything
  const label = { en: prop.name || 'your property', it: prop.name || 'la tua struttura' };

  // Unfiled rows of the last 30 days up to today (not test, not deleted,
  // not excluded; older rows are stale and would only repeat daily), read
  // once and split with the shared date rule: still fileable vs late.
  let unfiled = [];
  try {
    const r = await pgrestGET(
      `checkins?property_id=eq.${encodeURIComponent(prop.id)}` +
      '&is_test=eq.false&deleted_at=is.null&autofile_excluded=eq.false' +
      '&alloggiati_status=not.in.(filed,correction)' +
      `&arrival_date=lte.${todayRome}&arrival_date=gte.${_romeYmd(new Date(now.getTime() - 30 * 86400000))}` +
      '&select=id,booking_code,arrival_date,alloggiati_status,autofile_claimed_at,autofile_excluded,is_test,deleted_at,autofile_last_error,late_alert_at&limit=500'
    );
    // Round 90: a guest reserved («filing») for more than 20 minutes is stuck, not sending.
    unfiled = (r.ok ? await r.json() : []).filter(row => countsAsUnsent(row, now));
  } catch (e) { console.warn('[autofile_tick] unfiled load failed:', e.message); }
  const late = unfiled.filter(row => AllogRecords.isPastPortalWindow(row, now));
  const fileable = unfiled.filter(row => !AllogRecords.isPastPortalWindow(row, now));

  // 09:00 overdue sweep — counts only, split into "still fileable today"
  // and "late, needs the Questura". The host sees per-row chips in the console.
  if (hourRome >= 9 && alertsState.overdue !== todayRome) {
    if (unfiled.length > 0) {
      const f = fileable.length, l = late.length;
      await _sendAutofileAlert(prop, 'overdue', {
        en: `⚠ Alloggiati for ${label.en}: ${f} guest${f === 1 ? '' : 's'} still to send today` +
          (l ? `, ${l} late (the portal no longer accepts ${l === 1 ? 'it' : 'them'}: contact your Questura — console → Check-in → «Invio tardivo»)` : '') + '.',
        it: `⚠ Alloggiati per ${label.it}: ${f} ospit${f === 1 ? 'e' : 'i'} da inviare oggi` +
          (l ? `, ${l} in ritardo (il portale non ${l === 1 ? 'lo' : 'li'} accetta più: contatta la Questura — console → Check-in → «Invio tardivo»)` : '') + '.',
      });
    }
    toStamp.overdue = todayRome;
  }

  // Closing — first tick at/after 18:00 Rome: rows whose window closes
  // tonight (arrival = yesterday Rome), still unfiled. One per property per day.
  if (hourRome >= 18 && alertsState.closing !== todayRome) {
    const closing = fileable.filter(row => String(row.arrival_date).slice(0, 10) === yesterdayRome);
    if (closing.length > 0) {
      const n = closing.length;
      const outage = closing.some(row => PORTAL_OUTAGE_ERRORS.has(row.autofile_last_error));
      await _sendAutofileAlert(prop, 'closing', {
        en: `⏰ ${n} guest${n === 1 ? '' : 's'} at ${label.en} must be sent to Alloggiati by 23:59 tonight. After that the portal no longer accepts ${n === 1 ? 'it' : 'them'} and you will have to contact the Questura.` +
          (outage ? ' If the portal is not working, send the data by PEC to the Questura by tonight and keep the delivery receipt.' : ''),
        it: `⏰ ${n} ospit${n === 1 ? 'e' : 'i'} di ${label.it} vanno inviati ad Alloggiati entro le 23:59 di stasera. Dopo, il portale non ${n === 1 ? 'lo' : 'li'} accetta più e dovrai contattare la Questura.` +
          (outage ? ' Se il portale non funziona, invia i dati via PEC alla Questura entro stasera e conserva la ricevuta di consegna.' : ''),
      });
    }
    toStamp.closing = todayRome;
  }

  // Late rows: stamp past_portal_window from the shared rule (also for
  // autofile-off properties and arrivals older than yesterday), and send
  // one window-closed alert per booking group as it becomes late.
  if (late.length > 0) {
    const restamp = late.filter(row => row.autofile_last_error !== 'past_portal_window').map(row => `"${row.id}"`);
    if (restamp.length > 0) {
      try {
        await sbPatch(`checkins?id=in.(${encodeURIComponent(restamp.join(','))})`, {
          autofile_last_error: 'past_portal_window', autofile_last_attempt_at: now.toISOString(),
        });
      } catch (e) { console.warn('[autofile_tick] late stamp failed:', e.message); }
    }
    const pending = late.filter(row => !row.late_alert_at);
    if (pending.length > 0) {
      const groups = new Map();
      for (const row of pending) {
        const key = row.booking_code || ('row:' + row.id);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
      for (const [key, rows] of groups) {
        const closedAt = AllogRecords.portalWindowCloseAt(rows[0].arrival_date);
        const recent = closedAt && (now.getTime() - closedAt.getTime()) <= LATE_ALERT_LOOKBACK_MS;
        if (recent) {
          const n = rows.length, codeEn = rows[0].booking_code || 'no code', codeIt = rows[0].booking_code || 'senza codice';
          await _sendAutofileAlert(prop, 'window_closed', {
            en: `The deadline to send ${n} guest${n === 1 ? '' : 's'} (booking ${codeEn}) has passed. The portal no longer accepts ${n === 1 ? 'it' : 'them'}: open the console → Check-in → «Invio tardivo» for the steps.`,
            it: `Il termine per inviare ${n} ospit${n === 1 ? 'e' : 'i'} (prenotazione ${codeIt}) è scaduto. Il portale non ${n === 1 ? 'lo' : 'li'} accetta più: apri la console → Check-in → «Invio tardivo» per i passaggi.`,
          });
        }
        try {
          await sbPatch(`checkins?id=in.(${encodeURIComponent(rows.map(row => `"${row.id}"`).join(','))})`, { late_alert_at: now.toISOString() });
        } catch (e) { console.warn('[autofile_tick] late alert stamp failed:', e.message); }
      }
    }
  }

  // 18:00 heads-up — today's arrivals in ota_reservations without a
  // matching check-in row. Count only (no booking codes, Round 36
  // PASS B rule — the email body is "N bookings arriving today
  // haven't checked in", nothing identifying).
  if (!opts.alertsOnly && hourRome >= 18 && alertsState.heads_up !== todayRome) {
    try {
      const resv = await pgrestGET(
        `ota_reservations?property_id=eq.${encodeURIComponent(prop.id)}` +
        `&checkin_date=eq.${todayRome}` +
        '&is_test=eq.false&deleted_at=is.null&select=booking_code&limit=200'
      );
      const resvRows = resv.ok ? await resv.json() : [];
      if (resvRows.length > 0) {
        const codes = resvRows.map(r => r.booking_code).filter(Boolean);
        let noCheckin = 0, incomplete = 0;
        if (codes.length > 0) {
          const inList = codes.map(x => `"${x}"`).join(',');
          const chk = await pgrestGET(
            `checkins?property_id=eq.${encodeURIComponent(prop.id)}` +
            `&booking_code=in.(${encodeURIComponent(inList)})` +
            '&is_test=eq.false&deleted_at=is.null&select=booking_code,guest_type,party_size'
          );
          const rowsChk = chk.ok ? await chk.json() : [];
          const seen = new Set(rowsChk.map(r => r.booking_code));
          noCheckin = codes.filter(c => !seen.has(c)).length;
          // 29 Nov 2026 — bookings whose first guest declared more people than registered.
          incomplete = partyIncompleteCodes(rowsChk).length;
        }
        if (noCheckin > 0 || incomplete > 0) {
          const en = [], it = [];
          if (noCheckin > 0) {
            en.push(`ℹ ${noCheckin} booking${noCheckin === 1 ? '' : 's'} arriving today at ${prop.name || 'your property'} ha${noCheckin === 1 ? 'sn\'t' : 've not'} checked in. ${noCheckin === 1 ? 'It' : 'They'} can't be filed tonight.`);
            it.push(`ℹ ${noCheckin} prenotazion${noCheckin === 1 ? 'e' : 'i'} in arrivo oggi a ${prop.name || 'la tua struttura'} non ${noCheckin === 1 ? 'ha' : 'hanno'} fatto il check-in. Non ${noCheckin === 1 ? 'è' : 'sono'} inviabil${noCheckin === 1 ? 'e' : 'i'} stanotte.`);
          }
          if (incomplete > 0) {
            en.push(`⚠ ${incomplete} booking${incomplete === 1 ? ' has' : 's have'} guests missing: the first guest declared more people than registered. Only the registered guests will be filed tonight; ask the others to complete check-in, or register them yourself.`);
            it.push(`⚠ In ${incomplete} prenotazion${incomplete === 1 ? 'e mancano' : 'i mancano'} ospiti: il primo ospite ne ha dichiarati più di quelli registrati. Stanotte verranno inviati solo gli ospiti registrati; chiedi agli altri di completare il check-in oppure registrali tu.`);
          }
          await _sendAutofileAlert(prop, 'heads_up', { en: en.join(' '), it: it.join(' ') });
        }
      }
      toStamp.heads_up = todayRome;
    } catch (e) { console.warn('[autofile_tick] heads_up sweep failed:', e.message); }
  }

  // Dry-run digest — once per day for properties in dry_run mode.
  // Pulls today's alloggiati_filing_log entries for this property to
  // summarise. Fires on the first tick after 09:00 Rome.
  if (!opts.alertsOnly && prop.alloggiati_autofile_mode === 'dry_run' && hourRome >= 9 && alertsState.digest !== todayRome) {
    try {
      const todayStart = `${todayRome}T00:00:00Z`;
      const r = await pgrestGET(
        `alloggiati_filing_log?property_id=eq.${encodeURIComponent(prop.id)}` +
        `&trigger=eq.autofile_dry_run&outcome=not.like.evidence_*&run_at=gte.${encodeURIComponent(todayStart)}` +
        '&select=outcome,checkin_ids&limit=200'
      );
      const rows = r.ok ? await r.json() : [];
      // Only fire the digest after a dry-run day has actually produced
      // log entries (otherwise the first morning after enabling would
      // mail an empty digest).
      if (rows.length > 0) {
        let okCount = 0, rejected = 0;
        for (const row of rows) {
          const n = Array.isArray(row.checkin_ids) ? row.checkin_ids.length : 0;
          if (row.outcome === 'test_all_ok') okCount += n;
          else if (row.outcome && row.outcome.startsWith('test_rejected')) rejected += n;
        }
        await _sendAutofileAlert(prop, 'digest', {
          en: `📋 Dry-run digest for ${prop.name || 'your property'}: ${okCount} guest${okCount === 1 ? '' : 's'} would have been filed, ${rejected} rejected by Alloggiati Test. Switch to Live when you're ready.`,
          it: `📋 Riepilogo Prova per ${prop.name || 'la tua struttura'}: ${okCount} ospit${okCount === 1 ? 'e' : 'i'} sarebb${okCount === 1 ? 'e' : 'ero'} stato/i inviato/i, ${rejected} rifiutato/i dalla validazione Alloggiati. Passa ad Attivo quando sei pronto.`,
        });
      }
      toStamp.digest = todayRome;
    } catch (e) { console.warn('[autofile_tick] digest failed:', e.message); }
  }

  if (Object.keys(toStamp).length > 0) {
    try {
      const next = { ...alertsState, ...toStamp };
      await sbPatch(
        `properties?id=eq.${encodeURIComponent(prop.id)}`,
        { alloggiati_autofile_alerts: next },
      );
      Object.assign(prop.alloggiati_autofile_alerts || (prop.alloggiati_autofile_alerts = {}), toStamp);
    } catch (e) { console.warn('[autofile_tick] alerts stamp failed:', e.message); }
  }
}

async function maybeFireFailuresAlert(prop, bumped) {
  // bumped: [{ id, attempts }] from _bumpAttempts. Fires once per row
  // when attempts crosses 3, cooldown 24h via autofile_last_alert_at.
  if (!Array.isArray(bumped) || bumped.length === 0) return;
  const crossed = bumped.filter(x => x && x.attempts === 3);
  if (crossed.length === 0) return;
  await _fireRowAlert(prop, crossed.map(x => x.id), 'failures');
}

// Round 92 — one alert a day per property for an apartment-manager account.
export const APARTMENT_ACCOUNT_RETRY_MS = 24 * 3600 * 1000;
// Round 92 Phase 3 — the portal flat for each guest of an apartment-manager
// account: the room's flat, else the property's. Structure accounts: none.
export async function loadApartmentContext(propertyId, deps = {}) {
  const get = deps.get || sbGet;
  const enc = encodeURIComponent(propertyId);
  const creds = await get(`host_alloggiati_credentials?property_id=eq.${enc}&select=account_kind&limit=1`);
  if (!Array.isArray(creds) || !creds[0] || creds[0].account_kind !== 'apartments') return { apartments: false, flatOf: () => null };
  const props = await get(`properties?id=eq.${enc}&select=alloggiati_apartment_id&limit=1`);
  const rooms = await get(`property_rooms?property_id=eq.${enc}&deleted_at=is.null&select=id,alloggiati_apartment_id`);
  const byRoom = new Map((Array.isArray(rooms) ? rooms : []).filter(r => r.alloggiati_apartment_id).map(r => [r.id, Number(r.alloggiati_apartment_id)]));
  const def = Array.isArray(props) && props[0] && props[0].alloggiati_apartment_id ? Number(props[0].alloggiati_apartment_id) : null;
  // Phase 4 (Villa Center): check-in rows often carry no room; the booking's
  // reservation does. A guest whose room is unknown while some rooms have their
  // own flat is held (never sent under a guessed flat).
  const resRoom = new Map();
  if (byRoom.size) {
    const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const res = await get(`ota_reservations?property_id=eq.${enc}&deleted_at=is.null&room_id=not.is.null&checkout_date=gte.${since}&select=booking_code,room_id&limit=2000`);
    for (const r of Array.isArray(res) ? res : []) if (r.booking_code && !resRoom.has(r.booking_code)) resRoom.set(r.booking_code, r.room_id);
  }
  const flatOf = row => {
    const roomId = (row && row.room_id) || (row && row.booking_code && resRoom.get(row.booking_code)) || null;
    if (roomId && byRoom.has(roomId)) return byRoom.get(roomId);
    if (!roomId && byRoom.size) return null;
    return def;
  };
  return { apartments: true, flatOf };
}
async function maybeFireApartmentAccountAlert(prop) {
  try {
    const today = _romeYmd(new Date());
    const alerts = (prop.alloggiati_autofile_alerts && typeof prop.alloggiati_autofile_alerts === 'object') ? prop.alloggiati_autofile_alerts : {};
    if (alerts.apartment_account === today) return;
    await _sendAutofileAlert(prop, 'apartment_account', {
      en: `⚠ ${prop.name || 'Your property'}: the Alloggiati account is an apartment-manager account («Gestore di Appartamenti»). Choose which portal flat this property is in Settings → Alloggiati Web; until then nothing is sent automatically.`,
      it: `⚠ ${prop.name || 'La tua struttura'}: l'account Alloggiati è un account «Gestore di Appartamenti». Scegli quale appartamento del portale è questa struttura in Impostazioni → Alloggiati Web; finché non lo scegli non viene inviato nulla in automatico.`,
    });
    await sbPatch(`properties?id=eq.${encodeURIComponent(prop.id)}`, { alloggiati_autofile_alerts: { ...alerts, apartment_account: today } });
    prop.alloggiati_autofile_alerts = { ...alerts, apartment_account: today };
  } catch (e) { console.warn('[autofile_tick] apartment-account alert failed:', e.message); }
}

async function maybeFireRejectionAlert(prop, ids) {
  // Data rejection — spec says alert the host immediately. We still
  // dedup per-row on a 24h cooldown so a stuck row doesn't spam every
  // 10 minutes; the host either fixes it (next tick finds no row to
  // re-alert) or waits out the day.
  if (!Array.isArray(ids) || ids.length === 0) return;
  await _fireRowAlert(prop, ids, 'rejection');
}

async function _fireRowAlert(prop, ids, kind) {
  try {
    const inList = ids.map(x => `"${x}"`).join(',');
    const r = await pgrestGET(
      `checkins?id=in.(${encodeURIComponent(inList)})&select=id,autofile_last_alert_at`
    );
    const rows = r.ok ? await r.json() : [];
    const now = Date.now();
    const toAlert = rows.filter(row => {
      if (!row.autofile_last_alert_at) return true;
      return (now - new Date(row.autofile_last_alert_at).getTime()) >= 86400 * 1000;
    });
    if (toAlert.length === 0) return;
    const texts = kind === 'rejection' ? {
      en: `⚠ ${toAlert.length} Alloggiati row${toAlert.length === 1 ? '' : 's'} at ${prop.name || 'your property'} rejected by the portal (data issue). Open the host console → Check-in Data to see which fields to fix.`,
      it: `⚠ ${toAlert.length} riga/e Alloggiati per ${prop.name || 'la tua struttura'} rifiutata/e dal portale (dati da correggere). Apri Check-in Data nella console host per vedere i campi da sistemare.`,
    } : {
      en: `⚠ ${toAlert.length} Alloggiati row${toAlert.length === 1 ? '' : 's'} at ${prop.name || 'your property'} failed 3 consecutive autofile attempts. Check the host console for the error.`,
      it: `⚠ ${toAlert.length} riga/e Alloggiati per ${prop.name || 'la tua struttura'} ha/hanno fallito 3 tentativi consecutivi di invio automatico. Controlla la console host per il dettaglio dell'errore.`,
    };
    await _sendAutofileAlert(prop, kind, texts);
    const stampIds = toAlert.map(x => `"${x.id}"`).join(',');
    await sbPatch(
      `checkins?id=in.(${encodeURIComponent(stampIds)})`,
      { autofile_last_alert_at: new Date().toISOString() },
    );
  } catch (e) { console.warn('[autofile_tick] row alert', kind, 'failed:', e.message); }
}

// Booking codes whose first guest declared more people (party_size) than the
// rows registered (29 Nov 2026). rows: [{ booking_code, guest_type, party_size }].
// Round 90 (audit WBNB-Y012) — expired send reservations are released on every
// property, every tick. reset_stale_send_claims(property) used to run only inside
// the claim functions, so a property with no other guest due kept a guest
// «filing» for ever: never sent again, and missing from the 09:00 e-mail.
// Same 20-minute rule as the database function; a send that may have started
// becomes «uncertain» (never re-sent automatically).
export const STALE_CLAIM_MS = 20 * 60 * 1000;
export async function releaseStaleClaims(deps = {}) {
  const get = deps.get || sbGet, rpc = deps.rpc || rpcCall;
  const cutoff = new Date((deps.now ? deps.now() : Date.now()) - STALE_CLAIM_MS).toISOString();
  const rows = await get(`checkins?alloggiati_status=eq.filing&is_test=eq.false&autofile_claimed_at=lt.${encodeURIComponent(cutoff)}&select=property_id&limit=1000`);
  const props = [...new Set((Array.isArray(rows) ? rows : []).map(r => r.property_id).filter(Boolean))];
  const out = { properties: props.length, released: 0, errors: 0 };
  for (const p of props) {
    try { out.released += Number(await rpc('reset_stale_send_claims', { p_property: p })) || 0; }
    catch (e) { out.errors++; console.warn('[autofile_tick] stale claim release failed:', e.message); }
  }
  return out;
}
// Round 90: for the 09:00 e-mail a guest still reserved after 20 minutes counts
// as unsent (a send in progress does not).
export function countsAsUnsent(row, now = new Date()) {
  if (!row || row.alloggiati_status !== 'filing') return true;
  const t = Date.parse(row.autofile_claimed_at || '');
  return !Number.isFinite(t) || now.getTime() - t >= STALE_CLAIM_MS;
}

// Waiting for a party ends 2 h 59 min before the window closes (21:00 Rome).
export const PARTY_WAIT_MARGIN_MS = 179 * 60 * 1000;
export function partyIncompleteCodes(rows) {
  const by = new Map();
  for (const r of rows || []) { if (!r.booking_code) continue; if (!by.has(r.booking_code)) by.set(r.booking_code, []); by.get(r.booking_code).push(r); }
  const out = [];
  for (const [code, list] of by) {
    const main = list.find(r => ['single', 'head', 'group'].includes(r.guest_type));
    if (main && Number.isInteger(main.party_size) && main.party_size > list.length) out.push(code);
  }
  return out;
}
// Without the roster: a booking is known complete only when its leader is in
// these rows and declared no more people than the rows present.
export function partyCompleteFromRows(rows) {
  const main = (rows || []).find(r => ['single', 'head', 'group'].includes(r.guest_type));
  return !!main && (!Number.isInteger(main.party_size) || main.party_size <= rows.length);
}

async function _sendAutofileAlert(prop, kind, texts) {
  if (!prop || !prop.owner_id) return;
  const lang = (prop.host_language || 'en').toLowerCase() === 'it' ? 'it' : 'en';
  const text = (texts && (texts[lang] || texts.en)) || '';
  if (!text) return;
  try {
    await notifyHostAutofileAlert({
      propertyId: prop.id, hostId: prop.owner_id, lang,
      propertyName: prop.name, kind, text,
    });
  } catch (e) { console.warn('[autofile_tick] notify', kind, 'failed:', e.message); }
}

// Round 85 — an automatic send whose outcome is not certain becomes
// 'uncertain' («Esito da verificare»): never resent automatically or by «Invia»
// until the host checks the portal (before: parked as 'correction').
async function pauseAutofileRows(propertyId, ids, reason) {
  await rpcCall('finish_send_claim', { p_property: propertyId, p_ids: ids, p_outcome: 'uncertain' });
  const list = ids.map(id=>`"${id}"`).join(',');
  await sbPatch(`checkins?property_id=eq.${encodeURIComponent(propertyId)}&id=in.(${encodeURIComponent(list)})`, {autofile_last_error:reason,autofile_last_attempt_at:new Date().toISOString()});
}

async function logFiling({ propertyId, trigger, checkinIds, outcome, errorCode = null, errorDetail = null, receiptPath = null, actor = null, strict = false }) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/log_alloggiati_filing`, {
      method: 'POST',
      headers: {
        ...supabaseAuthHeaders(SERVICE_KEY),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_property_id: propertyId,
        p_trigger: trigger,
        p_checkin_ids: checkinIds,
        p_outcome: outcome,
        p_error_code: errorCode,
        p_error_detail: errorDetail ? String(errorDetail) : null,
        p_receipt_path: receiptPath,
        p_actor: actor,
      }),
    });
    if (!r.ok) {
      console.warn('[autofile_tick] logFiling RPC', r.status, await r.text().catch(() => ''));
      if (strict) throw new Error('Filing evidence persistence failed');
    }
    if (r.ok && strict) { const id = await r.json(); if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Filing evidence acknowledgement missing'); return id; }
  } catch (e) {
    console.warn('[autofile_tick] logFiling exception:', e.message);
    if (strict) throw e;
  }
}

// ── main handler ────────────────────────────────────────────────────
export default async function handler(req, res) {
  if (rejectInvalidEnvironment(res)) return;
  const action = String((req.query && req.query.action) || '').trim();

  // Round 49 Phase 3 — autofile_tick is a server-to-server call from
  // Supabase pg_cron. It has no Origin and no host JWT; the whole
  // auth check is a constant-time compare of x-cron-secret against
  // the Vercel AUTOFILE_CRON_SECRET env var. Skip the CORS gate and
  // the property-owner resolve entirely for this one action — the
  // tick operates across every autofile-enabled property.
  if (action === 'autofile_tick' || action === 'receipt_tick') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    if (!SERVICE_KEY) return res.status(500).json({ error: 'Server misconfigured' });
    const want = process.env.AUTOFILE_CRON_SECRET || '';
    const got = String(req.headers['x-cron-secret'] || req.headers['X-Cron-Secret'] || '').trim();
    if (!want || !got || !_timingSafeStringCompare(want, got)) {
      return res.status(401).json({ error: 'Invalid cron secret' });
    }
    if (action === 'receipt_tick') {
      const receipts = await collectReceipts({ budgetMs: 30000 });
      return res.status(200).json({ ok: true, receipts });
    }
    const cleanup = await runTestCleanup(false);
    // Round 51 Phase 5 test gate: the cron-secret caller may force one nudge
    // for one named onboarding row (owner's own account), ignoring windows.
    const nf = req.body && req.body.onboarding_nudge_test;
    const nudgeForce = nf && /^[0-9a-f-]{36}$/i.test(nf.user_id || '') && /^[0-9a-f-]{36}$/i.test(nf.property_id || '') ? { user_id: nf.user_id, property_id: nf.property_id, kind: nf.kind === '72h' ? '72h' : '24h' } : null;
    return await runAutofileTick(res, cleanup, { nudgeForce });
  }

  const allowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(allowed ? 200 : 403).end();
  if (!allowed) return res.status(403).json({ error: 'Origin not allowed' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!SERVICE_KEY) return res.status(500).json({ error: 'Server misconfigured' });

  const body = req.body || {};
  const propertyId = String(body.property_id || '').trim();

  if (action.startsWith('support_')) return await handleAlloggiatiSupport(req, res, { url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, serviceKey: SERVICE_KEY, get: sbGet, allog: AllogRecords, decrypt: decryptCredentials, generateToken, authenticationTest, test: soapTest, readiness: () => readinessReport({ get: sbGet }) });

  const owner = await resolveHostAndProperty(req, propertyId, { allowAdmin: action === 'status' });
  if (owner.error) return res.status(owner.error.status).json(owner.error.body);
  // Round 67 Phase 5 — an admin reading another host's connection status.
  if (owner.admin) await auditAfter({ actorId: owner.hostId, action: 'alloggiati_admin_status', targetTable: 'properties', targetId: propertyId, req, route: 'alloggiati' });

  if (action === 'status') {
    try {
      const rows = await sbGet(
        `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}` +
        `&select=verified_at,wskey_expires_at,last_error,updated_at,account_kind,apartments,apartments_read_at&limit=1`
      );
      const row = Array.isArray(rows) && rows[0];
      // Round 92: the chosen portal flat for the property and each room.
      // Owners only: the admin view keeps reading connection metadata alone.
      let apartmentId = null, rooms = [];
      if (row?.account_kind === 'apartments' && !owner.admin) {
        try {
          const [p] = await sbGet(`properties?id=eq.${encodeURIComponent(propertyId)}&select=alloggiati_apartment_id&limit=1`);
          apartmentId = p?.alloggiati_apartment_id ?? null;
          rooms = await sbGet(`property_rooms?property_id=eq.${encodeURIComponent(propertyId)}&deleted_at=is.null&select=id,name,alloggiati_apartment_id&order=sort_order.asc`);
        } catch (e) { console.warn('[alloggiati] status: apartment lookup failed:', e.message); }
      }
      const apartmentFields = owner.admin ? {} : {
        account_kind:      row?.account_kind || null,
        apartments:        Array.isArray(row?.apartments) ? row.apartments : [],
        apartments_read_at: row?.apartments_read_at || null,
        apartment_id:      apartmentId,
        rooms:             Array.isArray(rooms) ? rooms : [],
      };
      return res.status(200).json({
        ...apartmentFields,
        configured:        !!row,
        verified_at:       row?.verified_at || null,
        wskey_expires_at:  row?.wskey_expires_at || null,
        last_error:        row?.last_error || null,
        updated_at:        row?.updated_at || null,
        admin_view:        owner.admin === true,
      });
    } catch (e) {
      console.warn('[alloggiati] status failed:', e.message);
      return res.status(500).json({ error: 'Status lookup failed' });
    }
  }

  if (action === 'save') {
    if (!body.consent) {
      return res.status(400).json({ error: 'Consent required' });
    }
    const utente   = String(body.utente || '').trim();
    const password = String(body.password || '');
    const wskey    = String(body.wskey || '').trim();
    if (!utente || !password || !wskey) {
      return res.status(400).json({ error: 'utente, password and wskey are all required' });
    }
    let enc;
    try {
      enc = await encryptCredentials({ utente, password, wskey });
    } catch (e) {
      console.error('[alloggiati] encrypt failed:', e.message);
      return res.status(500).json({ error: 'Server misconfigured (encryption)' });
    }
    try {
      const row = {
        property_id:        propertyId,
        credentials_enc:    enc.enc,
        credentials_nonce:  enc.nonce,
        enc_key_id:         enc.keyId,
        // Newly saved credentials haven't been verified against the
        // portal yet — that's Phase 1's job. Clear any stale state so
        // the UI shows an honest "configured but not verified" chip.
        verified_at:        null,
        wskey_expires_at:   null,
        last_error:         null,
      };
      const [saved] = await sbUpsert('host_alloggiati_credentials', row, 'property_id');
      return res.status(200).json({
        configured: true,
        saved_at:   saved?.updated_at || saved?.created_at || null,
      });
    } catch (e) {
      console.error('[alloggiati] save failed:', e.message);
      return res.status(500).json({ error: 'Save failed' });
    }
  }

  if (action === 'verify') {
    // Round 44 Phase 1 — hit Alloggiati's SOAP endpoint with the
    // stored credentials and stamp verified_at + last_error on the row.
    //
    // Return contract (always HTTP 200 for a completed attempt, even
    // when the portal rejected the credentials — the client renders
    // the result differently for `verified: true` vs `verified: false`):
    //   { verified: true,  verified_at, token_expires_at }
    //   { verified: false, error, error_code }
    //
    // We NEVER return the token to the client. It lives only in this
    // function's memory during the two SOAP calls and is discarded.
    let row;
    try {
      const rows = await sbGet(
        `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}` +
        `&select=credentials_enc,credentials_nonce,enc_key_id&limit=1`
      );
      row = Array.isArray(rows) && rows[0];
    } catch (e) {
      console.warn('[alloggiati] verify: row lookup failed:', e.message);
      return res.status(500).json({ error: 'Credential lookup failed' });
    }
    if (!row) {
      return res.status(400).json({ error: 'No credentials saved for this property yet' });
    }

    let creds;
    try {
      creds = await decryptCredentials(row);
    } catch (e) {
      console.error('[alloggiati] verify: decrypt failed:', e.message);
      // Stamp the row so the UI shows the honest state — "we can't
      // read your stored credentials, please re-enter". Common causes
      // are a rotated ALLOGGIATI_ENC_KEY without background re-encrypt.
      const stampErr = 'Stored credentials unreadable — please re-enter them.';
      try {
        await sbPatch(
          `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}`,
          { verified_at: null, last_error: stampErr },
        );
      } catch (_) {}
      return res.status(200).json({
        verified: false,
        error: stampErr,
        error_code: 'decrypt_failed',
      });
    }

    // Two SOAP calls: GenerateToken → Authentication_Test. Failure of
    // either one is treated as a verification failure with the
    // portal's own error message surfaced to the host.
    let token, tokenExpires;
    try {
      const t = await generateToken(creds);
      token = t.token;
      tokenExpires = t.expires || null;
    } catch (e) {
      const portalMsg = e.message || 'Alloggiati portal rejected the credentials';
      console.warn('[alloggiati] verify: GenerateToken failed:', e.code, portalMsg);
      try {
        await sbPatch(
          `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}`,
          { verified_at: null, last_error: portalMsg },
        );
      } catch (_) {}
      return res.status(200).json({
        verified: false,
        error: portalMsg,
        error_code: e.code || 'portal_error',
      });
    }

    try {
      await authenticationTest({ utente: creds.utente, token });
    } catch (e) {
      const portalMsg = e.message || 'Alloggiati authentication test failed';
      console.warn('[alloggiati] verify: Authentication_Test failed:', e.code, portalMsg);
      try {
        await sbPatch(
          `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}`,
          { verified_at: null, last_error: portalMsg },
        );
      } catch (_) {}
      return res.status(200).json({
        verified: false,
        error: portalMsg,
        error_code: e.code || 'portal_error',
      });
    }

    // Round 92: read the account's flats (read-only). A list with flats means
    // an apartment-manager account; an empty list, a structure account. Any
    // other failure leaves the kind as it was.
    let kindPatch = {};
    try {
      const list = await listaAppartamenti({ utente: creds.utente, token });
      kindPatch = {
        account_kind: list.apartments.length > 0 ? 'apartments' : 'structure',
        apartments: list.apartments.map(a => ({ id: a.id, description: a.description })),
        apartments_read_at: new Date().toISOString(),
      };
    } catch (e) {
      if (e.code === 'apartment_manager_account') kindPatch = { account_kind: 'apartments' };
      console.warn('[alloggiati] verify: flat list not read:', e.code || 'error');
    }

    // Success — stamp the row and forget the token.
    const verifiedAt = new Date().toISOString();
    // Round 44 Phase 1 note — Alloggiati exposes the TOKEN expiry
    // (24 h) through GenerateToken, but NOT the underlying WsKey
    // expiry (set by the host at the portal, up to 12 months). We
    // keep wskey_expires_at null; a future admin UI can let the host
    // record their portal-set expiry manually.
    try {
      await sbPatch(
        `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}`,
        { verified_at: verifiedAt, last_error: null, ...kindPatch },
      );
    } catch (e) {
      console.error('[alloggiati] verify: stamp failed:', e.message);
      // Don't fail the whole call — the credentials DID verify; the
      // client just won't see the timestamp until the next status
      // load. Return `verified: true` with a soft warning.
      return res.status(200).json({
        verified: true,
        verified_at: verifiedAt,
        token_expires_at: tokenExpires,
        warning: 'Verification succeeded but the timestamp could not be saved.',
      });
    }
    return res.status(200).json({
      verified: true,
      verified_at: verifiedAt,
      token_expires_at: tokenExpires,
      account_kind: kindPatch.account_kind || null,
      apartments: kindPatch.apartments || null,
    });
  }

  if (action === 'set_apartment') {
    // Round 92 Phase 2 — which portal flat this property (or one of its rooms)
    // is. Owner only (like save/verify). Checked against the account's own
    // list when one was read.
    const raw = body.apartment_id;
    const apartmentId = raw === null || raw === '' || raw === undefined ? null : Number(raw);
    if (apartmentId !== null && !(Number.isInteger(apartmentId) && apartmentId > 0 && apartmentId < 1e9)) {
      return res.status(400).json({ error: 'Invalid apartment number', error_code: 'invalid_apartment' });
    }
    const roomId = body.room_id ? String(body.room_id) : null;
    try {
      const [cred] = await sbGet(`host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}&select=account_kind,apartments&limit=1`);
      if (!cred) return res.status(400).json({ error: 'No credentials saved for this property yet', error_code: 'no_credentials' });
      const known = Array.isArray(cred.apartments) ? cred.apartments.map(a => Number(a.id)) : [];
      if (apartmentId !== null && known.length > 0 && !known.includes(apartmentId)) {
        return res.status(400).json({ error: 'This flat is not on the Alloggiati account', error_code: 'unknown_apartment' });
      }
      if (roomId) {
        const rooms = await sbGet(`property_rooms?id=eq.${encodeURIComponent(roomId)}&property_id=eq.${encodeURIComponent(propertyId)}&deleted_at=is.null&select=id&limit=1`);
        if (!Array.isArray(rooms) || !rooms.length) return res.status(404).json({ error: 'Room not found', error_code: 'room_not_found' });
        await sbPatch(`property_rooms?id=eq.${encodeURIComponent(roomId)}&property_id=eq.${encodeURIComponent(propertyId)}`, { alloggiati_apartment_id: apartmentId });
      } else {
        await sbPatch(`properties?id=eq.${encodeURIComponent(propertyId)}`, { alloggiati_apartment_id: apartmentId });
      }
      // Phase 4: guests held for the account type are picked up by the next run.
      if (apartmentId !== null) {
        try {
          await sbPatch(`checkins?property_id=eq.${encodeURIComponent(propertyId)}&alloggiati_status=eq.pending&autofile_last_error=in.(apartment_manager_account,apartment_not_chosen)`,
            { autofile_last_error: null });
        } catch (e) { console.warn('[alloggiati] set_apartment: release held guests failed:', e.message); }
      }
      return res.status(200).json({ ok: true, apartment_id: apartmentId, room_id: roomId });
    } catch (e) {
      console.error('[alloggiati] set_apartment failed:', e.message);
      return res.status(500).json({ error: 'Save failed' });
    }
  }

  if (action === 'validate') {
    // Round 44 Phase 2 — dry-run a batch of tracciato-record rows
    // through Alloggiati's Test operation. NOTHING is filed. Response
    // shape (always HTTP 200 for a completed round-trip):
    //   { ok: true, overall: {...}, per_row: [{ idx, ok, error_message?, error_code? }, ...] }
    // or, for a portal-side failure:
    //   { ok: false, error, error_code }
    //
    // Client sends the rows it BUILT locally (so what we validate is
    // what would land in the .txt file). The endpoint enforces
    // per-property ownership up-front and caps the batch size — a
    // host can only run Test against their own account with rows
    // they generated.
    const rowsIn = Array.isArray(body.rows) ? body.rows : [];
    if (rowsIn.length === 0) {
      return res.status(400).json({ error: 'rows must be a non-empty array' });
    }
    if (rowsIn.length > 200) {
      return res.status(400).json({ error: 'Too many rows (max 200 per validation batch)' });
    }
    // Each row is a 168-char string. Reject anything that isn't a
    // string outright — we don't want unbounded objects going to the
    // portal. Length is soft-checked (portal will complain about the
    // wrong bytes; we still surface that per-row).
    for (let i = 0; i < rowsIn.length; i++) {
      if (typeof rowsIn[i] !== 'string') {
        return res.status(400).json({ error: `Row ${i + 1} is not a string` });
      }
      if (rowsIn[i].length > 400) {
        return res.status(400).json({ error: `Row ${i + 1} is too long` });
      }
    }

    // Load stored credentials, decrypt, mint a fresh token.
    let row;
    try {
      const rows = await sbGet(
        `host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}` +
        `&select=credentials_enc,credentials_nonce,enc_key_id&limit=1`
      );
      row = Array.isArray(rows) && rows[0];
    } catch (e) {
      console.warn('[alloggiati] validate: row lookup failed:', e.message);
      return res.status(500).json({ error: 'Credential lookup failed' });
    }
    if (!row) return res.status(400).json({ error: 'No credentials saved for this property yet' });

    let creds;
    try {
      creds = await decryptCredentials(row);
    } catch (e) {
      console.error('[alloggiati] validate: decrypt failed:', e.message);
      return res.status(200).json({
        ok: false,
        error: 'Stored credentials unreadable — please re-enter them.',
        error_code: 'decrypt_failed',
      });
    }

    let token;
    try {
      const t = await generateToken(creds);
      token = t.token;
    } catch (e) {
      const portalMsg = e.message || 'Alloggiati portal rejected the credentials';
      console.warn('[alloggiati] validate: GenerateToken failed:', e.code, portalMsg);
      return res.status(200).json({ ok: false, error: portalMsg, error_code: e.code || 'portal_error' });
    }

    // Round 92 Phase 3: an apartment-manager account validates for the property's flat.
    let validateApartmentId = null;
    try {
      const apt = await loadApartmentContext(propertyId);
      if (apt.apartments) {
        validateApartmentId = apt.flatOf({});
        if (!validateApartmentId) return res.status(200).json({ ok: false, error: 'Choose the portal flat for this property in Settings → Alloggiati Web first.', error_code: 'apartment_not_chosen' });
      }
    } catch (e) { return res.status(200).json({ ok: false, error: 'Account details unavailable — try again.', error_code: 'apartment_context_unavailable' }); }
    let outcome;
    try {
      outcome = await soapTest({ utente: creds.utente, token, rows: rowsIn, apartmentId: validateApartmentId });
    } catch (e) {
      const portalMsg = e.message || 'Alloggiati Test call failed';
      console.warn('[alloggiati] validate: Test failed:', e.code, portalMsg);
      return res.status(200).json({ ok: false, error: portalMsg, error_code: e.code || 'portal_error' });
    }

    // Zip outcome.perRow with the input order. If the portal returned
    // FEWER Dettaglio entries than we sent, treat the missing ones as
    // "unknown" so the client can flag them explicitly rather than
    // silently marking them ok.
    const perRow = rowsIn.map((_, i) => {
      const r = outcome.perRow[i];
      if (!r) {
        return { idx: i + 1, ok: false, error_code: 'no_response', error_message: 'Portal returned no result for this row' };
      }
      if (r.ok) return { idx: i + 1, ok: true };
      return {
        idx: i + 1,
        ok: false,
        error_code: r.code,
        errore_cod: r.erroreCod,
        error_message: r.erroreDes || 'Row rejected', error_detail: r.erroreDet || '',
      };
    });

    return res.status(200).json({
      ok: true,
      overall: outcome.overall,
      total: rowsIn.length,
      valid_count: perRow.filter(p => p.ok).length,
      per_row: perRow,
    });
  }

  if (action === 'send') {
    // Round 44 Phase 3 — FILE the rows with the State Police via
    // SOAP Send, fetch the Ricevuta PDF, store it in the receipts
    // bucket, and stamp each affected check-in row.
    //
    // Safety pattern: Test first — refuse to Send if ANY row would
    // be rejected. Alloggiati Send would happily file some and reject
    // others, but a partial batch is confusing (some guests filed,
    // some not, one receipt covers only the accepted ones). Better
    // to fail cleanly and let the host fix the rejected rows before
    // filing the whole batch fresh.
    //
    // Request shape: rows: [{ line: "168-char string", checkin_ids: ["uuid", ...] }]
    // (one line per guest, but a single guest row can map to multiple
    //  checkin_ids if the host somehow duplicated a check-in — rare,
    //  but the client already collapses on booking_code + guest_type,
    //  so we accept an array to keep the door open).
    const rowsIn = Array.isArray(body.rows) ? body.rows : [];
    if (rowsIn.length === 0) return res.status(400).json({ error: 'rows must be a non-empty array' });
    if (rowsIn.length > 200) return res.status(400).json({ error: 'Too many rows (max 200 per Send batch)' });
    const lines = [];
    const checkinIdsFlat = [];
    for (let i = 0; i < rowsIn.length; i++) {
      const r = rowsIn[i];
      if (!r || typeof r.line !== 'string') {
        return res.status(400).json({ error: `Row ${i + 1} missing "line"` });
      }
      if (r.line.length > 400) return res.status(400).json({ error: `Row ${i + 1} too long` });
      const ids = Array.isArray(r.checkin_ids) ? r.checkin_ids.filter(x => typeof x === 'string' && /^[0-9a-f-]{10,}$/i.test(x)) : [];
      if (ids.length === 0) return res.status(400).json({ error: `Row ${i + 1} has no valid checkin_ids` });
      lines.push(r.line);
      checkinIdsFlat.push(...ids);
    }

    // ── Ownership guard on the checkin_ids ───────────────────────
    // Even though the client only sends what it built, defence in
    // depth: confirm every checkin_id actually belongs to this
    // property before we stamp them.
    let manualApartmentId = null, manualFound = [];
    try {
      const idList = Array.from(new Set(checkinIdsFlat));
      // Cap the OR filter length to keep the URL sane; 200 rows *
      // guests fits well within PostgREST's limits.
      const inList = idList.map(x => `"${x}"`).join(',');
      const ownRes = await fetch(
        `${SUPABASE_URL}/rest/v1/checkins?id=in.(${encodeURIComponent(inList)})&select=id,property_id,is_test,deleted_at,alloggiati_status,filed_at,room_id,booking_code`,
        { headers: { ...supabaseAuthHeaders(SERVICE_KEY) } },
      );
      if (!ownRes.ok) throw new Error(`checkins lookup ${ownRes.status}`);
      const found = await ownRes.json();
      if (!Array.isArray(found) || found.length !== idList.length) {
        return res.status(400).json({ error: 'Some checkin_ids do not exist' });
      }
      if (found.some(c => c.is_test !== false || c.deleted_at)) return res.status(400).json({ error: 'Test or deleted check-ins cannot be filed', error_code: 'test_checkin_excluded' });
      const alien = found.find(c => c.property_id !== propertyId);
      if (alien) return res.status(403).json({ error: 'A checkin does not belong to this property' });
      manualFound = found; // Round 92 Phase 3: rooms → portal flat, after the reservation
      // Round 83 (audit, open since 30 Nov): never file a guest twice. The page
      // filters filed guests out, but the server must not rely on it — refuse the
      // whole batch before Test/Send if any check-in is already filed.
      const filedIds = new Set(found.filter(c => c.alloggiati_status === 'filed' || c.filed_at).map(c => c.id));
      if (filedIds.size) {
        const rowsFiled = rowsIn.map((r, i) => (r.checkin_ids || []).some(id => filedIds.has(id)) ? i + 1 : null).filter(Boolean);
        return res.status(409).json({ error: 'Some guests are already filed with Alloggiati — nothing was sent.', error_code: 'already_filed', rows: rowsFiled });
      }
    } catch (e) {
      console.warn('[alloggiati] send: ownership check failed:', e.message);
      return res.status(500).json({ error: 'Ownership check failed' });
    }

    // ── Round 85 (audit WBNB-R004) — reserve every guest before anything
    // talks to the portal. All or nothing: if another send (a second tap, a
    // second tab, the nightly automatic one) holds any of them, or one is
    // waiting for the host to confirm an uncertain send, nothing is sent.
    const claimToken = randomUUID();
    const claimIds = Array.from(new Set(checkinIdsFlat));
    const rowsOf = ids => rowsIn.map((r, i) => (r.checkin_ids || []).some(id => ids.includes(id)) ? i + 1 : null).filter(Boolean);
    try {
      const claim = await rpcCall('claim_send_rows', { p_property: propertyId, p_ids: claimIds, p_token: claimToken });
      if (!claim || claim.ok !== true) {
        const st = (claim && claim.statuses) || {};
        const blocked = (claim && claim.blocked) || [];
        const uncertainIds = blocked.filter(id => st[id] === 'uncertain');
        if (uncertainIds.length) return res.status(409).json({ error: 'Some guests have a send to confirm on the Alloggiati portal first — nothing was sent.', error_code: 'send_uncertain', rows: rowsOf(uncertainIds) });
        if (blocked.some(id => st[id] === 'filed')) return res.status(409).json({ error: 'Some guests are already filed with Alloggiati — nothing was sent.', error_code: 'already_filed', rows: rowsOf(blocked.filter(id => st[id] === 'filed')) });
        return res.status(409).json({ error: 'A send for these guests is already in progress — nothing was sent. Wait for its result.', error_code: 'send_in_progress', rows: rowsOf(blocked) });
      }
    } catch (e) {
      console.warn('[alloggiati] send: reservation failed:', e.message);
      return res.status(503).json({ error: 'Could not reserve the guests for sending — nothing was sent. Try again in a moment.', error_code: 'claim_unavailable' });
    }
    // held → released on any exit before Send; started → uncertain unless the
    // send is explicitly recorded as filed or released.
    let claimState = 'held';
    const finishClaim = async outcome => {
      try { await rpcCall('finish_send_claim', { p_property: propertyId, p_ids: claimIds, p_outcome: outcome }); claimState = 'done'; }
      catch (e) { console.warn('[alloggiati] send: finish_send_claim failed:', outcome, e.message); }
    };
    try {

    // ── Round 92 Phase 3 — an apartment-manager account sends for one portal
    // flat. Checked after the reservation (released by the finally below).
    try {
      const apt = await loadApartmentContext(propertyId);
      if (apt.apartments) {
        const flats = new Set(manualFound.map(c => apt.flatOf(c)));
        if (flats.has(null)) return res.status(400).json({ error: 'Choose the portal flat for this property in Settings → Alloggiati Web first — nothing was sent.', error_code: 'apartment_not_chosen' });
        if (flats.size > 1) return res.status(400).json({ error: 'These guests belong to different portal flats: send them one flat at a time — nothing was sent.', error_code: 'mixed_apartments' });
        manualApartmentId = [...flats][0];
      }
    } catch (e) {
      console.warn('[alloggiati] send: apartment context failed:', e.message);
      return res.status(503).json({ error: 'Account details unavailable — nothing was sent. Try again in a moment.', error_code: 'apartment_context_unavailable' });
    }

    // ── Load and decrypt credentials, durably recording failure ──
    const evidence = createFilingEvidence({persist: logFiling, propertyId, trigger:'host', checkinIds:checkinIdsFlat, lines, rowIds:rowsIn.map(row=>row.checkin_ids), actor:owner.hostId});
    let creds;
    try {
      creds = await evidence.run('credentials', async () => {
        const saved = await sbGet(`host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}&select=credentials_enc,credentials_nonce,enc_key_id&limit=1`);
        if (!saved[0]) throw Object.assign(new Error('No credentials saved for this property yet'),{code:'not_configured'});
        return decryptCredentials(saved[0]);
      });
    } catch (error) {
      return res.status(200).json({ok:false,error:error.code==='audit_unavailable'?error.message:'Saved Alloggiati connection could not be loaded. Review Settings.',error_code:error.code || 'credential_load_failed'});
    }

    // ── Mint a fresh token ───────────────────────────────────────
    let token;
    const recordHostFailure = async (outcome, errorCode, detail) => logFiling({
      propertyId, trigger: 'host', checkinIds: checkinIdsFlat, outcome,
      errorCode, errorDetail: redactSupport(evidence.redact(detail), [creds.utente, creds.password, creds.wskey, token, ...lines.map(line => line.slice(139, 159).trim())]), actor: owner.hostId,
    });
    try {
      const t = await evidence.run('authentication', options=>generateToken(creds, options));
      token = t.token;
    } catch (e) {
      const portalMsg = e.message || 'Alloggiati portal rejected the credentials';
      console.warn('[alloggiati] send: GenerateToken failed:', e.code, portalMsg);
      await recordHostFailure('generate_token_failed', e.code || 'portal_error', portalMsg);
      return res.status(200).json({ ok: false, error: portalMsg, error_code: e.code || 'portal_error' });
    }

    // ── Test first — abort if any row would be rejected ──────────
    let testOutcome;
    try {
      testOutcome = await evidence.run('test', options=>soapTest({ utente: creds.utente, token, rows: lines, apartmentId: manualApartmentId }, options));
    } catch (e) {
      const portalMsg = e.message || 'Alloggiati Test failed';
      console.warn('[alloggiati] send: Test failed:', e.code, portalMsg);
      await recordHostFailure('test_transport_error', e.code || 'portal_error', portalMsg);
      return res.status(200).json({ ok: false, error: portalMsg, error_code: e.code || 'portal_error' });
    }
    const failedInTest = (testOutcome.perRow || [])
      .map((r, i) => ({ idx: i + 1, r }))
      .filter(x => !x.r.ok);
    if (!testOutcome.overall?.ok || failedInTest.length > 0) {
      await recordHostFailure('test_rejected', 'validation_failed', failedInTest.slice(0, 5).map(({idx,r}) => [rowsIn[idx - 1].checkin_ids.join(','), r.erroreDes || r.code, r.erroreDet].filter(Boolean).join(': ')).join(' | '));
      return res.status(200).json({
        ok: false,
        error: 'One or more rows would be rejected by Alloggiati — nothing was filed.',
        error_code: 'validation_failed',
        per_row: (testOutcome.perRow || []).map((r, i) => r.ok
          ? { idx: i + 1, ok: true }
          : { idx: i + 1, ok: false, error_code: r.code, errore_cod: r.erroreCod, error_message: r.erroreDes || 'Row rejected', error_detail: r.erroreDet || '' }),
      });
    }

    // ── Send the batch (this is the legally-consequential call) ──
    try { await rpcCall('mark_send_started', { p_property: propertyId, p_ids: claimIds }); claimState = 'started'; }
    catch (e) {
      console.warn('[alloggiati] send: mark_send_started failed:', e.message);
      return res.status(503).json({ ok: false, error: 'Could not record the start of the send — nothing was sent. Try again in a moment.', error_code: 'claim_unavailable' });
    }
    let sendOutcome;
    try {
      sendOutcome = await evidence.run('send', options=>soapSend({ utente: creds.utente, token, rows: lines, apartmentId: manualApartmentId }, options));
    } catch (e) {
      // Not uncertain = the request never reached the portal: release.
      if (!e.sendUncertain) await finishClaim('release');
      const portalMsg = e.message || 'Alloggiati Send failed';
      console.warn('[alloggiati] send: Send failed:', e.code, portalMsg);
      await recordHostFailure('send_transport_error', e.code || 'portal_error', portalMsg);
      return res.status(200).json({ ok: false, error: portalMsg, error_code: e.code || 'portal_error', send_result_uncertain: !!e.sendUncertain, review_required: !!e.sendUncertain });
    }
    // If overall Send failed OR any row was rejected (shouldn't
    // happen after Test passed, but portal state can change between
    // calls), do NOT stamp any check-ins — the batch is in an
    // ambiguous state and the host needs to check the portal.
    if (!sendOutcome.overall.ok) {
      await finishClaim('release'); // the portal refused the whole batch: nothing was filed
      await recordHostFailure('send_rejected', sendOutcome.overall.code || 'portal_error', [sendOutcome.overall.erroreDes, sendOutcome.overall.erroreDet].filter(Boolean).join(': '));
      return res.status(200).json({
        ok: false,
        error: sendOutcome.overall.erroreDes || 'Alloggiati Send rejected the batch',
        error_code: sendOutcome.overall.code || 'portal_error',
      });
    }
    const sendFailures = (sendOutcome.perRow || []).filter(r => !r.ok);
    if (sendFailures.length > 0) {
      await recordHostFailure('send_partial', 'send_partial', sendFailures.slice(0, 5).map(r => [r.erroreDes || r.code, r.erroreDet].filter(Boolean).join(': ')).join(' | '));
      console.error('[alloggiati] send: post-Test per-row failure — batch left un-stamped for manual review', sendFailures);
      return res.status(200).json({
        ok: false,
        error: 'The portal accepted some rows but rejected others between Validate and Send. Check the Alloggiati portal directly before retrying.',
        error_code: 'send_partial',
        per_row: (sendOutcome.perRow || []).map((r, i) => r.ok
          ? { idx: i + 1, ok: true }
          : { idx: i + 1, ok: false, error_code: r.code, errore_cod: r.erroreCod, error_message: r.erroreDes || 'Row rejected', error_detail: r.erroreDet || '' }),
      });
    }

    // ── Send succeeded. Everything below is best-effort — even if
    // Ricevuta or storage or the stamp fails, the filing IS DONE at
    // the portal. Surface the situation to the host instead of
    // silently succeeding OR silently losing state.
    const filedAt = new Date();
    const filedAtIso = filedAt.toISOString();
    const receiptPath = null;
    const receiptMissing = 'scheduled';

    // ── Stamp check-ins ──────────────────────────────────────────
    // Uses PATCH so we don't hit the same ON CONFLICT trap the verify
    // stamp did. Do this AFTER the storage upload so the receipt_path
    // is either set or explicitly null (no half-state).
    let stampError = null;
    try {
      const patch = {
        alloggiati_status: 'filed',
        filed_at: filedAtIso,
        receipt_path: null, // a new/corrected filing needs its new daily receipt
        filing_method: 'portal_host', // Round 84: sent by the host's «Invia» (never counts for referrals)
        late_pec_sent_on: null,
        autofile_claimed_at: null, send_claim_token: null, send_claim_prev_status: null, send_started_at: null, // Round 85
      };
      if (receiptPath) patch.receipt_path = receiptPath;
      const idsList = Array.from(new Set(checkinIdsFlat)).map(x => `"${x}"`).join(',');
      await sbPatch(
        `checkins?id=in.(${encodeURIComponent(idsList)})&property_id=eq.${encodeURIComponent(propertyId)}`,
        patch,
      );
      claimState = 'done'; // Round 85: filed, the reservation is over
    } catch (e) {
      // The filing itself is safe; the row stamps aren't. Return a
      // clear warning so the UI can show a "filed at portal but our
      // database didn't update" banner.
      console.error('[alloggiati] send: stamp failed:', e.message);
      stampError = e.message;
      try { await evidence.failure('stamp', e, 'application_database'); } catch { stampError += ' (evidence store unavailable)'; }
    }

    // Round 49 Phase 3 — mirror the manual Send into alloggiati_filing_log.
    // Failures above exited through 200 responses that never reached this
    // point, so getting here means the portal accepted the whole batch.
    await logFiling({
      propertyId,
      trigger: 'host',
      checkinIds: Array.from(new Set(checkinIdsFlat)),
      outcome: stampError ? 'filed_stamp_desync' : 'filed',
      errorCode: stampError ? 'stamp_desync' : null,
      errorDetail: stampError || null,
      receiptPath,
      actor: owner.hostId || null,
    });

    return res.status(200).json({
      ok: true,
      filed_count: lines.length,
      filed_at: filedAtIso,
      receipt_path: receiptPath,
      receipt_missing: receiptMissing,
      stamp_error: stampError,
      per_row: lines.map((_, i) => ({ idx: i + 1, ok: true })),
    });
    } finally {
      // Round 85: no exit leaves a reservation behind. Before Send → release;
      // after Send started without a recorded result → uncertain (the host
      // confirms on the portal; never resent automatically).
      if (claimState === 'held') await finishClaim('release');
      else if (claimState === 'started') await finishClaim('uncertain');
    }
  }

  // Round 85 — the host resolves a send whose outcome was uncertain, after
  // checking the Alloggiati portal: «Risulta inviato» → filed; «Non risulta:
  // invia di nuovo» → back to its previous status. Owner only; journalled.
  if (action === 'resolve_uncertain') {
    const ids = Array.isArray(body.checkin_ids) ? [...new Set(body.checkin_ids.filter(x => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)))] : [];
    const outcome = body.outcome;
    if (!ids.length || ids.length > 200) return res.status(400).json({ error: 'checkin_ids must list 1-200 check-ins', error_code: 'bad_request' });
    if (!['filed', 'resend'].includes(outcome)) return res.status(400).json({ error: 'outcome must be filed or resend', error_code: 'bad_request' });
    let updated;
    try { updated = await rpcCall('resolve_uncertain', { p_property: propertyId, p_ids: ids, p_outcome: outcome }); }
    catch (e) { console.warn('[alloggiati] resolve_uncertain failed:', e.message); return res.status(503).json({ error: 'Could not update the guests. Try again in a moment.', error_code: 'unavailable' }); }
    await logFiling({ propertyId, trigger: 'host', checkinIds: ids, outcome: outcome === 'filed' ? 'uncertain_confirmed_filed' : 'uncertain_released', actor: owner.hostId });
    if (Number(updated) !== ids.length) return res.status(409).json({ ok: false, updated: Number(updated) || 0, error: 'Some guests were not waiting for confirmation (already resolved?). Reload the page.', error_code: 'not_uncertain' });
    return res.status(200).json({ ok: true, updated: Number(updated) });
  }

  if (action === 'delete') {
    try {
      await sbDelete(`host_alloggiati_credentials?property_id=eq.${encodeURIComponent(propertyId)}`);
      return res.status(200).json({ configured: false });
    } catch (e) {
      console.warn('[alloggiati] delete failed:', e.message);
      return res.status(500).json({ error: 'Delete failed' });
    }
  }

  return res.status(400).json({ error: 'Unknown action' });
}
