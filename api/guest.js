import '../lib/log-scrub.mjs'; // Round 67 Phase 6 — every log line is scrubbed (load first)
import { createHmac, randomBytes } from 'node:crypto';
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { rejectInvalidEnvironment, SUPABASE_URL } from './_environment.js';
import handleCspReport from './_csp-report.js';
// Round 66 Phase 1b — shared entry-release policy (snapshot + projection).
// Used by doGuestKeybox to delegate the rotating-code decision to the
// policy module. For every property today (opt-in column absent) the
// result is identical to the prior inlined bookingHasCheckin + ota
// keybox_code read. Phase 2 adds the opt-in UI and the roster/time
// enforcement for properties that opt in.
import { entryReleaseAllows, loadGuestPropertyAccess, projectGuestEntry } from './_entry-release-loader.js';
import { hostEntryState } from './_entry-host-state.js';
import { readEntryChat } from './_entry-chat-delivery.js';
import { submitEntryCheckin, duplicateGuestMatch } from './_entry-submission-save.js';
// api/guest.js — Round 34 chat gateway + Round 48 guest gateway.
//
// Round 48 Phase 2 renamed api/guest-chat.js → api/guest.js and
// extended the action set. The old URL stays wired up via a Vercel
// rewrite (/api/guest-chat → /api/guest, see vercel.json) so cached
// clients keep working; new client builds point at /api/guest.
//
// Closes the cross-property chat read leak documented in Round 12.1
// AND the broader cross-property SELECT/INSERT/UPDATE holes on
// `checkins`, `properties`, `ota_reservations` and `marketing_consents`
// that Round 48 Phase 1's policy lockdown couldn't reach without
// moving the anon-side writes into a trusted server path first.
//
// This endpoint is the only path anon guests have to reach these
// tables after Round 48 Phase 3's migration revokes the anon grants.
// All DB access here runs as SUPABASE_SERVICE_ROLE_KEY and the
// *scope of every query* is derived from the signed guest token,
// never from the request body.
//
// Auth: Authorization: Bearer <guest_token> (Round 33's _guest-token.js).
// Origin: same allowlist as the AI endpoints.
//
// Actions (POST body: { action, ...args }):
//
//   # Chat (Round 34 — unchanged byte-for-byte)
//   history        → { messages: [...] }   (most recent 50, ordered ASC)
//   send { message, sender } → { ok: true, id }  (INSERT one chat_messages row)
//   poll { since }           → { messages: [...] } (host/system only,
//                                                   after cursor, max 5)
//
//   # Round 48 Phase 2 — guest-visible resources
//   property       → { property: {whitelist} }
//                    Guest-safe property fields, keybox/wifi only
//                    revealed when the token's booking has ≥1 non-
//                    deleted check-in row.
//
//   checkin_list   → { guests: [...] }
//                    This booking's check-ins. Only the columns the
//                    welcome-back + edit UIs need, plus
//                    alloggiati_status, filed_at and a server-computed
//                    `editable` boolean. Never includes id_photo_path.
//
//   checkin_insert { record }
//                  → { id, booking_code }
//                    Server sets property_id, booking_code, is_test
//                    from the token. If the token has no `b` (walk-in),
//                    mint `WB-XXXXXXXX` (Crockford base32) and return
//                    it; the client re-mints its token afterwards.
//                    Side effects: rotating keybox stamp via the
//                    get_reservation_keybox RPC, and clearing the
//                    checkin_reopened_at flag on both checkins and
//                    ota_reservations.
//
//   checkin_update { id, fields }
//                  → { updated: row } | 409 { error: 'already_filed' }
//                    Conditional UPDATE that fails fast when the row
//                    is already filed with Alloggiati. Stamps
//                    guest_edited_at=now(). If the main guest changes
//                    arrival/departure, those apply to every row in
//                    the booking.
//
//   checkin_lookup { surname, arrival_date }
//                  → { property_id, booking_code, guests: n }
//                    Replaces the old cross-property ilike surname
//                    search. Never returns PII. Rate-limited at 10
//                    lookups per session per rolling hour via api_usage
//                    (endpoint='checkin_lookup').
//
//   consent_withdraw { id } → { ok: true }
//                    Scoped by the token's property_id. Replaces the
//                    anon-UPDATE policy on marketing_consents (Phase 3
//                    revokes that policy).
//
// Rate-limit:
//   - `send` : 60 calls / session / rolling hour (endpoint='chat_write')
//   - `checkin_lookup` : 10 calls / session / rolling hour
//     (endpoint='checkin_lookup')
//   - `checkin_insert` / `checkin_update` : counted as endpoint=
//     'checkin_write' with no cap today — the api_usage row is written
//     so a future round can turn on throttling without a schema change.
//
// The controlling rule, same as Round 34: property_id and booking_code
// come from the TOKEN PAYLOAD ONLY. If the body contains them, they are
// ignored, and if they disagree a warning line is logged (attack signal
// for future admin review).

import { verifyFromAuthHeader } from './_guest-token.js';
import { applyCors } from './_cors.js';
import { mintWalkinCode } from './_booking-code.js';
import { propertyIsReadOnly, readOnlyBody } from './_billing.js';
import { takeAll, LIMITS } from './_rate-limit.js';
import { notifyHostForChatInsert } from './_notify-host.js';
import { handleHostTerms } from './_host-terms.js';
import { handleReferralRequest } from './_referral-request.js';
import { createRequire } from 'node:module';

// Round 49 Phase 4 — pulls autofileDueAt + the record builder lib so
// checkin_list can return editable_until for guests of a property in
// autofile 'live' mode. Shared with api/alloggiati.js + host-console;
// byte-identity enforced by scripts/golden-check.mjs.
const AllogRecords = createRequire(import.meta.url)('../lib/alloggiati-records.js');
const CodiceFiscale = createRequire(import.meta.url)('../lib/codice-fiscale.js');

const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const MAX_MESSAGE_LEN = 4000;
const SEND_HOURLY_LIMIT_PER_SESSION = 60;

export default async function handler(req, res) {
  // Public, diagnostics-only rewrite; no guest action or database access.
  // Share this function to stay within the current hosting function limit.
  if (req.query?.csp_report === '1') return handleCspReport(req, res);
  if (rejectInvalidEnvironment(res)) return;
  // Origin / CORS — Round 34.2: shared api/_cors.js.
  const allowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(allowed ? 200 : 403).end();
  if (!allowed) return res.status(403).json({ error: 'Origin not allowed' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  if (req.body?.action === 'host_entry_state') return hostEntryState(req,res);
  // Round 69 — host terms (status / request_code / accept), via the
  // /api/host-terms rewrite; host JWT, not a guest token.
  if (req.query?.host_terms === '1') return handleHostTerms(req, res);
  // Round 84 — public «Richiedi accesso» from a host's referral link, via the
  // /api/referral-request rewrite; no guest token (anonymous form, rate limited).
  if (req.query?.referral_request === '1') return handleReferralRequest(req, res);

  // Token auth. Everything below trusts only the token payload.
  const auth = req.headers['authorization'] || req.headers['Authorization'];
  const v = verifyFromAuthHeader(auth);
  if (!v.ok) return res.status(401).json({ error: 'Invalid or missing guest token' });
  const propertyId = v.payload.p;
  const sessionId  = v.payload.s;
  const bookingCode = v.payload.b || null;  // may be null for pre-checkin
  // Round 34.4: is_test flag from the token — a guest app opened with
  // ?test=1 mints its token with t:true, and every write from that
  // session gets flagged so it never surfaces in the host dashboard.
  const isTest = v.payload.t === true;

  if (!SERVICE_KEY) return res.status(500).json({ error: 'Server misconfigured (service key)' });

  const body = req.body || {};
  const action = String(body.action || '').toLowerCase();

  // Body-vs-token divergence detection — the plan calls this out as an
  // attack signal worth logging even though we ignore the body values.
  if (body.property_id && body.property_id !== propertyId) {
    console.warn('[guest] token/body property_id mismatch',
      { token: propertyId, body: body.property_id, session: sessionId });
  }
  if (body.booking_code && body.booking_code !== bookingCode) {
    console.warn('[guest] token/body booking_code mismatch',
      { token: bookingCode, body: body.booking_code, session: sessionId });
  }

  try {
    if (action === 'history')          return await doHistory(res, propertyId, bookingCode, isTest, v.payload.exp, body.lang);
    if (action === 'send')             return await doSend(res, propertyId, bookingCode, sessionId, body, isTest);
    if (action === 'poll')             return await doPoll(res, propertyId, bookingCode, body, isTest, v.payload.exp);
    // Round 48 Phase 2 — guest-visible resources
    if (action === 'property')         return await doProperty(res, propertyId, bookingCode, isTest, v.payload.exp);
    if (action === 'keybox')           return await doGuestKeybox(res, propertyId, bookingCode, isTest, v.payload.exp);
    if (action === 'checkin_list')     return await doCheckinList(res, propertyId, bookingCode, isTest, v.payload.exp);
    // Round 74 (audit WBNB-Y002): check-in writes and analytics are capped per
    // caller address (and per booking for writes), reserved atomically; an
    // unreachable counter falls back to a bounded per-instance limit.
    if (['checkin_insert', 'checkin_update', 'party_size_set', 'track_event'].includes(action)) {
      const who = clientKey(req);
      const rules = action === 'track_event'
        ? [{ scope: 'event_address', key: who, limit: LIMITS.event_address }]
        : [{ scope: 'write_address', key: who, limit: LIMITS.write_address },
           { scope: 'write_booking', key: `${propertyId}|${bookingCode || 'walk-in:' + sessionId}`.slice(0, 200), limit: LIMITS.write_booking }];
      const gate = await takeAll(rules);
      if (!gate.ok) { res.setHeader('Retry-After', String(gate.retry_after || 600)); return res.status(429).json({ error: 'rate_limited' }); }
    }
    if (action === 'checkin_insert')   return await doCheckinInsert(res, propertyId, bookingCode, sessionId, body, isTest);
    if (action === 'checkin_update')   return await doCheckinUpdate(res, propertyId, bookingCode, sessionId, body, isTest, v.payload.exp);
    if (action === 'party_size_set')   return await doPartySizeSet(res, propertyId, bookingCode, body, isTest);
    if (action === 'checkin_lookup')   return await doCheckinLookup(res, propertyId, sessionId, body, isTest, req);
    if (action === 'upload_url')       return await doUploadUrl(res, propertyId, sessionId, body, isTest, req);
    if (action === 'consent_withdraw') return await doConsentWithdraw(res, propertyId, body);
    if (action === 'consent_save')     return await doConsentSave(res, propertyId, bookingCode, body, isTest);
    if (action === 'track_event')      return await doTrackEvent(res, propertyId, bookingCode, sessionId, body, isTest);
    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    console.error('[guest] exception in action=', action, e);
    return res.status(500).json({ error: 'guest gateway error', detail: String(e) });
  }
}

// ── action: history ───────────────────────────────────────────────────
async function doHistory(res, propertyId, bookingCode, isTest, sessionExp, lang) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    return res.status(200).json(await readEntryChat({ callRPC, propertyId, bookingCode, isTest, sessionExp, lang }));
  } catch (_) { return res.status(503).json({ error: 'Chat temporarily unavailable' }); }
}

