// Round 85 Phase 3 — host console, IT/EN at 390 and 1280: the REAL renderCheckins
// shows «Esito da verificare» on a group whose send is uncertain, with
// «Risulta inviato sul portale» / «Non risulta: invia di nuovo» and without
// «Segna inviato»; the REAL resolveUncertainSend asks for confirmation and calls
// resolve_uncertain with exactly that group's guests; the REAL refusal messages
// (send_in_progress, send_uncertain, already_filed) in both languages; the export
// filter keeps uncertain guests out of new files and sends. Fictional data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../host-console.html', import.meta.url), 'utf8');
function fn(name) { let a = html.indexOf('function ' + name + '('); assert.ok(a >= 0, name); if (html.slice(a - 6, a) === 'async ') a -= 6; return html.slice(a, html.indexOf('\n}\n', a) + 2); }
const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
assert.match(html, /const isFiled = c => \['filed', 'filing', 'uncertain'\]\.includes\(c\.alloggiati_status\);/, 'uncertain guests never in a new file/send');
const P = '11111111-1111-4111-8111-111111111111';
const guest = (id, booking, status, extra = {}) => ({ id, property_id: P, booking_code: booking, guest_type: 'head', surname: 'ROSSI', name: 'ANNA', arrival_date: '2026-12-14', departure_date: '2026-12-16',
  alloggiati_status: status, is_test: false, submitted_at: '2026-12-13T10:00:00Z', ...extra });
const fixtures = [guest('aaaaaaaa-0000-4000-8000-000000000001', 'BK-UNC', 'uncertain'), guest('aaaaaaaa-0000-4000-8000-000000000002', 'BK-UNC', 'uncertain', { guest_type: 'member', name: 'LUCA' }),
  guest('bbbbbbbb-0000-4000-8000-000000000001', 'BK-PEN', 'pending'), guest('cccccccc-0000-4000-8000-000000000001', 'BK-FIL', 'filed', { filed_at: '2026-12-13T12:00:00Z' })];
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
let runs = 0;
try {
  for (const width of [390, 1280]) for (const lang of ['it', 'en']) {
    const page = await browser.newPage({ viewport: { width, height: 900 } }); const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('dialog', d => d.accept());
    await page.setContent(`<html><head><style>${styles}</style></head><body><div class="panel active" id="panel-checkins"><div class="table-wrap"><table><tbody id="checkinTable"></tbody></table></div><span id="checkinCount"></span></div></body></html>`);
    await page.addScriptTag({ content: `
      var hostLang = ${JSON.stringify(lang)}; var propertyId = '${P}'; var propertyData = { id: '${P}', entry_checkin_required: false };
      var allCheckins = ${JSON.stringify(fixtures)}; var apiCalls = []; var toasts = []; var reloads = 0;
      function h(k) { return k; } function toast(m) { toasts.push(m); } function track() {} function paintNavBadges() {}
      async function loadAllData() { reloads++; }
      async function _alloggiatiApi(action, body) { apiCalls.push({ action, body }); return { ok: true, updated: body.checkin_ids.length }; }
      function _isLateRow() { return false; } function _lateFilingButton() { return ''; } function entryReleaseControls() { return ''; }
      function _autofileChip() { return ''; } function autofileStatusChip() { return ''; } function _partyChip() { return ''; } function partySizeChip() { return ''; }
      function residenceChip() { return ''; } function _residenceChip() { return ''; } function invoiceChip() { return ''; }
      ${fn('_sendRefusalMessage')}
      ${fn('resolveUncertainSend')}
      ${fn('renderCheckins')}
    ` });
    // Fill any helper renderCheckins needs that this harness did not define (render-only no-ops).
    let rendered = false;
    for (let i = 0; i < 40 && !rendered; i++) {
      const err = await page.evaluate(() => { try { renderCheckins(); return null; } catch (e) { return String(e); } });
      if (!err) { rendered = true; break; }
      const m = /ReferenceError: (\w+) is not defined/.exec(err);
      assert.ok(m, 'unexpected render error: ' + err);
      await page.addScriptTag({ content: `function ${m[1]}() { return ''; }` });
    }
    assert.ok(rendered, 'renderCheckins rendered');
    if (process.env.R85_SHOT) await page.screenshot({ path: `${process.env.R85_SHOT}/uncertain-${lang}-${width}.png`, fullPage: true });
    const it = lang === 'it';
    const pills = await page.locator('[data-uncertain-pill]').allTextContents();
    assert.deepEqual(pills, [it ? '⏳ Esito da verificare' : '⏳ Result to confirm'], 'one uncertain group');
    assert.equal(await page.locator('[data-uncertain-row]').count(), 2, 'both guests flagged');
    const unc = page.locator('tr.checkin-group-header', { has: page.locator('[data-uncertain-pill]') });
    assert.equal(await unc.locator('[data-guide="checkin-markfiled-btn"]').count(), 0, 'no «Segna inviato» shortcut while uncertain');
    assert.equal(await unc.locator('[data-uncertain-filed]').textContent(), it ? '✓ Risulta inviato sul portale' : '✓ Shows as sent on the portal');
    assert.equal(await unc.locator('[data-uncertain-resend]').textContent(), it ? 'Non risulta: invia di nuovo' : 'Not there: send again');
    assert.equal(await page.locator('[data-uncertain-filed]').count(), 1, 'buttons only on the uncertain group');
    await unc.locator('[data-uncertain-filed]').click();
    await page.waitForFunction(() => reloads > 0);
    const calls = await page.evaluate(() => apiCalls);
    assert.deepEqual(calls, [{ action: 'resolve_uncertain', body: { property_id: P, checkin_ids: ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002'], outcome: 'filed' } }]);
    const msgs = await page.evaluate(l => ['send_in_progress', 'send_uncertain', 'already_filed', 'other'].map(c => _sendRefusalMessage({ error_code: c, rows: [2] }, l === 'it')), lang);
    if (it) { assert.match(msgs[0], /Invio già in corso per questi ospiti \(righe 2\): attendi l'esito/); assert.match(msgs[1], /esito da verificare/); assert.match(msgs[2], /già inviati ad Alloggiati/); }
    else { assert.match(msgs[0], /already in progress \(rows 2\): wait for its result/); assert.match(msgs[1], /waiting for confirmation/); assert.match(msgs[2], /already filed/); }
    assert.equal(msgs[3], null);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no horizontal scroll ${width}`);
    assert.deepEqual(errors, []); runs++; await page.close();
  }
} finally { await browser.close(); }
// The send path shows these messages for refusals that arrive as errors (HTTP 409).
assert.match(html, /const refusal = _sendRefusalMessage\(e && e\.body, it\);/); assert.match(html, /err\.body = json;/);
const guides = fs.readFileSync(new URL('../host-guides.js', import.meta.url), 'utf8');
assert.match(guides, /Cosa vuol dire «Esito da verificare»\?/); assert.match(guides, /What does “Result to confirm” mean\?/);
console.log(`PASS round85 uncertain send (browser): ${runs} runs (390/1280 × IT/EN) — pill and both buttons on the uncertain group only, no «Segna inviato», resolve call with the group's guests, refusal messages IT/EN, uncertain guests never re-exported, guide entry`);
