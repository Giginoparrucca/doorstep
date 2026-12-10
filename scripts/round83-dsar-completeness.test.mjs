// Round 83 Phase 4 — privacy export/erasure read EVERY matching record.
// Real api/_admin-dsar.js with a fictional PostgREST that honours
// filter → order → limit/offset. More rows than the old fixed caps
// (200 by email, 200 ids by phone, 500 by document, 1000 chat lines) are all
// exported and all handed to erasure; when the safety bound is reached the
// export says so (complete:false) and erasure is refused (no partial erase).
import assert from 'node:assert/strict';
const D = await import('../api/_admin-dsar.js');

const P = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const id = (p, i) => `${p}-${String(i).padStart(6, '0')}`;
const iso = i => new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString();
let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };

function world({ emailCheckins = 0, docCheckins = 0, phoneRes = 0, consents = 0, chat = 0, other = 0 }) {
  const t = { checkins: [], ota_reservations: [], marketing_consents: [], chat_messages: [] };
  for (let i = 0; i < emailCheckins; i++) t.checkins.push({ id: id('ce', i), property_id: P, booking_code: 'B1', invoice_email: 'guest@example.invalid', document_number: 'QQ00000', created_at: iso(i) });
  for (let i = 0; i < docCheckins; i++) t.checkins.push({ id: id('cd', i), property_id: P, booking_code: 'B2', invoice_email: null, document_number: i % 2 ? 'AB 12345' : 'AB-12345', created_at: iso(i) });
  for (let i = 0; i < other; i++) t.checkins.push({ id: id('co', i), property_id: P, booking_code: 'BX', invoice_email: 'other@example.invalid', document_number: 'ZZ99999', created_at: iso(i) });
  for (let i = 0; i < phoneRes; i++) t.ota_reservations.push({ id: id('rp', i), property_id: P, booking_code: 'B3', contact_phone: '+39 333 123 4567', contact_email: null, created_at: iso(i) });
  for (let i = 0; i < other; i++) t.ota_reservations.push({ id: id('ro', i), property_id: P, booking_code: 'BX', contact_phone: '+39 347 000 0000', created_at: iso(i) });
  for (let i = 0; i < consents; i++) t.marketing_consents.push({ id: id('m', i), property_id: P, booking_code: 'B1', email: 'guest@example.invalid', phone: null, created_at: iso(i) });
  for (let i = 0; i < chat; i++) t.chat_messages.push({ id: id('h', i), property_id: P, booking_code: 'B1', sender: 'guest', message: 'msg ' + i, entry_sensitive: false, deleted_at: null, created_at: iso(i) });
  const reads = [];
  const get = async path => {
    reads.push(path);
    const [table, qs] = path.split('?'); const p = new URLSearchParams(qs);
    if (table === 'properties') return [{ id: P, name: 'Casa Fittizia', city: 'Bari' }];
    let list = [...(t[table] || [])];
    for (const [k, v] of p) {
      if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
      if (v.startsWith('ilike.')) { const pat = new RegExp('^' + v.slice(6).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/_/g, '.').replace(/\*/g, '.*') + '$', 'i'); list = list.filter(r => pat.test(String(r[k] ?? ''))); }
      else if (v === 'not.is.null') list = list.filter(r => r[k] != null);
      else if (v === 'is.null') list = list.filter(r => r[k] == null);
      else if (v.startsWith('eq.')) list = list.filter(r => String(r[k]) === v.slice(3));
      else if (k === 'id' && v.startsWith('in.(')) { const ids = v.slice(4, -1).split(','); assert.ok(ids.length <= 100, 'id batches stay short'); list = list.filter(r => ids.includes(r.id)); }
    }
    const order = (p.get('order') || '').split(',').filter(Boolean).map(o => o.split('.')[0]);
    list.sort((a, b) => { for (const k of order) { if (a[k] < b[k]) return -1; if (a[k] > b[k]) return 1; } return 0; });
    const lim = Math.min(Number(p.get('limit') || 1000), 1000), off = Number(p.get('offset') || 0); // PostgREST max-rows 1000
    return list.slice(off, off + lim);
  };
  const rpcCalls = [], audits = [];
  const deps = { get, rpc: async (n, a) => { rpcCalls.push(a); return { dry_run: a.p_dry_run, checkins_erased: a.p_checkin_ids.length, checkins_retained: [], photos_queued: 0, consents_withdrawn: a.p_consent_ids.length, reservations_redacted: a.p_reservation_ids.length, chat_messages_erased: 0 }; },
    sign: async () => 'x', take: async () => ({ ok: true }), audit: async e => { audits.push(e); }, now: () => Date.parse('2026-12-10T12:00:00Z') };
  return { t, reads, deps, rpcCalls, audits };
}
const run = (w, action, body) => D.handleDsarAction(action, body, { actor: 'admin@example.invalid', actorId: 'admin-1', deps: w.deps });

