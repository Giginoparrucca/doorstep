// Actual host form, router, save/restore functions and photo editor; fictional transport only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES?process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES+'/playwright':'playwright');
const html=fs.readFileSync(new URL('../host-console.html',import.meta.url),'utf8');
function fn(name){let a=html.indexOf('function '+name+'(');assert.ok(a>=0,name);if(html.slice(a-6,a)==='async ')a-=6;return html.slice(a,html.indexOf('\n}\n',a)+2);}
const markup=html.slice(html.indexOf('<div class="panel" id="panel-property"'),html.indexOf('<div class="panel" id="panel-rules"'));
const styles=[...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join('\n');
const out=process.env.PROPERTY_TEST_OUTPUT_DIR||path.join(os.tmpdir(),'welcomebnb-property-qa');fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
try {for(const width of [390,1280])for(const lang of ['it','en']){
 const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
 page.on('pageerror',e=>errors.push(String(e)));
 await page.route('**/*',route=>route.abort());
 await page.route('https://round57.example.invalid/',route=>route.fulfill({body:'<!doctype html><html><body></body></html>',contentType:'text/html'}));await page.goto('https://round57.example.invalid/'); // No production transport or real image requests.
 await page.setContent('<html><head><style>'+styles+'</style></head><body style="display:block;padding:16px"><div id="sidebar"></div><div id="sidebarOverlay"></div><div id="propSwitcher"></div><h1 id="panelTitle"></h1><p id="panelSubtitle"></p><div id="sidebarUserName"></div><div id="sidebarAvatar"></div>'+markup+'</body></html>');
 for(const src of ['lib/tax-date-rates.js','lib/cover-layout.js','host-unsaved-changes.js','host-property-editor.js','host-entry-steps.js'])await page.addScriptTag({path:new URL('../'+src,import.meta.url).pathname});
 const ht=html.slice(html.indexOf('const HT ='),html.indexOf('\nfunction h('));
 const declaration=html.slice(html.indexOf('const propertyEditor ='),html.indexOf('function startPropertyEdit('));
 const funcs=['h','_i18nHydrateField','_i18nRenderPill','_i18nSetLang','_i18nCollect','_numOrNull','fillPropertyForm','_setPropertyEditControls','startPropertyEdit','cancelPropertyEdit','savePropertyEdit','saveProperty','startSettingsEdit','cancelSettingsEdit','saveSettingsEdit','_setSettingsEditControls','showPanel','switchProperty','handleCoverUpload','chooseCoverPhoto','_taxCfgRulesForSave','_taxCfgHydratePeriods','_taxCfgValidatePeriods','_taxCfgRenderPeriods','addTaxRatePeriod','removeTaxRatePeriod','_taxCfgOnPeriodInput'].concat(['entryUiEnabled','validateEntrySetup','renderEntryContentReview','setupEntryContentReview','onToggleEntryCheckinRequired','onToggleEntryReleaseTime']).map(fn).join('\n');
 await page.addScriptTag({content:`
 var allRooms=[];var _regionalExportController=null,settingsEditMode=false,rulesEditMode=false,recosEditMode=false;
 var APP_CONFIG={entryReleaseUiEnabled:true};var hostLang=${JSON.stringify(lang)},propertyId='p1',propertyData={id:'p1',name:'Fictional farmhouse',city:'Roma',region:'Lazio',property_type:'villa',host_names:'Sample host',hero_image_url:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="400" height="600" fill="#9d572e"/><rect x="400" width="400" height="600" fill="#83a880"/><rect x="800" width="400" height="600" fill="#6f94b5"/></svg>'),hero_image_layout:{zoom:1.2,x:40,y:60},welcome_message_it:'Benvenuti',welcome_message_en:'Welcome'},allProperties=[],propertyEditMode=false,_taxRulesDraft=[],_taxRatePeriodsDraft=[],_taxDeclaredDraft=[],IS_ADMIN_VIEW=false,_adminEditEnabled=false;
 allProperties=[propertyData,{id:'p2',name:'Second fixture',property_type:'apartment'}];
 window.writes=[];window.uploads=[];window.failSave=false;window.failUpload=false;window.zeroRows=false;window.saveDelay=0;window.notices=[];
 const sb={from(table){let update,id;const q={update(v){update=v;return q;},insert(v){update=v;id=v.id;return q;},eq(k,v){if(k==='id')id=v;return q;},select(){return q;},async single(){await new Promise(r=>setTimeout(r,window.saveDelay));writes.push({table,id,update});window.roomAttempts=(window.roomAttempts||0)+1;return {data:window.zeroRoomRows?null:{id,...update},error:window.failRoomAt===window.roomAttempts?{message:'Room fixture failed'}:null};},async maybeSingle(){await new Promise(r=>setTimeout(r,window.saveDelay));writes.push({table,id,update});return {data:window.zeroRows?null:{id},error:window.failSave?{message:'Fixture save failed'}:null};}};return q;},storage:{from(){return {async upload(path,file){uploads.push({path,type:file.type});return {error:window.failUpload?{message:'Fixture storage failed'}:null};},getPublicUrl(path){return {data:{publicUrl:'https://images.example.invalid/'+path}};}};}}};
 const IT_REGIONS=['Lazio'];function _populatePropRegionOptions(){document.getElementById('propRegion').innerHTML='<option value=""></option><option value="Lazio">Lazio</option>';}function regionFromCity(){return '';}
 function refreshPayTouristLink(){}function onToggleRotatingLockbox(){}function renderIcalFeeds(){}function renderIcalExportCard(){}function loadAlloggiatiCard(){}function renderTaxConfigPanel(){}function renderDismissedList(){}function renderPropertySwitcher(){}function collectIcalFeeds(){return [];}function toast(msg){notices.push(msg);}function track(){}function panelSection(){return 'prop';}function _paintSidebarActive(){}function _renderSectionTabs(){}function _writeLastTab(){}function _writeLastSection(){}function trackPanelSwitch(){}function setHostLang(v){hostLang=v;}function refreshChatBadge(){}async function loadPropertyData(){}function setConsoleReadOnly(){}
 const titles={property:['Property',''],settings:['Settings','']};
 ${ht}\n${html.slice(html.indexOf('const ROOMS_LIMIT ='),html.indexOf('// Dashboard shortcut for syncing calendars.'))}\n${declaration}\n${funcs}
 fillPropertyForm(propertyData);document.getElementById('panel-property').classList.add('active');
 document.querySelectorAll('[data-h]').forEach(el=>{el.textContent=h(el.dataset.h);});
 `});
 assert.deepEqual(errors,[], 'fixture scripts load');
 const visible=async id=>page.locator('#panel-'+id).evaluate(el=>el.classList.contains('active'));
 const dirty=()=>page.evaluate(()=>propertyEditor.dirty());
 const openEdit=async()=>{await page.evaluate(()=>showPanel('property'));await page.locator('#propertyEditBtn').click();};
 const navigate=()=>page.evaluate(()=>{void showPanel('settings');});
 const choose=async choice=>{await page.locator('dialog [data-choice="'+choice+'"]').click();await page.waitForFunction(()=>!document.querySelector('dialog'));};
 await page.locator('#propertyEditBtn').click();assert.equal(await dirty(),false);
 await page.evaluate(()=>_i18nSetLang('welcome_message',hostLang==='it'?'en':'it'));assert.equal(await dirty(),false,'language toggle alone stays clean');
 await page.locator('#propName').fill('Changed');assert.equal(await dirty(),true);await page.locator('#propName').fill('Fictional farmhouse');assert.equal(await dirty(),false,'reverted value is clean');
 await page.locator('#propType').selectOption('agriturismo');await navigate();await navigate();assert.equal(await page.locator('dialog').count(),1);assert.equal(await visible('property'),true);await choose('stay');assert.equal(await dirty(),true);
 await navigate();await page.keyboard.press('Escape');assert.equal(await visible('property'),true);
 await page.evaluate(()=>window.failSave=true);await navigate();await choose('save');await page.waitForFunction(()=>_propertySavePending===null);assert.equal(await visible('property'),true);assert.equal(await dirty(),true);assert.equal(await page.locator('#propType').inputValue(),'agriturismo');
 await page.evaluate(()=>{window.failSave=false;window.zeroRows=true;});await navigate();await choose('save');await page.waitForFunction(()=>_propertySavePending===null);assert.equal(await visible('property'),true);assert.equal(await dirty(),true);
 await page.evaluate(()=>{window.zeroRows=false;window.saveDelay=100;});await navigate();await choose('save');await page.waitForFunction(()=>document.getElementById('panel-settings').classList.contains('active'));assert.equal(await page.evaluate(()=>propertyData.property_type),'agriturismo');assert.equal(await dirty(),false);
 // Round 79: while saving (a video upload takes seconds) the Save button says so, then gets its label back.
 await page.evaluate(()=>{window.saveDelay=400;});await openEdit();await page.locator('#propName').fill('Fictional farmhouse');
 {const pending=page.evaluate(()=>savePropertyEdit());await page.waitForFunction(()=>/⏳ (Saving|Salvataggio)…/.test(document.getElementById('propertySaveBtn').textContent));
  assert.equal(await page.evaluate(()=>document.getElementById('propertySaveBtn').getAttribute('aria-busy')),'true');await pending;
  assert.equal(await page.evaluate(()=>document.getElementById('propertySaveBtn').textContent),await page.evaluate(()=>h('btn_save_property')),'label restored');
  assert.equal(await page.evaluate(()=>document.getElementById('propertySaveBtn').hasAttribute('aria-busy')),false);await page.evaluate(()=>{window.saveDelay=0;});}
 // Discard restores text + original framing, without writing.
 await openEdit();await page.locator('#propName').fill('Discard me');const count=await page.evaluate(()=>writes.length);await navigate();await choose('discard');assert.equal(await visible('settings'),true);assert.equal(await page.locator('#propName').inputValue(),'Fictional farmhouse');assert.equal(await page.evaluate(()=>writes.length),count);
 // Property switch cannot lose unsaved bilingual changes.
 await openEdit();await page.locator('#propWelcome').fill('Edited language');await page.evaluate(()=>_i18nSetLang('welcome_message',document.getElementById('propWelcome').dataset.lang==='it'?'en':'it'));assert.equal(await dirty(),true);
 await page.evaluate(()=>{void switchProperty('p2');});await choose('stay');assert.equal(await page.evaluate(()=>propertyId),'p1');
 await page.evaluate(()=>{void switchProperty('p2');});await choose('discard');await page.waitForFunction(()=>propertyId==='p2');assert.deepEqual(errors,[]);assert.equal(await page.locator('#coverPhotoPreview').isVisible(),false,'property without photo clears old image');
 await page.evaluate(()=>switchProperty('p1'));await openEdit();
 // Framing controls have real keyboard behavior and no blank edges at any zoom.
 await page.locator('#coverFrame-zoom').focus();await page.keyboard.press('ArrowRight');assert.equal(await dirty(),true);
 await page.evaluate(()=>{const x=document.getElementById('coverFrame-x');x.value=0;x.dispatchEvent(new Event('input',{bubbles:true}));});assert.match(await page.locator('#coverPhotoPreview').getAttribute('style'),/scale\(1.21\)/);
 await page.locator('#coverFrameCenter').click();assert.equal(await page.locator('#coverFrame-x').inputValue(),'50');await page.locator('#coverFrameReset').click();assert.equal(await page.locator('#coverFrame-zoom').inputValue(),'1');
 // File validation, decode failure, staged replacement and cancel.
 await page.locator('#coverPhotoInput').setInputFiles({name:'bad.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg/>')});assert.equal(await page.evaluate(()=>uploads.length),0);assert.match(await page.locator('#coverPhotoStatus').textContent(),/JPG/);
 await page.locator('#coverPhotoInput').setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('broken')});await page.waitForFunction(()=>document.getElementById('coverPhotoStatus').textContent.includes(hostLang==='it'?'Impossibile':'Cannot'));
 const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=1200;c.height=600;const g=c.getContext('2d');g.fillStyle='#8ab89d';g.fillRect(0,0,1200,600);return c.toDataURL('image/png').split(',')[1];});
 await page.route('https://images.example.invalid/**',route=>route.fulfill({body:Buffer.from(png,'base64'),contentType:'image/png'}));
 await page.locator('#coverPhotoInput').setInputFiles({name:'cover.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});await page.waitForFunction(()=>document.getElementById('coverPhotoStatus').textContent.includes(hostLang==='it'?'pronta':'ready'));assert.equal(await page.evaluate(()=>uploads.length),0,'selection does not persist');assert.match(await page.locator('#coverPhotoPreview').getAttribute('src'),/^blob:/);
 await page.locator('#propertyCancelBtn').click();assert.match(await page.locator('#coverPhotoPreview').getAttribute('src'),/^data:/);assert.equal(await page.locator('#coverFrame-zoom').inputValue(),'1.2');assert.equal(await dirty(),false);
 await openEdit();await page.locator('#coverPhotoInput').setInputFiles({name:'cover.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});await page.waitForFunction(()=>document.getElementById('coverPhotoStatus').textContent.includes(hostLang==='it'?'pronta':'ready'));
 await page.evaluate(()=>window.failUpload=true);await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);assert.equal(await dirty(),true);assert.ok((await page.evaluate(()=>notices.at(-1))).includes('Fixture storage failed'));
 await page.evaluate(()=>{window.failUpload=false;window.failSave=true;});await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);const uploadCount=await page.evaluate(()=>uploads.length);assert.equal(await dirty(),true);
 await page.evaluate(()=>{window.failSave=false;});await page.evaluate(()=>{void savePropertyEdit();void savePropertyEdit();void switchProperty('p2');});await page.waitForFunction(()=>_propertySavePending===null);assert.equal(await page.evaluate(()=>uploads.length),uploadCount,'DB retry reuses successful upload');assert.equal(await page.evaluate(()=>propertyId),'p1','cannot switch while saving');assert.equal(await dirty(),false);assert.match(await page.evaluate(()=>propertyData.hero_image_url),/^https:\/\/images.example.invalid\/covers\/p1_/);
 await openEdit();await page.locator('#propName').fill('Unsaved');const unload=await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;});assert.equal(unload,true);
 await page.evaluate(()=>{IS_ADMIN_VIEW=true;_adminEditEnabled=false;});assert.equal(await page.evaluate(()=>savePropertyEdit()),false,'read-only admin denied');await page.evaluate(()=>{IS_ADMIN_VIEW=false;cancelPropertyEdit();});
 assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),false);
 await openEdit();await page.locator('#propName').fill('Unsaved');await navigate();await page.screenshot({path:path.join(out,`save-prompt-${width}-${lang}.png`),fullPage:true});await choose('stay');await page.locator('#propertyCancelBtn').click();await openEdit();await page.locator('#coverPhotoZone').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,`cover-editor-${width}-${lang}.png`)});

 // Rooms use the actual global lifecycle and CRUD helpers with fictional transport.
 await page.locator('#propertyCancelBtn').click();
 const add=page.locator('#roomsCard [onclick="addRoom()"]');
 assert.equal(await add.isDisabled(),true,'rooms default to view mode');
 await page.evaluate(()=>addRoom());assert.equal(await page.evaluate(()=>allRooms.length),0,'view handler is guarded too');
 await openEdit();await add.click();
 assert.equal(await page.locator('.room-row').count(),1);
 assert.equal(await page.evaluate(()=>writes.filter(w=>w.table==='property_rooms').length),0,'Add stages without writing');
 assert.equal(await dirty(),true,'room additions join dirty guard');
 await page.locator('.room-name').fill('Blue room');await page.locator('.room-beds').fill('2');
 await page.locator('.room-door-code').fill('1234');await page.locator('.room-name').focus();
 await page.locator('#propertyCancelBtn').click();
 assert.equal(await page.locator('.room-row').count(),0,'Cancel discards additions');
 await openEdit();await add.click();await page.locator('.room-name').fill('Blue room');
 await page.locator('.room-beds').fill('2');await page.locator('.room-door-code').fill('1234');
 await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.locator('.room-name').isDisabled(),true,'Save returns rooms to view');
 assert.equal(await page.evaluate(()=>allRooms[0].name),'Blue room');
 assert.equal(await page.evaluate(()=>allRooms[0].beds),2);
 assert.equal(await page.evaluate(()=>allRooms[0].door_code),'1234');
 await openEdit();await page.locator('.room-name').fill('Red room');await page.locator('.room-beds').focus();
 await navigate();await choose('stay');assert.equal(await visible('property'),true,'room edits prompt before leaving');
 await page.locator('#propertyCancelBtn').click();assert.equal(await page.locator('.room-name').inputValue(),'Blue room');
 await openEdit();page.once('dialog',d=>d.accept());await page.locator('.room-row button').click();
 assert.equal(await page.locator('.room-row').count(),0);assert.equal(await page.evaluate(()=>allRooms.length),1,'Delete is staged');
 await page.locator('#propertyCancelBtn').click();assert.equal(await page.locator('.room-row').count(),1,'Cancel restores deletion');
 await openEdit();await add.click();await add.click();
 await page.evaluate(()=>{window.failRoomAt=(window.roomAttempts||0)+2;});
 await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await add.isEnabled(),true,'failed room save keeps Edit available');
 assert.equal(await page.evaluate(()=>allRooms.length),2,'acknowledged first insert retained');
 await page.evaluate(()=>{window.failRoomAt=0;});
 await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.evaluate(()=>allRooms.length),3,'retry creates only remaining room');
 assert.equal(await page.evaluate(()=>new Set(allRooms.map(r=>r.id)).size),3,'no duplicate after retry');
 await openEdit();await page.locator('.room-name').first().fill('Denied name');await page.locator('.room-beds').first().focus();
 await page.evaluate(()=>{window.zeroRoomRows=true;});await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await add.isEnabled(),true,'zero-row room response is a failed save');
 assert.equal(await page.evaluate(()=>allRooms[0].name),'Blue room');
 await page.evaluate(()=>{window.zeroRoomRows=false;});await page.locator('#propertyCancelBtn').click();
 await openEdit();
 // Replacing a room with identical visible values still changes its identity/assignments.
 await page.evaluate(()=>{roomDraft=structuredClone(allRooms);roomDraft[0].id=crypto.randomUUID();renderRoomsCard();});
 assert.equal(await page.evaluate(()=>consoleDrafts.dirty('property')),true,'same-value room replacement is dirty');
 await page.locator('#propertyCancelBtn').click();
 await openEdit();page.once('dialog',d=>d.accept());await page.locator('.room-row button').first().click();
 await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.evaluate(()=>allRooms.length),2,'Save commits soft deletion');
 assert.ok(await page.evaluate(()=>writes.some(w=>w.table==='property_rooms'&&w.update.deleted_at)));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'rooms fit mobile width');
 // Use the actual support-widget CSS and actual toast markup, including mobile rules.
 const onboarding=fs.readFileSync(new URL('../host-onboarding.js',import.meta.url),'utf8');
 const cssStart=onboarding.indexOf('  function _css() {');
 const supportCSS=onboarding.slice(cssStart,onboarding.indexOf('\n  }',cssStart)+4);
 await page.addScriptTag({content:supportCSS+`;document.head.insertAdjacentHTML('beforeend','<style>'+_css()+'</style>');`});
 await page.evaluate(()=>{document.body.insertAdjacentHTML('beforeend','<button class="obx-support-fab">? Help</button><div id="toast" class="toast show" role="status">Dettagli proprietà salvati! Property details saved!</div>');});
 await page.waitForTimeout(350);
 const geometry=await page.evaluate(()=>{const a=document.getElementById('toast').getBoundingClientRect(),b=document.querySelector('.obx-support-fab').getBoundingClientRect();return {clear:a.bottom+8<=b.top,fits:a.left>=0&&a.right<=innerWidth};});
 assert.ok(geometry.clear,'saved toast clears Help button');assert.ok(geometry.fits,'toast stays inside viewport');
 await page.screenshot({path:path.join(out,`rooms-saved-${width}-${lang}.png`)});
 console.log(`PASS ${width}px ${lang}: room View/Edit, draft add/edit/delete, Cancel, dirty navigation, Save, zero-row denial, partial failure/retry and toast/Help geometry`);
 // Actual opt-in review uses the same page-wide Save/Cancel path.
 await openEdit();await page.locator('#propEntryCheckinRequired').check();
 assert.equal(await page.locator('#entryContentReview').isVisible(),true);
 const beforeReview=await page.evaluate(()=>writes.length);
 await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.evaluate(()=>writes.length),beforeReview,'unchecked review prevents persistence');
 await page.locator('#entryContentReviewed').check();await page.locator('#propName').fill('Reviewed property');
 assert.equal(await page.locator('#entryContentReviewed').isChecked(),false,'a changed draft requires fresh review');
 await page.locator('#entryContentReviewed').check();await page.locator('#propertyCancelBtn').click();
 assert.equal(await page.locator('#propEntryCheckinRequired').isChecked(),false);assert.equal(await page.locator('#entryContentReviewed').isChecked(),false);
 await openEdit();await page.locator('#propEntryCheckinRequired').check();await page.locator('#propEntryReleaseTimeEnabled').check();
 await page.locator('#propEntryReleaseTimezone').selectOption('');await page.locator('#entryContentReviewed').check();
 await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.evaluate(()=>writes.length),beforeReview,'missing property timezone blocks a timed restriction');
 await page.locator('#propEntryReleaseTimezone').selectOption('Europe/Rome');await page.locator('#entryContentReviewed').check();
 await page.evaluate(()=>window.failSave=true);await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.evaluate(()=>propertyData.entry_checkin_required),false,'failed write preserves OFF');
 await page.evaluate(()=>window.failSave=false);await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.evaluate(()=>propertyData.entry_checkin_required),true);assert.equal(await page.evaluate(()=>propertyData.entry_release_timezone),'Europe/Rome');
 assert.equal(await page.locator('#entryContentReview').isVisible(),false);assert.equal(await page.locator('#propEntryCheckinRequired').isDisabled(),true);
 await openEdit();const beforePause=await page.evaluate(()=>writes.length);
 await page.evaluate(()=>{APP_CONFIG.entryReleaseUiEnabled=false;renderEntryContentReview();});assert.equal(await page.locator('#propEntryCheckinRequired').isDisabled(),true);
 await page.evaluate(()=>{document.getElementById('propEntryCheckinRequired').checked=false;});await page.locator('#propertySaveBtn').click();await page.waitForFunction(()=>_propertySavePending===null);
 assert.equal(await page.evaluate(()=>writes.length),beforePause,'paused UI cannot disable the secure restriction');assert.equal(await page.evaluate(()=>propertyData.entry_checkin_required),true);
 await page.locator('#propertyCancelBtn').click();await page.evaluate(()=>{APP_CONFIG.entryReleaseUiEnabled=true;renderEntryContentReview();});

 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no mobile overflow');assert.deepEqual(errors,[]);
 await page.close();console.log(`PASS ${width}px ${lang}: actual form/router save, deny/failed/zero-row save, all prompt actions, bilingual dirtiness, property switch, keyboard framing, invalid/decode/upload failures, draft/cancel/retry, save concurrency, admin denial and unload guard`);
}
 // Guest hero: actual CSS/markup and the same persisted metadata at both viewport sizes.
 const guest=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const guestStyles=[...guest.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join('\n');
 for (const width of [390,1280]) {
   const page=await browser.newPage({viewport:{width,height:700}});
   await page.setContent('<html><head><style>'+guestStyles+'</style></head><body><div class="welcome-hero"><img class="welcome-hero-img" id="heroImg" alt="Fixture"></div></body></html>');
   await page.addScriptTag({path:new URL('../lib/cover-layout.js',import.meta.url).pathname});
   await page.evaluate(async()=>{const img=document.getElementById('heroImg');img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="400" height="600" fill="#9d572e"/><rect x="400" width="400" height="600" fill="#83a880"/><rect x="800" width="400" height="600" fill="#6f94b5"/></svg>');await img.decode();});
   for(const zoom of [1,1.8,3])for(const x of [0,50,100])for(const y of [0,50,100]) {
     const cover=await page.evaluate(layout=>{const img=document.getElementById('heroImg');CoverLayout.apply(img,layout);const a=img.getBoundingClientRect(),b=img.parentElement.getBoundingClientRect();return {left:a.left<=b.left+.1,top:a.top<=b.top+.1,right:a.right>=b.right-.1,bottom:a.bottom>=b.bottom-.1};},{zoom,x,y});
     assert.ok(Object.values(cover).every(Boolean),'framing keeps every edge covered');
   }
   await page.evaluate(()=>CoverLayout.apply(document.getElementById('heroImg'),{zoom:1.8,x:30,y:70}));
   await page.screenshot({path:path.join(out,`guest-cover-${width}.png`)});
   await page.close();
 }
 console.log('PASS actual guest hero CSS at 390/1280px: shared persisted framing and image coverage at min/max zoom and all positioning extremes');
}finally{await browser.close();}