// ── action: send ──────────────────────────────────────────────────────
async function doSend(res, propertyId, bookingCode, sessionId, body, isTest) {
  res.setHeader('Cache-Control', 'private, no-store');
  const message = String(body.message || '').trim();
  const sender  = String(body.sender  || 'guest').toLowerCase();

  // A guest client must never be able to insert a `host` message. Only
  // guest/bot/system allowed. host messages are inserted by the host
  // console, which authenticates through Supabase Auth and its own RLS.
  if (!['guest', 'bot', 'system'].includes(sender)) {
    return res.status(400).json({ error: 'Invalid sender' });
  }
  if (!message) return res.status(400).json({ error: 'Empty message' });
  if (message.length > MAX_MESSAGE_LEN) {
    return res.status(413).json({ error: 'Message too long', max_length: MAX_MESSAGE_LEN });
  }

  // Rate-limit sends. Reads are free — writes are the write channel we
  // want to keep small even for a legitimate misconfigured client loop.
  const gate = await checkSendRateLimit(sessionId);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retry_after_seconds));
    return res.status(429).json({
      error: 'Too many chat sends. Please wait a moment and try again.',
      retry_after_seconds: gate.retry_after_seconds,
    });
  }

  const row = {
    property_id: propertyId,
    booking_code: bookingCode,
    sender,
    message,
    is_test: isTest === true,  // Round 34.4: sourced from token payload
  };
  const insRes = await fetch(`${SUPABASE_URL}/rest/v1/chat_messages`, {
    method: 'POST',
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(row),
  });
  if (!insRes.ok) {
    return res.status(500).json({ error: 'insert failed' });
  }
  const [inserted] = await insRes.json();

  // Record the send in api_usage under endpoint='chat_write'. Await it —
  // R33.1 lesson: fire-and-forget promises get cancelled on Vercel
  // serverless when the handler returns.
  try {
    await recordUsage({
      property_id: propertyId,
      session_id: sessionId,
      endpoint: 'chat_write',
      input_tokens: 0,
      output_tokens: 0,
    });
  } catch (e) { console.warn('[guest] api_usage insert failed:', e); }

  // Round 42 — host notification pipeline. Fixed payload (no guest data)
  // over push / telegram / email based on the host's settings. Awaited so
  // Vercel doesn't cancel the mid-flight fetches; the guest client doesn't
  // await this endpoint anyway, so the added latency is invisible.
  try {
    await notifyHostForChatInsert({
      propertyId,
      bookingCode,
      sender,
      message,
      isTest: isTest === true,
    });
  } catch (e) { console.warn('[guest] notifyHostForChatInsert failed:', e); }

  return res.status(200).json({ ok: true, id: inserted?.id });
}

// ── action: poll ──────────────────────────────────────────────────────
// Returns host/system messages newer than the cursor. The guest UI uses
// this to render responses without a full page refresh.
async function doPoll(res, propertyId, bookingCode, body, isTest, sessionExp) {
  res.setHeader('Cache-Control', 'private, no-store');
  const since = String(body.since || '').trim();
  if (!since || Number.isNaN(new Date(since).getTime())) return res.status(400).json({ error: 'since (ISO timestamp) required' });
  try {
    return res.status(200).json(await readEntryChat({ callRPC, propertyId, bookingCode, isTest, sessionExp, since, lang: body.lang }));
  } catch (_) { return res.status(503).json({ error: 'Chat temporarily unavailable' }); }
}

// ── Rate limit: 60 sends/session/rolling hour, via api_usage row count
async function checkSendRateLimit(sessionId) {
  if (!sessionId) return { ok: true }; // shouldn't happen — token requires session
  const hourAgoISO = new Date(Date.now() - 3600 * 1000).toISOString();
  try {
    const r = await pgrestGET(
      `api_usage?session_id=eq.${encodeURIComponent(sessionId)}`
      + `&endpoint=eq.chat_write&created_at=gte.${encodeURIComponent(hourAgoISO)}`
      + `&select=id`,
      { headers: { Prefer: 'count=exact' } },
    );
    if (!r.ok) return { ok: true };  // fail-open on Supabase blip
    const count = readCount(r.headers.get('content-range'), await r.json());
    if (count >= SEND_HOURLY_LIMIT_PER_SESSION) {
      return { ok: false, retry_after_seconds: 900 };
    }
    return { ok: true };
  } catch (e) {
    console.warn('[guest] rate-limit check failed, allowing through:', e);
    return { ok: true };
  }
}

function readCount(rangeHeader, dataFallback) {
  if (rangeHeader) {
    const m = rangeHeader.match(/\/(\d+)$/);
    if (m) return Number(m[1]);
  }
  return Array.isArray(dataFallback) ? dataFallback.length : 0;
}

// ── PostgREST helper (origin lives in api/_cors.js since Round 34.2) ───
async function pgrestGET(path, opts = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      Accept: 'application/json',
      ...(opts.headers || {}),
    },
  });
}

// Round 66 Phase 2e — RPC helper so the entry-release loader can read
// public.get_entry_access_booking_state (SECURITY DEFINER). Shape matches
// pgrestGET so the loader can wrap either in identical try/catch logic.
async function callRPC(name, args, opts = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
    body: JSON.stringify(args || {}),
  });
}

