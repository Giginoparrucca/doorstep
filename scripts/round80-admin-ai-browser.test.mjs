// Round 80 Phase 3 — the Ops «AI models» box (admin-ai-models.js) in Chromium at
// 390/1440 with the real admin translator (IT default, EN toggle) and a
// fictional admin API. Values (model ids, dates, codes) are never translated;
// failures stand out; the test button reports the count.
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
    await page.addScriptTag({ content: read('admin-i18n-dict.js') });
    await page.addScriptTag({ content: read('admin-i18n.js') });
    await page.addScriptTag({ content: read('admin-ai-models.js') });
    await page.evaluate(lang => {
      window.sb = { auth: { getSession: async () => ({ data: { session: { access_token: 'fictional' } } }) } };
      window.apiCalls = [];
      window.fetch = async (url, init) => { const b = JSON.parse(init.body); apiCalls.push(b.action);
        const body = b.action === 'ai_models_read' ? { primary: 'claude-sonnet-5-5', backup: 'claude-opus-5-5', models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', retires: '2027-03-01', role: 'primary' }, { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', retires: null, role: 'backup' }],
          events: [{ kind: 'backup_used', model: 'claude-sonnet-5-5', reason: 'model_not_found', emailed: true, created_at: '2026-12-02T09:00:00Z' }, { kind: 'check_ok', model: 'claude-opus-5-5', reason: null, emailed: false, created_at: '2026-12-02T04:00:00Z' }] } : { sent: 1, tried: 1 };
        return new Response(JSON.stringify(body), { status: 200 }); };
      AdminI18n.start && AdminI18n.start(); AdminI18n.setLang(lang);
      document.getElementById('content').innerHTML = AdminAiModels.html();
      return AdminAiModels.load();
    }, lang);
    await page.waitForTimeout(150);
    const text = await page.locator('#aiModelsBox').innerText();
    if (lang === 'it') {
      for (const s of ['Modelli AI', 'Modello principale', 'Modello di riserva', 'Ritiro il', 'Modello di riserva usato', 'Controllo giornaliero OK', 'Inviata', 'Invia un’email di prova degli avvisi']) assert.ok(text.includes(s), `${width} it: ${s}`);
      assert.ok(!/Main model|Backup model used|Send a test alert/.test(text), 'no English left');
    } else for (const s of ['AI models', 'Main model', 'Backup model', 'Retires on', 'Backup model used', 'Daily check OK', 'Emailed']) assert.ok(text.includes(s), `${width} en: ${s}`);
    for (const v of ['claude-sonnet-5-5', 'claude-opus-5-5', '2027-03-01', 'model_not_found']) assert.ok(text.includes(v), 'value kept as is: ' + v);
    assert.match(await page.locator('[data-ai-event="backup_used"] td:nth-child(2) span').getAttribute('style'), /b03939/, 'a backup use stands out');
    await page.locator('#aiModelsTest').click();
    await page.waitForFunction(() => /1/.test(document.getElementById('aiModelsMsg').textContent));
    assert.deepEqual(await page.evaluate(() => apiCalls), ['ai_models_read', 'ai_models_test_alert']);
    assert.match(await page.locator('#aiModelsMsg').innerText(), lang === 'it' ? /Email di prova inviata agli indirizzi admin: 1/ : /Test email sent to the admin addresses: 1/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no overflow at ' + width);
    assert.deepEqual(errors, []); passes++; console.log(`  ✓ ${width}px ${lang}`); await page.close();
  }
} finally { await browser.close(); }
console.log(`PASS round80 admin AI models box: ${passes} runs (390/1440 × IT/EN) — models, retirement date, events, failures highlighted, test email count; values never translated`);
