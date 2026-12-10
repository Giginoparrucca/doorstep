// Round 80 Phase 1 — model settings, backup and alerts (lib/ai-models.mjs,
// api/_ai-events.js). Fictional transport only; no Anthropic, Supabase or email.
import assert from 'node:assert/strict';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-service-key';
const M = await import('../lib/ai-models.mjs');
const E = await import('../api/_ai-events.js');
let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };
const res = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

await ok('defaults, valid Vercel override, unknown value ignored (logged), primary ≠ backup', async () => {
  const warns = []; const w = m => warns.push(m);
  assert.deepEqual(M.configuredModels({}, w), { primary: 'claude-sonnet-5-5', backup: 'claude-opus-5-5' });
  assert.deepEqual(M.configuredModels({ AI_MODEL_PRIMARY: 'claude-opus-5-5' }, w), { primary: 'claude-opus-5-5', backup: 'claude-sonnet-5-5' }, 'swap keeps two different models');
  assert.deepEqual(M.configuredModels({ AI_MODEL_PRIMARY: 'claude-sonnet-4-5', AI_MODEL_BACKUP: 'gpt-x' }, w), { primary: 'claude-sonnet-5-5', backup: 'claude-opus-5-5' });
  assert.equal(warns.length, 2); assert.match(warns[0], /AI_MODEL_PRIMARY=claude-sonnet-4-5 has no profile/);
});

await ok('each model gets only the settings it accepts; web search version per model; the base is not changed', async () => {
  const base = { max_tokens: 100, tools: [{ type: 'web_search', name: 'web_search', max_uses: 3 }], messages: [{ role: 'user', content: 'hi' }] };
  const snap = JSON.stringify(base);
  const s = M.bodyFor('claude-sonnet-5-5', base), o = M.bodyFor('claude-opus-5-5', base);
  assert.deepEqual(s.thinking, { type: 'between_tools' }); assert.equal(s.output_config, undefined); assert.equal(s.model, 'claude-sonnet-5-5');
  assert.equal(o.thinking, undefined, 'Opus 5.5 rejects disabled/between_tools thinking'); assert.deepEqual(o.output_config, { effort: 'low' });
  assert.equal(s.tools[0].type, 'web_search_20260209'); assert.equal(o.tools[0].type, 'web_search_20260209'); assert.equal(s.tools[0].max_uses, 3);
  assert.equal(JSON.stringify(base), snap);
  assert.throws(() => M.bodyFor('claude-sonnet-4-5', base), /No profile/);
});

await ok('when the backup takes over: retired/unknown model or unavailable — not for request errors', async () => {
  const cases = [
    [404, '{"type":"error","error":{"type":"not_found_error","message":"model: claude-sonnet-4-5 was not found"}}', 'model_not_found'],
    [400, '{"error":{"type":"invalid_request_error","message":"\\"thinking.type.between_tools\\" is not supported for this model."}}', 'model_rejected'],
    [400, '{"error":{"type":"invalid_request_error","message":"model: claude-x was retired"}}', 'model_rejected'],
    [400, '{"error":{"message":"\'claude-sonnet-5-5\' does not support tool types: web_search_20260209"}}', null],
    [400, '{"error":{"type":"invalid_request_error","message":"messages.0.content.0.image.source: invalid base64"}}', null],
    [401, '{"error":{"type":"authentication_error"}}', null], [403, '', null],
    [429, '', 'rate_limited'], [500, '', 'unavailable'], [503, '', 'unavailable'], [529, '{"error":{"type":"overloaded_error"}}', 'overloaded'], [0, '', 'unreachable'],
  ];
  for (const [st, txt, want] of cases) assert.equal(M.backupReason(st, txt), want, `${st} ${txt.slice(0, 60)}`);
});

function anthropic(script) {
  const calls = [];
  const fetchImpl = async (url, init) => { const body = JSON.parse(init.body); calls.push(body); const step = script[calls.length - 1]; if (step instanceof Error) throw step; return step(body); };
  return { calls, fetchImpl };
}

