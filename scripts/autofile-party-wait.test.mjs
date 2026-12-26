// 26 Dec 2026 (Trullo Verde Ulivo) — automatic Alloggiati sending waits for the
// whole declared party. The actual processPropertyAutofile from api/alloggiati.js
// in a sandbox, the real lib/alloggiati-records.js due/deadline rules, fictional
// rows, stubbed portal. No network, no real data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { supabaseAuthHeaders } from '../api/_supabase-auth.js';
import { createFilingEvidence } from '../api/_alloggiati-evidence.js';

const AllogRecords = createRequire(import.meta.url)('../lib/alloggiati-records.js');
const api = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
const extract = n => { const i = api.indexOf('async function ' + n + '('); return api.slice(i, api.indexOf('\n}\n', i) + 2); };
const fnSrc = n => { const i = api.indexOf('export function ' + n + '('); return api.slice(i, api.indexOf('\n}\n', i) + 2).replace(/^export /, ''); };
const constSrc = n => api.match(new RegExp('^export const ' + n + ' = [^\\n]+$', 'm'))[0].replace(/^export /, '');
const P = '00000000-0000-4000-8000-000000000001';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Arrival 24 Dec, 6 nights; checked in late on the 25th → due at once.
const base = { property_id: P, booking_code: 'FICTIONAL-G', arrival_date: '2026-12-24', departure_date: '2026-12-30', nights: 6, alloggiati_status: 'pending', is_test: false, deleted_at: null, autofile_excluded: false };
const leader = { ...base, id: id(1), guest_type: 'group', party_size: 7, submitted_at: '2026-12-25T14:34:28Z' };
const members = [2, 3, 4, 5, 6, 7].map(n => ({ ...base, id: id(n), guest_type: 'group_member', party_size: null, submitted_at: '2026-12-25T14:42:00Z' }));

async function tick(nowIso, rows) {
  const sends = [];
  const RealDate = Date;
  class Clock extends RealDate { constructor(...a) { super(...(a.length ? a : [nowIso])); } static now() { return new RealDate(nowIso).getTime(); } }
  const ctx = vm.createContext({
    supabaseAuthHeaders, console: { warn() {}, error() {}, log() {} }, Date: Clock, Set, Map, encodeURIComponent, decodeURIComponent,
    createFilingEvidence, logFiling: async () => {}, redactSupport: v => v,
    AllogRecords: { ...AllogRecords, buildBatch: list => ({ lines: list.map(r => 'LINE-' + r.id.slice(-2)), rowMeta: list.map(r => ({ checkin_id: r.id })), warnings: [] }) },
    _romeDateYmd: () => new RealDate(nowIso).toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' }),
    sbGet: async q => {
      if (q.startsWith('checkins?') && q.includes('select=booking_code,guest_type,party_size')) return rows.map(r => ({ booking_code: r.booking_code, guest_type: r.guest_type, party_size: r.party_size }));
      if (q.startsWith('checkins?') && q.includes('alloggiati_status=eq.filed')) return rows.filter(r => r.alloggiati_status === 'filed').map(r => ({ booking_code: r.booking_code }));
      if (q.startsWith('checkins?')) return rows.filter(r => r.alloggiati_status === 'pending');
      if (q.startsWith('host_alloggiati_credentials?')) return [{}];
      if (q.startsWith('alloggiati_filing_log?')) return [];
      throw Error('Unexpected query ' + q);
    },
    decryptCredentials: async () => ({ utente: 'U', password: 'P', wskey: 'K' }), generateToken: async () => ({ token: 'T' }),
    soapTest: async ({ rows: l }) => ({ overall: { ok: true }, perRow: l.map(() => ({ ok: true })) }),
    soapSend: async ({ rows: l }) => { sends.push([...l]); return { overall: { ok: true }, perRow: l.map(() => ({ ok: true })) }; },
    sbPatch: async () => {}, SUPABASE_URL: 'https://fictional.invalid', SERVICE_KEY: 'F',
    fetch: async (_u, init) => ({ ok: true, json: async () => JSON.parse(init.body).p_ids }),
    rpcCall: async (_f, a) => ({ ok: true, data: (a && a.p_ids) ? a.p_ids.length : 0 }),
    _releaseClaimAndStamp: async () => {}, _bumpAttempts: async () => [], maybeFireFailuresAlert: async () => {}, maybeFireRejectionAlert: async () => {},
  });
  vm.runInContext(fnSrc('partyIncompleteCodes') + '\n' + constSrc('PARTY_WAIT_MARGIN_MS') + '\n' + extract('pauseAutofileRows') + '\n' + extract('processPropertyAutofile'), ctx);
  const summary = await ctx.processPropertyAutofile({ id: P, alloggiati_autofile_mode: 'live', checkin_time: '15:00' });
  return { sends, summary };
}
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('Trullo sequence, 15:40 Rome: the leader declared 7, only 1 registered → nothing sent, the booking waits', async () => {
  const r = await tick('2026-12-25T14:40:00Z', [leader]);
  assert.deepEqual(r.sends, []); assert.equal(r.summary.party_waiting, 1);
});
await ok('15:50 Rome: all 7 registered → one send with the leader and the 6 members together', async () => {
  const r = await tick('2026-12-25T14:50:00Z', [leader, ...members]);
  assert.equal(r.sends.length, 1); assert.equal(r.sends[0].length, 7); assert.ok(r.sends[0].includes('LINE-01'));
});
await ok('the party never completes: still waiting at 20:50 Rome, sent with whoever is registered at 21:00 (window closes 23:59)', async () => {
  const some = [leader, ...members.slice(0, 3)];
  assert.deepEqual((await tick('2026-12-25T19:50:00Z', some)).sends, []);
  const r = await tick('2026-12-25T20:00:00Z', some);
  assert.equal(r.sends.length, 1); assert.equal(r.sends[0].length, 4);
});
await ok('a complete booking is not delayed by another booking that is still incomplete', async () => {
  const other = [{ ...base, id: id(21), booking_code: 'FICTIONAL-H', guest_type: 'head', party_size: 2, submitted_at: '2026-12-25T14:00:00Z' },
    { ...base, id: id(22), booking_code: 'FICTIONAL-H', guest_type: 'member', party_size: null, submitted_at: '2026-12-25T14:01:00Z' }];
  const r = await tick('2026-12-25T14:40:00Z', [leader, ...other]);
  assert.deepEqual(r.sends, [['LINE-21', 'LINE-22']]);
});
await ok('a single guest, or a leader without a declared size, is sent as before', async () => {
  const single = { ...base, id: id(31), booking_code: 'FICTIONAL-S', guest_type: 'single', party_size: 1 };
  assert.deepEqual((await tick('2026-12-25T14:40:00Z', [single])).sends, [['LINE-31']]);
  const noSize = { ...leader, party_size: null };
  assert.deepEqual((await tick('2026-12-25T14:40:00Z', [noSize])).sends, [['LINE-01']]);
});
console.log(`PASS autofile party wait: ${passes} checks — a declared group/family is sent together once complete, or with whoever is registered at 21:00 on the last day; other bookings never delayed`);
