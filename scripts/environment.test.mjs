import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readEnvironment, publicConfiguration, PRODUCTION_REF, PRODUCTION_ORIGIN } from '../lib/environment.mjs';
const jwt = (ref, role) => `e30.${Buffer.from(JSON.stringify({ ref, role })).toString('base64url')}.fixture`;
const ref = 'abcdefghijklmnopqrst';
// The demo environment was retired on 1 Dec 2026: production is the only mode.
const foreign = { SUPABASE_URL: `https://${ref}.supabase.co`, SUPABASE_ANON_KEY: jwt(ref, 'anon') };
assert.equal(readEnvironment({}).projectRef, PRODUCTION_REF);
assert.equal(readEnvironment({}).appOrigin, PRODUCTION_ORIGIN);
assert.equal(readEnvironment({ APP_BASE_URL: 'https://elsewhere.example' }).appOrigin, PRODUCTION_ORIGIN, 'one canonical origin');
assert.equal(readEnvironment({}).support.whatsapp, '+393509398782');
assert.equal(readEnvironment({ SUPPORT_WHATSAPP_E164: '+390000000001' }).support.whatsapp, '+390000000001', 'override');
assert.equal('demo' in readEnvironment({}), false);
for (const override of [
  { APP_ENV: 'demo' }, { APP_ENV: 'invalid' },
  { SUPABASE_URL: foreign.SUPABASE_URL }, foreign,
  { SUPABASE_ANON_KEY: jwt(PRODUCTION_REF, 'service_role') },
  { HOST_CONSOLE_URL: 'https://attacker.example/host-console.html' },
  { VERCEL_URL: 'http://insecure.example' },
]) assert.throws(() => readEnvironment(override), JSON.stringify(override));
assert.ok(readEnvironment({ VERCEL_URL: 'welcomebnb-git-x.vercel.app' }).allowedOrigins.includes('https://welcomebnb-git-x.vercel.app'));
const secrets = { SUPABASE_SERVICE_ROLE_KEY: jwt(PRODUCTION_REF, 'service_role'), GUEST_TOKEN_SECRET: 'production-fixture-secret-32-chars-minimum' };
const pub = publicConfiguration(readEnvironment(secrets));
assert.deepEqual(Object.keys(pub).sort(), ['mode','projectRef','supabaseUrl','publicKey','appOrigin','allowedOrigins','support','entryReleaseUiEnabled'].sort());
assert.equal(pub.mode, 'production');
assert.equal(publicConfiguration(readEnvironment({})).entryReleaseUiEnabled,true);
assert.equal(publicConfiguration(readEnvironment({ENTRY_RELEASE_UI_ENABLED:'false'})).entryReleaseUiEnabled,false);
assert.equal(publicConfiguration(readEnvironment({ENTRY_RELEASE_UI_ENABLED:'invalid'})).entryReleaseUiEnabled,false);
assert.ok(pub.support && typeof pub.support === 'object', 'public config carries support object');
assert.ok(Object.prototype.hasOwnProperty.call(pub.support, 'whatsapp'));
assert.ok(Object.prototype.hasOwnProperty.call(pub.support, 'email'));
assert.ok(Object.prototype.hasOwnProperty.call(pub.support, 'calendly'));
assert.equal(JSON.stringify(pub).includes(secrets.SUPABASE_SERVICE_ROLE_KEY), false);
assert.equal(JSON.stringify(pub).includes(secrets.GUEST_TOKEN_SECRET), false);

// Actual browser bootstrap: production config only, origin checks, storage untouched.
function storage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { get length(){return data.size}, key(i){return [...data.keys()][i]},
    getItem(k){return data.get(k)??null}, setItem(k,v){data.set(k,v)}, removeItem(k){data.delete(k)} };
}
function browser(config, current = PRODUCTION_ORIGIN) {
  const context = vm.createContext({window:{WELCOME_BNB_CONFIG:config},location:{origin:current},
    localStorage:storage({wbnb_lookup:'old',unrelated:'keep'}),sessionStorage:storage({wbnb_guest_token:'old'})});
  vm.runInContext(fs.readFileSync(new URL('../app-bootstrap.js',import.meta.url),'utf8'),context);
  return context;
}
const prod=browser(pub);assert.equal(prod.window.getWelcomeBnbConfig().mode,'production');
assert.equal(prod.localStorage.getItem('wbnb_lookup'),'old');assert.equal(prod.sessionStorage.getItem('wbnb_guest_token'),'old');
assert.doesNotThrow(()=>browser(pub,'http://localhost:3000').window.getWelcomeBnbConfig());
assert.throws(()=>browser(pub,'https://attacker.example').window.getWelcomeBnbConfig());
assert.throws(()=>browser(undefined).window.getWelcomeBnbConfig());
assert.throws(()=>browser({...pub,mode:'demo'}).window.getWelcomeBnbConfig(),'demo mode is no longer accepted');
assert.throws(()=>browser({...pub,supabaseUrl:foreign.SUPABASE_URL}).window.getWelcomeBnbConfig());
for(const name of ['index.html','host-console.html','admin.html']) {
 const html=fs.readFileSync(new URL(`../${name}`,import.meta.url),'utf8');
 assert.ok(html.indexOf('/app-config.js')<html.indexOf('const APP_CONFIG ='));
 assert.ok(html.includes('window.getWelcomeBnbConfig()'));
 assert.ok(!html.includes(`const SUPABASE_URL = 'https://${PRODUCTION_REF}`));
}

