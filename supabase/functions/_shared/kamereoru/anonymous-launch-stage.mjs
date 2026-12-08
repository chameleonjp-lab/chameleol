// Pure staging/injection boundary, not imported by production.
export const ENABLE_ANONYMOUS_LAUNCH_BATCH = false;
const idV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const versionPattern = /^[a-zA-Z0-9_.+-]{1,64}$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const families=new Set(['red','green','blue','all']);
const routes=Object.freeze({'launch-batch':'chameleol','time-attack-launch-batch':'chameleol_time_attack'});
const normal='chameleol', ta='chameleol_time_attack';
const limit=30, bodyLimit=12000, maxOrdinal=2147483647;
function keysExactly(obj, keys) {
  return obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
}
function dayValid(day) {
  if (!dayPattern.test(day??'')) return false;
  const ms=Date.parse(day+'T00:00:00.000Z');
  return Number.isFinite(ms)&&day!=='0000-00-00'&&day.slice(0,4)!=='0000'&&new Date(ms).toISOString().slice(0,10)===day;
}
function ordinal(v) { return Number.isSafeInteger(v)&&v>=1&&v<=maxOrdinal; }
function receipt(receipt, scope) {
  const required=scope===normal?['launchId','gameVersion','playDay']:['launchId','gameVersion','playDay','family'];
  return keysExactly(receipt,required) && typeof receipt.launchId==='string' && idV4.test(receipt.launchId) &&
    typeof receipt.gameVersion==='string' && versionPattern.test(receipt.gameVersion) &&
    typeof receipt.playDay==='string' && dayValid(receipt.playDay) &&
    (scope===normal || families.has(receipt.family));
}
export function normalizeBatchBody(obj, scope) {
  if (scope!==normal&&scope!==ta) return null;
  if (!keysExactly(obj,['producerId','from','total','launches']) ||
      typeof obj.producerId!=='string' || !idV4.test(obj.producerId) || !ordinal(obj.from) || !ordinal(obj.total) ||
      !Array.isArray(obj.launches) || obj.launches.length<1 || obj.launches.length>limit ||
      obj.from+obj.launches.length-1>obj.total || obj.launches.some(l=>!receipt(l,scope)) ||
      new Set(obj.launches.map(l=>l.launchId)).size!==obj.launches.length) return null;
  return {producer:obj.producerId,scope,from:obj.from,total:obj.total,launches:obj.launches.map(l=>({...l}))};
}
export function createAnonymousBatchEdge({allowedOrigin,admit,intake,enabled=ENABLE_ANONYMOUS_LAUNCH_BATCH}) {
  function reply(status,data,retryAfter) {
    return new Response(JSON.stringify(data),{status,headers:{
      'content-type':'application/json; charset=utf-8','cache-control':'no-store',
      vary:'origin','access-control-allow-origin':allowedOrigin??'null',
      ...(retryAfter?{'retry-after':String(retryAfter)}:{})
    }});
  }
  return async function handle(req) {
    const route=new URL(req.url).pathname.split('/').filter(Boolean).at(-1);
    if (!Object.hasOwn(routes,route)) return null;
    if (!enabled) return reply(503,{status:'disabled'},60);
    if (!allowedOrigin || req.headers.get('origin')!==allowedOrigin) return reply(403,{status:'forbidden'});
    if (req.method==='OPTIONS') return new Response(null,{status:204,headers:{
      'access-control-allow-origin':allowedOrigin,'access-control-allow-methods':'POST, OPTIONS',
      'access-control-allow-headers':'content-type, authorization, apikey, x-client-info',vary:'origin',
    }});
    if (req.method!=='POST') return reply(405,{status:'method_not_allowed'});
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')??'')) return reply(415,{status:'unsupported_media'});
    const len=req.headers.get('content-length');
    if (len!==null&&(!/^\d+$/.test(len)||Number(len)>bodyLimit)) return reply(413,{status:'too_large'});
    if (!req.body) return reply(422,{status:'invalid'});
    const reader=req.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
    let text='', n=0, batch;
    try {
      for (;;) {
        const {done,value}=await reader.read();
        if(done)break;
        n+=value.byteLength;
        if(n>bodyLimit){await reader.cancel();return reply(413,{status:'too_large'});}
        text+=decoder.decode(value,{stream:true});
      }
      batch=normalizeBatchBody(JSON.parse(text+decoder.decode()),routes[route]);
    } catch { return reply(422,{status:'invalid'}); }
    if (!batch) return reply(422,{status:'invalid'});
    try {
      // Caller binds this to the exact verified Edge IP/rate contract and to
      // the private DB call. No per-launch round trips from this handler.
      if (await admit(req,batch.scope,batch.producer,batch.launches.length)!==true)
        return reply(429,{status:'retry'},60);
      const r=await intake(batch);
      if (!r || typeof r!=='object') return reply(503,{status:'retry'},2);
      const code=r.status==='accepted'?200:r.status==='invalid'?422:r.status==='conflict'?409:
        r.status==='disabled'?503:r.status==='retry'?429:503;
      if(code===200){
        const a=r.acknowledged, modeId=batch.scope===normal?'main':ta;
        if (r.ok!==true || r.modeId!==modeId || !Array.isArray(a) || !a.length ||
          a.length>batch.launches.length || r.acceptedThrough!==batch.from+a.length-1 ||
          a.some((item,i)=>!keysExactly(item,['launchId','seq','counted']) || item.launchId!==batch.launches[i].launchId ||
            item.seq!==batch.from+i || item.counted!==true)) return reply(503,{status:'retry'},2);
        return reply(200,{status:'accepted',ok:true,modeId,acceptedThrough:r.acceptedThrough,acknowledged:a,
          ...(a.length<batch.launches.length?{retryAfterSeconds:Number.isSafeInteger(r.retryAfterSeconds) && r.retryAfterSeconds>=1 && r.retryAfterSeconds<=900 ? r.retryAfterSeconds : 60}:{})});
      }
      // The only actionable permanent rejection is a proven earlier date in this packet.
      if(code===422 && r.code==='before_rollout') {
        const cursor=r.acceptedThrough, slot=r.rejectedSlot, cutoff=r.firstPlayDay;
        const index=slot-batch.from;
        if(!Number.isSafeInteger(cursor)||cursor<batch.from-1||!ordinal(slot)||
           cursor>=slot||index<0||index>=batch.launches.length||
           typeof cutoff!=='string'||!dayValid(cutoff)||batch.launches[index].playDay>=cutoff||
           batch.launches.slice(cursor-batch.from+1,index).some(row=>row.playDay<cutoff))
          return reply(422,{status:'invalid'});
        return reply(422,{status:'invalid',reason:'before_rollout',modeId:batch.scope===normal?'main':ta,
          acceptedThrough:cursor,rejectedSlot:slot,firstPlayDay:cutoff});
      }
      // Strip private DB details and retain only a validated retry duration.
      const after=Number.isSafeInteger(r.retryAfterSeconds)&&r.retryAfterSeconds>0&&r.retryAfterSeconds<=900
        ?r.retryAfterSeconds:(code===409||code===422?undefined:2);
      return reply(code,{status:code===409?'conflict':code===422?'invalid':'retry'},after);
    } catch {return reply(503,{status:'retry'},2);}
  };
}