async function recordUsage(row) {
  if (!SERVICE_KEY) return;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/api_usage`, {
    method: 'POST',
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(row),
  });
  if (!r.ok) {
    console.warn('[guest] api_usage insert failed:', r.status, await r.text().catch(() => ''));
  }
}

// ═════════════════════════════════════════════════════════════════════
// Round 48 Phase 2 — guest-visible resources
// ═════════════════════════════════════════════════════════════════════

// Fields the guest UI reads from `properties`. Everything that isn't
// in this allowlist is dropped before the response leaves the server.
// Keep in sync with index.html's propData.* reads (survey date 2026-10-05).
const PROPERTY_PUBLIC_FIELDS = [
  'id', 'name', 'city', 'region', 'address', 'zip', 'hero_image_url', 'hero_image_layout',
  'maps_link', 'welcome_message', 'welcome_message_it', 'welcome_message_en',
  'host_names', 'host_phone',
  'checkin_time', 'checkout_time',
  'access_method',
  'wifi_name', 'wifi_password',
  'show_fixed_lockbox_to_guest', 'show_rotating_lockbox_to_guest',
  'use_per_guest_lockbox',
  'rotating_lockbox_enabled', 'rotating_lockbox_length',
  // Round 66 Phase 2f — the FIXED keybox code was never surfaced to the
  // guest UI through doProperty (index.html's _resolveLockboxCodes reads
  // propData.keybox_code but the field was absent from the response), so
  // fixed-code properties quietly rendered an empty lockbox tile. Add it
  // now, gated behind the entry-release policy via POST_CHECKIN_FIELDS.
  'keybox_code',
  // Host text fields delivered by Claude's instructions fix (PR #240).
  'checkin_instructions', 'checkin_instructions_it', 'checkin_instructions_en',
  'checkout_instructions', 'checkout_instructions_it', 'checkout_instructions_en',
  'transport_info', 'transport_info_it', 'transport_info_en',
  // 7 Nov 2026 — the host requires the main guest's invoice details.
  'invoice_required',
];
// Fields revealed only AFTER the entry-release policy allows entry. For
// every OFF-path property that resolves to legacy_available|locked, this
// is "a check-in row exists for the booking" (byte-equivalent to the
// pre-Round-66 behaviour). For an opt-in property, "manual" (host
// release) and "available" (roster complete) also qualify; "scheduled"
// does NOT — the arrival_time window still gates these fields.
const PROPERTY_POST_CHECKIN_FIELDS = new Set([
  'wifi_name', 'wifi_password', 'access_method',
  'keybox_code',
  'checkin_instructions', 'checkin_instructions_it', 'checkin_instructions_en',
]);
// Columns the guest form writes. Narrows what checkin_insert and
// checkin_update accept so no caller can set alloggiati_status,
// filed_at, deleted_at, id/booking_code, etc.
const CHECKIN_WRITE_FIELDS = [
  'guest_type', 'surname', 'name', 'sex', 'date_of_birth',
  'place_of_birth', 'birth_province', 'birth_country',
  'citizenship', 'document_type', 'document_number', 'doc_issue_place',
  'arrival_date', 'departure_date', 'nights',
  'id_photo_path', 'docs_status',
  'residence_country', 'residence_place',
  'fiscal_code', 'residence_address', 'residence_postcode', 'residence_province', 'invoice_email',
  'party_size', // 29 Nov 2026 — declared by the first guest
];
// Columns we return to the guest for the welcome-back + edit flows.
// Deliberately omits id_photo_path — guest never needs the storage key.
const CHECKIN_READ_FIELDS = [
  'id', 'guest_type', 'surname', 'name', 'sex', 'date_of_birth',
  'place_of_birth', 'birth_province', 'birth_country',
  'citizenship', 'document_type', 'document_number', 'doc_issue_place',
  'arrival_date', 'departure_date', 'nights',
  'docs_status', 'alloggiati_status', 'filed_at',
  'checkin_reopened_at', 'residence_country', 'residence_place',
  'fiscal_code', 'residence_address', 'residence_postcode', 'residence_province', 'invoice_email',
  'booking_code', 'submitted_at', 'keybox_code', 'party_size',
];



// ── action: property ──────────────────────────────────────────────────
async function doGuestKeybox(res, propertyId, bookingCode, isTest, sessionExpUnixSec) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vary', 'Authorization, Origin');
  if (!bookingCode) return res.status(200).json({ code: null });
  // Preserve the Round 36 404/503 contract so any monitoring that treats
  // a 503 as "retry later" keeps working. The reservation ambiguity check
  // is intentionally duplicated with the loader's internal read because
  // the loader fails closed to 200+null — the pre-check tightens that
  // to 503 for the same ops signal the previous implementation exposed.
  const prop = await pgrestGET(`properties?id=eq.${encodeURIComponent(propertyId)}`
    + '&deleted_at=is.null&select=id&limit=1');
  if (!prop.ok) return res.status(503).json({ error: 'Access information unavailable' });
  const properties = await prop.json();
  if (!Array.isArray(properties) || properties.length !== 1) return res.status(404).json({ error: 'Property not found' });
  const r = await pgrestGET(`ota_reservations?property_id=eq.${encodeURIComponent(propertyId)}`
    + `&booking_code=eq.${encodeURIComponent(bookingCode)}&is_test=eq.${isTest === true ? 'true' : 'false'}`
    + '&deleted_at=is.null&status=eq.active&entry_type=eq.reservation&select=id&limit=2');
  if (!r.ok) return res.status(503).json({ error: 'Access information unavailable' });
  const rows = await r.json();
  if (!Array.isArray(rows) || rows.length > 1) return res.status(503).json({ error: 'Access information unavailable' });
  // Round 66 Phase 1b — delegate the rotating-code decision to the shared
  // policy module. For every property today the opt-in column is absent,
  // so the loader sets property.entry_checkin_required=null and the
  // policy enters its legacy branch: allow_entry iff legacy_has_checkin
  // (identical to the prior inline bookingHasCheckin() + ota_reservations
  // keybox_code read). See scripts/entry-release-loader.test.mjs for
  // scenario parity with the Round 36 behaviour.
  const sessionValidUntil = Number.isFinite(sessionExpUnixSec)
    ? new Date(sessionExpUnixSec * 1000).toISOString()
    : null;
  const proj = await projectGuestEntry({
    pgrestGET, callRPC, propertyId, bookingCode, isTest, sessionValidUntil,
  });
  const code = typeof proj.rotating_code === 'string' ? proj.rotating_code.trim() : null;
  return res.status(200).json({ code: code || null });
}

async function doProperty(res, propertyId, bookingCode, isTest, sessionExpUnixSec) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vary', 'Authorization, Origin');
  const r = await pgrestGET(
    `properties?id=eq.${encodeURIComponent(propertyId)}` +
    `&deleted_at=is.null&select=*&limit=1`
  );
  if (!r.ok) return res.status(500).json({ error: 'property query failed' });
  const [row] = await r.json();
  if (!row) return res.status(404).json({ error: 'property not found' });

  // Does this booking qualify for the post-check-in field set? Keybox,
  // wifi and access_method are gated behind "entry eligible per policy."
  // Round 66 Phase 1b — delegate to the shared policy module. For every
  // property today (opt-in column absent → entry_checkin_required=null)
  // the loader+policy returns legacy_available iff a check-in row exists,
  // which is byte-equivalent to the prior bookingHasCheckin() call.
  const sessionValidUntil = Number.isFinite(sessionExpUnixSec)
    ? new Date(sessionExpUnixSec * 1000).toISOString()
    : null;
  // Use one decision for both secrets and the displayed release state.
  // Separate reads could otherwise return a code alongside a later denial.
  let policy = null, entryProperty = {}, room = null, rotatingCode = null, validUntil = null;
  if (bookingCode) {
    try {
      ({ policy, entryProperty, room, rotatingCode, validUntil } = await loadGuestPropertyAccess({
        pgrestGET, callRPC, propertyId, bookingCode, isTest, sessionValidUntil,
      }));
    } catch (_) {
      policy = {
        state: 'unavailable', reason: 'policy_error',
        allow_entry: false, submitted: null, expected: null, release_at: null,
      };
    }
  }
  const hasCheckin = policy?.allow_entry === true;

  const out = {};
  for (const k of PROPERTY_PUBLIC_FIELDS) {
    if (PROPERTY_POST_CHECKIN_FIELDS.has(k) && !hasCheckin) continue;
    // Host visibility is a server boundary, including after manual release.
    if (k === 'keybox_code' && entryProperty.show_fixed_lockbox_to_guest === false) continue;
    const value = ['keybox_code', 'access_method'].includes(k) ? entryProperty[k] : row[k];
    if (value !== undefined) out[k] = value;
  }

  // Room assignment and door code come from the same policy snapshot.
  const resp = { property: out, checked_in: hasCheckin, rotating_code: hasCheckin ? rotatingCode || null : null };
  if (room) resp.room = room;
  // Round 66 Phase 2c — expose the policy's state/reason/counts/release_at
  // to the guest UI so it can render locked / scheduled / released cards
  // without duplicating the policy's logic client-side. For every property
  // today (opt-in column default false) the state is `legacy_available`
  // when a check-in exists and `locked` when none exists — the guest UI
  // can treat the former as "proceed as today" and the latter as "show
  // the locked card." Shipped as a non-breaking addition; existing
  // clients that read only `checked_in` continue to work.
  // The guest's own booking dates and party size, so the check-in form
  // starts from them. When check-in gates entry codes the save must match
  // the booking exactly, so the form also locks the dates.
  if (bookingCode) {
    try {
      const sr = await pgrestGET(
        `ota_reservations?property_id=eq.${encodeURIComponent(propertyId)}` +
        `&booking_code=eq.${encodeURIComponent(bookingCode)}&is_test=eq.${isTest === true ? 'true' : 'false'}` +
        `&deleted_at=is.null&status=eq.active&entry_type=eq.reservation` +
        `&select=checkin_date,checkout_date,guest_count&limit=2`);
      const rows = sr.ok ? await sr.json() : [];
      const day = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
      if (Array.isArray(rows) && rows.length === 1 && day(rows[0].checkin_date) && day(rows[0].checkout_date)) {
        resp.stay = {
          arrival_date: day(rows[0].checkin_date),
          departure_date: day(rows[0].checkout_date),
          guest_count: Number.isInteger(rows[0].guest_count) ? rows[0].guest_count : null,
          dates_locked: row.entry_checkin_required === true,
        };
      }
    } catch (_) { /* stay is a convenience; the form keeps its defaults */ }
  }
  if (policy) {
    resp.entry_release = {
      state: policy.state,
      reason: policy.reason,
      allow_entry: policy.allow_entry === true,
      submitted: policy.submitted ?? null,
      expected: policy.expected ?? null,
      release_at: policy.release_at ?? null,
      release_timezone: entryProperty.entry_timezone ?? null,
      protected_chat: entryProperty.entry_checkin_required === true || row.entry_chat_protected === true,
      // Round 78 Phase 5 (D4 = A): the page keeps a released view through app
      // switches and lost signal, and clears it itself at checkout + 2 h,
      // measured on the server clock (server_now), never the device clock.
      valid_until: policy.allow_entry === true ? validUntil || null : null,
      server_now: new Date().toISOString(),
    };
  }
  // Round 78 Phase 3 — check-in steps with photos/videos. Same single
  // decision as the codes (D2): URLs and captions only when allow_entry,
  // otherwise just how many there are. Shared steps first, then the steps of
  // the room the policy snapshot resolved (D3) — never a room named by the
  // request; an unassigned or conflicting booking gets shared steps only.
  // An expired/invalid session gets nothing.
  if (bookingCode && policy && policy.state !== 'invalid') {
    try {
      const steps = await loadGuestEntrySteps({ propertyId, roomId: room?.id || null, sign: hasCheckin });
      if (hasCheckin) resp.entry_steps = steps.items;
      else if (steps.count > 0) resp.entry_steps_count = steps.count;
    } catch (_) { if (hasCheckin) resp.entry_steps_unavailable = true; }
  }
  return res.status(200).json(resp);
}

// Round 78 — steps for one guest. Service role (the bucket is private, the
// table has no anon access). Signed URLs live 60 minutes; the guest page
// re-asks on its regular refresh and keeps unexpired URLs.
export const ENTRY_STEP_URL_TTL = 3600;
export async function loadGuestEntrySteps({ propertyId, roomId, sign, get = pgrestGET, fetchImpl = fetch }) {
  // Round 79: only converted steps (a video still processing or failed has no
  // guest file); photos are always ready.
  // Round 83: only the shared steps and this room's (at most 10 + 5 by the
  // database limits) — a property-wide read with a row cap could cut the
  // guest's own room off when many rooms have steps.
  const scope = roomId ? `&or=(room_id.is.null,room_id.eq.${encodeURIComponent(roomId)})` : '&room_id=is.null';
  const r = await get(`property_entry_steps?property_id=eq.${encodeURIComponent(propertyId)}&media_status=eq.ready${scope}` +
    '&select=id,room_id,position,media_type,media_path,poster_path,caption_it,caption_en&order=position.asc&limit=50');
  if (!r.ok) throw new Error('entry_steps_read');
  const rows = (await r.json()) || [];
  const shared = rows.filter(s => !s.room_id).sort((a, b) => a.position - b.position);
  const own = roomId ? rows.filter(s => s.room_id === roomId).sort((a, b) => a.position - b.position) : [];
  const list = [...shared, ...own];
  if (!sign) return { count: list.length, items: [] };
  if (!list.length) return { count: 0, items: [] };
  const paths = [...new Set(list.flatMap(s => [s.media_path, s.poster_path]).filter(Boolean))];
  const sr = await fetchImpl(`${SUPABASE_URL}/storage/v1/object/sign/entry-media`, {
    method: 'POST',
    headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresIn: ENTRY_STEP_URL_TTL, paths }),
  });
  if (!sr.ok) throw new Error('entry_steps_sign');
  const signed = new Map();
  for (const x of (await sr.json()) || []) {
    const rel = x && (x.signedURL || x.signedUrl);
    if (x && x.path && typeof rel === 'string' && !x.error) signed.set(x.path, rel.startsWith('http') ? rel : `${SUPABASE_URL}/storage/v1${rel.startsWith('/') ? '' : '/'}${rel}`);
  }
  const expiresAt = new Date(Date.now() + ENTRY_STEP_URL_TTL * 1000).toISOString();
  const items = [];
  for (const s of list) {
    const url = signed.get(s.media_path);
    if (!url) continue;
    items.push({ id: s.id, type: s.media_type === 'video' ? 'video' : 'photo', url,
      poster_url: s.poster_path ? signed.get(s.poster_path) || null : null,
      caption_it: s.caption_it || null, caption_en: s.caption_en || null, expires_at: expiresAt });
  }
  return { count: list.length, items };
}

async function bookingHasCheckin(propertyId, bookingCode, isTest) {
  const base =
    `checkins?property_id=eq.${encodeURIComponent(propertyId)}` +
    `&is_test=eq.${isTest === true ? 'true' : 'false'}` +
    `&deleted_at=is.null&select=id&limit=1`;
  const scoped = bookingCode
    ? base + `&booking_code=eq.${encodeURIComponent(bookingCode)}`
    : base + `&or=(booking_code.is.null,booking_code.eq.)`;
  const r = await pgrestGET(scoped);
  if (!r.ok) return false;
  const rows = await r.json();
  return Array.isArray(rows) && rows.length > 0;
}

// ── action: checkin_list ──────────────────────────────────────────────
async function doCheckinList(res, propertyId, bookingCode, isTest, sessionExpUnixSec) {
  const scope = bookingCode
    ? `booking_code=eq.${encodeURIComponent(bookingCode)}`
    : `or=(booking_code.is.null,booking_code.eq.)`;
  const sel = CHECKIN_READ_FIELDS.join(',');
  const path =
    `checkins?property_id=eq.${encodeURIComponent(propertyId)}` +
    `&is_test=eq.${isTest === true ? 'true' : 'false'}` +
    `&deleted_at=is.null` +
    `&${scope}` +
    `&select=${sel}&order=submitted_at.asc`;
  const r = await pgrestGET(path);
  if (!r.ok) return res.status(500).json({ error: 'checkin_list query failed' });
  const rows = await r.json();

  // Round 66 Phase 1b — decide whether to project each row's per-guest
  // keybox_code or strip it. For every property today (opt-in column
  // absent) the policy returns allow_entry iff a check-in row exists
  // for the booking, which is the same signal "checkins returned rows"
  // already carries. Still routing through the policy so Phase 2's
  // opt-in flows automatically pick up the roster/time gates without
  // another handler change.
  const sessionValidUntil = Number.isFinite(sessionExpUnixSec)
    ? new Date(sessionExpUnixSec * 1000).toISOString()
    : null;
  const allowKeyboxProjection = bookingCode ? await entryReleaseAllows({
    pgrestGET, callRPC, propertyId, bookingCode, isTest, sessionValidUntil,
  }) : false;

  // Round 49 Phase 4 — when the property is in autofile 'live' mode,
  // compute editable_until per row so the guest app can show
  // "You can edit your details until <day, time>" in welcome-back.
  // In 'off' or 'dry_run' mode we return null — guests can edit
  // until the host (or the dry-run tick that stays silent on the DB)
  // flips the row to filed. One property-level fetch keeps this to
  // two queries total.
  let propertyRow = null;
  try {
    const propRes = await pgrestGET(
      `properties?id=eq.${encodeURIComponent(propertyId)}` +
      `&deleted_at=is.null&select=alloggiati_autofile_mode,checkin_time&limit=1`
    );
    if (propRes.ok) {
      const [p] = await propRes.json();
      propertyRow = p || null;
    }
  } catch (_e) { /* non-fatal — editable_until just stays null */ }
  const autofileLive = propertyRow && propertyRow.alloggiati_autofile_mode === 'live';
  const now = new Date();

  // Server-computed editable flag so the client can't lie about state.
  const guests = rows.map(row => {
    let editable_until = null;
    if (autofileLive && !['filed', 'filing', 'correction'].includes(row.alloggiati_status)) {
      try {
        const d = AllogRecords.autofileDueAt(row, propertyRow, now);
        editable_until = d ? d.toISOString() : null;
      } catch (_e) { editable_until = null; }
    }
    const out = {
      ...row,
      // Round 49 Phase 2 — 'filing' = the autofile tick has claimed the
      // row for an in-flight SOAP Send. The DB trigger raises on edits
      // in that state too; mirror it here so the client doesn't offer
      // an Edit button that would 409.
      editable: !['filed', 'filing', 'correction'].includes(row.alloggiati_status),
      editable_until,
    };
    // Round 66 Phase 1b — strip per-guest keybox_code when the policy
    // denies entry. For every property today this fires only when
    // bookingCode is null (standalone pre-check-in rows, which already
    // don't carry a keybox_code in practice).
    if (!allowKeyboxProjection) delete out.keybox_code;
    return out;
  });
  // Also expose the reopen flag from ota_reservations if the booking has one.
  let reopened_at = null;
  if (bookingCode) {
    const otaRes = await pgrestGET(
      `ota_reservations?property_id=eq.${encodeURIComponent(propertyId)}` +
      `&booking_code=eq.${encodeURIComponent(bookingCode)}` +
      `&select=checkin_reopened_at&limit=1`
    );
    if (otaRes.ok) {
      const [r0] = await otaRes.json();
      reopened_at = r0?.checkin_reopened_at || null;
    }
  }
  return res.status(200).json({
    guests,
    reopened_at,
    autofile_mode: propertyRow?.alloggiati_autofile_mode || 'off',
  });
}

// ── action: checkin_insert ────────────────────────────────────────────
async function doCheckinInsert(res, propertyId, incomingBookingCode, sessionId, body, isTest) {
  const inRecord = normalizeInvoiceFields(body.record || {});
  const errors = validateCheckinRecord(inRecord, { requireAll: true });
  const rules = await readPropertyRules(propertyId);
  if (rules === undefined) return res.status(503).json({ error: 'property_unavailable' });
  errors.push(...validateResidence(inRecord, rules.region));
  errors.push(...validateInvoiceRequired(inRecord, rules.invoiceRequired));
  if (errors.length) return res.status(400).json({ error: 'validation_failed', fields: errors });
  // Round 74 (audit WBNB-Y001): a document photo must sit in this property's
  // folder and really be an image/PDF (checked from its first bytes).
  if (inRecord.id_photo_path && !(await verifyIdPhoto(propertyId, inRecord.id_photo_path))) {
    return res.status(400).json({ error: 'validation_failed', fields: ['id_photo_path'] });
  }

  // Walk-in mint when the token has no booking code. Round 72: a walk-in is
  // a new booking, refused for a read-only account (trial/subscription
  // ended + grace). Guests of an existing booking are never blocked.
  let bookingCode = incomingBookingCode;
  if (!bookingCode && !isTest && await propertyIsReadOnly(propertyId)) return res.status(403).json(readOnlyBody());
  if (!bookingCode) bookingCode = mintWalkinCode();

  const row = pickFields(inRecord, CHECKIN_WRITE_FIELDS);
  // Round 82: the form's stable per-guest submission id becomes the row id, so a
  // double tap or a retry after a lost connection finds the row already saved.
  const submissionId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(body.submission_id || '')) ? String(body.submission_id) : null;
  if (submissionId) row.id = submissionId;
  row.property_id  = propertyId;
  row.booking_code = bookingCode;
  row.is_test      = isTest === true;
  row.submitted_at = new Date().toISOString();

  const transactional = await submitEntryCheckin({ callRPC, propertyId, bookingCode, isTest,
    record: pickFields(inRecord, CHECKIN_WRITE_FIELDS),
    submissionId: body.submission_id, ordinal: body.guest_ordinal });
  if (transactional.error) return res.status(transactional.status).json({ error: transactional.error, ...(transactional.match ? { match: transactional.match } : {}) });
  let inserted;
  if (transactional.enabled) {
    inserted = { id: transactional.id };
    // The atomic save lists its columns; store the declared party size after it (first guest only).
    if (row.party_size != null && ['single', 'head', 'group'].includes(row.guest_type)) {
      await fetch(`${SUPABASE_URL}/rest/v1/checkins?id=eq.${encodeURIComponent(transactional.id)}&property_id=eq.${encodeURIComponent(propertyId)}`, {
        method: 'PATCH', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json' }, body: JSON.stringify({ party_size: row.party_size }),
      }).catch(() => {});
    }
  } else {
    const insRes = await fetch(`${SUPABASE_URL}/rest/v1/checkins`, {
      method: 'POST',
      headers: {
        ...supabaseAuthHeaders(SERVICE_KEY),
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify(row),
    });
    if (!insRes.ok) {
      const t = await insRes.text().catch(() => '');
      // Round 82 — same guest already in this booking: a clear answer, no row.
      const dup = duplicateGuestMatch(t);
      if (dup) return res.status(409).json({ error: 'duplicate_guest', match: dup });
      // Round 82 — the same submission again (double tap / retry): return the saved row.
      if (submissionId && t.includes('checkins_pkey')) {
        // A walk-in retry minted a new code: look up by id within the property (the id is
        // the form's own random submission id); a booking link must match its booking.
        const bookingFilter = incomingBookingCode ? `&booking_code=eq.${encodeURIComponent(incomingBookingCode)}` : '';
        const ex = await fetch(`${SUPABASE_URL}/rest/v1/checkins?id=eq.${submissionId}&property_id=eq.${encodeURIComponent(propertyId)}${bookingFilter}&is_test=eq.${isTest === true}&deleted_at=is.null&select=id,booking_code`, { headers: { ...supabaseAuthHeaders(SERVICE_KEY) } }).then(r => (r.ok ? r.json() : [])).catch(() => []);
        if (ex[0] && ex[0].id === submissionId) return res.status(200).json({ id: submissionId, booking_code: ex[0].booking_code, repeated: true });
        return res.status(409).json({ error: 'entry_submission_conflict' });
      }
      // Log the database code/constraint, but never the raw detail: Postgres
      // constraint details can include the guest's entire failing row.
      let dbError;
      try { dbError = JSON.parse(t); } catch (_) {}
      console.error('[guest] checkin_insert failed', {
        status: insRes.status,
        code: dbError?.code || null,
        message: dbError?.message || 'Database insert rejected',
      });
      return res.status(500).json({ error: 'checkin_insert failed', detail: t });
    }
    [inserted] = await insRes.json();
  }

  // Side effect A — clear checkin_reopened_at on checkins + ota_reservations.
  // Round 36 reopen flag: when a host unlocks the booking for the guest to
  // add a late arrival, this flag goes up on both tables; successful insert
  // clears it. The client used to attempt these updates with the anon key
  // but had no UPDATE policy — the update silently no-op'd. Now it works.
  if (!transactional.enabled) try {
    await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/ota_reservations?property_id=eq.${encodeURIComponent(propertyId)}&booking_code=eq.${encodeURIComponent(bookingCode)}`, {
        method: 'PATCH',
        headers: {
          ...supabaseAuthHeaders(SERVICE_KEY),
          'Content-Type': 'application/json', Prefer: 'return=minimal',
        },
        body: JSON.stringify({ checkin_reopened_at: null }),
      }),
      fetch(`${SUPABASE_URL}/rest/v1/checkins?property_id=eq.${encodeURIComponent(propertyId)}&booking_code=eq.${encodeURIComponent(bookingCode)}`, {
        method: 'PATCH',
        headers: {
          ...supabaseAuthHeaders(SERVICE_KEY),
          'Content-Type': 'application/json', Prefer: 'return=minimal',
        },
        body: JSON.stringify({ checkin_reopened_at: null }),
      }),
    ]);
  } catch (e) { console.warn('[guest] reopen clear failed (non-fatal):', e.message); }

  // Side effect B — rotating keybox stamp. If the property has rotating
  // keybox and the main guest row didn't carry a keybox_code, call the
  // SECURITY DEFINER RPC which assigns the stable code for the booking.
  // (The client-side logic that previously handled this is being removed
  // in the same PR.)
  if (row.guest_type === 'single' || row.guest_type === 'head' || row.guest_type === 'group') {
    try {
      const kbRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_reservation_keybox`, {
        method: 'POST',
        headers: {
          ...supabaseAuthHeaders(SERVICE_KEY),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_property_id: propertyId, p_booking_code: bookingCode }),
      });
      if (kbRes.ok) {
        const code = await kbRes.json();
        if (code && typeof code === 'string') {
          await fetch(`${SUPABASE_URL}/rest/v1/checkins?id=eq.${encodeURIComponent(inserted.id)}`, {
            method: 'PATCH',
            headers: {
              ...supabaseAuthHeaders(SERVICE_KEY),
              'Content-Type': 'application/json', Prefer: 'return=minimal',
            },
            body: JSON.stringify({ keybox_code: code }),
          });
        }
      }
    } catch (e) { console.warn('[guest] rotating keybox stamp failed (non-fatal):', e.message); }
  }

  // Count under endpoint='checkin_write' for future throttling.
  try {
    await recordUsage({
      property_id: propertyId, session_id: sessionId,
      endpoint: 'checkin_write', input_tokens: 0, output_tokens: 0,
    });
  } catch (_) {}

  return res.status(200).json({ id: inserted.id, booking_code: bookingCode,
    ...(transactional.enabled ? { expected_count: transactional.expected_count } : {}) });
}

// ── action: checkin_update ────────────────────────────────────────────
// 29 Nov 2026 — party_size_set { count } → { party_size, registered }
// The guest corrects the declared party size («In realtà siamo di meno»).
// Never below the guests already registered; stored on the first guest's
// row; allowed after filing too (it is not filed data). Booking-bound only.
async function doPartySizeSet(res, propertyId, bookingCode, body, isTest) {
  if (!bookingCode) return res.status(403).json({ error: 'booking_required' });
  const count = Number(body.count);
  if (!Number.isInteger(count) || count < 1 || count > 50) return res.status(400).json({ error: 'validation_failed', fields: ['party_size'] });
  const scope = `property_id=eq.${encodeURIComponent(propertyId)}&booking_code=eq.${encodeURIComponent(bookingCode)}` +
    `&is_test=eq.${isTest === true ? 'true' : 'false'}&deleted_at=is.null`;
  const r = await pgrestGET(`checkins?${scope}&select=id,guest_type,submitted_at&order=submitted_at.asc`);
  if (!r.ok) return res.status(503).json({ error: 'checkin_unavailable' });
  const rows = await r.json();
  const main = rows.find(x => ['single', 'head', 'group'].includes(x.guest_type)) || rows[0];
  if (!main) return res.status(404).json({ error: 'not_found' });
  if (count < rows.length) return res.status(400).json({ error: 'below_registered', registered: rows.length });
  const p = await fetch(`${SUPABASE_URL}/rest/v1/checkins?id=eq.${encodeURIComponent(main.id)}&${scope}`, {
    method: 'PATCH',
    headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ party_size: count }),
  });
  const out = p.ok ? await p.json().catch(() => []) : [];
  if (!p.ok || !out.length) return res.status(503).json({ error: 'checkin_unavailable' });
  return res.status(200).json({ party_size: count, registered: rows.length });
}

async function doCheckinUpdate(res, propertyId, bookingCode, sessionId, body, isTest, sessionExpUnixSec) {
  const id = String(body.id || '').trim();
  const fields = normalizeInvoiceFields(body.fields || {});
  if (!id) return res.status(400).json({ error: 'id required' });
  // Round 74 (audit WBNB-R002): only a booking-bound link may edit, and only
  // rows of that booking. A property-only token edits nothing.
  if (!bookingCode) return res.status(403).json({ error: 'booking_required' });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return res.status(404).json({ error: 'not_found' });
  const errors = validateCheckinRecord(fields, { requireAll: false });
  if (errors.length) return res.status(400).json({ error: 'validation_failed', fields: errors });

  // Residence is required on every save, including edits of rows saved
  // before it became mandatory: check the row as it will be after the patch.
  const scopeFilter = `id=eq.${encodeURIComponent(id)}&property_id=eq.${encodeURIComponent(propertyId)}` +
    `&is_test=eq.${isTest === true ? 'true' : 'false'}&deleted_at=is.null` +
    `&booking_code=eq.${encodeURIComponent(bookingCode)}`;
  const [currentRes, rules] = await Promise.all([
    pgrestGET(`checkins?${scopeFilter}&select=guest_type,id_photo_path,residence_country,residence_place,residence_postcode,residence_address,residence_province,fiscal_code,invoice_email&limit=1`),
    readPropertyRules(propertyId),
  ]);
  if (!currentRes.ok || rules === undefined) return res.status(503).json({ error: 'checkin_unavailable' });
  const [current] = await currentRes.json();
  if (!current) return res.status(404).json({ error: 'not_found' }); // not in this booking
  if (fields.id_photo_path && fields.id_photo_path !== current.id_photo_path && !(await verifyIdPhoto(propertyId, fields.id_photo_path))) {
    return res.status(400).json({ error: 'validation_failed', fields: ['id_photo_path'] });
  }
  const merged = { ...current, ...fields, guest_type: current.guest_type };
  const residenceErrors = [...validateResidence(merged, rules.region), ...validateInvoiceRequired(merged, rules.invoiceRequired)];
  if (residenceErrors.length) return res.status(400).json({ error: 'validation_failed', fields: residenceErrors });

  const patch = pickFields(fields, CHECKIN_WRITE_FIELDS);
  // A guest's role (single / head / member…) is fixed when the check-in is
  // saved: it ties the row to its entry slot and to the Alloggiati type.
  // Edits correct personal details only; a changed role would silently stop
  // that guest counting towards the entry release.
  delete patch.guest_type;

  // Round 74 (audit WBNB-R002 + Y003): one trusted, atomic operation
  // (guest_update_checkin) checks id + property + booking + test mode +
  // editable state, applies the edit and, when the main guest changes the
  // stay dates, updates the whole party in the same transaction — or
  // refuses and changes nothing. No partial success is ever reported.
  const r = await callRPC('guest_update_checkin', { p_property: propertyId, p_booking: bookingCode, p_is_test: isTest === true, p_id: id, p_patch: patch });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    const dup = duplicateGuestMatch(t);  // Round 82: an edit cannot turn a guest into a copy of another
    if (dup) return res.status(409).json({ error: 'duplicate_guest', match: dup });
    const code = (/(booking_required|not_found|already_filed|party_filed|invalid_dates)/.exec(t) || [])[1];
    if (code === 'not_found') return res.status(404).json({ error: 'not_found' });
    if (code === 'already_filed') return res.status(409).json({ error: 'already_filed' });
    if (code === 'party_filed') return res.status(409).json({ error: 'party_filed' });
    if (code === 'invalid_dates') return res.status(400).json({ error: 'validation_failed', fields: ['departure_date'] });
    if (code === 'booking_required') return res.status(403).json({ error: 'booking_required' });
    return res.status(503).json({ error: 'checkin_update_failed' });
  }
  const updated = await r.json().catch(() => null);
  if (!updated || updated.id !== id) return res.status(503).json({ error: 'checkin_update_failed' });

  try {
    await recordUsage({
      property_id: propertyId, session_id: sessionId,
      endpoint: 'checkin_write', input_tokens: 0, output_tokens: 0,
    });
  } catch (_) {}

  // Strip the id_photo_path from the response (guest never needs the
  // storage key); the request didn't include it in the whitelist so
  // it can't have been written, but belt-and-braces.
  const out = {};
  for (const k of CHECKIN_READ_FIELDS) if (updated[k] !== undefined) out[k] = updated[k];
  out.editable = !['filed', 'filing', 'correction'].includes(updated.alloggiati_status);

  // Round 66 Phase 1b — strip per-guest keybox_code from the update
  // response when the policy denies entry. For every property today
  // the policy returns allow_entry iff a check-in exists for the
  // booking; since this handler just updated such a row, the policy
  // normally allows and the keybox_code stays. Phase 2's roster/time
  // gates will fire here without another handler change.
  const sessionValidUntil = Number.isFinite(sessionExpUnixSec)
    ? new Date(sessionExpUnixSec * 1000).toISOString()
    : null;
  const allowKeyboxProjection = await entryReleaseAllows({
    pgrestGET, callRPC, propertyId, bookingCode, isTest, sessionValidUntil,
  });
  if (!allowKeyboxProjection) delete out.keybox_code;

  return res.status(200).json({ updated: out });
}

// ── action: checkin_lookup ────────────────────────────────────────────
// Round 74 Phase 1 (audit WBNB-R001). Recovery returns a booking code only
// for a literal match of surname + arrival date + the last 4 letters/digits
// of the document number (decision D1), and only when exactly one booking
// matches — computed in guest_recover_booking (no LIKE/ILIKE, so wildcard
// characters are never patterns). Wildcards and control characters are
// refused up front. "Not found", "ambiguous" and "wrong proof" all give the
// same answer. The limit is keyed on the caller's network address (set by
// Vercel, not by the client) and on the property, never on the client-chosen
// session ID; an unreadable limiter refuses recovery (fail closed: recovery is
// optional, the host can always resend the link).
export const LOOKUP_FORBIDDEN = /[*%_\\\u0000-\u001f\u007f]/;
export function clientKey(req) {
  const h = req && req.headers || {};
  const ip = String(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || '').trim();
  if (!ip) return null;
  return 'ip:' + createHmac('sha256', String(SERVICE_KEY || 'no-key')).update(ip).digest('hex').slice(0, 32);
}
async function doCheckinLookup(res, propertyId, sessionId, body, isTest, req) {
  const notFound = () => res.status(200).json({ found: false });
  const surname = String(body.surname || '').trim();
  const arrivalDate = String(body.arrival_date || '').trim();
  const docLast4 = String(body.doc_last4 || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!surname || !arrivalDate) {
    return res.status(400).json({ error: 'surname and arrival_date required' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(arrivalDate)) {
    return res.status(400).json({ error: 'arrival_date must be ISO yyyy-mm-dd' });
  }
  if (!/^[A-Z0-9]{4}$/.test(docLast4)) return res.status(400).json({ error: 'doc_last4 required' });
  if (surname.length > 80 || LOOKUP_FORBIDDEN.test(surname)) return notFound();

  const who = clientKey(req);
  const gate = await checkLookupRateLimit(who, propertyId);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retry_after_seconds));
    return res.status(429).json({ error: 'rate_limited', retry_after_seconds: gate.retry_after_seconds });
  }
  try {
    await recordUsage({
      property_id: propertyId, session_id: who || ('session:' + sessionId),
      endpoint: 'checkin_lookup', input_tokens: 0, output_tokens: 0,
    });
  } catch (_) {}
  const r = await callRPC('guest_recover_booking', { p_property: propertyId, p_arrival: arrivalDate, p_surname: surname, p_doc_last4: docLast4, p_is_test: isTest === true });
  if (!r.ok) return res.status(500).json({ error: 'checkin_lookup failed' });
  const out = await r.json().catch(() => null);
  if (!out || out.found !== true || !out.booking_code) return notFound();
  return res.status(200).json({ found: true, property_id: propertyId, booking_code: out.booking_code, guests: out.guests || 1 });
}

// ── Round 74 Phase 4 (audit WBNB-Y001): document uploads ──────────────
// The browser no longer writes to storage on its own: it asks for a
// short-lived signed upload URL for ONE fixed path inside this property's
// folder and this submission (id-photos/<property>/<submission>/<random>.<ext>),
// for an allowed type only. The bucket caps size and MIME types; when the
// check-in is saved the server reads the file's first bytes and refuses
// anything that is not really a JPEG/PNG/WebP/HEIC image or a PDF.
export const UPLOAD_TYPES = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf' });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function doUploadUrl(res, propertyId, sessionId, body, isTest, req) {
  const submissionId = String(body.submission_id || '');
  const type = String(body.content_type || '').toLowerCase();
  if (!UUID_RE.test(submissionId)) return res.status(400).json({ error: 'submission_id required' });
  const ext = UPLOAD_TYPES[type];
  if (!ext) return res.status(415).json({ error: 'unsupported_type' });
  const who = clientKey(req);
  const gate = await uploadRateLimit(who, propertyId);
  if (!gate.ok) { res.setHeader('Retry-After', '600'); return res.status(429).json({ error: 'rate_limited' }); }
  try { await recordUsage({ property_id: propertyId, session_id: who || ('session:' + sessionId), endpoint: 'upload_sign', input_tokens: 0, output_tokens: 0 }); } catch (_) {}
  const path = `id-photos/${propertyId}/${submissionId.toLowerCase()}/${Date.now()}_${randomBytes(8).toString('hex')}.${ext}`;
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/upload/sign/documents/${path}`, {
    method: 'POST', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json' }, body: '{}',
  });
  if (!r.ok) return res.status(503).json({ error: 'upload_unavailable' });
  const j = await r.json().catch(() => ({}));
  const token = j.token || (/[?&]token=([^&]+)/.exec(String(j.url || '')) || [])[1];
  if (!token) return res.status(503).json({ error: 'upload_unavailable' });
  return res.status(200).json({ path, token: decodeURIComponent(token) });
}
async function uploadRateLimit(who, propertyId) {
  if (!who) return { ok: false };
  // Counter store down → bounded per instance (the bucket's size/type caps
  // still apply); check-in is never blocked by this.
  const g = await takeAll([
    { scope: 'upload_address', key: who, limit: LIMITS.upload_address },
    { scope: 'upload_property', key: String(propertyId), limit: LIMITS.upload_property },
  ]);
  return { ok: g.ok };
}
// First bytes → real file kind.
export function sniffDocument(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const at = (i, ...v) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'pdf';
  if (at(4, 0x66, 0x74, 0x79, 0x70)) { const brand = String.fromCharCode(...b.slice(8, 12)); if (/^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(brand)) return 'heic'; }
  return null;
}
export async function verifyIdPhoto(propertyId, path, deps = {}) {
  const f = deps.fetch || fetch;
  const re = new RegExp(`^id-photos/${String(propertyId).toLowerCase()}/[0-9a-f-]{36}/[A-Za-z0-9_.-]{1,80}$`);
  if (!re.test(String(path || '').toLowerCase()) || String(path).includes('..')) return false;
  try {
    const r = await f(`${SUPABASE_URL}/storage/v1/object/documents/${path}`, { headers: { ...supabaseAuthHeaders(SERVICE_KEY), Range: 'bytes=0-15' } });
    if (!r.ok) return false;
    const kind = sniffDocument(new Uint8Array(await r.arrayBuffer()).slice(0, 16));
    const ext = String(path).split('.').pop().toLowerCase();
    const ok = !!kind && (kind === ext || (kind === 'jpg' && ext === 'jpeg') || (kind === 'heic' && ext === 'heif'));
    if (!ok) {
      // Not what it claims to be: remove it so it never sits in the documents bucket.
      await f(`${SUPABASE_URL}/storage/v1/object/documents/${path}`, { method: 'DELETE', headers: { ...supabaseAuthHeaders(SERVICE_KEY) } }).catch(() => {});
    }
    return ok;
  } catch (_) { return false; }
}

