import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
import {createAnonymousLaunchBridge} from '../../supabase/functions/_shared/kamereoru/anonymous-launch-bridge.mjs';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite('memory://');
const fixture='tests/network/fixtures/anonymous-batch/';
const orig='https://chame-local.test';
const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin;');
const read=f=>readFile(new URL('../../'+f,import.meta.url),'utf8');
await db.exec((await read(fixture+'fixture-foundation.sql')).replace("'kamereoru_batch_fixture'","'template1'"));
for(const f of ['fixture-legacy-normal.sql','fixture-legacy-ta.sql','fixture-legacy-rate.sql'])await db.exec(await read(fixture+f));
for(const f of ['01-ownership.sql','02-incremental-admission.sql','03-attempt-admission.sql'])await db.exec(await read('docs/staged/anonymous-batch/'+f));
await db.exec("select private.kamereoru_set_launch_batch_v1('chameleol',true),private.kamereoru_set_launch_batch_v1('chameleol_time_attack',true)");
const {today,yesterday}=await one("select d::text as today,(d-1)::text as yesterday from (select (now() at time zone 'Asia/Tokyo')::date d)s");
const bridge=createAnonymousLaunchBridge({db:{query:async(q,a)=>(await db.query(q,a)).rows},enabled:true,allowedOrigin:orig,ipSalt:'isolated-only',serverIngress:()=> '192.0.2.10',normalLaunchPer10m:30,attemptsPer10m:20});
const names=['guest-start-drain.mjs','guest-ready-index.mjs','guest-rollout-recovery.mjs'];
const sources=Object.fromEntries(await Promise.all(names.map(async n=>['/'+n,await readFile(new URL('../../src/storage/'+n,import.meta.url),'utf8')])));
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
try{
 const ctx=await browser.newContext({serviceWorkers:'block'});
 const id=n=>'ca000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const markup=`<script type="module">
 import {createGuestStartDrain} from './guest-start-drain.mjs';import {readyKey} from './guest-ready-index.mjs';
 const req=q=>new Promise((ok,no)=>{q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);});
 const opening=indexedDB.open('chame-guest-local',1);opening.onupgradeneeded=()=>{opening.result.createObjectStore('kv');opening.result.createObjectStore('launches');};
 const db=await req(opening);const done=t=>new Promise((ok,no)=>{t.oncomplete=ok;t.onabort=no});
 window.readRow=n=>req(db.transaction('kv').objectStore('kv').get('guestStartBatchV2:'+n));
 window.seed=async entries=>{
  const tx=db.transaction('kv','readwrite',{durability:'strict'}), end=done(tx), kv=tx.objectStore('kv');
  for(const item of entries){kv.put(item,'guestStartBatchV2:'+item.launchId);kv.put({kind:'guest-ready-v3',launchId:item.launchId},readyKey(item));}
  await end;
 };
 window.pump=async (mode,now)=>createGuestStartDrain({db,mode,destination:mode,enabled:true,reviewedIndexedOnly:true,clock:()=>now,send:async x=>(await fetch('/mock',{method:'POST',body:JSON.stringify(x)})).json()}).pump();
 </script>`;
 const sends=[];const cutoff=today;
 await ctx.route('**/*',async route=>{
  const u=new URL(route.request().url());if(u.origin!=='https://chame-local.test')return route.abort('blockedbyclient');
  if(sources[u.pathname])return route.fulfill({body:sources[u.pathname],contentType:'text/javascript'});
  if(u.pathname==='/mock'){
   const {mode,body}=route.request().postDataJSON();sends.push({mode,body});
   const path=mode==='chameleol'?'/launch-batch':'/time-attack-launch-batch';
   const response=await bridge(new Request(orig+path,{method:'POST',headers:{origin:orig,'content-type':'application/json'},body:JSON.stringify(body)}));
   const bodyResponse=await response.json();
   // First normal write reaches the DB; its acknowledgement never reaches the browser.
   if(sends.length===1){
    assert.equal(response.status,200);
    assert.equal(bodyResponse.acceptedThrough,1);
    return route.fulfill({json:{httpStatus:503,body:{status:'retry'}}});
   }
   return route.fulfill({json:{httpStatus:response.status,retryAfter:response.headers.get('retry-after'),body:bodyResponse}});

  }
  return route.fulfill({body:markup,contentType:'text/html'});
 });
 const [a,b]=await Promise.all([ctx.newPage(),ctx.newPage()]);for(const page of [a,b]){await page.goto('https://chame-local.test/');await page.waitForFunction(()=>window.seed);}
 const n='chameleol',ta='chameleol_time_attack', base=Date.parse(today+'T03:00:00Z');
 const rows=[[1,cutoff,n],[2,yesterday,n],[3,cutoff,n],[4,cutoff,ta]].map(([i,playDay,mode])=>({launchId:id(i),gameVersion:'test',owner:'batch',state:'pending',destination:mode,mode,playDay,becamePlayableAt:Date.parse(playDay+'T00:00:00+09:00'),...(mode===ta?{family:'all'}:{})}));
 const pump=(p,m,t)=>p.evaluate(([m,t])=>window.pump(m,t),[m,t]);
 await a.evaluate(rows=>window.seed(rows),rows.slice(0,1));
 assert.equal((await pump(a,n,rows[0].becamePlayableAt+10000)).status,'scheduled');
 assert.equal((await pump(a,n,base)).status,'retry');
 assert.equal((await one('select count(*)::int n from private.kamereoru_launches')).n,1);
 assert.equal((await a.evaluate(id=>window.readRow(id),id(1))).state,'queued');
 await b.evaluate(rows=>window.seed(rows),rows.slice(1));
 assert.equal((await pump(b,ta,base)).status,'accepted');
 assert.equal((await pump(b,n,base+59999)).status,'scheduled');
 assert.equal((await pump(b,n,base+60000)).status,'rollout-preserved');
 assert.equal((await pump(a,n,base+120000)).status,'accepted');
 assert.equal((await pump(a,n,base+180000)).status,'rollout-preserved');
 await a.reload();await a.waitForFunction(()=>window.pump);
 assert.equal((await pump(a,n,base+240000)).status,'accepted');
 assert.equal((await pump(b,n,base+300000)).status,'idle');
 const ns=sends.filter(x=>x.mode===n).map(x=>x.body);
 assert.equal(new Set(ns.map(x=>x.producerId)).size,1);
 assert.deepEqual(ns.map(x=>[x.from,x.launches.map(y=>y.launchId)]),[[1,[id(1)]],[1,[id(1),id(2),id(3)]],[1,[id(1)]],[2,[id(2),id(3)]],[2,[id(3)]]]);
 const stored=await b.evaluate(ids=>Promise.all(ids.map(window.readRow)),[id(1),id(2),id(3),id(4)]);
 assert.deepEqual(stored.map(x=>x.state),['acknowledged','held-before-rollout','acknowledged','acknowledged']);
 assert.equal(stored[1].playDay,yesterday);
 const receipts=(await db.query('select launch_id,scope,play_day::text from private.kamereoru_batch_ownership_v1 order by launch_id')).rows;
 assert.deepEqual(receipts,[{launch_id:id(1),scope:n,play_day:today},{launch_id:id(3),scope:n,play_day:today},{launch_id:id(4),scope:ta,play_day:today}]);
 assert.equal((await one('select count(*)::int n from private.kamereoru_launches')).n,2);
 assert.equal((await one('select count(*)::int n from private.kamereoru_ta_launches')).n,1);
 console.log('Chromium + exact isolated Edge/admission/DB: 3 receipts counted, 1 old row preserved; mode/date/60s/reload verified.');
}finally{await browser.close();await db.close();}
