// Audit WBNB-Y015 — automatic Alloggiati sending must not treat a failed party
// lookup as a complete party, nor send a stale leader-only subset when the
// companions were registered between the candidate read and the roster read.
// The actual processPropertyAutofile from api/alloggiati.js in a sandbox, the
// real lib/alloggiati-records.js due/deadline rules, fictional rows, stateful
// stub database and portal. No network, no real data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { supabaseAuthHeaders } from '../api/_supabase-auth.js';
import { createFilingEvidence } from '../api/_alloggiati-evidence.js';

const AllogRecords = createRequire(import.meta.url)('../lib/alloggiati-records.js');
const api = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
const extract = n => { const i = api.indexOf('async function ' + n + '('); return api.slice(i, api.indexOf('\n}\n', i) + 2); };
const fnSrc = n => { const i = api.indexOf('export function ' + n + '('); return i < 0 ? '' : api.slice(i, api.indexOf('\n}\n', i) + 2).replace(/^export /, ''); };
const constSrc = n => api.match(new RegExp('^export const ' + n + ' = [^\\n]+$', 'm'))[0].replace(/^export /, '');
const P = '00000000-0000-4000-8000-000000000001';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { property_id: P, booking_code: 'FICTIONAL-G', arrival_date: '2026-12-24', departure_date: '2026-12-30', nights: 6, alloggiati_status: 'pending', is_test: false, deleted_at: null, autofile_excluded: false };
const mkLeader = () => ({ ...base, id: id(1), guest_type: 'group', party_size: 7, submitted_at: '2026-12-25T14:34:28Z' });
const mkMembers = () => [2, 3, 4, 5, 6, 7].map(n => ({ ...base, id: id(n), guest_type: 'group_member', party_size: null, submitted_at: '2026-12-25T14:42:00Z' }));
const BEFORE = '2026-12-25T14:40:00Z'; // 15:40 Rome, last day of the window, before 21:00
const DEADLINE = '2026-12-25T20:00:00Z'; // 21:00 Rome: documented fallback

// db.rows is the shared table. hooks.party(db) may throw (lookup outage);
// hooks.afterCandidates(db) mutates the table right after the candidate read.
function makeWorker(nowIso, db, hooks = {}) {
  const RealDate = Date;
  class Clock extends RealDate { constructor(...a) { super(...(a.length ? a : [nowIso])); } static now() { return new RealDate(nowIso).getTime(); } }
  const pick = (r, cols) => Object.fromEntries(cols.map(c => [c, r[c]]));
  const ctx = vm.createContext({ loadApartmentContext: async () => ({ apartments: false, flatOf: () => null }), /* Round 92 Phase 3: a structure account */
    supabaseAuthHeaders, console: { warn() {}, error() {}, log() {} }, Date: Clock, Set, Map, encodeURIComponent, decodeURIComponent,
    createFilingEvidence, logFiling: async () => {}, redactSupport: v => v,
    AllogRecords: { ...AllogRecords, buildBatch: list => ({ lines: list.map(r => 'LINE-' + r.id.slice(-2)), rowMeta: list.map(r => ({ checkin_id: r.id })), warnings: [] }) },
    _romeDateYmd: d => new RealDate(d.getTime()).toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' }),
    sbGet: async q => {
      await null;
      if (q.startsWith('checkins?') && q.includes('select=') && q.includes('party_size') && !q.includes('select=*')) {
        if (hooks.party) hooks.party(db);
        const cols = decodeURIComponent(q.match(/select=([^&]+)/)[1]).split(',');
        return db.rows.map(r => pick(r, cols));
      }
      if (q.startsWith('checkins?') && q.includes('alloggiati_status=eq.filed')) return db.rows.filter(r => r.alloggiati_status === 'filed').map(r => ({ booking_code: r.booking_code }));
      if (q.startsWith('checkins?')) {
        const out = db.rows.filter(r => r.alloggiati_status === 'pending' && !r.autofile_excluded).map(r => ({ ...r }));
        if (hooks.afterCandidates) hooks.afterCandidates(db);
        return out;
      }
      if (q.startsWith('host_alloggiati_credentials?')) return [{}];
      if (q.startsWith('alloggiati_filing_log?')) return [];
      throw Error('Unexpected query ' + q);
    },
    decryptCredentials: async () => ({ utente: 'U', password: 'P', wskey: 'K' }), generateToken: async () => ({ token: 'T' }),
    soapTest: async ({ rows: l }) => ({ overall: { ok: true }, perRow: l.map(() => ({ ok: true })) }),
    soapSend: async ({ rows: l }) => { db.sends.push([...l]); return { overall: { ok: true }, perRow: l.map(() => ({ ok: true })) }; },
    sbPatch: async (q, body) => {
      const ids = (decodeURIComponent(q).match(/id=in\.\(([^)]*)\)/) || [, ''])[1].split(',').map(s => s.replace(/"/g, ''));
      for (const r of db.rows) if (ids.includes(r.id)) Object.assign(r, body);
    },
    SUPABASE_URL: 'https://fictional.invalid', SERVICE_KEY: 'F',
    // Atomic claim: only still-pending rows are taken, and they become 'filing'.
    fetch: async (_u, init) => {
      const want = JSON.parse(init.body).p_ids || [];
      const got = db.rows.filter(r => want.includes(r.id) && r.alloggiati_status === 'pending');
      for (const r of got) r.alloggiati_status = 'filing';
      return { ok: true, json: async () => got.map(r => r.id) };
    },
    rpcCall: async (_f, a) => ({ ok: true, data: (a && a.p_ids) ? a.p_ids.length : 0 }),
    _releaseClaimAndStamp: async () => {}, _bumpAttempts: async () => [], maybeFireFailuresAlert: async () => {}, maybeFireRejectionAlert: async () => {},
  });
  vm.runInContext(fnSrc('partyIncompleteCodes') + '\n' + fnSrc('partyCompleteFromRows') + '\n' + constSrc('PARTY_WAIT_MARGIN_MS') + '\n' + extract('pauseAutofileRows') + '\n' + extract('processPropertyAutofile'), ctx);
  return () => ctx.processPropertyAutofile({ id: P, alloggiati_autofile_mode: 'live', checkin_time: '15:00' });
}
const outage = () => { throw new Error('fictional party lookup outage'); };
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };

await ok('party lookup outage before 21:00: the lone leader (declared 7) is not sent, a visible error is stamped; retry sends all 7 together', async () => {
  const db = { rows: [mkLeader()], sends: [] };
  const s = await makeWorker(BEFORE, db, { party: outage })();
  assert.deepEqual(db.sends, []);
  assert.ok(s.errors >= 1);
  assert.equal(db.rows[0].autofile_last_error, 'party_lookup_failed');
  db.rows.push(...mkMembers());
  await makeWorker('2026-12-25T14:50:00Z', db)();
  assert.equal(db.sends.length, 1); assert.equal(db.sends[0].length, 7); assert.ok(db.sends[0].includes('LINE-01'));
});

await ok('party lookup outage: a booking provably complete from its own rows is still sent; an incomplete one waits (isolation)', async () => {
  const other = [{ ...base, id: id(21), booking_code: 'FICTIONAL-H', guest_type: 'head', party_size: 2, submitted_at: '2026-12-25T14:00:00Z' },
    { ...base, id: id(22), booking_code: 'FICTIONAL-H', guest_type: 'member', party_size: null, submitted_at: '2026-12-25T14:01:00Z' }];
  const db = { rows: [mkLeader(), ...other], sends: [] };
  await makeWorker(BEFORE, db, { party: outage })();
  assert.deepEqual(db.sends, [['LINE-21', 'LINE-22']]);
});

await ok('party lookup outage at 21:00 Rome on the last day: the documented fallback still sends whoever is registered', async () => {
  const db = { rows: [mkLeader(), ...mkMembers().slice(0, 3)], sends: [] };
  await makeWorker(DEADLINE, db, { party: outage })();
  assert.equal(db.sends.length, 1); assert.equal(db.sends[0].length, 4);
});

await ok('companions registered between the candidate read and the roster read: no stale leader-only send; retry sends all 7', async () => {
  const db = { rows: [mkLeader()], sends: [] };
  await makeWorker(BEFORE, db, { afterCandidates: d => d.rows.push(...mkMembers()) })();
  assert.deepEqual(db.sends, []);
  assert.equal(db.rows[0].alloggiati_status, 'pending');
  await makeWorker('2026-12-25T14:45:00Z', db)();
  assert.equal(db.sends.length, 1); assert.equal(db.sends[0].length, 7);
});

await ok('the same inter-read arrival at the 21:00 fallback still never sends the stale subset', async () => {
  const db = { rows: [mkLeader()], sends: [] };
  await makeWorker(DEADLINE, db, { afterCandidates: d => d.rows.push(...mkMembers()) })();
  assert.deepEqual(db.sends, []);
  await makeWorker('2026-12-25T20:05:00Z', db)();
  assert.equal(db.sends.length, 1); assert.equal(db.sends[0].length, 7);
});

await ok('two competing workers on the complete party: exactly one Send of all 7, no duplicate', async () => {
  const db = { rows: [mkLeader(), ...mkMembers()], sends: [] };
  await Promise.all([makeWorker(BEFORE, db)(), makeWorker(BEFORE, db)()]);
  assert.equal(db.sends.length, 1); assert.equal(db.sends[0].length, 7);
});

await ok('an excluded (no-show) companion missing from the batch does not make the booking wait forever', async () => {
  const members = mkMembers(); members[5].autofile_excluded = true;
  const db = { rows: [mkLeader(), ...members], sends: [] };
  await makeWorker(BEFORE, db)();
  assert.equal(db.sends.length, 1); assert.equal(db.sends[0].length, 6); assert.ok(!db.sends[0].includes('LINE-07'));
});

console.log(`PASS audit WBNB-Y015: ${passes} checks — a party lookup failure or a roster change between reads never sends an incomplete leader subset; retry sends the whole party once; fallback and isolation kept`);