async function checkLookupRateLimit(who, propertyId) {
  if (!who) return { ok: false, retry_after_seconds: 900 }; // no trusted identity: refuse
  const g = await takeAll([
    { scope: 'lookup_address', key: who, limit: LIMITS.lookup_address, onFailure: 'closed' },
    { scope: 'lookup_property', key: String(propertyId), limit: LIMITS.lookup_property, onFailure: 'closed' },
  ]);
  return g.ok ? { ok: true } : { ok: false, retry_after_seconds: g.retry_after || 900 };
}

// ── action: consent_withdraw ──────────────────────────────────────────
// ── action: track_event ───────────────────────────────────────────────
//
// Guest-side analytics have always written to `analytics_events`
// directly as anon from the browser. That path is widely blocked on
// modern phones: ad blockers, Brave Shields, Firefox Enhanced Tracking
// Protection and DNS-level blocklists match `*.supabase.co` + the
// POST shape as "tracker" and drop it. Observed in production on
// booking TRU-TURWX5 (9 real chat messages reached the gateway, zero
// `guest_*` events landed on the same device). This action moves the
// write behind the same-origin `/api/guest` endpoint — same host as
// the rest of the app, invisible to tracker-list heuristics.
//
// property_id, booking_code and is_test come from the token payload
// (never from the request body) so a tampered client can't attribute
// activity to another property. event_data is bounded in size and
// shape to keep hostile payloads out of the dashboard renderer.
//
// Return 204 on success — the caller never needs the row id and the
// response goes down a `keepalive: true` pipe for beacon-style
// writes, where a tiny response matters.
async function doTrackEvent(res, propertyId, bookingCode, sessionId, body, isTest) {
  const eventType = String(body.event_type || '').trim();
  if (!eventType) return res.status(400).json({ error: 'event_type required' });
  if (eventType.length > 120) return res.status(400).json({ error: 'event_type too long' });
  if (!/^[a-z0-9_]+$/i.test(eventType)) return res.status(400).json({ error: 'event_type invalid' });

  // Clamp event_data so a hostile client can't push a 1 MB blob into
  // the analytics table. The real payload is a handful of fields: lang,
  // length, has_image, category, page, etc.
  let eventData = body.event_data;
  if (eventData != null && typeof eventData !== 'object') eventData = null;
  if (eventData && JSON.stringify(eventData).length > 4096) {
    return res.status(400).json({ error: 'event_data too large' });
  }

  const row = {
    event_type: eventType,
    event_data: eventData || null,
    session_id: sessionId || null,
    property_id: propertyId,
    is_test: isTest === true,
  };
  if (bookingCode) row.booking_code = bookingCode;

  const r = await fetch(`${SUPABASE_URL}/rest/v1/analytics_events`, {
    method: 'POST',
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(row),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    console.warn('[guest] track_event insert failed', r.status, t.slice(0, 200));
    return res.status(500).json({ error: 'track_event failed' });
  }
  return res.status(204).end();
}

async function doConsentSave(res, propertyId, bookingCode, body, isTest) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (isTest) return res.status(200).json({ ok: true, skipped: true });
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  if (!bookingCode || body.consent !== true || (!email && !phone)
      || email.length > 254 || phone.length > 40
      || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      || (phone && !/^\+?[0-9() .-]{6,40}$/.test(phone))) {
    return res.status(400).json({ error: 'Invalid consent request' });
  }
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/save_guest_marketing_consent`, {
    method: 'POST', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_property_id: propertyId, p_booking_code: bookingCode,
      p_email: email || null, p_phone: phone || null, p_consent: true }),
  });
  if (!r.ok) {
    const error = await r.json().catch(() => ({}));
    if (error.code === 'P0001') {
      res.setHeader('Retry-After', '3600');
      return res.status(429).json({ error: 'Too many consent changes' });
    }
    if (error.code === '42501') return res.status(403).json({ error: 'Consent booking unavailable' });
    if (error.code === '22023') return res.status(400).json({ error: 'Invalid consent request' });
    return res.status(503).json({ error: 'Consent save unavailable' });
  }
  const saved = await r.json();
  if (saved?.ok !== true) return res.status(503).json({ error: 'Consent save unavailable' });
  return res.status(200).json({ ok: true });
}

async function doConsentWithdraw(res, propertyId, body) {
  const id = String(body.id || '').trim();
  if (!id) return res.status(400).json({ error: 'id required' });

  // Scoped by property_id so a token for property A can't withdraw a
  // consent that belongs to property B.
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/marketing_consents?id=eq.${encodeURIComponent(id)}` +
    `&property_id=eq.${encodeURIComponent(propertyId)}` +
    `&withdrawn_at=is.null`,
    {
      method: 'PATCH',
      headers: {
        ...supabaseAuthHeaders(SERVICE_KEY),
        'Content-Type': 'application/json', Prefer: 'return=representation',
      },
      body: JSON.stringify({ withdrawn_at: new Date().toISOString() }),
    }
  );
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    return res.status(500).json({ error: 'consent_withdraw failed', detail: t });
  }
  const rows = await r.json();
  return res.status(200).json({ ok: Array.isArray(rows) && rows.length > 0 });
}

