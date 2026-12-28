import { assertLiveIntegration } from './_environment.js';
// api/_alloggiati-soap.js — Round 44 Phase 1
//
// Thin SOAP client for the two auth operations on Alloggiati Web:
//   • GenerateToken(Utente, Password, WsKey) → { token, issued, expires }
//   • Authentication_Test(Utente, token)     → true / error
//
// Kept as a `_prefixed` utility (no default export) so Vercel does NOT
// count it against the Hobby-plan 12-function cap.
//
// Design notes
// ------------
// - No SOAP library. The two envelopes we need are ~10 lines of XML
//   each; a regex extractor pulls the fields we care about. Bringing
//   in `soap` or `strong-soap` would add >100 dependencies for one
//   function that lives entirely inside our own server.
// - Credentials are only ever handled server-side. `generateToken()`
//   receives them from `decryptCredentials()` and never logs them.
// - Every call is capped by an AbortController timeout. The portal is
//   sometimes slow; keeping the ceiling short means the client sees a
//   fast "portal timeout" message instead of Vercel's generic 504.
// - Alloggiati returns esito=true/false + a numeric ErroreCod. We map
//   the most common codes to human copy (localised by the caller).
//   Any unmapped code falls back to `ErroreDes` verbatim.

const SOAP_URL = 'https://alloggiatiweb.poliziadistato.it/Service/Service.asmx';
const SOAP_NS  = 'AlloggiatiService';
const DEFAULT_TIMEOUT_MS = 8000;

// XML-escape values going INTO the envelope. Alloggiati usernames are
// alnum but passwords and wskeys frequently contain '+', '=', '/'
// which are XML-safe; the '<', '>', '&', quotes handling is defensive.
function xmlEscape(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Pulls the first <tag>...</tag> value out of a SOAP response body.
// Namespace-agnostic (matches optional xmlns prefixes). Returns '' if
// the tag isn't found — callers decide whether that's a hard failure.
function elementRegex(tag, flags = 'i') {
  const name = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefix = '(?:[A-Za-z_][\\w.-]*:)?';
  // Match an empty element before looking for paired content. A self-closing
  // leaf must never consume a sibling's closing tag (and its intervening XML).
  return new RegExp(`<${prefix}${name}(?=[\\s/>])([^>]*?)(?:\\/\\s*>|>([\\s\\S]*?)<\\/${prefix}${name}\\s*>)`, flags);
}
function readElement(xml, tag) {
  const match = elementRegex(tag).exec(xml || '');
  return match ? { content: (match[2] || '').trim() } : null;
}
function pickTag(xml, tag) {
  return readElement(xml, tag)?.content || '';
}

async function postSoap({ soapAction, body, timeoutMs, onResponse }) {
  assertLiveIntegration('alloggiati');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs || DEFAULT_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(SOAP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        'SOAPAction':   `"${soapAction}"`,
      },
      body,
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(t);
    if (e.name === 'AbortError') {
      const err = new Error('Alloggiati portal timeout');
      err.code = 'timeout';
      throw err;
    }
    const err = new Error(`Network error contacting Alloggiati: ${e.message}`);
    err.code = 'network';
    throw err;
  }
  clearTimeout(t);
  const text = await res.text().catch(() => '');
  if (onResponse) await onResponse({ status: res.status, body: text });
  if (!res.ok) {
    // SOAP faults come back as 500 with a <soap:Fault> body. Pick the
    // <faultstring> if there is one, otherwise report the status.
    const fault = pickTag(text, 'faultstring');
    const err = new Error(fault || `Alloggiati portal HTTP ${res.status}`);
    err.code = 'http';
    err.status = res.status;
    throw err;
  }
  return text;
}

// A small set of well-known ErroreCod values → stable machine codes.
// The verify endpoint uses these to pick a good UI message. Anything
// not in the map surfaces the portal's ErroreDes verbatim.
const KNOWN_CODES = {
  0:   'ok',
  100: 'bad_credentials',   // "Utente o password errati"
  101: 'wskey_expired',     // "WsKey scaduta"
  102: 'wskey_bad',         // "WsKey non valida"
  103: 'user_disabled',
  104: 'wskey_missing',
};

