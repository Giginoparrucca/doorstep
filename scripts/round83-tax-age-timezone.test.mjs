// Round 83 Phase 3d — tourist-tax age at arrival must not depend on the
// browser's timezone. The real _ageAtArrival from host-console.html is run in
// child processes under UTC, New York (west) and Auckland (east). Fictional dates.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const html = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
const start = html.indexOf('function _ageAtArrival(');
assert.ok(start >= 0, 'function present');
let end = html.indexOf('\n}', start), src = null;
while (end >= 0 && !src) { const c = html.slice(start, end + 2); try { new vm.Script(c); src = c; } catch { end = html.indexOf('\n}', end + 2); } }
assert.ok(src, 'function extracted');

// [date_of_birth, arrival_date, expected age]
const CASES = [
  ['2010-03-01', '2024-02-29', 13], // birthday eve in a leap year: still 13 (minor exemption applies)
  ['2010-03-01', '2024-03-01', 14], // birthday: 14
  ['2012-01-01', '2025-12-31', 13], // new year's eve
  ['2012-01-01', '2026-01-01', 14],
  ['2008-06-15', '2026-06-14', 17], ['2008-06-15', '2026-06-15', 18],
];
const program = `${src}\nconst C=${JSON.stringify(CASES)};process.stdout.write(JSON.stringify(C.map(([d,a])=>_ageAtArrival({date_of_birth:d,arrival_date:a}))));`;
let passes = 0;
for (const tz of ['UTC', 'America/New_York', 'Pacific/Honolulu', 'Pacific/Auckland']) {
  const got = JSON.parse(execFileSync(process.execPath, ['-e', program], { env: { TZ: tz }, encoding: 'utf8' }));
  assert.deepEqual(got, CASES.map(c => c[2]), 'ages under TZ=' + tz);
  passes++; console.log('  ✓ ages identical under TZ=' + tz);
}
console.log(`PASS round83 tax age timezone: ${passes} timezones — birthday eve/day, leap day, new year counted the same everywhere`);
