// Round 81 — Ops «Turismatica reminder» box (admin-turismatica.js) at 390/1440 with
// the real admin translator (IT default, EN toggle) and a fictional admin API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let passes = 0;
try {
  for (const width of [390, 1440]) for (const lang of ['it', 'en']) {
    const page = await browser.newPage({ viewport: { width, height: 900 } }); const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="content"></div></body></html>');
    for (const f of ['admin-i18n-dict.js', 'admin-i18n.js', 'admin-turismatica.js']) await page.addScriptTag({ content: read(f) });
    await page.evaluate(lang => {
      window.sb = { auth: { getSession: async () => ({ data: { session: { access_token: 'fictional' } } }) } };
      window.calls = [];
      window.fetch = async (url, init) => { const b = JSON.parse(init.body); calls.push(b);
        const body = b.action === 'turismatica_reminder_read' ? { properties: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Test', language: 'it', last_month: null }, { id: '22222222-2222-4222-8222-222222222222', name: 'Ostello Fittizio', language: 'it', last_month: '2026-11-01' }] } : { sent: 1, month: '2026-11-01' };
        return new Response(JSON.stringify(body), { status: 200 }); };
      AdminI18n.start && AdminI18n.start(); AdminI18n.setLang(lang);
      document.getElementById('content').innerHTML = AdminTurismatica.html();
      return AdminTurismatica.load();
    }, lang);
    await page.waitForTimeout(150);
    const text = await page.locator('#turismaticaBox').innerText();
    for (const s of lang === 'it' ? ['Promemoria Turismatica (Umbria)', 'Ultimo promemoria', 'mai', 'Invia prova'] : ['Turismatica reminder (Umbria)', 'Last reminder', 'never', 'Send test']) assert.ok(text.includes(s), `${width} ${lang}: ${s}`);
    for (const v of ['Test', 'Ostello Fittizio', '2026-11']) assert.ok(text.includes(v), 'value kept: ' + v);
    await page.locator('[data-turismatica-test="11111111-1111-4111-8111-111111111111"]').click();
    await page.waitForFunction(() => /inviato|sent to/.test(document.getElementById('turismaticaMsg').textContent));
    assert.deepEqual(await page.evaluate(() => calls.map(c => [c.action, c.property_id || null])), [['turismatica_reminder_read', null], ['turismatica_reminder_test', '11111111-1111-4111-8111-111111111111']], 'one property only');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []); passes++; console.log(`  ✓ ${width}px ${lang}`); await page.close();
  }
} finally { await browser.close(); }
console.log(`PASS round81 admin Turismatica box: ${passes} runs (390/1440 × IT/EN) — properties, last month, test to one property`);