await ok('primary works: one call, no backup, no alert', async () => {
  const a = anthropic([() => res(200, { content: [{ type: 'text', text: 'ciao' }] })]); const seen = [];
  const out = await M.callClaude({ base: { max_tokens: 10, messages: [] }, apiKey: 'k', fetchImpl: a.fetchImpl, env: {}, onBackup: e => seen.push(e) });
  assert.equal(a.calls.length, 1); assert.equal(out.model, 'claude-sonnet-5-5'); assert.equal(out.backupUsed, false); assert.deepEqual(seen, []);
});

await ok('retired primary (404): the same request once on the backup with its settings; alert once', async () => {
  const a = anthropic([() => res(404, { type: 'error', error: { type: 'not_found_error' } }), () => res(200, { content: [{ type: 'text', text: 'ok' }] })]); const seen = [];
  const out = await M.callClaude({ base: { max_tokens: 10, system: 'S', messages: [{ role: 'user', content: 'Q' }] }, apiKey: 'k', fetchImpl: a.fetchImpl, env: {}, onBackup: e => seen.push(e) });
  assert.deepEqual(a.calls.map(c => c.model), ['claude-sonnet-5-5', 'claude-opus-5-5']);
  assert.deepEqual(a.calls[1].messages, [{ role: 'user', content: 'Q' }]); assert.equal(a.calls[1].system, 'S');
  assert.equal(out.backupUsed, true); assert.equal(out.reason, 'model_not_found'); assert.equal(out.response.status, 200);
  assert.deepEqual(seen, [{ primary: 'claude-sonnet-5-5', backup: 'claude-opus-5-5', reason: 'model_not_found', backupOk: true }]);
});

await ok('Round 83: a primary that never answers is aborted at its deadline and the backup answers; one that answers in time is never aborted later', async () => {
  const signals = [];
  const hang = (url, init) => new Promise((_, reject) => { signals.push(init.signal); init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
  let n = 0; const seen = [];
  const fetchImpl = async (url, init) => (++n === 1 ? hang(url, init) : res(200, { content: [{ type: 'text', text: 'backup' }] }));
  const t0 = Date.now();
  const out = await M.callClaude({ base: { messages: [] }, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 60, onBackup: e => seen.push(e) });
  assert.ok(Date.now() - t0 < 2000, 'did not wait for the function limit');
  assert.equal(out.model, 'claude-opus-5-5'); assert.equal(out.reason, 'timeout'); assert.equal(out.response.status, 200);
  assert.equal(signals[0].aborted, true, 'primary request aborted'); assert.equal(seen[0].reason, 'timeout');
  // A fetch that ignores the signal entirely is still left behind at the deadline.
  n = 0; const deaf = async () => (++n === 1 ? new Promise(() => {}) : res(200, {}));
  assert.equal((await M.callClaude({ base: { messages: [] }, apiKey: 'k', fetchImpl: deaf, env: {}, primaryTimeoutMs: 60 })).reason, 'timeout');
  // In time: the signal stays untouched after the deadline (a stream body is not cut).
  let sig; const quick = async (url, init) => { sig = init.signal; return res(200, {}); };
  const ok1 = await M.callClaude({ base: { messages: [], stream: true }, apiKey: 'k', fetchImpl: quick, env: {}, primaryTimeoutMs: 40 });
  await new Promise(r => setTimeout(r, 120));
  assert.equal(ok1.backupUsed, false); assert.equal(sig.aborted, false, 'not aborted after the response started');
  assert.deepEqual({ ...M.PRIMARY_TIMEOUT_MS }, { stream: 20000, plain: 45000 });
});

await ok('a request error (bad image) is not retried; network failure is; both failing → the backup failure, one retry only', async () => {
  let a = anthropic([() => res(400, { error: { type: 'invalid_request_error', message: 'image too large' } })]);
  let out = await M.callClaude({ base: { messages: [] }, apiKey: 'k', fetchImpl: a.fetchImpl, env: {} });
  assert.equal(a.calls.length, 1); assert.equal(out.response.status, 400);
  a = anthropic([new Error('ECONNRESET'), () => res(200, {})]);
  out = await M.callClaude({ base: { messages: [] }, apiKey: 'k', fetchImpl: a.fetchImpl, env: {} });
  assert.equal(out.reason, 'unreachable'); assert.equal(out.model, 'claude-opus-5-5');
  a = anthropic([() => res(529, {}), () => res(503, {})]); const seen = [];
  out = await M.callClaude({ base: { messages: [] }, apiKey: 'k', fetchImpl: a.fetchImpl, env: {}, onBackup: e => seen.push(e) });
  assert.equal(a.calls.length, 2, 'never a third call'); assert.equal(out.response.status, 503); assert.equal(seen[0].backupOk, false);
});

await ok('streaming: the backup decision is made on the status; the backup stream reaches the caller unread', async () => {
  const sse = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Ciao"}}\n\n';
  const a = anthropic([() => res(529, { error: { type: 'overloaded_error' } }), () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })]);
  const out = await M.callClaude({ base: { stream: true, messages: [] }, apiKey: 'k', fetchImpl: a.fetchImpl, env: {} });
  assert.equal(a.calls[1].stream, true); assert.equal(await out.response.text(), sse);
});

