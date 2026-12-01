// Round 78 Phase 2 — host editor «Steps with photos» (host-entry-steps.js) in
// Chromium at 390 and 1280 px, with a fake Supabase client that records every
// call. Covers: photo re-encode (EXIF/GPS gone, longest side 1600 px, JPEG),
// video checks (type, 50 MB, 60 s via the probe, unreadable HEVC message),
// limits 10 shared + 5 per room, room selector only with rooms, ↑/↓, delete,
// captions as text (never HTML), unsaved changes, save order and clean-up,
// preview as guest per room, read-only. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const mod = fs.readFileSync(new URL('../host-entry-steps.js', import.meta.url), 'utf8');
const P = '11111111-1111-4111-8111-111111111111', R1 = 'aaaaaaaa-0000-4000-8000-000000000001', R2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const S1 = 'cccccccc-0000-4000-8000-000000000001', S2 = 'cccccccc-0000-4000-8000-000000000002';

// The console wiring: loaded, mounted, part of Edit/Cancel/Save, the unsaved-changes guard, property switch and language switch.
{
  const hc = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
  for (const [re, what] of [
    [/<script src="\/host-entry-steps\.js\?v=\d+"><\/script>/, 'script tag'],
    [/id="entryStepsSection" data-i18n-skip/, 'section container, never translated'],
    [/HostEntrySteps\.create\(\{[\s\S]{0,300}client: \(\) => sb, propertyId: \(\) => propertyId, rooms: \(\) => allRooms/, 'instance'],
    [/entrySteps\.dirty\(\) \|\| entrySteps\.pending\(\)/, 'unsaved-changes guard'],
    [/propertyEditor\.begin\(\);\s*entrySteps\.begin\(\);/, 'Edit'],
    [/renderRoomsCard\(\);\s*entrySteps\.reset\(\);/, 'Cancel'],
    [/await saveRoomDraft\(\) !== true\) return false;[\s\S]{0,200}await entrySteps\.save\(propertyId\)/, 'Save after rooms'],
    [/entrySteps\.afterSave\(propertyId\)/, 'reload after save'],
    [/entrySteps\.loadedFor\(\) !== data\.id\) entrySteps\.load\(data\.id\)/, 'property switch'],
    [/entrySteps\.render\(\); \} catch/, 'language switch']]) assert.match(hc, re, what);
  console.log('  ✓ host console wiring (script, section, Edit/Cancel/Save, guard, switch, language)');
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let passes = 0;
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>:root{--border:#ccd;--white:#fff;--ink-soft:#667}</style></head><body><div id="entryStepsSection"></div></body></html>`);
    await page.addScriptTag({ content: mod });
    await page.evaluate(({ P, R1, R2, S1, S2 }) => {
      window.calls = []; window.failInsert = false; window.zeroUpdate = false;
      window.db = [
        { id: S1, property_id: P, room_id: null, position: 1, media_type: 'photo', media_path: `${P}/${S1}.jpg`, poster_path: null, caption_it: '<img src=x onerror=alert(1)>Cancello', caption_en: 'Gate' },
        { id: S2, property_id: P, room_id: R1, position: 1, media_type: 'video', media_path: `${P}/${S2}.mp4`, poster_path: `${P}/${S2}-poster.jpg`, caption_it: 'Porta Camera Blu', caption_en: 'Blue room door' }];
      const q = (table) => {
        const st = { table, op: 'select', filters: [] };
        const chain = {
          select() { return chain; }, eq(k, v) { st.filters.push([k, v]); return chain; }, in(k, v) { st.filters.push([k, v]); return chain; },
          order() { return chain; },
          delete() { st.op = 'delete'; return chain; }, update(p) { st.op = 'update'; st.patch = p; return chain; }, insert(r) { st.op = 'insert'; st.row = r; return chain; },
          then(res, rej) {
            calls.push({ kind: 'db', op: st.op, table, filters: st.filters, patch: st.patch, row: st.row });
            let out = { data: [], error: null };
            if (st.op === 'select') out.data = db.map(x => ({ ...x }));
            if (st.op === 'delete') { const ids = st.filters[0][1]; out.data = ids.map(id => ({ id })); db = db.filter(x => !ids.includes(x.id)); }
            if (st.op === 'update') { if (zeroUpdate) out.data = []; else { const row = db.find(x => x.id === st.filters[0][1]); if (row) Object.assign(row, st.patch); out.data = [{ id: st.filters[0][1] }]; } }
            if (st.op === 'insert') { if (failInsert) out = { data: null, error: { message: 'entry_steps_limit_shared' } }; else { out.data = [{ id: st.row.id }]; db.push(st.row); } }
            return Promise.resolve(out).then(res, rej);
          } };
        return chain;
      };
      window.fakeClient = { from: q, storage: { from: bucket => ({
        createSignedUrl: async (path) => { calls.push({ kind: 'sign', bucket, path }); return { data: { signedUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }, error: null }; },
        upload: async (path, file, o) => { calls.push({ kind: 'upload', bucket, path, type: o.contentType, size: file.size, upsert: o.upsert }); return { error: null }; },
        remove: async (paths) => { calls.push({ kind: 'remove', bucket, paths }); return { error: null }; } }) } };
      window.roomsList = [{ id: R1, name: 'Camera Blu' }, { id: R2, name: 'Camera Rossa' }];
      window.lang = 'it'; window.editable = true; let n = 0;
      window.probe = async f => { if (f.name === 'hevc.mov') throw new Error('decode'); return { duration: f.name === 'long.mp4' ? 61 : 12, poster: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }) }; };
      window.steps = HostEntrySteps.create({ container: document.getElementById('entryStepsSection'), lang: () => lang, canEdit: () => editable,
        client: () => fakeClient, propertyId: () => P, rooms: () => roomsList, probeVideo: f => probe(f), uuid: () => 'dddddddd-0000-4000-8000-' + String(++n).padStart(12, '0') });
    }, { P, R1, R2, S1, S2 });
    const ok = async (name, fn) => { await fn(); passes++; console.log(`  ✓ ${width}px ${name}`); };
    const state = () => page.evaluate(() => steps._state());
    const status = () => page.locator('[data-steps-status]').textContent();

    await ok('view mode lists the saved steps by group; captions are text, never HTML', async () => {
      await page.evaluate(P => steps.load(P), P);
      assert.equal(await page.locator('[data-step]').count(), 2);
      assert.equal(await page.locator('#entryStepsSection img[src="x"]').count(), 0, 'no injected image');
      assert.match(await page.locator(`[data-step="${S1}"]`).textContent(), /<img src=x onerror=alert\(1\)>Cancello/, 'shown literally');
      assert.equal(await page.locator('[data-steps-group="shared"]').count(), 1); assert.match(await page.locator(`[data-steps-group="${R1}"]`).textContent(), /Camera Blu/);
      assert.equal(await page.locator('[data-steps-file]').count(), 0, 'no add buttons in view mode');
      assert.ok(await page.locator('[data-steps-privacy]').textContent().then(t => /Non fotografare il codice/.test(t)));
      const signs = await page.evaluate(() => calls.filter(c => c.kind === 'sign').map(c => c.bucket));
      assert.ok(signs.length >= 2 && signs.every(b => b === 'entry-media'), 'previews come from the private bucket');
    });

    await ok('a geotagged photo is re-encoded: JPEG, longest side 1600 px, no EXIF/GPS left', async () => {
      await page.evaluate(() => steps.begin());
      const bytes = await page.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 3000; c.height = 2000; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 3000, 2000); g.fillStyle = '#fff'; g.fillRect(100, 100, 400, 300);
        const jpg = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
        // APP1 «Exif» with a TIFF header and a GPSInfo (0x8825) pointer, inserted after SOI.
        const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 1, 0, 2, 0, 2, 0, 0, 0, 2, 0x4e, 0, 0, 0, 0, 0, 0, 0];
        const payload = [...new TextEncoder().encode('Exif'), 0, 0, ...tiff, ...new TextEncoder().encode('GPS 41.9N 12.5E')];
        const len = payload.length + 2;
        return [jpg[0], jpg[1], 0xff, 0xe1, len >> 8, len & 255, ...payload, ...jpg.slice(2)];
      });
      assert.ok(Buffer.from(bytes).includes('Exif') && Buffer.from(bytes).includes('GPS'), 'fixture really carries EXIF/GPS');
      await page.locator('[data-steps-file="gallery"]').setInputFiles({ name: 'gate.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(bytes) });
      await page.waitForFunction(() => steps._state().draft.length === 3 && !steps.pending());
      const out = await page.evaluate(async () => {
        await steps.save(); const up = calls.filter(c => c.kind === 'upload').at(-1);
        return up;
      });
      assert.equal(out.type, 'image/jpeg'); assert.equal(out.upsert, false);
      assert.match(out.path, new RegExp(`^${P}/dddddddd-0000-4000-8000-000000000001\\.jpg$`), 'fixed path {property}/{step}.jpg');
      // Inspect the very bytes uploaded: re-run the encoder on the same input in the page.
      const info = await page.evaluate(async b => {
        const blob = await HostEntrySteps.reencodePhoto(new Blob([new Uint8Array(b)], { type: 'image/jpeg' }));
        const u8 = new Uint8Array(await blob.arrayBuffer()); const img = new Image(); img.src = URL.createObjectURL(blob); await img.decode();
        let app1 = false; for (let i = 0; i < u8.length - 1; i++) if (u8[i] === 0xff && u8[i + 1] === 0xe1) { app1 = true; break; }
        return { type: blob.type, w: img.naturalWidth, h: img.naturalHeight, exif: new TextDecoder('latin1').decode(u8).includes('Exif'), gps: new TextDecoder('latin1').decode(u8).includes('GPS 41.9N'), app1 };
      }, bytes);
      assert.deepEqual(info, { type: 'image/jpeg', w: 1600, h: 1067, exif: false, gps: false, app1: false });
      await page.evaluate(P => steps.afterSave(P), P);
    });

    await ok('videos: MP4/MOV only, 50 MB, 60 s, unreadable video explained for the phone in hand, in the current language', async () => {
      await page.evaluate(() => steps.begin());
      const tryAdd = f => page.evaluate(async f => { await steps.addFiles([new File([new Uint8Array(4)], f.name, { type: f.type })].map(x => f.size ? Object.defineProperty(x, 'size', { value: f.size }) : x), null); return document.querySelector('[data-steps-status]').textContent; }, f);
      assert.match(await tryAdd({ name: 'clip.webm', type: 'video/webm' }), /Formato non supportato/);
      assert.match(await tryAdd({ name: 'big.mp4', type: 'video/mp4', size: 51 * 1024 * 1024 }), /massimo 50 MB/);
      assert.match(await tryAdd({ name: 'long.mp4', type: 'video/mp4' }), /massimo 60 secondi/);
      assert.match(await tryAdd({ name: 'hevc.mov', type: 'video/quicktime' }), /non riesce ad aprire questo video.*\(codice: decode\)/);
      // The message follows a later language switch (the console starts in IT, then applies the host's language).
      assert.match(await page.evaluate(() => { lang = 'en'; steps.render(); return document.querySelector('[data-steps-status]').textContent; }), /^This phone or browser cannot open this video\..*\(code: decode\)$/);
      await page.evaluate(() => { lang = 'it'; steps.render(); });
      // Advice for the phone in hand: iPhone format setting only on iPhone; Android gets gallery/HEVC advice.
      const advice = await page.evaluate(() => ({
        ios: HostEntrySteps.unreadableVideo('decode', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'),
        android: HostEntrySteps.unreadableVideo('timeout', 'Mozilla/5.0 (Linux; Android 15; SM-S921B) Chrome/131'),
        other: HostEntrySteps.unreadableVideo('weird', 'Mozilla/5.0 (X11; Linux x86_64)') }));
      assert.match(advice.ios.en, /On iPhone: Settings → Camera → Formats/); assert.match(advice.ios.it, /Più compatibile/);
      assert.doesNotMatch(advice.android.en, /iPhone/); assert.match(advice.android.en, /did not load in time.*High efficiency video.*\(code: timeout\)/);
      assert.doesNotMatch(advice.android.it, /iPhone/); assert.match(advice.android.it, /Scegli dalla galleria/);
      assert.doesNotMatch(advice.other.en, /iPhone|Android/); assert.match(advice.other.en, /\(code: decode\)$/, 'unknown reasons are reported as decode');
      assert.match(await tryAdd({ name: 'ok.mov', type: 'video/quicktime' }), /Passaggio pronto/);
      const s = (await state()).draft.find(x => x.media_type === 'video' && x.isNew);
      assert.ok(s, 'a 12 s MOV is accepted');
    });

    await ok('real probe: a recording whose length reads as Infinity (Chrome/Android) still yields its real duration', async () => {
      const r = await page.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 64; c.height = 64; const g = c.getContext('2d');
        const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' }); const parts = [];
        rec.ondataavailable = e => parts.push(e.data);
        const stopped = new Promise(res => (rec.onstop = res)); rec.start();
        const t0 = performance.now(); while (performance.now() - t0 < 1200) { g.fillStyle = `hsl(${(performance.now() / 5) % 360},60%,50%)`; g.fillRect(0, 0, 64, 64); await new Promise(r => setTimeout(r, 40)); }
        rec.stop(); await stopped;
        const blob = new Blob(parts, { type: 'video/webm' });
        // Reproduce the Android behaviour: the reported length is Infinity until the
        // element is asked to seek past the end (then durationchange gives the real one).
        const P = HTMLMediaElement.prototype, dur = Object.getOwnPropertyDescriptor(P, 'duration'), cur = Object.getOwnPropertyDescriptor(P, 'currentTime');
        const hidden = new WeakSet();
        Object.defineProperty(P, 'duration', { configurable: true, get() { return hidden.has(this) ? dur.get.call(this) : Infinity; } });
        Object.defineProperty(P, 'currentTime', { configurable: true, get() { return cur.get.call(this); }, set(v) { if (v > 1e6 && !hidden.has(this)) { hidden.add(this); setTimeout(() => this.dispatchEvent(new Event('durationchange')), 30); } cur.set.call(this, Math.min(v, 1e6)); } });
        let raw, info;
        try {
          raw = await new Promise(res => { const v = document.createElement('video'); v.onloadedmetadata = () => res(v.duration); v.src = URL.createObjectURL(blob); });
          info = await HostEntrySteps.probeVideo(blob);
        } finally { Object.defineProperty(P, 'duration', dur); Object.defineProperty(P, 'currentTime', cur); }
        return { raw: String(raw), duration: info.duration, left: document.querySelectorAll('body > video').length };
      });
      assert.equal(r.raw, 'Infinity', 'the browser first reports no length, as on Android');
      assert.ok(r.duration > 0.8 && r.duration < 3, `real length found: ${r.duration}`);
      assert.equal(r.left, 0, 'the hidden probe element is removed');
    });

    await ok('limits: 10 shared (add buttons go away), 5 per room via the selector', async () => {
      const shared = (await state()).draft.filter(x => !x.room_id).length;
      await page.evaluate(async n => { for (let i = 0; i < n; i++) { const c = document.createElement('canvas'); c.width = 4; c.height = 4; const b = await new Promise(r => c.toBlob(r, 'image/png')); await steps.addFiles([new File([b], 'p.png', { type: 'image/png' })], null); } }, 10 - shared);
      assert.equal((await state()).draft.filter(x => !x.room_id).length, 10);
      assert.equal(await page.locator('[data-steps-file]').count(), 0, 'no add buttons at 10');
      await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 4; c.height = 4; const b = await new Promise(r => c.toBlob(r, 'image/png')); await steps.addFiles([new File([b], 'p.png', { type: 'image/png' })], null); });
      assert.match(await status(), /Massimo 10 passaggi/);
      // Fill room 1 to 5 by moving shared steps into it.
      const ids = (await state()).draft.filter(x => !x.room_id).map(x => x.id);
      for (const id of ids.slice(0, 4)) await page.evaluate(([id, r]) => steps.setRoom(id, r), [id, R1]);
      assert.equal((await state()).draft.filter(x => x.room_id === R1).length, 5);
      await page.evaluate(([id, r]) => steps.setRoom(id, r), [ids[4], R1]);
      assert.match(await status(), /già 5 passaggi/); assert.equal((await state()).draft.filter(x => x.room_id === R1).length, 5);
    });

    await ok('↑/↓ reorder within a group, delete, captions single-line; unsaved changes detected and discarded', async () => {
      const sharedIds = () => state().then(s => s.draft.filter(x => !x.room_id).map(x => x.id));
      const before = await sharedIds();
      await page.locator(`[data-step="${before[1]}"] button[aria-label="Sposta su"]`).click();
      const after = await sharedIds(); assert.deepEqual(after.slice(0, 2), [before[1], before[0]]);
      await page.locator(`[data-step="${before[0]}"] input[data-caption="it"]`).fill('Riga uno');
      await page.evaluate(id => steps.setCaption(id, 'en', 'line one\nline two'), before[0]);
      assert.equal((await state()).draft.find(x => x.id === before[0]).caption_en, 'line one line two');
      await page.locator(`[data-step="${before[2]}"] button[aria-label="Elimina passaggio"]`).click();
      assert.ok(!(await sharedIds()).includes(before[2]));
      assert.equal(await page.evaluate(() => steps.dirty()), true);
      await page.evaluate(() => steps.reset());
      assert.equal(await page.evaluate(() => steps.dirty()), false); assert.equal((await state()).draft.every(x => !x.isNew), true, 'discard drops new steps');
    });

    await ok('room selector only for properties with rooms', async () => {
      await page.evaluate(() => steps.begin());
      assert.ok(await page.locator('[data-step-room]').count() > 0);
      await page.evaluate(() => { roomsList = []; steps.render(); });
      assert.equal(await page.locator('[data-step-room]').count(), 0);
      await page.evaluate(R => { roomsList = [{ id: R, name: 'Camera Blu' }]; steps.render(); }, R1);
      await page.evaluate(() => steps.reset());
    });

    await ok('save order: delete, then update, then upload + insert; a failed insert removes its uploads; a 0-row update is an error', async () => {
      await page.evaluate(() => { calls.length = 0; steps.begin(); });
      await page.evaluate(id => steps.remove(id), S1);
      await page.evaluate(id => steps.setCaption(id, 'it', 'Porta blu, secondo piano'), S2);
      await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 8; c.height = 8; const b = await new Promise(r => c.toBlob(r, 'image/png')); await steps.addFiles([new File([b], 'p.png', { type: 'image/png' })], null); });
      await page.evaluate(() => steps.save());
      const seq = await page.evaluate(() => calls.filter(c => c.kind !== 'sign').map(c => c.kind === 'db' ? c.op : c.kind));
      // Deletes first (they free the limits), then updates (captions, and positions renumbered after the delete), then upload + insert.
      assert.equal(seq[0], 'delete'); assert.ok(seq.slice(1, -2).length >= 1 && seq.slice(1, -2).every(x => x === 'update'), seq.join(','));
      assert.deepEqual(seq.slice(-2), ['upload', 'insert']);
      const upd = await page.evaluate(() => calls.filter(c => c.op === 'update').map(c => c.patch));
      assert.ok(upd.some(p => p.caption_it === 'Porta blu, secondo piano'), 'caption saved');
      assert.ok(upd.some(p => p.position === 1 && !p.room_id), 'the remaining shared step moved up to position 1');
      await page.evaluate(P => steps.afterSave(P), P);
      // Failed insert → uploaded file removed.
      await page.evaluate(async () => { calls.length = 0; failInsert = true; steps.begin(); const c = document.createElement('canvas'); c.width = 8; c.height = 8; const b = await new Promise(r => c.toBlob(r, 'image/png')); await steps.addFiles([new File([b], 'p.png', { type: 'image/png' })], null); });
      const err = await page.evaluate(() => steps.save().then(() => null, e => e.message));
      assert.match(err, /Limite di passaggi/);
      const rm = await page.evaluate(() => calls.find(c => c.kind === 'remove'));
      assert.ok(rm && rm.bucket === 'entry-media' && rm.paths.length === 1, 'orphan upload removed');
      await page.evaluate(() => { failInsert = false; zeroUpdate = true; steps.reset(); steps.begin(); });
      const S = (await state()).draft[0].id;
      await page.evaluate(id => steps.setCaption(id, 'it', 'cambio'), S);
      assert.match(await page.evaluate(() => steps.save().then(() => null, e => e.message)), /non consentita/);
      await page.evaluate(() => { zeroUpdate = false; steps.reset(); });
    });

    await ok('preview as guest: shared steps, plus the chosen room only; captions as text', async () => {
      await page.evaluate(P => steps.load(P), P);
      await page.locator('[data-steps-preview]').click();
      const dlg = page.getByRole('dialog', { name: 'Anteprima come ospite' }); await dlg.waitFor();
      const shared = await dlg.locator('[data-preview-step]').count();
      await dlg.locator('[data-preview-room]').selectOption(R1);
      const dlg2 = page.getByRole('dialog', { name: 'Anteprima come ospite' }); await dlg2.waitFor();
      assert.equal(await dlg2.locator('[data-preview-step]').count(), shared + 1, 'room steps added after the shared ones');
      assert.match(await dlg2.locator('[data-preview-step]').last().textContent(), /Porta blu, secondo piano/);
      const video = dlg2.locator('video');
      assert.equal(await video.getAttribute('preload'), 'none'); assert.equal(await video.getAttribute('playsinline'), '');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'fits the screen');
      await page.keyboard.press('Escape'); assert.equal(await page.locator('#entryStepsPreview').count(), 0);
    });

    await ok('read-only (admin view or expired account): no add, no edit', async () => {
      await page.evaluate(() => { editable = false; steps.begin(); });
      assert.equal(await page.locator('[data-steps-file]').count(), 0);
      const before = (await state()).draft.length;
      await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 4; c.height = 4; const b = await new Promise(r => c.toBlob(r, 'image/png')); await steps.addFiles([new File([b], 'p.png', { type: 'image/png' })], null); });
      assert.equal((await state()).draft.length, before);
      await page.evaluate(() => { editable = true; steps.reset(); });
    });
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
  }
} finally { await browser.close(); }
console.log(`PASS round78 host steps (browser): ${passes} checks at 390/1280 — EXIF/GPS stripped at 1600 px, video rules, limits, rooms, reorder/delete/captions, unsaved changes, save order and clean-up, preview per room, read-only`);
