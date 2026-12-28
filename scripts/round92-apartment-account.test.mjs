// Round 92 Phase 1 — an Alloggiati «Gestore di Appartamenti» account is
// recognised (portal error 10), not retried every ten minutes, alerted once a
// day and explained in plain words; the read-only flat list is parsed.
// Fictional SOAP answers, the real processPropertyAutofile in a sandbox.
// No network, no real data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { supabaseAuthHeaders } from '../api/_supabase-auth.js';
import { createFilingEvidence } from '../api/_alloggiati-evidence.js';
import { test as soapTestReal, listaAppartamenti, parseApartmentList, isApartmentManagerError, _internal } from '../api/_alloggiati-soap.js';

let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
const APT = '<TestResponse xmlns="AlloggiatiService"><TestResult><esito>false</esito><ErroreCod>10</ErroreCod><ErroreDes>ERRORE_PARAMETRO_ERRATO</ErroreDes><ErroreDettaglio>Utente Gestore di Appartamenti,Utilizzare i metodi appropriati</ErroreDettaglio></TestResult><result/></TestResponse>';

await ok('the portal answer «error 10, Utente Gestore di Appartamenti» is read as apartment_manager_account; another error 10 stays portal_error', async () => {
  assert.equal(_internal.interpretResult(APT, 'TestResult').code, 'apartment_manager_account');
  const other = APT.replace('Utente Gestore di Appartamenti,Utilizzare i metodi appropriati', 'Parametro ElencoSchedine vuoto');
  assert.equal(_internal.interpretResult(other, 'TestResult').code, 'portal_error');
  assert.equal(isApartmentManagerError({ erroreCod: 10, erroreDet: 'utente gestore di appartamenti' }), true);
  assert.equal(isApartmentManagerError({ erroreCod: 11, erroreDet: 'Utente Gestore di Appartamenti' }), false);
});
await ok('through the real Test call and evidence: one clear error, never «row count does not match»', async () => {
  const orig = globalThis.fetch; globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => APT });
  const logs = [];
  try {
    const out = await soapTestReal({ utente: 'FICTIONAL', token: 'FICTIONAL', rows: ['X'.repeat(168)] });
    assert.equal(out.overall.code, 'apartment_manager_account');
    const ev = createFilingEvidence({ persist: async l => { logs.push(l); }, propertyId: 'p', trigger: 'autofile', checkinIds: ['c1'], lines: ['X'.repeat(168)] });
    await assert.rejects(() => ev.run('test', () => out), e => e.code === 'apartment_manager_account' && !/row count/.test(e.message) && e.sendUncertain === false);
    assert.ok(logs.some(l => /apartment_manager_account/.test(JSON.stringify(l))) && !logs.some(l => /response_mismatch/.test(JSON.stringify(l))), 'evidence names the account type');
  } finally { globalThis.fetch = orig; }
});
await ok('the flat list (Tabella «ListaAppartamenti») is requested read-only and parsed', async () => {
  const sent = []; const orig = globalThis.fetch;
  globalThis.fetch = async (_u, o) => { sent.push(o); return { ok: true, status: 200, text: async () =>
    '<TabellaResponse><TabellaResult><esito>true</esito><ErroreCod>0</ErroreCod><ErroreDes/><ErroreDettaglio/></TabellaResult><CSV>ID;Descrizione;Comune\n123;Fictional Flat A;Bari\n456;Fictional Flat B;Bari\n</CSV></TabellaResponse>' }; };
  try {
    const r = await listaAppartamenti({ utente: 'FICTIONAL', token: 'FICTIONAL' });
    assert.deepEqual(r.apartments.map(a => [a.id, a.description]), [[123, 'Fictional Flat A'], [456, 'Fictional Flat B']]);
    assert.match(sent[0].body, /<Tabella xmlns="[^"]+"><Utente>FICTIONAL<\/Utente><token>FICTIONAL<\/token><tipo>ListaAppartamenti<\/tipo><\/Tabella>/);
    assert.match(sent[0].headers.SOAPAction, /\/Tabella"$/);
  } finally { globalThis.fetch = orig; }
  assert.deepEqual(parseApartmentList('').apartments, []);
  assert.deepEqual(parseApartmentList('Descrizione;Comune').apartments, [], 'header only');
});

// The real tick in a sandbox (same harness as autofile-party-wait).
const AllogRecords = createRequire(import.meta.url)('../lib/alloggiati-records.js');
const api = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
const extract = n => { const i = api.indexOf('async function ' + n + '('); return api.slice(i, api.indexOf('\n}\n', i) + 2); };
const fnSrc = n => { const i = api.indexOf('export function ' + n + '('); return api.slice(i, api.indexOf('\n}\n', i) + 2).replace(/^export /, ''); };
const plainFn = n => { const i = api.indexOf('\nfunction ' + n + '(') + 1; return api.slice(i, api.indexOf('\n}\n', i) + 2); };
const constSrc = n => api.match(new RegExp('^export const ' + n + ' = [^\\n]+$', 'm'))[0].replace(/^export /, '');
const P = '00000000-0000-4000-8000-000000000001';
const one = { property_id: P, booking_code: 'FICTIONAL-V', arrival_date: '2026-12-28', departure_date: '2026-12-29', nights: 1, alloggiati_status: 'pending', is_test: false, deleted_at: null, autofile_excluded: false };
async function tick(nowIso, rows, prop) {
  const tests = [], alerts = [], stamps = [], logs = [];
  const RealDate = Date;
  class Clock extends RealDate { constructor(...a) { super(...(a.length ? a : [nowIso])); } static now() { return new RealDate(nowIso).getTime(); } }
  const ctx = vm.createContext({ loadApartmentContext: async () => ({ apartments: false, flatOf: () => null }), /* Round 92 Phase 3: a structure account */
    supabaseAuthHeaders, console: { warn() {}, error() {}, log() {} }, Date: Clock, Intl, Set, Map, encodeURIComponent, decodeURIComponent,
    createFilingEvidence, logFiling: async l => { logs.push(l); }, redactSupport: v => v,
    AllogRecords: { ...AllogRecords, buildBatch: list => ({ lines: list.map(r => 'LINE-' + r.id.slice(-2)), rowMeta: list.map(r => ({ checkin_id: r.id })), warnings: [] }) },
    _romeDateYmd: () => new RealDate(nowIso).toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' }),
    sbGet: async q => {
      if (q.startsWith('checkins?') && q.includes('select=id,booking_code,guest_type,party_size')) return rows;
      if (q.startsWith('checkins?') && q.includes('alloggiati_status=eq.filed')) return [];
      if (q.startsWith('checkins?')) return rows.filter(r => r.alloggiati_status === 'pending');
      if (q.startsWith('host_alloggiati_credentials?')) return [{}];
      if (q.startsWith('alloggiati_filing_log?')) return [];
      throw Error('Unexpected query ' + q);
    },
    decryptCredentials: async () => ({ utente: 'U', password: 'P', wskey: 'K' }), generateToken: async () => ({ token: 'T' }),
    soapTest: async ({ rows: l }) => { tests.push([...l]); return { overall: _internal.interpretResult(APT, 'TestResult'), perRow: [] }; },
    soapSend: async () => { throw Error('must not send'); },
    sbPatch: async (q, patch) => { if (q.startsWith('properties?')) prop.alloggiati_autofile_alerts = patch.alloggiati_autofile_alerts; },
    SUPABASE_URL: 'https://fictional.invalid', SERVICE_KEY: 'F',
    fetch: async (_u, init) => ({ ok: true, json: async () => JSON.parse(init.body).p_ids }),
    rpcCall: async (_f, a) => ({ ok: true, data: (a && a.p_ids) ? a.p_ids.length : 0 }),
    _releaseClaimAndStamp: async (ids, reason) => { stamps.push(reason); for (const r of rows) if (ids.includes(r.id)) { r.autofile_last_error = reason; r.autofile_last_attempt_at = new RealDate(nowIso).toISOString(); } },
    _bumpAttempts: async () => { throw Error('must not count as a transport failure'); }, maybeFireFailuresAlert: async () => {}, maybeFireRejectionAlert: async () => {},
    _sendAutofileAlert: async (_p, kind, texts) => { alerts.push({ kind, texts }); },
  });
  vm.runInContext([fnSrc('partyIncompleteCodes'), constSrc('PARTY_WAIT_MARGIN_MS'), constSrc('APARTMENT_ACCOUNT_RETRY_MS'), plainFn('_romeYmd'),
    extract('maybeFireApartmentAccountAlert'), extract('pauseAutofileRows'), extract('processPropertyAutofile')].join('\n'), ctx);
  const summary = await ctx.processPropertyAutofile(prop);
  return { tests, alerts, stamps, logs, summary };
}
await ok('the tick: an apartment account marks the guests once, alerts once, never counts it as a transport failure or sends', async () => {
  const prop = { id: P, name: 'Fictional Flat', alloggiati_autofile_mode: 'live', checkin_time: '15:00', alloggiati_autofile_alerts: {} };
  const rows = [{ ...one, id: '00000000-0000-4000-8000-000000000041', guest_type: 'single', party_size: 1, submitted_at: '2026-12-28T08:49:00Z' }];
  const r = await tick('2026-12-28T11:30:00Z', rows, prop);
  assert.equal(r.tests.length, 1); assert.deepEqual(r.stamps, ['apartment_manager_account']);
  assert.equal(r.logs.at(-1).outcome, 'apartment_account_unsupported');
  assert.equal(r.alerts.length, 1); assert.equal(r.alerts[0].kind, 'apartment_account');
  // Phase 3 wording: the host is pointed to the flat picker.
  assert.match(r.alerts[0].texts.it, /account «Gestore di Appartamenti»\. Scegli quale appartamento del portale è questa struttura in Impostazioni → Alloggiati Web/);
  // the next ten-minute runs: not retried, no second alert
  for (const t of ['2026-12-28T11:40:00Z', '2026-12-28T15:00:00Z']) {
    const n = await tick(t, rows, prop); assert.equal(n.tests.length, 0, 'not retried at ' + t); assert.equal(n.alerts.length, 0);
  }
  // a day later (still inside the portal window) it tries again, and the alert is a new day's
  rows[0].arrival_date = '2026-12-29'; rows[0].departure_date = '2026-12-30';
  const later = await tick('2026-12-29T14:10:00Z', rows, prop); // 15:10 Rome: due (check-in start 15:00), more than a day after the last try
  assert.equal(later.tests.length, 1); assert.equal(later.alerts.length, 1);
});
await ok('console: the row chip and the «Invia» refusal say it in plain words (IT/EN)', async () => {
  const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
  function hcFn(name) { const i = hc.indexOf('function ' + name + '('); let e = hc.indexOf('\n}', i); while (e > 0) { const t = hc.slice(i, e + 2); try { new vm.Script(t); return t; } catch { e = hc.indexOf('\n}', e + 2); } } throw Error(name); }
  const ctx = vm.createContext({ loadApartmentContext: async () => ({ apartments: false, flatOf: () => null }), /* Round 92 Phase 3: a structure account */ propertyData: { alloggiati_autofile_mode: 'live' }, allCheckins: [], _isLateRow: () => false, _lateFilingButton: () => '', partyWaitUntil: () => null, autofileDueAt: () => null });
  vm.runInContext(['_partyLeaderOf', '_partyMissingCount', '_renderAutofileRowChip', '_sendRefusalMessage'].map(hcFn).join('\n'), ctx);
  const row = { ...one, id: 'x', guest_type: 'single', autofile_last_error: 'apartment_manager_account' };
  assert.match(ctx._renderAutofileRowChip(row, true), /data-apartment-account[\s\S]*account «Gestore di Appartamenti» — scegli l(?:'|&#39;)appartamento in Impostazioni → Alloggiati Web/);
  assert.match(ctx._renderAutofileRowChip(row, false), /«Gestore di Appartamenti» account — choose the flat in Settings → Alloggiati Web/);
  assert.match(ctx._sendRefusalMessage({ error_code: 'apartment_manager_account' }, true), /scegli prima quale appartamento del portale è questa struttura in Impostazioni → Alloggiati Web\. Non è stato inviato nulla\./);
});
console.log(`PASS round92 apartment account (Phase 1): ${passes} checks — error 10 «Gestore di Appartamenti» recognised (not a row-count mismatch), marked once, retried once a day, one alert a day, plain IT/EN wording; flat list read-only and parsed`);