function supa({ recent = [], admins = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url); calls.push({ path: u.pathname, search: u.search, method: init.method || 'GET', body: init.body });
    if (u.pathname.endsWith('/ai_model_events') && (init.method || 'GET') === 'GET') return res(200, recent);
    if (u.pathname.endsWith('/admin_users')) return res(200, admins);
    if (u.pathname.endsWith('/ai_model_events')) return new Response(null, { status: 201 });
    return res(404, {});
  };
  return { calls, fetchImpl };
}

await ok('backup alert: emailed to each admin address (read now), recorded; never twice in 24 h; address never logged', async () => {
  const sent = [], logs = []; const orig = console.warn; console.warn = (...a) => logs.push(a.join(' '));
  try {
    const s = supa({ admins: [{ email: 'owner@example.invalid' }, { email: 'not-an-address' }] });
    const out = await E.recordAiEvent('backup_used', { model: 'claude-sonnet-5-5', reason: 'model_not_found', backup: 'claude-opus-5-5' }, { fetchImpl: s.fetchImpl, sendEmail: async (to, subject, html) => { sent.push({ to, subject, html }); return { ok: true }; } });
    assert.equal(out.emailed, 1); assert.deepEqual(sent.map(x => x.to), ['owner@example.invalid'], 'valid addresses only');
    assert.match(sent[0].subject, /modello AI di riserva in uso \/ AI backup model in use/); assert.match(sent[0].html, /claude-sonnet-5-5.*model_not_found.*claude-opus-5-5/s);
    const check = s.calls.find(c => c.method === 'GET' && c.path.endsWith('/ai_model_events'));
    assert.match(decodeURIComponent(check.search), /kind=eq\.backup_used&model=eq\.claude-sonnet-5-5&reason=eq\.model_not_found&emailed=eq\.true&created_at=gte\./);
    assert.deepEqual(JSON.parse(s.calls.find(c => c.method === 'POST').body), { kind: 'backup_used', model: 'claude-sonnet-5-5', reason: 'model_not_found', emailed: true });
    const again = supa({ recent: [{ id: 1 }], admins: [{ email: 'owner@example.invalid' }] }); const before = sent.length;
    const out2 = await E.recordAiEvent('backup_used', { model: 'claude-sonnet-5-5', reason: 'model_not_found' }, { fetchImpl: again.fetchImpl, sendEmail: async (to) => { sent.push({ to }); return { ok: true }; } });
    assert.equal(out2.emailed, 0); assert.equal(sent.length, before, 'throttled'); assert.equal(again.calls.filter(c => c.path.endsWith('/admin_users')).length, 0);
    assert.equal(JSON.parse(again.calls.find(c => c.method === 'POST').body).emailed, false, 'still recorded');
    assert.ok(!logs.join('\n').includes('owner@example.invalid'), 'no address in logs');
  } finally { console.warn = orig; }
});

await ok('check_ok is recorded without email; unknown kinds are refused; text is escaped in emails', async () => {
  const s = supa({ admins: [{ email: 'owner@example.invalid' }] }); let mails = 0;
  await E.recordAiEvent('check_ok', { model: 'claude-sonnet-5-5' }, { fetchImpl: s.fetchImpl, sendEmail: async () => { mails++; return { ok: true }; } });
  assert.equal(mails, 0); assert.equal(s.calls.filter(c => c.method === 'GET').length, 0);
  await assert.rejects(() => E.recordAiEvent('whatever', {}), /unknown ai event kind/);
  assert.ok(!E.alertEmail('check_failed', { model: '<b>x</b>', reason: 'r' }).html.includes('<b>x</b>'));
});

