import '../lib/log-scrub.mjs'; // Round 67 Phase 6 — every log line is scrubbed (load first)
import { supabaseAuthHeaders } from './_supabase-auth.js';
import { callClaude } from '../lib/ai-models.mjs';
import { onAiBackup } from './_ai-events.js';
import { rejectInvalidEnvironment, SUPABASE_URL } from './_environment.js';
// api/scan-document.js — WelcomeBnB ID / passport scan endpoint.
//
// Round 18.1: accepts an image OR a PDF; Claude reads PDFs natively.
// Round 33: origin allowlist, guest-token auth (identity from token, not body),
// size cap (14 MB base64 ≈ 10 MB decoded), session/property rate limits,
// per-property monthly budget cap, api_usage recording. Rate-limit /
// over-budget returns a clean 429 / 402 — the guest UI already has a
// manual-entry fallback, so a hard error is fine here.

import { verifyFromAuthHeader } from './_guest-token.js';
import { applyCors } from './_cors.js';
import { take, addressKey, LIMITS } from './_rate-limit.js';

const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const MAX_BASE64_LEN            = 14_000_000;   // ~10 MB decoded
const SCAN_SESSION_HOURLY_LIMIT = 15;  // Supports nine guests plus scan retries.
const SCAN_PROPERTY_DAILY_LIMIT = 60;

// 25 Dec 2026 — the model sometimes wraps the JSON in a sentence («Here is…»,
// a note about a rotated photo) or a code fence: take the first complete JSON
// object in the answer. Returns null when there is none.
export function extractScanJson(text) {
  const t = String(text || '');
  for (let start = t.indexOf('{'); start !== -1; start = t.indexOf('{', start + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < t.length; i++) {
      const ch = t[i];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try { const v = JSON.parse(t.slice(start, i + 1)); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch (_) {}
        break;
      }
    }
  }
  return null;
}