// ── helpers ───────────────────────────────────────────────────────────

function pickFields(obj, allow) {
  const out = {};
  for (const k of allow) {
    // These NOT NULL text columns intentionally use '' for members,
    // who do not supply a document. Omitting '' lets the INSERT default
    // document_number to NULL and rejects every additional guest.
    const requiredDocumentText = k === 'document_type' || k === 'document_number';
    if (obj[k] !== undefined && obj[k] !== null
        && (obj[k] !== '' || requiredDocumentText)) out[k] = obj[k];
    else if (obj[k] === null) out[k] = null;
  }
  return out;
}

function validateCheckinRecord(rec, { requireAll }) {
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const req = (f) => { if (!str(rec[f])) errors.push(f); };
  if (requireAll) {
    ['surname', 'name', 'sex', 'date_of_birth', 'citizenship'].forEach(req);
  }
  // Any field present must be sane. Lengths come from the Alloggiati
  // tracciato (50/30/9) so a user can't blow past the format at submit.
  if (rec.surname && str(rec.surname).length > 50) errors.push('surname');
  if (rec.name    && str(rec.name).length    > 30) errors.push('name');
  if (rec.sex     && !['M', 'F'].includes(str(rec.sex).toUpperCase())) errors.push('sex');
  // Countries must translate to an Alloggiati state code; an unrecognised
  // value (e.g. a raw document code) would hold back the whole group's
  // police filing. Names and 3-letter document codes are both accepted.
  for (const f of ['citizenship', 'birth_country']) {
    if (str(rec[f]) && !AllogRecords.lookupStateCode(str(rec[f])).trim()) errors.push(f);
  }
  for (const d of ['date_of_birth', 'arrival_date', 'departure_date']) {
    if (rec[d] && !/^\d{4}-\d{2}-\d{2}$/.test(String(rec[d]))) errors.push(d);
  }
  if (rec.arrival_date && rec.departure_date) {
    const a = Date.parse(rec.arrival_date), b = Date.parse(rec.departure_date);
    if (Number.isFinite(a) && Number.isFinite(b) && b <= a) errors.push('departure_before_arrival');
  }
  if (rec.nights != null) {
    const n = Number(rec.nights);
    if (!Number.isInteger(n) || n < 1 || n > 99) errors.push('nights');
  }
  if (rec.party_size != null) {
    const n = Number(rec.party_size);
    if (!Number.isInteger(n) || n < 1 || n > 50) errors.push('party_size');
  }
  if (rec.id_photo_path && !String(rec.id_photo_path).startsWith('id-photos/')) {
    errors.push('id_photo_path');
  }
  // Optional invoice details: format only (already normalised).
  if (rec.fiscal_code && !CodiceFiscale.isValid(rec.fiscal_code)) errors.push('fiscal_code');
  if (rec.residence_province && !/^[A-Z]{2}$/.test(rec.residence_province)) errors.push('residence_province');
  if (rec.residence_address && rec.residence_address.length > 120) errors.push('residence_address');
  if (rec.residence_postcode && rec.residence_postcode.length > 12) errors.push('residence_postcode');
  if (rec.invoice_email && (rec.invoice_email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rec.invoice_email))) errors.push('invoice_email');
  return errors;
}

