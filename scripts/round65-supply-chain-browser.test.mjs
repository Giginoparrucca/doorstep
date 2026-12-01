import assert from 'node:assert/strict';import fs from 'node:fs';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES?process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES+'/playwright':'playwright');
const root=new URL('../',import.meta.url),read=p=>fs.readFileSync(new URL(p,root),'utf8');
const sdk=read('vendor/supabase-2.118.0.js');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:['--no-sandbox']});
try{
 for(const filename of ['index.html','host-console.html','admin.html'])for(const corrupt of [false,true]){
  const tag=read(filename).match(/<script[^>]+src="\/vendor\/supabase-[^>]+><\/script>/)?.[0];assert.ok(tag);
  const page=await browser.newPage(),errors=[],requests=[];page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.route('https://integrity.example.invalid/**',route=>{
   const u=new URL(route.request().url());requests.push(u.pathname);
   return route.fulfill({contentType:u.pathname.endsWith('.js')?'text/javascript':'text/html',body:u.pathname.endsWith('.js')?sdk+(corrupt?'\n/* changed after pinning */':''):'<!doctype html><html><body>'+tag+'</body></html>'});
  });
  await page.goto('https://integrity.example.invalid/');
  assert.equal(await page.evaluate(()=>typeof window.supabase?.createClient),corrupt?'undefined':'function',filename);
  assert.ok(requests.includes('/vendor/supabase-2.118.0.js'));
  const resource=await page.evaluate(()=>performance.getEntriesByType('resource').find(x=>x.name.includes('/vendor/supabase-'))?.initiatorType);assert.equal(resource,'script');
  if(corrupt)assert.ok(errors.some(s=>/integrity|digest/i.test(s)),'browser rejects modified bytes');else assert.deepEqual(errors,[]);
  await page.close();
 }
 console.log('PASS real four-entry SDK tags: same-origin requests, browser SHA-384 validation and tampered-byte rejection');
}finally{await browser.close();}
