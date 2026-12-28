// Round 92 Phase 3 — apartment-manager accounts send with
// GestioneAppartamenti_Test/_Send and the portal flat number. The real SOAP
// builders against a fictional portal, the real loadApartmentContext and the
// real processPropertyAutofile in a sandbox. Structure accounts unchanged.
// No network, fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { supabaseAuthHeaders } from '../api/_supabase-auth.js';
import { createFilingEvidence } from '../api/_alloggiati-evidence.js';
import { test as soapTestReal, send as soapSendReal } from '../api/_alloggiati-soap.js';
import { loadApartmentContext } from '../api/alloggiati.js';
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const LINE = 'X'.repeat(168);
const reply = m => `<${m}Response xmlns="AlloggiatiService"><${m}Result><esito>true</esito><ErroreCod>0</ErroreCod><ErroreDes/><ErroreDettaglio/></${m}Result><result><SchedineValide>1</SchedineValide><Dettaglio><EsitoOperazioneServizio><esito>true</esito><ErroreCod>0</ErroreCod><ErroreDes/><ErroreDettaglio/></EsitoOperazioneServizio></Dettaglio></result></${m}Response>`;

await ok('Test/Send with a flat number: GestioneAppartamenti_* envelope, IdAppartamento after ElencoSchedine, result read from the right tag', async () => {
  const sent = []; const orig = globalThis.fetch;
  globalThis.fetch = async (_u, o) => { sent.push(o); const m = o.headers.SOAPAction.match(/\/([A-Za-z_]+)"$/)[1]; return { ok: true, status: 200, text: async () => reply(m) }; };
  try {
    const t = await soapTestReal({ utente: 'FICTIONAL', token: 'T', rows: [LINE], apartmentId: 123 });
    assert.equal(t.overall.ok, true); assert.equal(t.perRow.length, 1);
    assert.match(sent[0].headers.SOAPAction, /\/GestioneAppartamenti_Test"$/);
    assert.match(sent[0].body, /<GestioneAppartamenti_Test xmlns="[^"]+"><Utente>FICTIONAL<\/Utente><token>T<\/token><ElencoSchedine><string>X{168}<\/string><\/ElencoSchedine><IdAppartamento>123<\/IdAppartamento><\/GestioneAppartamenti_Test>/);
    const s = await soapSendReal({ utente: 'FICTIONAL', token: 'T', rows: [LINE], apartmentId: '456' });
    assert.equal(s.overall.ok, true);
    assert.match(sent[1].headers.SOAPAction, /\/GestioneAppartamenti_Send"$/);
    assert.match(sent[1].body, /<ElencoSchedine><string>X{168}<\/string><\/ElencoSchedine><IdAppartamento>456<\/IdAppartamento><\/GestioneAppartamenti_Send>/);
    for (const bad of [0, -1, 'abc', 1.5]) await assert.rejects(() => soapTestReal({ utente: 'F', token: 'T', rows: [LINE], apartmentId: bad }), e => e.code === 'apartment_not_chosen');
  } finally { globalThis.fetch = orig; }
});
await ok('without a flat number the structure envelope is byte-identical to before (Test and Send)', async () => {
  const sent = []; const orig = globalThis.fetch;
  globalThis.fetch = async (_u, o) => { sent.push(o); const m = o.headers.SOAPAction.match(/\/([A-Za-z_]+)"$/)[1]; return { ok: true, status: 200, text: async () => reply(m) }; };
  try {
    await soapTestReal({ utente: 'U', token: 'T', rows: [LINE] }); await soapSendReal({ utente: 'U', token: 'T', rows: [LINE], apartmentId: null });
    const ns = sent[0].body.match(/<Test xmlns="([^"]+)">/)[1];
    const env = m => `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${m} xmlns="${ns}"><Utente>U</Utente><token>T</token><ElencoSchedine><string>${LINE}</string></ElencoSchedine></${m}></soap:Body></soap:Envelope>`;
    assert.equal(sent[0].body, env('Test')); assert.equal(sent[1].body, env('Send'));
    assert.equal(sent[0].headers.SOAPAction, `"${ns}/Test"`); assert.equal(sent[1].headers.SOAPAction, `"${ns}/Send"`);
  } finally { globalThis.fetch = orig; }
});
const ROOM = '22222222-2222-4222-8222-222222222222';
const fakeGet = ({ kind, prop, rooms, reservations = [] }) => async q => q.startsWith('host_alloggiati_credentials?') ? [{ account_kind: kind }]
  : q.startsWith('properties?') ? [{ alloggiati_apartment_id: prop }] : q.startsWith('property_rooms?') ? rooms : q.startsWith('ota_reservations?') ? reservations : [];
await ok('loadApartmentContext: room flat, else the property flat; structure accounts have none', async () => {
  const a = await loadApartmentContext('p', { get: fakeGet({ kind: 'apartments', prop: 123, rooms: [{ id: ROOM, alloggiati_apartment_id: 456 }, { id: 'room-no-flat', alloggiati_apartment_id: null }],
    reservations: [{ booking_code: 'FICTIONAL-R', room_id: ROOM }] }) });
  assert.equal(a.apartments, true); assert.equal(a.flatOf({ room_id: ROOM }), 456);
  // Phase 4 (Villa Center): the check-in carries no room, its booking does.
  assert.equal(a.flatOf({ room_id: null, booking_code: 'FICTIONAL-R' }), 456, 'flat from the booking room');
  assert.equal(a.flatOf({ room_id: null, booking_code: 'FICTIONAL-UNKNOWN' }), null, 'unknown room while rooms have flats: held, never a guessed flat');
  assert.equal(a.flatOf({ room_id: 'room-no-flat' }), 123, 'a room without its own flat uses the property flat');
  const only = await loadApartmentContext('p', { get: fakeGet({ kind: 'apartments', prop: 123, rooms: [{ id: ROOM, alloggiati_apartment_id: null }] }) });
  assert.equal(only.flatOf({}), 123, 'no room flats: the property flat for everyone');
  const b = await loadApartmentContext('p', { get: fakeGet({ kind: 'apartments', prop: null, rooms: [] }) }); assert.equal(b.flatOf({}), null);
  const c = await loadApartmentContext('p', { get: fakeGet({ kind: 'structure', prop: 123, rooms: [] }) }); assert.equal(c.apartments, false);
  const d = await loadApartmentContext('p', { get: async () => [] }); assert.equal(d.apartments, false, 'no credentials row');
});

// The real tick in a sandbox.
const AllogRecords = createRequire(import.meta.url)('../lib/alloggiati-records.js');
const api = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
const extract = n => { const i = api.indexOf('async function ' + n + '('); return api.slice(i, api.indexOf('\n}\n', i) + 2).replace(/^export /, ''); };
const fnSrc = n => { const i = api.indexOf('export function ' + n + '('); return api.slice(i, api.indexOf('\n}\n', i) + 2).replace(/^export /, ''); };
const plainFn = n => { const i = api.indexOf('\nfunction ' + n + '(') + 1; return api.slice(i, api.indexOf('\n}\n', i) + 2); };
const constSrc = n => api.match(new RegExp('^export const ' + n + ' = [^\\n]+$', 'm'))[0].replace(/^export /, '');
const P = '00000000-0000-4000-8000-000000000001';
const base = { property_id: P, arrival_date: '2026-12-28', departure_date: '2026-12-31', nights: 3, alloggiati_status: 'pending', is_test: false, deleted_at: null, autofile_excluded: false, submitted_at: '2026-12-28T08:00:00Z', party_size: null };
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function tick(rows, ctxData, propExtra = {}) {
  const calls = [], patches = [], alerts = [];
  const nowIso = '2026-12-29T02:10:00Z'; const RealDate = Date;
  class Clock extends RealDate { constructor(...a) { super(...(a.length ? a : [nowIso])); } static now() { return new RealDate(nowIso).getTime(); } }
  const prop = { id: P, name: 'Fictional Flat', alloggiati_autofile_mode: 'live', checkin_time: '15:00', alloggiati_autofile_alerts: {}, ...propExtra };
  const ctx = vm.createContext({
    supabaseAuthHeaders, console: { warn() {}, error() {}, log() {} }, Date: Clock, Intl, Set, Map, encodeURIComponent, decodeURIComponent,
    createFilingEvidence, logFiling: async () => {}, redactSupport: v => v,
    AllogRecords: { ...AllogRecords, buildBatch: list => ({ lines: list.map(r => 'LINE-' + r.id.slice(-2)), rowMeta: list.map(r => ({ checkin_id: r.id })), warnings: [] }) },
    _romeDateYmd: () => new RealDate(nowIso).toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' }),
    sbGet: async q => {
      if (q.startsWith('host_alloggiati_credentials?') && q.includes('select=account_kind')) return [{ account_kind: ctxData.kind }];
      if (q.startsWith('properties?')) return [{ alloggiati_apartment_id: ctxData.prop }];
      if (q.startsWith('property_rooms?')) return ctxData.rooms || [];
      if (q.startsWith('ota_reservations?')) return ctxData.reservations || [];
      if (q.startsWith('checkins?') && q.includes('select=id,booking_code,guest_type,party_size')) return rows;
      if (q.startsWith('checkins?') && q.includes('alloggiati_status=eq.filed')) return [];
      if (q.startsWith('checkins?')) return rows;
      if (q.startsWith('host_alloggiati_credentials?')) return [{}];
      if (q.startsWith('alloggiati_filing_log?')) return [];
      throw Error('Unexpected query ' + q);
    },
    decryptCredentials: async () => ({ utente: 'U', password: 'P', wskey: 'K' }), generateToken: async () => ({ token: 'T' }),
    soapTest: async a => { calls.push(['test', a.apartmentId ?? null, [...a.rows]]); return { overall: { ok: true }, perRow: a.rows.map(() => ({ ok: true })) }; },
    soapSend: async a => { calls.push(['send', a.apartmentId ?? null, [...a.rows]]); return { overall: { ok: true }, perRow: a.rows.map(() => ({ ok: true })) }; },
    sbPatch: async (q, patch) => { patches.push({ q: decodeURIComponent(q), patch }); },
    SUPABASE_URL: 'https://fictional.invalid', SERVICE_KEY: 'F',
    fetch: async (_u, init) => ({ ok: true, json: async () => JSON.parse(init.body).p_ids }),
    rpcCall: async (_f, a) => ({ ok: true, data: (a && a.p_ids) ? a.p_ids.length : 0 }),
    _releaseClaimAndStamp: async () => {}, _bumpAttempts: async () => [], maybeFireFailuresAlert: async () => {}, maybeFireRejectionAlert: async () => {},
    _sendAutofileAlert: async (_p, kind, texts) => { alerts.push({ kind, texts }); },
    logReceipt: async () => {}, fetchReceiptLater: async () => {},
  });
  vm.runInContext([fnSrc('partyIncompleteCodes'), constSrc('PARTY_WAIT_MARGIN_MS'), constSrc('APARTMENT_ACCOUNT_RETRY_MS'), plainFn('_romeYmd'),
    extract('loadApartmentContext'), extract('maybeFireApartmentAccountAlert'), extract('pauseAutofileRows'), extract('processPropertyAutofile')].join('\n'), ctx);
  const summary = await ctx.processPropertyAutofile(prop);
  return { calls, patches, alerts, summary };
}
await ok('the tick, apartment account with the property flat: Test and Send both carry flat 123', async () => {
  const rows = [{ ...base, id: id(1), booking_code: 'FICTIONAL-A', guest_type: 'single', party_size: 1 }];
  const r = await tick(rows, { kind: 'apartments', prop: 123 }, { alloggiati_apartment_id: 123 });
  assert.deepEqual(r.calls.map(c => [c[0], c[1]]), [['test', 123], ['send', 123]]);
});
await ok('no flat chosen: nothing is tested or sent, guests marked apartment_not_chosen, the host told to choose it in Settings', async () => {
  const rows = [{ ...base, id: id(2), booking_code: 'FICTIONAL-B', guest_type: 'single', party_size: 1 }];
  const r = await tick(rows, { kind: 'apartments', prop: null });
  assert.deepEqual(r.calls, []);
  assert.ok(r.patches.some(p => p.patch.autofile_last_error === 'apartment_not_chosen' && p.q.includes(id(2))));
  assert.equal(r.alerts.length, 1); assert.match(r.alerts[0].texts.it, /Scegli quale appartamento del portale è questa struttura in Impostazioni → Alloggiati Web/);
});
await ok('two flats (rooms): one flat per run, a booking never split, the other flat waits for the next run', async () => {
  const rows = [{ ...base, id: id(3), booking_code: 'FICTIONAL-C', guest_type: 'head', party_size: 2, room_id: ROOM },
    { ...base, id: id(4), booking_code: 'FICTIONAL-C', guest_type: 'member', room_id: ROOM },
    { ...base, id: id(5), booking_code: 'FICTIONAL-D', guest_type: 'single', party_size: 1, room_id: null }];
  const r = await tick(rows, { kind: 'apartments', prop: 123, rooms: [{ id: ROOM, alloggiati_apartment_id: 456 }] }, { alloggiati_apartment_id: 123 });
  const sends = r.calls.filter(c => c[0] === 'send');
  assert.equal(sends.length, 1); assert.equal(sends[0][1], 456); assert.deepEqual(sends[0][2], ['LINE-03', 'LINE-04']);
});
await ok('structure account: the same calls as before, with no flat number', async () => {
  const rows = [{ ...base, id: id(6), booking_code: 'FICTIONAL-E', guest_type: 'single', party_size: 1 }];
  const r = await tick(rows, { kind: 'structure', prop: null });
  assert.deepEqual(r.calls.map(c => [c[0], c[1]]), [['test', null], ['send', null]]);
});
await ok('guests stamped «apartment account» earlier go out on the next run once the property flat is chosen', async () => {
  const rows = [{ ...base, id: id(7), booking_code: 'FICTIONAL-F', guest_type: 'single', party_size: 1, autofile_last_error: 'apartment_manager_account', autofile_last_attempt_at: '2026-12-29T01:00:00Z' }];
  assert.deepEqual((await tick(rows, { kind: 'apartments', prop: null })).calls, [], 'still waiting without a flat');
  assert.deepEqual((await tick(rows, { kind: 'apartments', prop: 123 }, { alloggiati_apartment_id: 123 })).calls.map(c => [c[0], c[1]]), [['test', 123], ['send', 123]]);
});
await ok('manual «Invia» and validate: one flat per send, clear refusals; console wording points to Settings', async () => {
  assert.match(api, /if \(flats\.has\(null\)\) return res\.status\(400\)\.json\(\{[^}]*error_code: 'apartment_not_chosen' \}\);/);
  assert.match(api, /if \(flats\.size > 1\) return res\.status\(400\)\.json\(\{[^}]*error_code: 'mixed_apartments' \}\);/);
  assert.match(api, /soapSend\(\{ utente: creds\.utente, token, rows: lines, apartmentId: manualApartmentId \}, options\)/);
  assert.match(api, /soapTest\(\{ utente: creds\.utente, token, rows: rowsIn, apartmentId: validateApartmentId \}\)/);
  const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
  function hcFn(name) { const i = hc.indexOf('function ' + name + '('); let e = hc.indexOf('\n}', i); while (e > 0) { const t = hc.slice(i, e + 2); try { new vm.Script(t); return t; } catch { e = hc.indexOf('\n}', e + 2); } } throw Error(name); }
  const c = vm.createContext({ propertyData: { alloggiati_autofile_mode: 'live', alloggiati_apartment_id: null }, allCheckins: [], _isLateRow: () => false, _lateFilingButton: () => '', partyWaitUntil: () => null, autofileDueAt: () => null });
  vm.runInContext(['_partyLeaderOf', '_partyMissingCount', '_renderAutofileRowChip', '_sendRefusalMessage'].map(hcFn).join('\n'), c);
  const row = { ...base, id: 'x', guest_type: 'single', autofile_last_error: 'apartment_not_chosen' };
  assert.match(c._renderAutofileRowChip(row, true), /scegli l'appartamento in Impostazioni → Alloggiati Web/);
  c.propertyData.alloggiati_apartment_id = 123;
  assert.doesNotMatch(c._renderAutofileRowChip({ ...row, autofile_last_error: 'apartment_manager_account' }, true), /data-apartment-account/, 'once chosen, the usual chip');
  assert.match(c._sendRefusalMessage({ error_code: 'mixed_apartments' }, true), /inviali un appartamento alla volta/);
  assert.match(c._sendRefusalMessage({ error_code: 'apartment_not_chosen' }, false), /first choose which portal flat this property is in Settings → Alloggiati Web/);
});
await ok('Villa Center sequence: check-ins without a room, booking in a room with its flat → sent under that flat; a booking of an unknown room is held', async () => {
  const rows = [{ ...base, id: id(8), booking_code: 'FICTIONAL-V', guest_type: 'head', party_size: 2, room_id: null },
    { ...base, id: id(9), booking_code: 'FICTIONAL-V', guest_type: 'member', room_id: null },
    { ...base, id: id(10), booking_code: 'FICTIONAL-X', guest_type: 'single', party_size: 1, room_id: null }];
  const r = await tick(rows, { kind: 'apartments', prop: null, rooms: [{ id: ROOM, alloggiati_apartment_id: 5 }], reservations: [{ booking_code: 'FICTIONAL-V', room_id: ROOM }] });
  const sends = r.calls.filter(c => c[0] === 'send');
  assert.deepEqual(sends.map(c => [c[1], c[2]]), [[5, ['LINE-08', 'LINE-09']]]);
  assert.ok(r.patches.some(p => p.patch.autofile_last_error === 'apartment_not_chosen' && p.q.includes(id(10))), 'unknown room held');
});
console.log(`PASS round92 apartment send (Phase 3): ${passes} checks — GestioneAppartamenti_Test/_Send with IdAppartamento; structure envelope byte-identical; flat per room/property; held without a flat; one flat per run; manual send/validate refusals; console wording`);