// Trim the optional invoice fields, uppercase codice fiscale and provincia,
// and turn '' into null so a cleared field is stored as empty.
function normalizeInvoiceFields(rec) {
  const out = { ...rec };
  const clean = (k, fn) => {
    if (!(k in out)) return;
    const v = typeof out[k] === 'string' ? fn(out[k]) : out[k];
    out[k] = v === '' || v == null ? null : v;
  };
  clean('fiscal_code', v => CodiceFiscale.normalize(v));
  clean('residence_province', v => v.trim().toUpperCase());
  clean('residence_address', v => v.trim());
  clean('residence_postcode', v => v.trim());
  clean('invoice_email', v => v.trim().toLowerCase());
  return out;
}

const ITALY_NAMES = new Set(['italian', 'italiana', 'italiano', 'italy', 'italia', 'it']);

// Regional statistics (ISTAT IST-00139) need every guest's residence: the
// country, plus the comune for Italian residents. Alto Adige's ASTAT also
// asks for every guest's postcode. Region comes from the property row.
function validateResidence(rec, region) {
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const country = str(rec.residence_country);
  if (!country) errors.push('residence_country');
  else if (ITALY_NAMES.has(country.toLowerCase()) && !str(rec.residence_place)) errors.push('residence_place');
  if (region === 'Alto Adige' && !str(rec.residence_postcode)) errors.push('residence_postcode');
  return errors;
}

