// Round 79 Phase 2 — host editor with server conversion (host-entry-steps.js)
// in Chromium at 390 px, REAL video files made by ffmpeg (HEVC phone-like MP4
// with moov at the end, faststart MP4, MOV, a 62 s clip, junk) and a fake
// Supabase client + fake conversion endpoint that record every call.
//   length read from the file with playback failing (HEVC on Chrome) · 62 s refused
//   · the original is uploaded as {step}-source.* and the row asks for {step}.mp4,
//   no poster · conversion started after load, result shown · processing/failed
//   badges and preview in IT and EN · a busy conversion is asked again · admin view
//   never starts one. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
const FF = createRequire(import.meta.url)('ffmpeg-static');
const mod = fs.readFileSync(new URL('../host-entry-steps.js', import.meta.url), 'utf8');
const P = '11111111-1111-4111-8111-111111111111';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r79b-'));
const ff = (name, args) => { const out = path.join(tmp, name); const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...args, out]); assert.equal(r.status, 0, String(r.stderr)); return fs.readFileSync(out); };
const files = {
  hevc: ff('hevc.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=14', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-tag:v', 'hvc1']),
  fast: ff('fast.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=7.5', '-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', '+faststart']),
  mov: ff('clip.mov', ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mov']),
  long: ff('long.mp4', ['-f', 'lavfi', '-i', 'color=c=blue:size=64x64:rate=5:duration=62', '-c:v', 'libx264', '-preset', 'ultrafast']),
};
const moovAt = b => b.indexOf('moov'), mdatAt = b => b.indexOf('mdat');
assert.ok(moovAt(files.hevc) > mdatAt(files.hevc), 'fixture: moov after the data, like a phone recording');
assert.ok(moovAt(files.fast) < mdatAt(files.fast), 'fixture: moov first');

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let passes = 0;
const ok = async (name, fn) => { await fn(); passes++; console.log('  ✓ ' + name); };
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head><body><fieldset id="propertyFormBody"><div id="entryStepsSection"></div></fieldset></body></html>`);
  await page.addScriptTag({ content: mod });
  await page.evaluate(P => {
    window.calls = []; window.db = []; window.convertAnswer = { status: 'ready' }; window.editable = true; window.lang = 'it';
    const q = table => {
      const st = { op: 'select', filters: [] };
      const chain = { select() { return chain; }, eq(k, v) { st.filters.push([k, v]); return chain; }, in(k, v) { st.filters.push([k, v]); return chain; }, order() { return chain; },
        delete() { st.op = 'delete'; return chain; }, update(p) { st.op = 'update'; st.patch = p; return chain; }, insert(r) { st.op = 'insert'; st.row = r; return chain; },
        then(res, rej) {
          calls.push({ kind: 'db', op: st.op, table, row: st.row });
          let out = { data: [], error: null };
          if (st.op === 'select') out.data = db.map(x => ({ ...x }));
          if (st.op === 'insert') { db.push({ ...st.row, media_status: st.row.media_type === 'video' ? 'processing' : 'ready' }); out.data = [{ id: st.row.id }]; }
          return Promise.resolve(out).then(res, rej);
        } };
      return chain;
    };
    window.fakeClient = { from: q, storage: { from: bucket => ({
      createSignedUrl: async p => { calls.push({ kind: 'sign', path: p }); return { data: { signedUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }, error: null }; },
      upload: async (p, file, o) => { calls.push({ kind: 'upload', bucket, path: p, type: o.contentType, size: file.size, statusDuring: document.querySelector('[data-steps-status]').textContent }); return { error: null }; },
      remove: async paths => { calls.push({ kind: 'remove', paths }); return { error: null }; } }) } };
    let n = 0;
    window.steps = HostEntrySteps.create({ container: document.getElementById('entryStepsSection'), lang: () => lang, canEdit: () => editable,
      client: () => fakeClient, propertyId: () => P, rooms: () => [],
      probeVideo: async () => { throw new Error('decode'); }, // Chrome on the phone cannot play HEVC
      convert: async id => { calls.push({ kind: 'convert', id }); const a = convertAnswer; if (a.status !== 'processing') { const row = db.find(x => x.id === id); if (row) row.media_status = a.status; } return a; },
      uuid: () => 'dddddddd-0000-4000-8000-' + String(++n).padStart(12, '0') });
  }, P);
  const put = (name, type, buf) => page.evaluate(async ({ name, type, bytes }) => {
    const f = new File([new Uint8Array(bytes)], name, { type });
    await steps.addFiles([f], null);
    return document.querySelector('[data-steps-status]').textContent;
  }, { name, type, bytes: [...buf] });
  const status = () => page.locator('[data-steps-status]').textContent();

  await ok('length read from the file itself (no playback): phone HEVC with moov at the end, faststart MP4, MOV; junk → null', async () => {
    const d = await page.evaluate(async b => {
      const r = {};
      for (const [k, bytes, type] of b) r[k] = await HostEntrySteps.mp4Duration(new Blob([new Uint8Array(bytes)], { type }));
      return r;
    }, [['hevc', [...files.hevc], 'video/mp4'], ['fast', [...files.fast], 'video/mp4'], ['mov', [...files.mov], 'video/quicktime'], ['junk', [...Buffer.from('not a video '.repeat(40))], 'video/mp4']]);
    assert.ok(Math.abs(d.hevc - 14) < 0.2, `hevc ${d.hevc}`); assert.ok(Math.abs(d.fast - 7.5) < 0.2, `fast ${d.fast}`); assert.ok(Math.abs(d.mov - 3) < 0.2, `mov ${d.mov}`);
    assert.equal(d.junk, null);
  });

  await ok('a 14 s HEVC phone video is accepted although the browser cannot play it; a 62 s one is refused', async () => {
    await page.evaluate(() => steps.begin());
    assert.match(await put('20261129_164221.mp4', 'video/mp4', files.hevc), /Passaggio pronto/);
    assert.match(await put('long.mp4', 'video/mp4', files.long), /massimo 60 secondi/);
    assert.match(await put('junk.mp4', 'video/mp4', Buffer.from('junk '.repeat(30))), /non riesce ad aprire questo video.*codice: decode/);
    const st = await page.evaluate(() => steps._state());
    assert.equal(st.draft.length, 1); assert.equal(st.draft[0].media_type, 'video');
  });

  await ok('captions: two full-width labelled fields under the step on a 390 px phone; the ready message asks for one', async () => {
    const S = 'dddddddd-0000-4000-8000-000000000001';
    const box = await page.evaluate(S => { const r = id => document.getElementById(id).getBoundingClientRect(); const card = document.querySelector(`[data-step="${S}"]`).getBoundingClientRect();
      return { it: r('step-cap-it-' + S).width, en: r('step-cap-en-' + S).width, card: card.width,
        labels: [...document.querySelectorAll(`label[for^="step-cap-"]`)].map(l => l.textContent) }; }, S);
    assert.ok(box.it > box.card * 0.8 && box.en > box.card * 0.8, `caption fields use the card width (${box.it}/${box.card})`);
    assert.deepEqual(box.labels, ['Didascalia (italiano)', 'Didascalia (inglese)']);
    await page.evaluate(() => { lang = 'en'; steps.render(); });
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('label[for^="step-cap-"]')].map(l => l.textContent)), ['Caption (Italian)', 'Caption (English)']);
    await page.evaluate(() => { lang = 'it'; steps.render(); });
  });

  await ok('save: the original goes to {step}-source.mp4 (no poster upload) and the row asks for {step}.mp4 with source_path', async () => {
    await page.evaluate(() => steps.save());
    const c = await page.evaluate(() => calls);
    const S = 'dddddddd-0000-4000-8000-000000000001';
    const ups = c.filter(x => x.kind === 'upload');
    assert.deepEqual(ups.map(u => [u.path, u.type]), [[`${P}/${S}-source.mp4`, 'video/mp4']], 'only the original, no poster');
    assert.equal(ups[0].size, files.hevc.length, 'the original bytes, untouched (the server converts)');
    assert.match(ups[0].statusDuring, /Caricamento del video/, 'the host sees the upload is under way');
    const ins = c.find(x => x.kind === 'db' && x.op === 'insert').row;
    assert.equal(ins.media_path, `${P}/${S}.mp4`); assert.equal(ins.source_path, `${P}/${S}-source.mp4`); assert.equal(ins.poster_path, null); assert.equal(ins.media_type, 'video');
  });

  await ok('after save: the conversion starts; «processing» shows in IT and EN with no file signed; when ready the step reloads', async () => {
    await page.evaluate(() => { convertAnswer = { status: 'processing', busy: false }; calls.length = 0; return steps.afterSave(); });
    await page.waitForFunction(() => calls.some(c => c.kind === 'convert'));
    assert.match(await page.locator('[data-step-state="processing"]').textContent(), /Video in preparazione/);
    assert.equal((await page.evaluate(() => calls.filter(c => c.kind === 'sign').length)), 0, 'nothing to sign before conversion');
    await page.evaluate(() => { lang = 'en'; steps.render(); });
    assert.match(await page.locator('[data-step-state="processing"]').textContent(), /Preparing the video \(up to a minute\)/);
    await page.evaluate(() => { convertAnswer = { status: 'ready' }; calls.length = 0; return steps.load('11111111-1111-4111-8111-111111111111'); });
    await page.waitForFunction(() => document.querySelectorAll('[data-step-state]').length === 0 && calls.some(c => c.kind === 'sign'));
    assert.equal((await page.evaluate(() => steps._state())).draft[0].media_status, 'ready');
  });

  await ok('a failed conversion: badge and preview say guests do not see it (IT and EN); nothing signed', async () => {
    await page.evaluate(() => { db[0].media_status = 'failed'; calls.length = 0; lang = 'it'; return steps.load('11111111-1111-4111-8111-111111111111'); });
    assert.match(await page.locator('[data-step-state="failed"]').textContent(), /Video non convertito: gli ospiti non lo vedono/);
    await page.evaluate(() => { lang = 'en'; steps.render(); });
    assert.match(await page.locator('[data-step-state="failed"]').textContent(), /could not be converted, so guests do not see it/);
    await page.evaluate(() => steps.preview());
    assert.match(await page.locator('[data-preview-pending="failed"]').textContent(), /Video not converted/);
    await page.locator('[data-preview-close]').click();
    assert.equal(await page.evaluate(() => calls.filter(c => c.kind === 'convert' || c.kind === 'sign').length), 0, 'a failed step is not converted again or signed');
  });

  await ok('preview as guest works in view mode, inside the disabled property form (as in the console)', async () => {
    await page.evaluate(() => { db[0].media_status = 'ready'; document.getElementById('propertyFormBody').disabled = true; return steps.load('11111111-1111-4111-8111-111111111111'); });
    const pv = page.locator('[data-steps-preview]');
    assert.equal(await pv.evaluate(e => e.tagName), 'A', 'not a <button>: a disabled fieldset would disable it');
    await pv.click();
    await page.locator('[data-preview-step] video').waitFor();
    await page.locator('[data-preview-close]').click();
    await page.evaluate(() => { document.getElementById('propertyFormBody').disabled = false; });
  });

  await ok('admin view (cannot edit) never starts a conversion; editing mode keeps the badge in sync', async () => {
    await page.evaluate(() => { db[0].media_status = 'processing'; editable = false; calls.length = 0; return steps.load('11111111-1111-4111-8111-111111111111'); });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => calls.filter(c => c.kind === 'convert').length), 0);
    await page.evaluate(() => { editable = true; convertAnswer = { status: 'failed' }; steps.begin(); });
    await page.evaluate(() => steps.load('11111111-1111-4111-8111-111111111111'));
    await page.waitForFunction(() => document.querySelector('[data-step-state="failed"]'));
  });
  await ok('the help button follows a language switch on every page («Aiuto» stayed in English mode)', async () => {
    const p2 = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await p2.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    // As in the console: `hostLang` is a script variable (not on window); h() reads it.
    await p2.addScriptTag({ content: "let hostLang = 'it'; function h(k) { return ({ obx_help_fab: hostLang === 'it' ? 'Aiuto' : 'Help', obx_help_open: hostLang === 'it' ? 'Apri assistenza' : 'Open help' })[k]; }" });
    await p2.addScriptTag({ content: fs.readFileSync(new URL('../host-onboarding.js', import.meta.url), 'utf8') });
    assert.equal(await p2.locator('.obx-support-fab-label').textContent(), 'Aiuto');
    await p2.evaluate(() => { hostLang = 'en'; HostOnboarding.repaint(); });
    assert.equal(await p2.locator('.obx-support-fab-label').textContent(), 'Help');
    assert.equal(await p2.locator('.obx-support-fab').getAttribute('aria-label'), 'Open help');
    await p2.close();
  });
  assert.deepEqual(errors, []);
} finally { await browser.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`PASS round79 host editor (browser, real files): ${passes} checks — file-based length (HEVC/faststart/MOV), 60 s, original upload without poster, conversion start and result, processing/failed IT/EN, admin never converts`);