console.log(`PASS round80 ai models (phase 1): ${passes} checks — settings per model, env override, backup only for retired/unavailable models, one retry, streaming, alert email to admins once a day, no address logged`);

// ── Phase 2: daily check ─────────────────────────────────────────────
const H = await import('../api/_ai-health.js');
const fs = await import('node:fs');
function checkWorld(answers) {
  const calls = [], events = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url); calls.push({ url: u.href, method: init.method || 'GET', body: init.body });
    if (u.hostname === 'api.anthropic.com') { const model = JSON.parse(init.body).model; const a = answers[model]; if (a instanceof Error) throw a; return a; }
    return new Response(null, { status: 204 });
  };
  return { calls, events, fetchImpl, record: async (kind, d) => { events.push({ kind, ...d }); } };
}
await ok('daily check: both models answer → check_ok for each; tiny requests with each model\'s own settings; old events purged', async () => {
  const w = checkWorld({ 'claude-sonnet-5-5': res(200, { content: [] }), 'claude-opus-5-5': res(200, { content: [] }) });
  const now = Date.parse('2026-12-02T04:00:00Z');
  const out = await H.runAiModelCheck({ fetchImpl: w.fetchImpl, record: w.record, env: {}, apiKey: 'k', serviceKey: 's', now: () => now });
  assert.deepEqual(out.results, { 'claude-sonnet-5-5': 'ok', 'claude-opus-5-5': 'ok' });
  assert.deepEqual(w.events.map(e => [e.kind, e.model]).sort(), [['check_ok', 'claude-opus-5-5'], ['check_ok', 'claude-sonnet-5-5']]);
  const bodies = w.calls.filter(c => c.url.includes('anthropic')).map(c => JSON.parse(c.body));
  for (const b of bodies) { assert.ok(b.max_tokens <= 64); assert.equal(JSON.stringify(b.messages).length < 120, true, 'no guest data, tiny prompt'); }
  assert.deepEqual(bodies.find(b => b.model === 'claude-sonnet-5-5').thinking, { type: 'between_tools' });
  const del = w.calls.find(c => c.method === 'DELETE');
  assert.match(decodeURIComponent(del.url), /ai_model_events\?created_at=lt\.2026-09-03T04:00:00\.000Z/, '90 days kept');
});
await ok('daily check: a retired model and an outage are recorded as check_failed with a reason', async () => {
  const w = checkWorld({ 'claude-sonnet-5-5': res(404, { error: { type: 'not_found_error' } }), 'claude-opus-5-5': new Error('ETIMEDOUT') });
  const out = await H.runAiModelCheck({ fetchImpl: w.fetchImpl, record: w.record, env: {}, apiKey: 'k', serviceKey: 's' });
  assert.deepEqual(out.results, { 'claude-sonnet-5-5': 'failed', 'claude-opus-5-5': 'failed' });
  assert.deepEqual(w.events.map(e => [e.kind, e.model, e.reason]).sort(), [['check_failed', 'claude-opus-5-5', 'unreachable'], ['check_failed', 'claude-sonnet-5-5', 'model_not_found']]);
});
await ok('retirement warning: from 60 days before the announced date (not earlier), with the date', async () => {
  const profiles = { ...M.PROFILES, 'claude-sonnet-5-5': { ...M.PROFILES['claude-sonnet-5-5'], retires: '2027-03-01' } };
  for (const [day, warned] of [['2026-12-30', false], ['2026-12-31', true], ['2027-02-28', true]]) {
    const w = checkWorld({ 'claude-sonnet-5-5': res(200, {}), 'claude-opus-5-5': res(200, {}) });
    await H.runAiModelCheck({ fetchImpl: w.fetchImpl, record: w.record, env: {}, apiKey: 'k', serviceKey: 's', profiles, now: () => Date.parse(day + 'T04:00:00Z') });
    const ev = w.events.find(e => e.kind === 'retirement_soon');
    assert.equal(!!ev, warned, day);
    if (ev) { assert.equal(ev.model, 'claude-sonnet-5-5'); assert.equal(ev.retires, '2027-03-01'); }
  }
  assert.match(E.alertEmail('retirement_soon', { model: 'claude-sonnet-5-5', retires: '2027-03-01' }).html, /il 2027-03-01.*on 2027-03-01/s);
});
await ok('the daily cron runs the check first, capped, and a failure never stops the calendar sync', async () => {
  const src = fs.readFileSync(new URL('../api/ical-sync.js', import.meta.url), 'utf8');
  const cron = src.slice(src.indexOf('if (CRON_SECRET && token === CRON_SECRET)'), src.indexOf('return await handleCronSync(res);') + 40);
  assert.match(cron, /try \{ await Promise\.race\(\[runAiModelCheck\(\), new Promise\(r => setTimeout\(r, 25000\)\)\]\); \}\s*catch/);
  assert.ok(cron.indexOf('runAiModelCheck') < cron.indexOf('handleCronSync'));
  const { deploymentConfig } = await import('../lib/deployment-config.mjs');
  assert.equal(deploymentConfig({}).functions['api/ical-sync.js'].maxDuration, 120);
  assert.ok(deploymentConfig({}).crons.some(c => c.path === '/api/ical-sync'), 'daily cron exists');
});
console.log(`PASS round80 ai models (phase 2): daily check ok/failed, retirement warning window, 90-day purge, cron wiring`);

