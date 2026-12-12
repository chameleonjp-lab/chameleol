import {planGuestRolloutRecovery} from './guest-rollout-recovery.mjs';
import {readyKey,readyPrefix} from './guest-ready-index.mjs';
// Standalone local candidate, not imported or configured by the game.
export const GUEST_DRAIN_ENABLED = false;
const START='guestStartBatchV2:', STATE='guestStartDrainV1:', MINUTE=60000;
const MAX_SEQ=2147483647, LIMIT=30, LEASE=90000;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const VERSION=/^[a-zA-Z0-9_.+-]{1,64}$/;
const families=['all','red','green','blue'];
const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
const put=(s,key,value)=>request(s.keyPath==='id'?s.put({id:key,...value}):s.put(value,key));
const read=(s,key)=>request(s.get(key));
const integer=(n,min=0,max=MAX_SEQ)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
function scan(s,prefix,each) {
  return new Promise((resolve,reject)=>{
    const req=s.openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff',true,true));
    req.onerror=()=>reject(req.error);req.onsuccess=async()=>{
      try{const c=req.result;if(!c||await each(c.value,c.key)===false)return resolve();c.continue();}
      catch(e){reject(e);}
    };
  });
}
async function txWork(db,body) {
  const tx=db.transaction(['kv','launches'],'readwrite',{durability:'strict'});
  const committed=new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error??Error('guest drain aborted'));
  });
  try{
    if(tx.durability!=='strict')throw Error('strict persistence unavailable');
    const result=await body(tx.objectStore('kv'),tx.objectStore('launches'));
    await committed;return result;
  }catch(e){try{tx.abort();}catch{}await committed.catch(()=>{});throw e;}
}
function payload(r, key, mode, destination) {
  if(r?.owner!=='batch'||r.state!=='pending'||r.mode!==mode||r.destination!==destination||
     typeof r.launchId!=='string'||!UUID.test(r.launchId)||key!==START+r.launchId ||
     typeof r.gameVersion!=='string'||!VERSION.test(r.gameVersion)||
     !integer(r.becamePlayableAt,1,253402214399999) ||
     r.playDay!==new Date(r.becamePlayableAt+32400000).toISOString().slice(0,10) ||
     ['ranked','playId','secret','legacyAttempted','sent','rejected'].some(k=>Object.hasOwn(r,k)) ||
     (mode==='chameleol' ? Object.hasOwn(r,'family') : !families.includes(r.family)))return null;
  const {launchId,gameVersion,playDay}=r;
  return {launchId,gameVersion,playDay,...(mode==='chameleol'?{}:{family:r.family})};
}
function normalizeReply(envelope) {
  const {httpStatus,retryAfter,body}=envelope??{};
  const header=typeof retryAfter==='string'&&/^\d{1,3}$/.test(retryAfter)?Number(retryAfter):0;
  const advised=Math.max(integer(header,1,900)?header:0,
    integer(body?.retryAfterSeconds,1,900)?body.retryAfterSeconds:0);
  if(httpStatus===200&&body?.status==='accepted')return {...body,retryAfterSeconds:advised};
  if(httpStatus===409&&body?.status==='conflict')return {status:'conflict'};
  if(httpStatus===422&&body?.status==='invalid'){
    const {reason,modeId,acceptedThrough,rejectedSlot,firstPlayDay}=body;
    return {status:'invalid',reason,modeId,acceptedThrough,rejectedSlot,firstPlayDay};
  }
  return {status:'retry',retryAfterSeconds:advised};
}
function exactQueued(owned, slot, mode, destination, producer, ordinal) {
  if(owned?.state!=='queued'||owned.ordinal!==ordinal||owned.producerId!==producer)return false;
  const item=payload({...owned,state:'pending'},slot.key,mode,destination);
  return item!==null&&Object.keys(item).length===Object.keys(slot.item).length&&
    Object.keys(item).every(k=>item[k]===slot.item[k]);
}
function validAck(response,claim,modeId) {
  const ack=response?.acknowledged;
  return response?.status==='accepted'&&response.ok===true&&response.modeId===modeId&&
    Array.isArray(ack)&&ack.length>=1&&ack.length<=claim.body.launches.length&&
    response.acceptedThrough===claim.body.from+ack.length-1&&
    ack.every((x,i)=>x?.counted===true&&x.seq===claim.body.from+i&&x.launchId===claim.body.launches[i].launchId);
}
// Caller binds a persistent IDB connection to its own fixed per-mode destination.
// send is an injected adapter; this module has no real transport or URL.
export function createGuestStartDrain({db,mode,destination,send,clock=Date.now,uuid=()=>crypto.randomUUID(),
  enabled=GUEST_DRAIN_ENABLED, reviewedIndexedOnly=false}={}) {
  if(enabled!==true)return {pump:async()=>({status:'disabled'})};
  if(reviewedIndexedOnly!==true)return {pump:async()=>({status:'held'})};
  if(!db||!['chameleol','chameleol_time_attack'].includes(mode)||typeof destination!=='string'||
     !destination||typeof send!=='function')throw TypeError('exact guest drain binding required');
  const modeId=mode==='chameleol'?'main':mode;
  const scope=STATE+JSON.stringify([mode,destination])+':', metaKey=scope+'meta';
  const seqKey=n=>scope+'slot:'+String(n).padStart(10,'0');
  const now=()=>{const t=clock();if(!integer(t,1,253402214399999))throw Error('invalid clock');return t;};
  const freshId=()=>{const id=uuid();if(typeof id!=='string'||!UUID.test(id))throw Error('invalid UUID');return id;};
  async function claim(closing) {
    return txWork(db,async(kv,old)=>{
      const t=now(), m=await read(kv,metaKey)??{producerId:freshId(),total:0,acked:0,due:0,attempt:0};
      if(!UUID.test(m.producerId)||!integer(m.total)||!integer(m.acked,0,m.total))return {status:'held'};
      const flow=m.recovery;
      if(m.held && !(m.held==='rollout-recovery'&&flow))return {status:'held'};
      if(flow&&(!integer(flow.localAck,m.acked,m.total)||!integer(flow.skipped,0,flow.localAck-m.acked)||
        (flow.prefix!==undefined&&!integer(flow.prefix,1,LIMIT))))return {status:'held'};
      const localAck=flow?.localAck??m.acked, skipped=flow?.skipped??0;
      if(m.lease&&m.lease.until>t)return {status:'leased'};
      if(m.total>localAck && (m.due>t && !(closing&&!m.attempt&&!m.lease&&!m.sent&&!(m.rateFloor>t))))return {status:'scheduled'};
      // Bounded by the pending-only prefix for this mode and destination.
      // Canonical pending -> queued, ordinal and pointer deletion must commit
      // together. Claim/settle never read unrelated history or erase receipts.
      let assigned=0;
      await scan(kv,readyPrefix(mode,destination),async(pointer,indexKey)=>{
        const key=START+pointer?.launchId;
        const value=pointer?.kind==='guest-ready-v3'&&UUID.test(pointer.launchId)
          ? await read(kv,key) : null;
        const item=payload(value,key,mode,destination);
        let canonicalIndexKey;
        try { if(item)canonicalIndexKey=readyKey(value); } catch { /* hold unsupported identities */ }
        if(!item||canonicalIndexKey!==indexKey||await read(old,item.launchId)||m.total===MAX_SEQ){
          m.held=true;return false;
        }
        if(m.total===localAck&&!m.sent&&!m.attempt)m.due=Math.max(m.rateFloor??0,Math.min(t+MINUTE,value.becamePlayableAt+MINUTE));
        await put(kv,seqKey(++m.total),{item,key});
        const {id:_,...owned}=value;
        await put(kv,key,{...owned,state:'queued',producerId:m.producerId,ordinal:m.total});
        await request(kv.delete(indexKey));
        return ++assigned<LIMIT;
      });
      if(m.held===true){await put(kv,metaKey,m);return {status:'held'};}
      if(m.total===localAck)return {status:'idle'};
      if(m.due>t&&!(closing&&!m.attempt&&!m.lease&&!m.sent&&!(m.rateFloor>t))){
        await put(kv,metaKey,m);return {status:'scheduled'};
      }
      const localFrom=localAck+1, from=localFrom-skipped, launches=[];
      for(let i=localFrom;i<=Math.min(m.total,localFrom+(flow?.prefix??LIMIT)-1);i++){
        const slot=await read(kv,seqKey(i));
        const owned=slot&&await read(kv,slot.key);
        if(!slot?.item||!exactQueued(owned,slot,mode,destination,m.producerId,i)||await read(old,slot.item.launchId)){
          m.held=true;await put(kv,metaKey,m);return {status:'held'};
        }
        launches.push(slot.item);
      }
      const lease=freshId();
      m.lease={id:lease,until:t+LEASE,from,length:launches.length};
      m.sent=true;
      await put(kv,metaKey,m);
      return {status:'claimed',lease,body:{producerId:m.producerId,from,total:m.total-skipped,launches}};
    });
  }
  async function settle(c,response) {
    return txWork(db,async(kv,old)=>{
      const m=await read(kv,metaKey),t=now();
      const flow=m?.recovery, localAck=flow?.localAck??m?.acked, skipped=flow?.skipped??0;
      if(!m||m.lease?.id!==c.lease||m.producerId!==c.body.producerId||
         localAck-skipped+1!==c.body.from||m.lease.from!==c.body.from||m.lease.length!==c.body.launches.length)return {status:'stale'};
      delete m.lease;
      const action=planGuestRolloutRecovery(response,c,localAck-skipped,modeId);
      if(action){
        const next=flow??{localAck,skipped};
        if(action.hold){
          const ordinal=localAck+1, slot=await read(kv,seqKey(ordinal)), owned=slot&&await read(kv,slot.key);
          if(slot?.item?.launchId!==action.hold||slot.item.playDay!==action.playDay||
             !exactQueued(owned,slot,mode,destination,m.producerId,ordinal)||await read(old,action.hold))
            throw Error('rollout local owner drift');
          const {id:_,...rest}=owned;
          await put(kv,slot.key,{...rest,state:'held-before-rollout'});
          next.localAck++;next.skipped++;delete next.prefix;
        }else next.prefix=action.sendPrefix;
        // Previous builds still see a terminal hold and cannot emit remapped ordinals.
        m.held='rollout-recovery';m.recovery=next;m.sent=false;m.attempt=0;
        m.rateFloor=m.due=Math.max(m.rateFloor??0,t+MINUTE);
        await put(kv,metaKey,m);return {status:'rollout-preserved'};
      }
      if(validAck(response,c,modeId)){
        for(const ack of response.acknowledged){
          const localSeq=ack.seq+skipped;
          const slot=await read(kv,seqKey(localSeq)),owned=slot&&await read(kv,slot.key);
          if(slot?.item?.launchId!==ack.launchId||!exactQueued(owned,slot,mode,destination,m.producerId,localSeq)||
             await read(old,ack.launchId))
            throw Error('ack local owner drift');
          const {id:_,...rest}=owned;
          await put(kv,slot.key,{...rest,state:'acknowledged'});
        }
        if(flow){
          flow.localAck=response.acceptedThrough+skipped;
          if(flow.prefix){flow.prefix-=response.acknowledged.length;if(flow.prefix===0)delete flow.prefix;}
        } else m.acked=response.acceptedThrough;
        m.attempt=0;m.sent=false;
        m.due=t+Math.max(MINUTE,response.retryAfterSeconds*1000);
        // A newly captured row after a fully ACKed batch must not send before
        // this rate floor even if its original playable timestamp is older.
        m.rateFloor=m.due;
        await put(kv,metaKey,m);return {status:'accepted',through:response.acceptedThrough};
      }
      if(response?.status==='conflict'||response?.status==='invalid'){
        m.held=true;await put(kv,metaKey,m);return {status:'held'};
      }
      m.attempt=Math.min((m.attempt??0)+1,8);
      const advised=integer(response?.retryAfterSeconds,1,900)?response.retryAfterSeconds*1000:0;
      m.due=t+Math.max(advised,Math.min(15*MINUTE,MINUTE*2**(m.attempt-1)));
      await put(kv,metaKey,m);
      return {status:'retry'};
    });
  }
  return {async pump({closing=false}={}){
    const c=await claim(closing);
    if(c.status!=='claimed')return c;
    let response;
    try{response=normalizeReply(await send({mode,destination,keepalive:closing,body:c.body}));}catch{}
    return settle(c,response);
  }};
}
