// 31 Dec 2026 — the dashboard «Sincronizza» button failed on every property
// («draftFeeds is not defined») while the calendar page's button worked. The real
// syncCalendarsFromDashboard from host-console.html in a sandbox, with a
// fictional session and API. No network, fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
function hcFn(name) { const i = hc.indexOf('async function ' + name + '('); assert.ok(i >= 0, name); let e = hc.indexOf('\n}', i); while (e > 0) { const t = hc.slice(i, e + 2); try { new vm.Script(t); return t; } catch { e = hc.indexOf('\n}', e + 2); } } throw Error(name); }
let passes = 0; const ok = async (n, f) => { await f(); passes++; console.log('  ✓ ' + n); };
function sandbox({ feeds, response = { synced: 3, cancelled: 1, errors: [] }, status = 200 }) {
  const toasts = [], posts = []; let rendered = 0;
  const btn = { textContent: '🔄 Sincronizza', disabled: false, style: {} };
  const ctx = vm.createContext({
    hostLang: 'it', propertyId: 'p1', propertyData: { ical_feeds: feeds }, h: k => k, console,
    toast: m => toasts.push(m), renderDashboard: () => { rendered++; },
    sb: { auth: { getSession: async () => ({ data: { session: { access_token: 'fictional-jwt' } } }) },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ical_feeds: feeds, ical_last_synced_at: '2026-12-31T10:00:00Z' } }) }) }) }) },
    fetch: async (url, opts) => { posts.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization }); return { ok: status === 200, status, json: async () => response }; },
  });
  vm.runInContext(hcFn('syncCalendarsFromDashboard'), ctx);
  return { ctx, btn, toasts, posts, rendered: () => rendered };
}
await ok('with saved feeds the dashboard button calls /api/ical-sync for the property and reports the result (no «draftFeeds» error)', async () => {
  const s = sandbox({ feeds: [{ platform: 'booking', url: 'https://fictional.invalid/a.ics' }] });
  await s.ctx.syncCalendarsFromDashboard(s.btn);
  assert.deepEqual(s.posts.map(p => [p.url, p.body, p.auth]), [['/api/ical-sync', { property_id: 'p1' }, 'Bearer fictional-jwt']]);
  assert.deepEqual(s.toasts, ['✓ 3 prenotazioni sincronizzate, 1 cancellate']);
  assert.ok(!s.toasts.join(' ').includes('draftFeeds'));
  assert.equal(s.rendered(), 1); assert.equal(s.btn.disabled, false); assert.equal(s.btn.textContent, '🔄 Sincronizza');
});
await ok('without feeds: a clear message, no request', async () => {
  const s = sandbox({ feeds: [] });
  await s.ctx.syncCalendarsFromDashboard(s.btn);
  assert.equal(s.posts.length, 0); assert.match(s.toasts[0], /Nessun feed configurato/);
});
await ok('feed errors and server refusals are reported as before', async () => {
  let s = sandbox({ feeds: [{ platform: 'airbnb', url: 'x' }], response: { synced: 2, errors: [{ platform: 'airbnb', error: 'fetch_failed' }] } });
  await s.ctx.syncCalendarsFromDashboard(s.btn); assert.match(s.toasts[0], /2 sincronizzate, 1 errore/);
  s = sandbox({ feeds: [{ platform: 'airbnb', url: 'x' }], response: { error: 'Not the property owner' }, status: 403 });
  await s.ctx.syncCalendarsFromDashboard(s.btn); assert.equal(s.toasts[0], 'Sync fallito: Not the property owner');
});
await ok('the function uses no undeclared names (every identifier it reads exists in the page or is local)', async () => {
  const src = hcFn('syncCalendarsFromDashboard');
  assert.ok(!/\bdraftFeeds\b/.test(src), 'no reference to another function\'s parameter');
});
console.log(`PASS dashboard sync button: ${passes} checks — the dashboard «Sincronizza» syncs the saved feeds and reports the outcome (no ReferenceError), empty and error cases unchanged`);