export default async function handler(req, res) {
  if (rejectInvalidEnvironment(res)) return;
  // Origin / CORS — Round 34.2: shared api/_cors.js.
  const allowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(allowed ? 200 : 403).end();
  if (!allowed) return res.status(403).json({ error: 'Origin not allowed' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // ── Token auth ───────────────────────────────────────────────────
  const auth = req.headers['authorization'] || req.headers['Authorization'];
  const v = verifyFromAuthHeader(auth);
  if (!v.ok) return res.status(401).json({ error: 'Invalid or missing guest token' });
  const propertyId = v.payload.p;
  const sessionId  = v.payload.s;

  const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
  if (!ANTHROPIC_KEY) return res.status(500).json({ error: 'API key not configured' });

  const { image_base64, media_type, is_pdf } = req.body || {};
  if (!image_base64) return res.status(400).json({ error: 'No document provided' });

  // ── Size cap ─────────────────────────────────────────────────────
  if (typeof image_base64 !== 'string' || image_base64.length > MAX_BASE64_LEN) {
    return res.status(413).json({
      error: 'Document too large. Please upload a smaller image (max ~10 MB).',
      max_base64_length: MAX_BASE64_LEN,
    });
  }

  // ── Rate limit + monthly budget ──────────────────────────────────
  if (SERVICE_KEY) {
    const gate = await checkScanLimits(propertyId, sessionId, req);
    if (!gate.ok) {
      res.setHeader('Retry-After', String(gate.retry_after_seconds || 3600));
      const msg = gate.reason === 'monthly_budget'
        ? 'Monthly scan budget reached for this property. Please enter your details manually.'
        : 'Too many scans in a short period. Please wait a moment and try again — or enter your details manually.';
      // 402 for budget (payment/plan-shaped), 429 for rate limit.
      const status = gate.reason === 'monthly_budget' ? 402 : 429;
      return res.status(status).json({
        error: msg,
        reason: gate.reason,
        retry_after_seconds: gate.retry_after_seconds,
      });
    }
  }

  try {
    // Round 18.1 — the guest may upload an image OR a PDF. Anthropic's API
    // uses two different content block types (image vs document).
    const isPDF = is_pdf === true || media_type === 'application/pdf';
    const docBlock = isPDF
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: image_base64 } }
      : { type: 'image',    source: { type: 'base64', media_type: media_type || 'image/jpeg', data: image_base64 } };

    const extractionPrompt = `You are a document data extraction system for Italian hotel check-in (Alloggiati Web).
Analyze this identity document and extract data. If the photo is rotated or upside down, read it anyway. Return ONLY valid JSON, no markdown, and no text before or after it:
{
  "surname": "",
  "name": "",
  "sex": "M" or "F",
  "date_of_birth": "YYYY-MM-DD",
  "place_of_birth": "",
  "birth_country": "",
  "birth_province": "",
  "citizenship": "",
  "document_type": "passport" or "id_card" or "driving",
  "document_number": "",
  "expiry_date": "YYYY-MM-DD",
  "issuing_country": "",
  "confidence": "high" or "medium" or "low"
}
Rules:
- Use ENGLISH country names for citizenship and birth_country (e.g. "France" not "FRANÇAISE", "Switzerland" not "SUISSE")
- place_of_birth = city name as printed on the document (e.g. "ZURICH", "BARI", "LYON"). If an Italian province code appears in brackets like "CIVITAVECCHIA (RM)", put just the city "CIVITAVECCHIA" here.
- birth_province = For Italian documents, extract the 2-letter province code if shown in brackets after the city (e.g. "CIVITAVECCHIA (RM)" → "RM", "BARI (BA)" → "BA"). If not visible, leave empty.
- birth_country = the COUNTRY where the person was born. This is DIFFERENT from citizenship. An Italian citizen can be born in Switzerland. Determine birth_country from the place_of_birth city. If the city is clearly in Italy (e.g. Roma, Milano, Bari, Napoli), set birth_country to "Italy". If the city is foreign (e.g. Zurich, London, Paris), set birth_country to that country.
- citizenship = nationality as printed on the document
- Dates in YYYY-MM-DD format
- Prefer MRZ data if visible (more accurate)
- Empty string for unreadable fields
- surname and name in ALL CAPS as on document
- If the document spans multiple pages, extract from whichever page shows the identity data.`;

    // Round 80: the model and its settings come from lib/ai-models.mjs; a
    // retired or unavailable primary is replaced by the backup for this call.
    const { response } = await callClaude({
      apiKey: ANTHROPIC_KEY,
      base: {
        max_tokens: 2048,
        messages: [{
          role: 'user',
          content: [docBlock, { type: 'text', text: extractionPrompt }],
        }],
      },
      onBackup: onAiBackup,
    });
    const data = await response.json();
    if (data.error) return res.status(500).json({ error: data.error.message });

    // Record api_usage. AWAIT it: Vercel serverless would otherwise
    // cancel the pending PostgREST POST when the handler returns.
    const u = data.usage || {};
    try {
      await recordUsage({
        property_id: propertyId,
        session_id: sessionId,
        endpoint: 'scan',
        input_tokens: (u.input_tokens || 0)
          + (u.cache_creation_input_tokens || 0)
          + (u.cache_read_input_tokens || 0),
        output_tokens: u.output_tokens || 0,
      });
    } catch (e) { console.warn('[scan] usage insert failed:', e); }

    const text = (data.content || []).filter(c => c && c.type === 'text').map(c => c.text || '').join('\n');
    const extracted = extractScanJson(text);
    if (extracted) {
      // Round 40 T2 — validate date_of_birth. A future date (or a real-
      // world impossible one like "next Tuesday") comes back sometimes
      // when the model misreads the year on a passport. Alloggiati
      // rejects it at submission with an opaque error, by which time the
      // host has no idea which guest to fix. Null the field here and
      // surface a warning so the guest UI can prompt for manual entry.
      const warnings = [];
      if (!isValidPastDOB(extracted.date_of_birth)) {
        extracted.date_of_birth = null;
        warnings.push('date_of_birth_invalid');
      }
      return res.status(200).json({ success: true, data: extracted, warnings });
    }
    // 25 Dec 2026: no document data in the log or the answer — only its shape.
    console.warn('[scan] unreadable model answer', JSON.stringify({ chars: text.length, has_brace: text.includes('{'), stop: data.stop_reason || null }));
    return res.status(422).json({ error: 'unreadable_document', code: 'unreadable_document' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

// ── Round 33 helpers ──────────────────────────────────────────────────

async function checkScanLimits(propertyId, sessionId, req) {
  // Round 74 (audit WBNB-Y002): an hourly cap on the caller's network address
  // (atomic; the client-chosen session ID below can no longer be reset to
  // escape it). Counter store down → bounded per instance.
  const addr = await take('scan_address', addressKey(req), { limit: LIMITS.scan_address });
  if (!addr.ok) return { ok: false, reason: 'address_hourly', retry_after_seconds: addr.retry_after || 900 };
  const now = new Date();
  const hourAgoISO = new Date(now.getTime() - 3600 * 1000).toISOString();
  const dayAgoISO  = new Date(now.getTime() - 86400 * 1000).toISOString();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

  try {
    const dailyRes = await pgrestGET(
      `api_usage?property_id=eq.${encodeURIComponent(propertyId)}` +
      `&endpoint=eq.scan&created_at=gte.${encodeURIComponent(dayAgoISO)}` +
      `&select=id`,
      { headers: { Prefer: 'count=exact' } },
    );
    const dailyCount = readCount(dailyRes.headers.get('content-range'), dailyRes.data);
    if (dailyCount >= SCAN_PROPERTY_DAILY_LIMIT) {
      return { ok: false, reason: 'property_daily', retry_after_seconds: 3600 };
    }

    if (sessionId) {
      const hourlyRes = await pgrestGET(
        `api_usage?session_id=eq.${encodeURIComponent(sessionId)}` +
        `&endpoint=eq.scan&created_at=gte.${encodeURIComponent(hourAgoISO)}` +
        `&select=id`,
        { headers: { Prefer: 'count=exact' } },
      );
      const hourlyCount = readCount(hourlyRes.headers.get('content-range'), hourlyRes.data);
      if (hourlyCount >= SCAN_SESSION_HOURLY_LIMIT) {
        return { ok: false, reason: 'session_hourly', retry_after_seconds: 900 };
      }
    }

    // Monthly budget — shared with chat.js. This is a combined cap.
    const capRes = await pgrestGET(
      `properties?id=eq.${encodeURIComponent(propertyId)}` +
      `&select=ai_monthly_token_cap`,
    );
    const cap = Number(capRes.data?.[0]?.ai_monthly_token_cap ?? 2_000_000);
    // Round 74: the month's total is summed in the database (no unpaginated
    // fetch of every usage row, which stopped at 1000 rows).
    const monthRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/ai_month_tokens`, {
      method: 'POST', headers: { ...supabaseAuthHeaders(SERVICE_KEY), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ p_property: propertyId }),
    });
    if (!monthRes.ok) throw new Error('ai_month_tokens ' + monthRes.status);
    const spent = Number(await monthRes.json()) || 0;
    void monthStart;
    if (spent >= cap) {
      return { ok: false, reason: 'monthly_budget', retry_after_seconds: 86400 };
    }

    return { ok: true };
  } catch (e) {
    // Fail OPEN on gate errors so a Supabase blip doesn't block check-ins.
    console.warn('[scan] limit check failed, allowing request through:', e);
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

async function pgrestGET(path, opts = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      ...supabaseAuthHeaders(SERVICE_KEY),
      Accept: 'application/json',
      ...(opts.headers || {}),
    },
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`pgrestGET ${path} → ${r.status} ${t}`);
  }
  const data = await r.json();
  return { data, headers: r.headers };
}

// Round 40 T2 — accept a date_of_birth ONLY when: (a) it parses as a
// real YYYY-MM-DD, (b) it is in the past, and (c) it is more than a
// year ago. The last rule filters out "today minus a few days" garbage
// (misread expiry / issue date) without needing to guess a minimum age.
function isValidPastDOB(s) {
  if (typeof s !== 'string') return false;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (isNaN(dt.getTime())) return false;
  // Round-trip check catches "2026-02-30" (which JS silently rolls into March).
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
  const oneYearAgo = new Date();
  oneYearAgo.setUTCFullYear(oneYearAgo.getUTCFullYear() - 1);
  return dt.getTime() < oneYearAgo.getTime();
}

async function recordUsage(row) {
  if (!SERVICE_KEY) return;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/api_usage`, {
      method: 'POST',
      headers: {
        ...supabaseAuthHeaders(SERVICE_KEY),
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(row),
    });
    if (!r.ok) console.warn('[scan] api_usage insert failed:', r.status, await r.text().catch(() => ''));
  } catch (e) {
    console.warn('[scan] api_usage insert exception:', e);
  }
}