// Child processes give each environment a fresh module graph, including helpers.
const worker = `
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
let calls=0;
globalThis.fetch=async()=>{calls++;throw new Error('Unexpected network call');};
const mode=process.env.FIXTURE_MODE;
const res=()=>({statusCode:200,status(s){this.statusCode=s;return this},json(v){this.body=v;return this},setHeader(){},end(){return this}});
const {resolveOrigin}=await import('./api/_cors.js');
if(mode==='invalid'){
 for(const name of ['guest','guest-token','chat','scan-document','alloggiati','ical-sync','parse-tax-delibera','admin-invite-host','telegram-link','telegram-webhook','send-arrival-reminders','push-config']){
  const {default:handler}=await import('./api/'+name+'.js');const r=res();
  await handler({method:'POST',headers:{},query:{},body:{}},r);
  assert.equal(r.statusCode,503,name);assert.equal(r.body.code,'environment_invalid');
 }
 assert.equal(calls,0);console.log('PASS invalid: every handler rejects config before network');
}else{
 assert.equal(resolveOrigin('https://app.welcomebnb.it'),'https://app.welcomebnb.it');
 assert.equal(resolveOrigin('https://welcomebnb.vercel.app'),'https://welcomebnb.vercel.app');
 assert.equal(resolveOrigin('https://attacker.vercel.app'),null);
 const {assertLiveIntegration}=await import('./api/_environment.js');assert.doesNotThrow(()=>assertLiveIntegration('alloggiati'));
 const {default:alloggiati}=await import('./api/alloggiati.js');const r=res();
 await alloggiati({method:'POST',headers:{'x-cron-secret':'wrong'},query:{action:'autofile_tick'},body:{}},r);
 assert.equal(r.statusCode,401);assert.equal(r.body.error,'Invalid cron secret');
 const {default:guest}=await import('./api/guest.js');const g=res();
 await guest({method:'POST',headers:{origin:'https://app.welcomebnb.it'},query:{},body:{}},g);assert.equal(g.statusCode,401);
 assert.equal(calls,0);console.log('PASS production: existing CORS and unauthenticated/cron-secret rejection preserved');
}`;
const inherited={...process.env};
for(const key of Object.keys(inherited)) if(/^(APP_ENV|SUPABASE_|GUEST_TOKEN_SECRET|APP_BASE_URL|HOST_CONSOLE_URL|VERCEL_)/.test(key))delete inherited[key];
for(const [mode, env] of [['invalid',{...foreign,SUPABASE_SERVICE_ROLE_KEY:'fixture',GUEST_TOKEN_SECRET:'production-fixture-secret-not-demo'}],['production',{SUPABASE_SERVICE_ROLE_KEY:'fixture',GUEST_TOKEN_SECRET:'production-fixture-secret-not-demo'}]]){
 const run=spawnSync(process.execPath,['--input-type=module','-e',worker],{cwd:new URL('..',import.meta.url),env:{...inherited,...env,FIXTURE_MODE:mode},encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);process.stdout.write(run.stdout);
}
// Actual build: only public configuration emitted; invalid build exits nonzero and keeps the file.
const build=spawnSync(process.execPath,['scripts/build-config.mjs'],{cwd:new URL('..',import.meta.url),env:{...inherited,...secrets},encoding:'utf8'});
assert.equal(build.status,0,build.stderr);
const generated=fs.readFileSync(new URL('../app-config.js',import.meta.url),'utf8');
assert.ok(generated.includes(PRODUCTION_ORIGIN));assert.ok(generated.includes('"mode":"production"'));
assert.ok(!generated.includes(secrets.SUPABASE_SERVICE_ROLE_KEY));assert.ok(!generated.includes(secrets.GUEST_TOKEN_SECRET));
for(const env of [{APP_ENV:'demo'},foreign]){
 const bad=spawnSync(process.execPath,['scripts/build-config.mjs'],{cwd:new URL('..',import.meta.url),env:{...inherited,...env},encoding:'utf8'});assert.notEqual(bad.status,0);
 assert.equal(fs.readFileSync(new URL('../app-config.js',import.meta.url),'utf8'),generated);
}
const restore=spawnSync(process.execPath,['scripts/build-config.mjs'],{cwd:new URL('..',import.meta.url),env:inherited,encoding:'utf8'});assert.equal(restore.status,0,restore.stderr);
console.log('PASS environment config (production only), browser bootstrap, secret exclusion and failed build gates.');
