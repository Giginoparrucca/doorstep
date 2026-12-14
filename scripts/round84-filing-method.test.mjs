// Round 84 Phase 1 — the host's «Invia» records filing_method = 'portal_host' in the
// same update that marks the rows filed (runs the real stamp block of api/alloggiati.js
// «send»); the automatic path's 'portal_autofile' is asserted by alloggiati-evidence.
// Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const api = fs.readFileSync(new URL('../api/alloggiati.js', import.meta.url), 'utf8');
const begin = api.indexOf('    // ── Stamp check-ins', api.indexOf("if (action === 'send')"));
const end = api.indexOf('    // Round 49 Phase 3 — mirror the manual Send', begin);
assert.ok(begin > 0 && end > begin, 'send stamp block found');
const P = '11111111-1111-4111-8111-111111111111', A = '33333333-3333-4333-8333-333333333333', B = '44444444-4444-4444-8444-444444444444';
const patches = [];
const ctx = vm.createContext({ console: { error() {}, warn() {} }, encodeURIComponent, Array, Set, propertyId: P, checkinIdsFlat: [A, B, A],
  filedAtIso: '2026-12-10T10:00:00.000Z', receiptPath: null, evidence: { failure: async () => {} },
  sbPatch: async (q, patch) => { patches.push({ q, patch }); } });
vm.runInContext('async function probe(){' + api.slice(begin, end) + '; return stampError; }', ctx);
assert.equal(await ctx.probe(), null);
assert.equal(patches.length, 1);
assert.deepEqual(JSON.parse(JSON.stringify(patches[0].patch)), { alloggiati_status: 'filed', filed_at: '2026-12-10T10:00:00.000Z', receipt_path: null, filing_method: 'portal_host', late_pec_sent_on: null, autofile_claimed_at: null, send_claim_token: null, send_claim_prev_status: null, send_started_at: null });
assert.match(patches[0].q, new RegExp(`property_id=eq\\.${P}`));
// The automatic path writes portal_autofile in its stamp (executed in alloggiati-evidence).
assert.match(api, /alloggiati_status: 'filed', filed_at: filedAtIso, receipt_path: null, filing_method: 'portal_autofile', late_pec_sent_on: null/);
// Nothing in the browser ever writes a portal value (the database refuses it too).
for (const f of ['host-console.html', 'index.html', 'admin.html']) assert.doesNotMatch(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), /filing_method\s*:\s*['"]portal_/, f);
console.log('PASS round84 filing method: host «Invia» stamps portal_host (+ clears a late PEC date) in the filed update; autofile stamps portal_autofile; no page writes a portal value');
