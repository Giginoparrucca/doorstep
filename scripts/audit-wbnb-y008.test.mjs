// Audit WBNB-Y008 — callClaude budgets cover more than the response headers:
// error bodies, successful plain bodies, the backup request and the alert
// callback are all bounded; streams are never cut or retried once started.
// Fictional transport only; no Anthropic, Supabase or email.
import assert from 'node:assert/strict';
const M = await import('../lib/ai-models.mjs');
let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// A response whose headers arrive but whose body never completes (until aborted).
const stalled = (status, signal) => new Response(new ReadableStream({
  start(c) { if (signal) signal.addEventListener('abort', () => { try { c.error(new Error('aborted')); } catch (_) {} }); },
}), { status, headers: { 'content-type': 'application/json' } });
const never = () => new Promise(() => {});
const within = async (p, ms, what) => {
  let t; const guard = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ' still pending after ' + ms + ' ms')), ms); });
  try { return await Promise.race([p, guard]); } finally { clearTimeout(t); }
};
const base = { max_tokens: 10, messages: [{ role: 'user', content: 'Q' }] };

await ok('no headers from the primary: aborted, backup answers within budget', async () => {
  const signals = []; let n = 0;
  const fetchImpl = async (u, init) => { signals.push(init.signal); return ++n === 1 ? never() : json(200, { content: [] }); };
  const out = await within(M.callClaude({ base, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30 }), 1000, 'callClaude');
  assert.equal(out.reason, 'timeout'); assert.equal(out.backupUsed, true); assert.equal(signals[0].aborted, true);
});

await ok('a 503 whose error body never completes: primary aborted, backup asked within budget', async () => {
  const signals = []; let n = 0;
  const fetchImpl = async (u, init) => { signals.push(init.signal); return ++n === 1 ? stalled(503, null) : json(200, { content: [{ type: 'text', text: 'b' }] }); };
  const out = await within(M.callClaude({ base, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30 }), 1000, 'callClaude');
  assert.equal(n, 2, 'backup asked'); assert.equal(out.backupUsed, true); assert.equal(out.response.status, 200);
  assert.equal(signals[0].aborted, true, 'primary aborted');
});

await ok('a 400 whose body never completes is returned (not retried) with a readable body', async () => {
  let n = 0; const fetchImpl = async () => { n++; return stalled(400, null); };
  const out = await within(M.callClaude({ base, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30 }), 1000, 'callClaude');
  assert.equal(n, 1); assert.equal(out.response.status, 400);
  assert.equal(await within(out.response.text(), 200, 'error body'), '');
});

await ok('a successful plain answer whose body stalls: bounded, backup answers; the caller can read it', async () => {
  let n = 0;
  const fetchImpl = async (u, init) => (++n === 1 ? stalled(200, init.signal) : json(200, { content: [{ type: 'text', text: 'backup' }] }));
  const out = await within(M.callClaude({ base, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30 }), 1000, 'callClaude');
  assert.equal(out.reason, 'timeout'); assert.equal(out.backupUsed, true);
  assert.equal((await within(out.response.json(), 200, 'body')).content[0].text, 'backup');
});

await ok('a hung backup is bounded: the call ends (primary failure returned, or an error)', async () => {
  let n = 0; const fetchImpl = async () => (++n === 1 ? json(503, { error: {} }) : never());
  const out = await within(M.callClaude({ base, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30 }), 1000, 'callClaude');
  assert.equal(out.response.status, 503); assert.equal(out.backupUsed, false);
  n = 0; const deaf = async () => never();
  await assert.rejects(within(M.callClaude({ base, apiKey: 'k', fetchImpl: deaf, env: {}, primaryTimeoutMs: 30 }), 1000, 'callClaude'), /unreachable/);
});

await ok('a hung notifier does not hold back the backup answer; the event is still started', async () => {
  let n = 0, notified = 0; const fetchImpl = async () => (++n === 1 ? json(529, {}) : json(200, { content: [] }));
  const out = await within(M.callClaude({ base, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30, notifyTimeoutMs: 30, onBackup: () => { notified++; return never(); } }), 1000, 'callClaude');
  assert.equal(out.backupUsed, true); assert.equal(out.response.status, 200); assert.equal(notified, 1);
});

await ok('a stream that started is neither cut nor retried; an interrupted stream reaches the caller once', async () => {
  let n = 0, sig, ctl;
  const fetchImpl = async (u, init) => { n++; sig = init.signal; return new Response(new ReadableStream({ start(c) { ctl = c; c.enqueue(new TextEncoder().encode('data: x\n\n')); } }), { status: 200 }); };
  const out = await within(M.callClaude({ base: { ...base, stream: true }, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30 }), 1000, 'callClaude');
  await new Promise(r => setTimeout(r, 90));
  assert.equal(sig.aborted, false, 'stream not aborted after the deadline'); assert.equal(n, 1);
  const reader = out.response.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: x/);
  ctl.error(new Error('connection reset'));
  await assert.rejects(reader.read(), /connection reset/);
  assert.equal(n, 1, 'no second request after the stream began');
});

await ok('bad-image 400 and 401 are returned once, not retried, with their body intact', async () => {
  for (const [status, body] of [[400, { error: { type: 'invalid_request_error', message: 'image too large' } }], [401, { error: { type: 'authentication_error' } }]]) {
    let n = 0; const fetchImpl = async () => { n++; return json(status, body); };
    const out = await M.callClaude({ base, apiKey: 'k', fetchImpl, env: {}, primaryTimeoutMs: 30 });
    assert.equal(n, 1); assert.equal(out.response.status, status); assert.deepEqual(await out.response.json(), body);
  }
});

console.log(`audit-wbnb-y008: ${passes} passed`);