// ── Phase 3: admin «AI models» actions ──────────────────────────────
await ok('admin read: main/backup models, retirement dates, latest 30 events (no addresses)', async () => {
  const paths = [];
  const out = await E.handleAiModelsAction('ai_models_read', { env: {}, get: async p => { paths.push(p); return [{ kind: 'check_ok', model: 'claude-sonnet-5-5', reason: null, emailed: false, created_at: '2026-12-02T04:00:01Z' }]; } });
  assert.equal(out.status, 200); assert.equal(out.body.primary, 'claude-sonnet-5-5'); assert.equal(out.body.backup, 'claude-opus-5-5');
  assert.deepEqual(out.body.models.map(m => [m.id, m.role]).sort(), [['claude-opus-5-5', 'backup'], ['claude-sonnet-5-5', 'primary']]);
  assert.match(paths[0], /^ai_model_events\?select=kind,model,reason,emailed,created_at&order=created_at\.desc&limit=30$/);
  assert.ok(!JSON.stringify(out.body).includes('@'));
});
await ok('admin test alert: one email per valid admin address; counts only in the audit metadata; failure → 502', async () => {
  const sent = [];
  const out = await E.handleAiModelsAction('ai_models_test_alert', { env: {}, get: async () => [{ email: 'owner@example.invalid' }, { email: '' }], sendEmail: async (to, subject, html) => { sent.push({ to, subject, html }); return { ok: true }; } });
  assert.equal(out.status, 200); assert.deepEqual(out.body, { sent: 1, tried: 1 }); assert.deepEqual(out.audit, { sent: 1, tried: 1 });
  assert.match(sent[0].subject, /email di prova degli avvisi AI \/ AI alert test email/); assert.match(sent[0].html, /claude-sonnet-5-5.*claude-opus-5-5/s);
  const bad = await E.handleAiModelsAction('ai_models_test_alert', { env: {}, get: async () => [{ email: 'owner@example.invalid' }], sendEmail: async () => ({ ok: false }) });
  assert.equal(bad.status, 502);
  assert.equal((await E.handleAiModelsAction('nope', { get: async () => [] })).status, 400);
  const src = fs.readFileSync(new URL('../api/admin-host-health.js', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf("if (action === 'ai_models_read' || action === 'ai_models_test_alert')"), src.indexOf("if (action === 'users_overview')"));
  assert.ok(src.indexOf('const gate = await verifyAdmin(req, deps);') < src.indexOf("action === 'ai_models_read'"), 'behind the server admin check');
  assert.match(block, /ai_models_test_alert' && !\(await audit\.first\(ev\)\)\) return res\.status\(AUDIT_UNAVAILABLE/, 'the email is journalled before it is sent');
  assert.match(block, /await audit\.after\(/);
  const mig = fs.readFileSync(new URL('../supabase/migrations/20261201150000_round80_ai_model_events.sql', import.meta.url), 'utf8');
  assert.match(mig, /\|ai_models_\(read\|test_alert\)\)\$'/, 'audit whitelist accepts the two actions');
});
console.log('PASS round80 ai models (phase 3): admin read and test alert');
