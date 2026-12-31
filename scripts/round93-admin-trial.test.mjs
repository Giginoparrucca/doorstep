// Round 93 Phase 3 — admin side of the trial from the first guest check-in:
// «Prova non iniziata» chip and contact status, the launch e-mail for a trial
// not started (never «resta gratuito»), the subscription box (start / not
// started), the users list (trial start column) and the sign-up date in the
// host's details only. Real functions; fictional data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { billingChip, renderLaunchEmail } from '../api/_admin-billing.js';
import { contactStatus } from '../api/_admin-contacts.js';
let passes = 0; const ok = (n, f) => { f(); passes++; console.log('  ✓ ' + n); };
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

ok('chip: «Prova non iniziata» for the not-started state; the others unchanged', () => {
  assert.equal(billingChip({ state: 'trial_pending' }), 'Prova non iniziata');
  assert.equal(billingChip({ state: 'trial', days_left: 9 }), 'Prova · 9 gg');
  assert.equal(billingChip({ state: 'free', reason: 'free_forever' }), 'Gratis a vita');
});
ok('launch e-mail: a not-started trial says the 30 days start at the first check-in (IT/EN), never «resta gratuito»', () => {
  const it = renderLaunchEmail({ lang: 'it', trialPending: true, lastFreeDay: null, priceEur: 60 });
  assert.match(it.text, /I tuoi 30 giorni di prova gratuita partono dal primo check-in di un ospite; poi WelcomeBnB costa 60 € l'anno, IVA inclusa\./);
  assert.doesNotMatch(it.text, /resta gratuito/);
  const en = renderLaunchEmail({ lang: 'en', trialPending: true, lastFreeDay: null, priceEur: 60 });
  assert.match(en.text, /Your 30-day free trial starts with your first guest check-in; after that WelcomeBnB costs €60\/year/);
  assert.match(renderLaunchEmail({ lang: 'it', lastFreeDay: null }).text, /Per te WelcomeBnB resta gratuito\./, 'free for life unchanged');
  assert.match(renderLaunchEmail({ lang: 'it', lastFreeDay: '2027-02-10' }).text, /gratis fino al 10 febbraio 2027/, 'a started trial unchanged');
  const src = read('api/_admin-billing.js');
  assert.match(src, /trialPending: sub\.status === 'trialing' && !sub\.trial_ends_at && !sub\.trial_started_at/);
  assert.match(src, /host_subscriptions\?select=user_id,status,trial_started_at,trial_ends_at,reminders_sent/);
});
ok('contact status: not started → trial_pending; a live trial state still wins; free and paying unchanged', () => {
  const c = { user_id: 'u1' };
  assert.deepEqual(contactStatus(c, { state: { state: 'trial_pending' }, subscription: { status: 'trialing' } }), { kind: 'trial_pending' });
  assert.deepEqual(contactStatus(c, { state: { state: 'prelaunch' }, subscription: { status: 'trialing', trial_started_at: null, trial_ends_at: null } }), { kind: 'trial_pending' });
  assert.deepEqual(contactStatus(c, { state: { state: 'trial', days_left: 5 }, subscription: { status: 'trialing' } }), { kind: 'trial', days_left: 5 });
  assert.deepEqual(contactStatus(c, { state: { state: 'prelaunch' }, subscription: { status: 'free_forever' } }), { kind: 'free' });
});
ok('subscription box in the details: «prova non iniziata» or «prova dal …», and the history label for the recalculation', () => {
  const html = read('admin.html');
  const i = html.indexOf('function renderBillingBox('); const j = html.indexOf('\n}\n', i) + 2;
  const labels = html.slice(html.indexOf('const BILLING_EVENT_LABEL = '), html.indexOf('};', html.indexOf('const BILLING_EVENT_LABEL = ')) + 2);
  const ctx = vm.createContext({ escapeHtml: s => String(s).replace(/[&<>"']/g, ''), billingLastDay: () => '30 gennaio 2027', billingChipHtml: () => '', billingIso: () => '', billingYmd: () => '2027-01-01', hostHealth: null });
  vm.runInContext(labels.replace('const BILLING_EVENT_LABEL', 'var BILLING_EVENT_LABEL') + '\n' + html.slice(i, j), ctx);
  const pending = ctx.renderBillingBox({ subscription: { status: 'trialing' }, state: { state: 'prelaunch' }, events: [{ created_at: '2026-12-31T15:00:00Z', action: 'trial_recalculated', actor: 'system' }] }, 'u1');
  assert.match(pending, /prova non iniziata: parte dal primo check-in/); assert.match(pending, /Prova ricalcolata dal primo check-in/);
  const started = ctx.renderBillingBox({ subscription: { status: 'trialing', trial_started_at: '2026-12-10T15:00:00Z', trial_ends_at: '2027-01-30T23:00:00Z' }, state: { state: 'prelaunch' }, events: [] }, 'u1');
  assert.match(started, /prova dal 10\/12\/2026/); assert.match(started, /prova fino al 30 gennaio 2027/);
  assert.match(html, /: hh\.subscription_status === 'trialing' \? 'prova non iniziata \(parte dal primo check-in\)' : 'ha già un abbonamento'/, 'launch preview');
});
ok('users list: «Prova dal» column (first check-in, «non iniziata», «gratis a vita»); sign-up date only in the host details', () => {
  const src = read('admin-users.js');
  assert.match(src, /\['trialstart', 'Prova dal'\]/); assert.doesNotMatch(src, /\['registered', 'Registrato'\]/);
  assert.match(src, /td\('Prova dal', trialStart, 'data-trial-start'\)/); assert.doesNotMatch(src, /data-reg'/);
  assert.match(src, /'<span style="color:var\(--ink-soft\);">non iniziata<\/span>'/);
  assert.match(src, /data-account-signup[^`]*<span>Iscrizione:<\/span> \$\{r\.registered_at \? esc\(fmt\(r\.registered_at\)\)/);
  assert.match(src, /case 'trial_pending': return \['Prova non iniziata', 'grey', 9e4\];/);
  assert.match(src, /La prova parte dal primo check-in di un ospite \(la data di iscrizione è nella scheda di ogni host\)/);
});
console.log(`PASS round93 admin trial: ${passes} checks — «Prova non iniziata» chip and status, launch e-mail for a not-started trial, subscription box start/not started, users list trial-start column, sign-up date only in the details`);