// The property's region and invoice setting, or undefined when they cannot be read.
async function readPropertyRules(propertyId) {
  try {
    const r = await pgrestGET(`properties?id=eq.${encodeURIComponent(propertyId)}&deleted_at=is.null&select=region,invoice_required&limit=1`);
    if (!r.ok) return undefined;
    const [row] = await r.json();
    return row ? { region: row.region || null, invoiceRequired: row.invoice_required === true } : undefined;
  } catch (_) {
    return undefined;
  }
}

// 7 Nov 2026 — when the host requires invoice details, the main guest
// (single or head) must give street, postcode and invoice email, plus codice
// fiscale and province when resident in Italy (foreign residents usually have
// no codice fiscale). Companions are never asked.
const MAIN_GUEST_TYPES = new Set(['single', 'head', 'group']);
function validateInvoiceRequired(rec, invoiceRequired) {
  if (!invoiceRequired || !MAIN_GUEST_TYPES.has(String(rec.guest_type || '').toLowerCase())) return [];
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  for (const f of ['residence_address', 'residence_postcode', 'invoice_email']) if (!str(rec[f])) errors.push(f);
  if (ITALY_NAMES.has(str(rec.residence_country).toLowerCase())) {
    for (const f of ['fiscal_code', 'residence_province']) if (!str(rec[f])) errors.push(f);
  }
  return errors;
}

// Crockford base32 — unambiguous human-readable, 8 chars = 40 bits of
// entropy. `WB-` prefix mirrors the OTA-side pattern (TRU-, ALB-, …).
