import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createAnonymousLaunchBridge} from '../../supabase/functions/_shared/kamereoru/anonymous-launch-bridge.mjs';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
test('private admission: OFF, separate attempt/event limits, exact replay, partial hint, rollover, scope isolation',async()=>{
 const db=new PGlite('memory://');
 try{
  const one=async(q,p)=>(await db.query(q,p)).rows[0];
  assert.deepEqual(await one("select current_database() db,current_setting('server_version_num')::int/10000 major,inet_server_addr() ip"),{db:'template1',major:17,ip:null});
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin;');
  const get=f=>readFile(new URL(f,import.meta.url),'utf8');
  await db.exec((await get('./fixtures/anonymous-batch/fixture-foundation.sql')).replace("'kamereoru_batch_fixture'","'template1'"));
  for(const f of ['./fixtures/anonymous-batch/fixture-legacy-normal.sql','./fixtures/anonymous-batch/fixture-legacy-ta.sql','./fixtures/anonymous-batch/fixture-legacy-rate.sql','../../docs/staged/anonymous-batch/01-ownership.sql',
   '../../docs/staged/anonymous-batch/02-incremental-admission.sql','../../docs/staged/anonymous-batch/03-attempt-admission.sql'])await db.exec(await get(f));
  const {day}=await one("select (now() at time zone 'Asia/Tokyo')::date::text as day");
  const id=n=>'88f240d4-8280-4e25-9f31-'+String(n).padStart(12,'0');
  const origin='https://attempt-fixture.invalid', ip='192.0.2.10', salt='isolated-test-only', limit=3;
  const bucket='launch:'+createHash('sha256').update(salt+'|'+ip).digest('hex').slice(0,32);
  const attempts=async()=>(await one('select coalesce((select hits from private.kamereoru_batch_request_attempts_candidate where bucket=$1),0)::int n',[bucket])).n;
  const events=async()=>(await one("select coalesce(max(hits),0)::int n from private.kamereoru_rate where bucket=$1 and window_start=pg_catalog.date_bin(interval '10 minutes',statement_timestamp(),timestamptz '2000-01-01')",[bucket])).n;
  let queries=0,last;
  const opts={db:{query:async(q,p)=>{queries++;const result=(await db.query(q,p)).rows;last=result[0].result;return result;}},
   allowedOrigin:origin,ipSalt:salt,serverIngress:()=>ip,normalLaunchPer10m:limit,attemptsPer10m:4};
  const off=createAnonymousLaunchBridge(opts),on=createAnonymousLaunchBridge({...opts,enabled:true});
  const req=({from=1,ids=[1],total=5,ta=false}={})=>new Request(origin+(ta?'/time-attack-launch-batch':'/launch-batch'),{
   method:'POST',headers:{origin,'content-type':'application/json'},
   body:JSON.stringify({producerId:id(ta?1000:999),from,total,launches:ids.map(n=>({launchId:id(n),gameVersion:'fixture',playDay:day,...(ta?{family:'red'}:{})}))})
  });
  const send=async(reqOpts)=>{const before=queries;const res=await on(req(reqOpts));assert.equal(queries,before+1);return res;};
  assert.equal((await off(req())).status,503);assert.equal(await attempts(),0);
  assert.equal(await off(new Request(origin+'/launch')),null);assert.equal(queries,0);
  assert.equal((await createAnonymousLaunchBridge({...opts,enabled:true,attemptsPer10m:undefined})(req())).status,503);assert.equal(queries,0);
  await db.exec("select private.kamereoru_set_launch_batch_v1('chameleol',true),private.kamereoru_set_launch_batch_v1('chameleol_time_attack',true)");
  assert.equal((await one("select private.kamereoru_rate_hit($1,interval '10 minutes',3) ok",[bucket])).ok,true);
  const partial=await send({ids:[1,2,3,4,5]});const p=await partial.json();
  assert.equal(partial.status,200);assert.equal(p.acceptedThrough,2);assert.equal(p.retryAfterSeconds,last.retryAfterSeconds);
  assert.ok(p.retryAfterSeconds>0);assert.equal(await events(),3);assert.equal(await attempts(),1);
  for(let i=2;i<=4;i++){
    const replay=await send({ids:[1,2]});assert.equal(replay.status,200);
    assert.deepEqual((await replay.json()).acknowledged,p.acknowledged);
    assert.equal(await events(),3);assert.equal(await attempts(),i);
  }
  const limited=await send({ids:[1,2]});
  assert.equal(limited.status,429);assert.equal(Number(limited.headers.get('retry-after')),last.retryAfterSeconds);
  assert.equal(await events(),3);assert.equal(await attempts(),4);
  assert.equal((await send({ta:true,ids:[30]})).status,200);
  assert.equal(await attempts(),4);assert.equal(await events(),3);
  await db.query("update private.kamereoru_rate set window_start=window_start-interval '10 minutes' where bucket=$1",[bucket]);
  await db.query("update private.kamereoru_batch_request_attempts_candidate set window_start=window_start-interval '10 minutes' where bucket=$1",[bucket]);
  const resumed=await send({from:3,ids:[3,4,5]});assert.equal((await resumed.json()).acceptedThrough,5);
  assert.equal(await attempts(),1);assert.equal(await events(),3);
  assert.equal((await one('select count(*)::int n from private.kamereoru_launches')).n,5);
  assert.equal((await one('select count(*)::int n from private.kamereoru_ta_launches')).n,1);
  const priv=await one("select bool_or(has_function_privilege(r,'private.kamereoru_bounded_anon_launch_candidate(text,uuid,bigint,bigint,jsonb,text,integer,integer)','execute') or has_table_privilege(r,'private.kamereoru_batch_request_attempts_candidate','select')) a from unnest(array['anon','authenticated','service_role']) as t(r)");
  assert.equal(priv.a,false);
 }finally{await db.close();}
});