await ok('by email: 1 250 check-ins, 450 consents, 2 300 chat lines — all exported, none duplicated, complete', async () => {
  const w = world({ emailCheckins: 1250, consents: 450, chat: 2300, other: 300 });
  const r = await run(w, 'dsar_export', { email: 'Guest@Example.invalid' });
  assert.equal(r.status, 200); assert.equal(r.body.complete, true); assert.deepEqual(r.body.truncated, []);
  assert.equal(r.body.checkins.length, 1250); assert.equal(new Set(r.body.checkins.map(c => c.id)).size, 1250);
  assert.equal(r.body.marketing_consents.length, 450); assert.equal(r.body.chat_messages.length, 2300);
  assert.equal(new Set(r.body.chat_messages.map(m => m.id)).size, 2300);
  assert.ok(w.reads.some(x => /offset=1000/.test(x)), 'read page by page');
});

await ok('by email: erasure is handed every matching id (more than the old 200 cap)', async () => {
  const w = world({ emailCheckins: 640, consents: 230, other: 50 });
  const r = await run(w, 'dsar_erase', { email: 'guest@example.invalid', dry_run: false, confirm: 'CANCELLA' });
  assert.equal(r.status, 200); assert.equal(w.rpcCalls.length, 1);
  assert.equal(w.rpcCalls[0].p_checkin_ids.length, 640); assert.equal(w.rpcCalls[0].p_consent_ids.length, 230);
  assert.ok(w.rpcCalls[0].p_checkin_ids.every(x => x.startsWith('ce-')), 'only the subject');
});

await ok('by phone: 450 reservations matched through spaces/prefix — loaded in short id batches, all exported', async () => {
  const w = world({ phoneRes: 450, other: 1200 });
  const r = await run(w, 'dsar_export', { phone: '333 1234567' });
  assert.equal(r.body.reservations.length, 450); assert.equal(r.body.complete, true);
  assert.ok(w.reads.filter(x => x.startsWith('ota_reservations?id=in.')).length >= 5, 'batched');
});

await ok('by document: 760 check-ins with separators — all exported and erased', async () => {
  const w = world({ docCheckins: 760, other: 40 });
  const r = await run(w, 'dsar_export', { document: 'ab12345' });
  assert.equal(r.body.checkins.length, 760);
  const e = await run(w, 'dsar_erase', { document: 'ab12345' });
  assert.equal(e.status, 200); assert.equal(w.rpcCalls[0].p_checkin_ids.length, 760); assert.equal(w.rpcCalls[0].p_dry_run, true);
});

await ok('safety bound reached: export flags complete:false with what was cut; erasure refused (preview too), nothing erased', async () => {
  const w = world({ emailCheckins: D.SUBJECT_ROW_MAX + 1 });
  const x = await run(w, 'dsar_export', { email: 'guest@example.invalid' });
  assert.equal(x.status, 200); assert.equal(x.body.complete, false); assert.deepEqual(x.body.truncated, ['checkins']);
  assert.equal(x.body.checkins.length, D.SUBJECT_ROW_MAX);
  assert.deepEqual(w.audits.at(-1).truncated, ['checkins'], 'audit says the export is incomplete');
  for (const body of [{}, { dry_run: false, confirm: 'CANCELLA' }]) {
    const e = await run(w, 'dsar_erase', { email: 'guest@example.invalid', ...body });
    assert.equal(e.status, 409); assert.deepEqual(e.body, { error: 'subject_too_large', complete: false, truncated: ['checkins'] });
  }
  assert.equal(w.rpcCalls.length, 0, 'no partial erasure');
  assert.equal(w.audits.at(-1).outcome, 'erase_refused_incomplete');
});

console.log(`PASS round83 DSAR completeness: ${passes} checks — every matching record exported/erased by email, phone and document (beyond the old caps); safety bound → explicit flag, erasure refused`);