export function isApartmentManagerError(r) {
  return !!r && Number(r.erroreCod) === 10 && /gestore\s+di\s+appartamenti/i.test(`${r.erroreDet || ''} ${r.erroreDes || ''}`);
}

function interpretResult(xml, resultTag) {
  // GenerateToken has TokenInfo plus a sibling <result> status. Other
  // operations put their status in <OperationResult>; batch <result>
  // contains independent row outcomes and must not supply overall fields.
  const result = readElement(xml, resultTag);
  const scope = result?.content || '';
  const status = resultTag === 'GenerateTokenResult' ? readElement(xml, 'result') : result;
  const statusXml = status?.content || '';
  const esito = pickTag(statusXml, 'esito').toLowerCase();
  const erroreCod = parseInt(pickTag(statusXml, 'ErroreCod') || '0', 10) || 0;
  const erroreDes = pickTag(statusXml, 'ErroreDes');
  const erroreDet = pickTag(statusXml, 'ErroreDettaglio');
  const ok = esito === 'true' && erroreCod === 0;
  // If we couldn't even find <esito>, the response is not what we
  // expect (portal returned an HTML error page, WAF captcha, changed
  // shape, …). Surface a distinct code so the caller can tell "the
  // portal said no" apart from "the portal said something we don't
  // understand".
  const shapeUnknown = !esito;
  // Round 92: error 10 «Utente Gestore di Appartamenti, Utilizzare i metodi
  // appropriati» — an apartment-manager account, which needs the
  // GestioneAppartamenti_* commands (not the data's fault).
  const apartmentAccount = !ok && isApartmentManagerError({ erroreCod, erroreDes, erroreDet });
  return {
    ok,
    code: shapeUnknown
      ? 'unrecognized_response'
      : (ok ? 'ok' : apartmentAccount ? 'apartment_manager_account'
        : (erroreCod === 0 ? 'portal_error' : KNOWN_CODES[erroreCod] || 'portal_error')),
    erroreCod,
    erroreDes,
    erroreDet,
    scope,
    shapeUnknown,
  };
}

// Public — GenerateToken.
// Returns { token, issued, expires } on success.
// Throws an Error with .code (bad_credentials | wskey_expired |
// wskey_bad | portal_error | timeout | network | http) on failure.
export async function generateToken({ utente, password, wskey }, opts = {}) {
  if (!utente || !password || !wskey) {
    throw new Error('generateToken: missing utente/password/wskey');
  }
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Body>` +
        `<GenerateToken xmlns="${SOAP_NS}">` +
          `<Utente>${xmlEscape(utente)}</Utente>` +
          `<Password>${xmlEscape(password)}</Password>` +
          `<WsKey>${xmlEscape(wskey)}</WsKey>` +
        `</GenerateToken>` +
      `</soap:Body>` +
    `</soap:Envelope>`;
  const xml = await postSoap({
    soapAction: `${SOAP_NS}/GenerateToken`,
    body,
    timeoutMs: opts.timeoutMs,
    onResponse: opts.onResponse,
  });
  const r = interpretResult(xml, 'GenerateTokenResult');
  if (!r.ok) {
    const err = new Error(r.erroreDes || 'Alloggiati portal rejected the credentials');
    err.code = r.code;
    err.erroreCod = r.erroreCod;
    err.erroreDet = r.erroreDet;
    throw err;
  }
  const token   = pickTag(r.scope, 'token');
  const issued  = pickTag(r.scope, 'issued');
  const expires = pickTag(r.scope, 'expires');
  if (!token) {
    const err = new Error('Alloggiati portal returned an empty token');
    err.code = 'portal_error';
    throw err;
  }
  return { token, issued, expires };
}

// Public — Authentication_Test.
// Returns true on success. Throws on failure (same .code taxonomy as
// generateToken).
export async function authenticationTest({ utente, token }, opts = {}) {
  if (!utente || !token) {
    throw new Error('authenticationTest: missing utente/token');
  }
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Body>` +
        `<Authentication_Test xmlns="${SOAP_NS}">` +
          `<Utente>${xmlEscape(utente)}</Utente>` +
          `<token>${xmlEscape(token)}</token>` +
        `</Authentication_Test>` +
      `</soap:Body>` +
    `</soap:Envelope>`;
  const xml = await postSoap({
    soapAction: `${SOAP_NS}/Authentication_Test`,
    body,
    timeoutMs: opts.timeoutMs,
  });
  const r = interpretResult(xml, 'Authentication_TestResult');
  if (!r.ok) {
    const err = new Error(r.erroreDes || 'Alloggiati authentication test failed');
    err.code = r.code;
    err.erroreCod = r.erroreCod;
    err.erroreDet = r.erroreDet;
    throw err;
  }
  return true;
}

