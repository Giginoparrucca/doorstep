// Guard against retired or unprofiled Claude models (1 Dec 2026: claude-sonnet-4-5
// was retired on 30 Nov and the document scan, guest chat and tax-rule reader
// stopped working with «model not found»). Round 80: every model lives in
// lib/ai-models.mjs with the settings it accepts; the server code names none and
// sends every request through callClaude. Static check of the real sources.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const { PROFILES, DEFAULT_PRIMARY, DEFAULT_BACKUP } = await import('../lib/ai-models.mjs');
const RETIRED = /claude-(?:3|2|sonnet-4-5|sonnet-4-0|opus-4-1|opus-4-0)\b|claude-sonnet-4-20250514|claude-opus-4-20250514/;

// Only current models have a profile; the defaults are among them.
assert.deepEqual(Object.keys(PROFILES).sort(), ['claude-opus-5-5', 'claude-sonnet-5-5'], 'add a model deliberately, with its settings and a test');
for (const m of Object.keys(PROFILES)) assert.ok(!RETIRED.test(m), m);
assert.ok(PROFILES[DEFAULT_PRIMARY] && PROFILES[DEFAULT_BACKUP] && DEFAULT_PRIMARY !== DEFAULT_BACKUP);

// No model name, no direct Anthropic call anywhere in api/ (code lines; comments may mention history).
const files = fs.readdirSync(new URL('../api/', import.meta.url)).filter(n => n.endsWith('.js')).map(n => 'api/' + n);
for (const f of files) {
  const code = read(f).split('\n').filter(l => !/^\s*\/\//.test(l)).map(l => l.replace(/\s\/\/.*$/, '')).join('\n');
  assert.ok(!/['"`]claude-[a-z0-9-]+['"`]/.test(code), f + ': model named outside lib/ai-models.mjs');
  assert.ok(!/api\.anthropic\.com/.test(code), f + ': direct Anthropic call (use callClaude)');
}
// Each AI caller uses the helper and the backup alert, and reads text by block type.
for (const f of ['api/scan-document.js', 'api/chat.js', 'api/parse-tax-delibera.js']) {
  const src = read(f);
  assert.match(src, /import \{ callClaude \} from '\.\.\/lib\/ai-models\.mjs';/, f);
  assert.match(src, /onBackup: onAiBackup/, f + ': backup use is recorded and emailed');
  assert.doesNotMatch(src, /\.content\?\.\[0\]\?\.text|\.content\[0\]\.text/, f + ': text read by type');
  assert.doesNotMatch(src, /\btemperature:|\btop_p:|\btop_k:|\bthinking:|\beffort:/, f + ': model settings belong to the profile');
  assert.doesNotMatch(src, /tool_choice: \{ type: '(any|tool)'/, f + ': no forced tool choice (rejected on current models)');
}
console.log(`PASS claude models: profiles ${Object.keys(PROFILES).join(', ')} (primary ${DEFAULT_PRIMARY}, backup ${DEFAULT_BACKUP}); api/ names no model and calls Anthropic only through callClaude; text read by type; settings only in profiles`);
