import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
// Actual refresh controller (lib/guest-entry-refresh.js) with controlled timers.
// Round 78 Phase 5 (D4 = A): a server-allowed view is kept through pause
// (hidden/pagehide/offline) and failed/timed-out refreshes; it is cleared by a
// scope change, an explicit invalidate, or a reply without allow_entry (apply).
const ctx=vm.createContext({Date,Promise,Error});
vm.runInContext(fs.readFileSync(new URL('../lib/guest-entry-refresh.js',import.meta.url),'utf8'),ctx);
let scope='A',visible=true,now=100000,clears=0,stale=0,applied=[],pending=[],timers=new Map(),next=0;
const controller=ctx.GuestEntryRefresh.create({scope:()=>scope,visible:()=>visible,clock:()=>now,
  clear:()=>{clears++;},stale:()=>{stale++;},apply:r=>applied.push(r),load:()=>new Promise(resolve=>pending.push(resolve)),
  setTimer:(fn,delay)=>{const id=++next;timers.set(id,{fn,delay});return id;},clearTimer:id=>timers.delete(id)});
const reply=(state='available',at=null)=>({ok:true,data:{property:{id:scope},entry_release:{state,allow_entry:state==='available',release_at:at}}});
const tick=async()=>{await Promise.resolve();await Promise.resolve();};

// No wipe before reading; an older request cannot win.
let first=controller.refresh();assert.equal(clears,0,'no clear before reading (the shown view stays)');let second=controller.refresh();
pending.shift()(reply());await first;assert.equal(applied.length,0,'older request cannot win');
pending.shift()(reply('scheduled',new Date(now+2000).toISOString()));await second;
assert.equal(applied.length,1);assert.equal([...timers.values()][0].delay,2250,'scheduled server re-check');
// The timer only asks the server again; it never applies anything by itself.
let timer=[...timers.values()][0];timers.clear();timer.fn();assert.equal(clears,0);assert.equal(applied.length,1,'a timer never grants entry');
pending.shift()(reply());await tick();assert.equal(applied.length,2);

// Pause (hidden / pagehide / offline): pending work cancelled, view kept.
first=controller.refresh();controller.pause();pending.shift()(reply());await first;
assert.equal(applied.length,2,'a reply arriving after pause is ignored');assert.equal(clears,0,'pause never clears');
visible=false;const count=pending.length;assert.equal(await controller.refresh(),false);assert.equal(pending.length,count,'no request while hidden/offline');
assert.equal(clears,0,'hidden/offline keeps the view');visible=true;

// Failed read: view kept, reported stale, modest retry.
first=controller.refresh();pending.shift()({ok:false});assert.equal(await first,false);
assert.equal(clears,0,'a failed refresh keeps the last allowed view');assert.equal(stale,1,'and says it may be old');
assert.equal([...timers.values()][0].delay,60000,'failed read retries modestly');
// Timeout: same; a late reply is ignored.
first=controller.refresh();const timeout=[...timers.values()].find(t=>t.delay===15000);timeout.fn();
assert.equal(await first,false);assert.equal(stale,2);pending.shift()(reply());await tick();assert.equal(applied.length,2,'late timed-out response ignored');
assert.equal(clears,0);

// Scope change (session/booking/property/URL): the old view never survives.
scope='B';first=controller.refresh();assert.equal(clears,1,'a view shown for another scope is cleared before asking');
pending.shift()(reply());await first;assert.equal(applied.length,3);
scope='C';pending.length=0;first=controller.refresh();scope='D';pending.shift()(reply());await first;assert.equal(applied.length,3,'scope change during the read fences the response');
// Explicit invalidate (lookup, popstate, checkout + 2 h): clears.
const before=clears;controller.invalidate();assert.equal(clears,before+1,'invalidate clears');
console.log('PASS actual refresh controller (Round 78 Phase 5): no clear-before-read, pause keeps the view, failed/timed-out refresh keeps it and reports stale, scope change and invalidate clear, stale/scope/hidden fences, scheduled server refresh; timers never grant entry.');