// Public — Test.
// Dry-runs a batch of tracciato-record rows through Alloggiati's
// validator WITHOUT filing them. Returns
//   { overall: { ok, code, erroreDes }, perRow: [{ ok, code, erroreCod, erroreDes }, ...] }
// One perRow entry per input row, IN THE SAME ORDER. Alloggiati's
// Test returns Dettaglio as an array of EsitoOperazioneServizio;
// even when a row is valid it emits an entry with esito=true. If the
// count doesn't match input we still return what came back — the
// caller can flag the mismatch.
// Round 92 — apartment-manager accounts use GestioneAppartamenti_Test/_Send
// with the portal flat number (IdAppartamento, after ElencoSchedine as in the
// WSDL). Without apartmentId the structure envelope is unchanged.
function _apartmentArgs(op, apartmentId) {
  if (apartmentId === undefined || apartmentId === null) return { method: op, idXml: '' };
  const id = Number(apartmentId);
  if (!Number.isInteger(id) || id <= 0) throw Object.assign(new Error(`${op}: invalid apartment number`), { code: 'apartment_not_chosen' });
  return { method: `GestioneAppartamenti_${op}`, idXml: `<IdAppartamento>${id}</IdAppartamento>` };
}

export async function test({ utente, token, rows, apartmentId }, opts = {}) {
  if (!utente || !token) throw new Error('test: missing utente/token');
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('test: rows must be a non-empty array');
  }
  const { method, idXml } = _apartmentArgs('Test', apartmentId);
  const rowsXml = rows.map(r => `<string>${xmlEscape(r)}</string>`).join('');
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Body>` +
        `<${method} xmlns="${SOAP_NS}">` +
          `<Utente>${xmlEscape(utente)}</Utente>` +
          `<token>${xmlEscape(token)}</token>` +
          `<ElencoSchedine>${rowsXml}</ElencoSchedine>` +
          idXml +
        `</${method}>` +
      `</soap:Body>` +
    `</soap:Envelope>`;
  // Test can be slower than the auth calls (portal validates each row),
  // so give it a bit more headroom before AbortController fires.
  const xml = await postSoap({
    soapAction: `${SOAP_NS}/${method}`,
    body,
    timeoutMs: opts.timeoutMs || 15000,
    onResponse: opts.onResponse,
  });
  const overallResult = interpretResult(xml, `${method}Result`);
  if (overallResult.shapeUnknown) {
    const err = new Error(overallResult.erroreDes || 'Unrecognized Alloggiati Test response');
    err.code = 'unrecognized_response';
    throw err;
  }
  // Extract per-row Dettaglio. The <result> block on the outside
  // carries ElencoSchedineEsito with SchedineValide + Dettaglio.
  // Dettaglio is an array of <EsitoOperazioneServizio> — pull the
  // fields out of each one.
  const perRow = extractDettaglio(pickTag(pickTag(xml, 'result'), 'Dettaglio'));
  return {
    overall: {
      ok: overallResult.ok,
      code: overallResult.code,
      erroreCod: overallResult.erroreCod,
      erroreDes: overallResult.erroreDes,
      erroreDet: overallResult.erroreDet,
    },
    perRow,
  };
}

// Public — Send.
// Actually FILES the tracciato rows with the State Police (unlike
// Test which is a dry run). Response shape is IDENTICAL to Test:
// SendResult holds the overall EsitoOperazioneServizio, and a
// sibling <result> block holds SchedineValide + Dettaglio (one
// EsitoOperazioneServizio per input row, in order). Returns
//   { overall: {...}, perRow: [...] }
// same as test(). The caller decides how to act on partial success.
export async function send({ utente, token, rows, apartmentId }, opts = {}) {
  if (!utente || !token) throw new Error('send: missing utente/token');
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('send: rows must be a non-empty array');
  }
  const { method, idXml } = _apartmentArgs('Send', apartmentId);
  const rowsXml = rows.map(r => `<string>${xmlEscape(r)}</string>`).join('');
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Body>` +
        `<${method} xmlns="${SOAP_NS}">` +
          `<Utente>${xmlEscape(utente)}</Utente>` +
          `<token>${xmlEscape(token)}</token>` +
          `<ElencoSchedine>${rowsXml}</ElencoSchedine>` +
          idXml +
        `</${method}>` +
      `</soap:Body>` +
    `</soap:Envelope>`;
  const xml = await postSoap({
    soapAction: `${SOAP_NS}/${method}`,
    body,
    // Send is comparable to Test in wall time but takes a bit longer
    // because it commits — give it more headroom.
    timeoutMs: opts.timeoutMs || 20000,
    onResponse: opts.onResponse,
  });
  const overallResult = interpretResult(xml, `${method}Result`);
  if (overallResult.shapeUnknown) {
    const err = new Error(overallResult.erroreDes || 'Unrecognized Alloggiati Send response');
    err.code = 'unrecognized_response';
    throw err;
  }
  const perRow = extractDettaglio(pickTag(pickTag(xml, 'result'), 'Dettaglio'));
  return {
    overall: {
      ok: overallResult.ok,
      code: overallResult.code,
      erroreCod: overallResult.erroreCod,
      erroreDes: overallResult.erroreDes,
      erroreDet: overallResult.erroreDet,
    },
    perRow,
  };
}

