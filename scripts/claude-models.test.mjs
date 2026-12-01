// Guard against retired Claude models (1 Dec 2026: claude-sonnet-4-5 was retired
// on 30 Nov and the document scan, guest chat and tax-rule reader stopped working
// with «model not found»). Every model the server sends must be a current one,
// and each request's settings must suit it. Static check of the real sources.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const files = fs.readdirSync(new URL('../api/', import.meta.url)).filter(n => n.endsWith('.js')).map(n => 'api/' + n);
const CURRENT = new Set(['claude-sonnet-5-5']); // add deliberately; see the Anthropic models overview
const RETIRED = /claude-(?:3|2|sonnet-4-5|sonnet-4-0|sonnet-4-2|opus-4-1|opus-4-0|opus-4-2)|claude-sonnet-4-20250514|claude-opus-4-20250514/;
const used = new Map();
for (const f of files) {
  const src = read(f);
  for (const m of src.matchAll(/['"`](claude-[a-z0-9-]+)['"`]/g)) used.set(m[1], [...(used.get(m[1]) || []), f]);
  // Comments may mention the retired name; code may not.
  for (const line of src.split('\n')) if (!/^\s*\/\//.test(line)) assert.ok(!RETIRED.test(line.replace(/\/\/.*$/, '')), `${f}: retired model in code: ${line.trim()}`);
}
assert.ok(used.size > 0, 'models found');
for (const [model, where] of used) assert.ok(CURRENT.has(model), `${model} (${where.join(', ')}) is not in the current list`);
assert.deepEqual([...used.keys()].sort(), ['claude-sonnet-5-5']);
// Each caller: thinking off (between_tools) so replies stay quick and max_tokens is not
// spent on reasoning; responses read by block type, never content[0].
for (const f of ['api/scan-document.js', 'api/chat.js', 'api/parse-tax-delibera.js']) {
  const src = read(f);
  assert.match(src, /thinking: \{ type: 'between_tools' \}/, f + ': thinking off');
  assert.doesNotMatch(src, /\.content\?\.\[0\]\?\.text|\.content\[0\]\.text/, f + ': text read by type');
  assert.doesNotMatch(src, /\btemperature:|\btop_p:|\btop_k:/, f + ': no sampling parameters (rejected on current models)');
  assert.doesNotMatch(src, /tool_choice: \{ type: '(any|tool)'/, f + ': no forced tool choice (rejected on current models)');
}
assert.match(read('api/chat.js'), /type: 'web_search_20260209'/, 'current web search tool');
console.log(`PASS claude models: ${[...used.keys()].join(', ')} only (current); thinking off on scan/chat/tax reader; text read by type; no sampling or forced tool choice`);
