// Audit pipeline canary (14 Dec 2026): audit-canary.txt is a harmless public
// file the private audit pipeline changes in its end-to-end test. It must keep
// its three-line shape, carry no secret or personal data, and be served by the
// site (not excluded from the deploy), so production verification can read it.
// The CHANGELOG anchor the pipeline writes under must exist exactly once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const lines = read('audit-canary.txt').split('\n');
assert.equal(lines.length, 4, 'three lines and a final newline');
assert.equal(lines[0], 'WelcomeBnB audit pipeline canary');
assert.match(lines[1], /^last-controlled-run: [A-Za-z0-9._-]{4,80}$/);
assert.equal(lines[2], 'This file has no meaning for the application. The private audit pipeline changes the line above in its end-to-end test.');
assert.equal(lines[3], '');
const ignore = read('.vercelignore').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
assert.ok(!ignore.some(p => p === 'audit-canary.txt' || p === '*.txt' || p === '/*'), 'served by the site');
assert.equal(read('CHANGELOG.md').split('\n').filter(l => l === '### Automated audit repairs').length, 1, 'one CHANGELOG anchor for the pipeline');
console.log('PASS audit canary: three-line shape, served, CHANGELOG anchor present once');