// Round 92 — Tabella «ListaAppartamenti»: the flats registered on an
// apartment-manager account (read-only). The CSV layout is not documented in
// the WSDL: rows by line, fields by «;»; the flat number is the first all-digit
// field, the description the first other non-empty one. Returns
// { apartments: [{ id, description, fields }], raw_rows }.
export function parseApartmentList(csv) {
  const rows = String(csv || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    .map(l => l.split(';').map(f => f.trim()));
  const apartments = [];
  for (const fields of rows) {
    const idField = fields.find(f => /^\d{1,9}$/.test(f));
    if (!idField) continue; // header or unknown row
    const description = fields.find(f => f && f !== idField) || '';
    apartments.push({ id: Number(idField), description, fields });
  }
  return { apartments, raw_rows: rows.length };
}
export async function listaAppartamenti({ utente, token }, opts = {}) {
  if (!utente || !token) throw new Error('listaAppartamenti: missing utente/token');
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Body>` +
        `<Tabella xmlns="${SOAP_NS}">` +
          `<Utente>${xmlEscape(utente)}</Utente>` +
          `<token>${xmlEscape(token)}</token>` +
          `<tipo>ListaAppartamenti</tipo>` +
        `</Tabella>` +
      `</soap:Body>` +
    `</soap:Envelope>`;
  const xml = await postSoap({ soapAction: `${SOAP_NS}/Tabella`, body, timeoutMs: opts.timeoutMs || 15000, onResponse: opts.onResponse });
  const overall = interpretResult(xml, 'TabellaResult');
  if (!overall.ok) {
    const err = new Error(overall.erroreDes || 'Alloggiati Tabella call failed');
    err.code = overall.code || 'portal_error';
    throw err;
  }
  return parseApartmentList(pickTag(xml, 'CSV'));
}

// Public — Ricevuta.
// Fetches the receipt PDF for a given filing date. Alloggiati
// aggregates all rows filed on the same day into ONE receipt, so
// this is called per calendar day, not per Send batch.
// Returns { pdf: Buffer, erroreDes } on success. Throws on portal
// failure. `date` is an ISO date string (YYYY-MM-DD); we format it
// as a dateTime the SOAP endpoint accepts.
export async function ricevuta({ utente, token, date }, opts = {}) {
  if (!utente || !token) throw new Error('ricevuta: missing utente/token');
  if (!date) throw new Error('ricevuta: missing date');
  // dateTime with a T00:00:00 suffix is what Alloggiati expects; no
  // timezone offset — the portal treats the date as Rome local.
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00:00` : date;
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Body>` +
        `<Ricevuta xmlns="${SOAP_NS}">` +
          `<Utente>${xmlEscape(utente)}</Utente>` +
          `<token>${xmlEscape(token)}</token>` +
          `<Data>${xmlEscape(iso)}</Data>` +
        `</Ricevuta>` +
      `</soap:Body>` +
    `</soap:Envelope>`;
  const xml = await postSoap({
    soapAction: `${SOAP_NS}/Ricevuta`,
    body,
    timeoutMs: opts.timeoutMs || 15000,
  });
  const overallResult = interpretResult(xml, 'RicevutaResult');
  if (!overallResult.ok) {
    const err = new Error(overallResult.erroreDes || 'Alloggiati Ricevuta call failed');
    err.code = overallResult.code || 'portal_error';
    throw err;
  }
  // The PDF is inline in the SOAP body as base64. pickTag pulls it
  // out; decode to a Buffer for the caller to hand to storage.
  const b64Pdf = pickTag(xml, 'PDF');
  if (!b64Pdf) {
    const err = new Error('Alloggiati returned an empty receipt PDF');
    err.code = 'empty_pdf';
    throw err;
  }
  const pdf = Buffer.from(b64Pdf, 'base64');
  if (pdf.length < 100) {
    // A real Alloggiati receipt is tens of KB; anything under 100
    // bytes is almost certainly a decode failure or empty payload.
    const err = new Error('Ricevuta PDF is suspiciously small — refusing to store it');
    err.code = 'empty_pdf';
    throw err;
  }
  return { pdf, erroreDes: overallResult.erroreDes };
}

// Extract Dettaglio entries from the outer <result> block of a Test
// or Send response. Each <EsitoOperazioneServizio> is a self-contained
// trio of esito/ErroreCod/ErroreDes.
function extractDettaglio(xml) {
  const out = [];
  if (!xml) return out;
  // Grab every <EsitoOperazioneServizio>…</EsitoOperazioneServizio>
  // block, namespace-agnostic. Empty/nil entries keep their position as unknown.
  const re = elementRegex('EsitoOperazioneServizio', 'gi');
  let m;
  while ((m = re.exec(xml)) !== null) {
    const body = m[2] || '';
    const esito = pickTag(body, 'esito').toLowerCase();
    const erroreCod = parseInt(pickTag(body, 'ErroreCod') || '0', 10) || 0;
    const erroreDes = pickTag(body, 'ErroreDes');
    const erroreDet = pickTag(body, 'ErroreDettaglio');
    const ok = esito === 'true' && erroreCod === 0;
    out.push({
      ok,
      code: !esito ? 'unrecognized_response' : (ok ? 'ok' : (erroreCod === 0 ? 'row_rejected' : KNOWN_CODES[erroreCod] || 'row_rejected')),
      erroreCod,
      erroreDes,
      erroreDet,
    });
  }
  return out;
}

// Exported for the unit-style local self-check.
export const _internal = { xmlEscape, pickTag, interpretResult, extractDettaglio };
