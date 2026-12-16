// Round 86 (audit WBNB-U002) — the page-reading and browser tools used by the
// tests (linkedom and its css-select / css-what parser, jsdom, Playwright, PGlite,
// ffmpeg-static) must never be loaded by code the website or the server runs.
// Checks every file under api/ and lib/ and every page/script at the root for an
// import, require or dynamic import of those packages, that they stay
// devDependencies, and that no deployed function bundles node_modules from them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const TEST_ONLY = ['linkedom', 'css-select', 'css-what', 'jsdom', 'playwright', 'playwright-core', '@electric-sql/pglite', 'ffmpeg-static'];
const esc = s => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const pkgRe = new RegExp(`(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*|import\\s+)['"](${TEST_ONLY.map(esc).join('|')})(?:/[^'"]*)?['"]`);
let passes = 0;
const ok = (name, fn) => { fn(); passes++; console.log('  ✓ ' + name); };

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p);
  return /\.(m?js|cjs|html)$/.test(e.name) ? [p] : [];
});
const live = [...walk(path.join(root, 'api')), ...walk(path.join(root, 'lib')),
  ...fs.readdirSync(root).filter(f => /\.(m?js|html)$/.test(f)).map(f => path.join(root, f))];

ok(`no live file imports a test-only tool (${live.length} files in api/, lib/ and the root)`, () => {
  assert.ok(live.length > 50, 'the scan found the live files');
  const hits = live.filter(f => pkgRe.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(root, f));
  assert.deepEqual(hits, []);
});

ok('the detector itself catches every import form', () => {
  for (const line of ["import { parseHTML } from 'linkedom';", 'const p = await import("playwright");', "const x = require('css-what');",
    "import 'jsdom';", "import { PGlite } from '@electric-sql/pglite/dist/index.js';", "await import ( 'css-select' )"]) assert.match(line, pkgRe, line);
  for (const line of ["// linkedom is only for tests", "const name = 'playwright-like';", "import x from './linkedom-helper.js';"]) assert.doesNotMatch(line, pkgRe, line);
});

ok('they stay devDependencies, never runtime dependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const name of TEST_ONLY) assert.equal((pkg.dependencies || {})[name], undefined, name + ' is not a runtime dependency');
  assert.ok(pkg.devDependencies.linkedom, 'linkedom is a devDependency');
});

ok('no deployed function bundles their files (includeFiles)', () => {
  const cfg = fs.readFileSync(path.join(root, 'lib/deployment-config.mjs'), 'utf8');
  for (const name of TEST_ONLY) assert.ok(!cfg.includes('node_modules/' + name), name + ' not bundled');
});

ok('the lockfile carries the fixed css-what (≥ 8.1.0)', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const v = lock.packages['node_modules/css-what']?.version;
  const [maj, min] = String(v).split('.').map(Number);
  assert.ok(maj > 8 || (maj === 8 && min >= 1), 'css-what ' + v);
  assert.equal(lock.packages['node_modules/css-what'].dev, true, 'dev only');
});

console.log(`PASS round86 test-tools guard: ${passes} checks — live code never loads the test-only page/browser tools; they stay dev-only; css-what fixed`);
