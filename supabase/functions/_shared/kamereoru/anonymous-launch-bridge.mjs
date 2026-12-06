import {createAnonymousBatchEdge} from './anonymous-launch-stage.mjs';

// No production bootstrap capability is wired in this staged module.
export const ANONYMOUS_BRIDGE_ENABLED = false;
const SCOPES=new Set(['chameleol','chameleol_time_attack']);
const routeOf=req=>new URL(req.url).pathname.split('/').filter(Boolean).at(-1);
const routes=new Set(['launch-batch','time-attack-launch-batch']);
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const query='select private.kamereoru_bounded_anon_launch_candidate($1::text,$2::uuid,$3::bigint,$4::bigint,$5::text::jsonb,$6::text,$7::integer,$8::integer) as result';

// The old handlers derive their buckets with different precedence. A trusted
// server adapter must prove that it supplies their identical normalized value
// from authoritative ingress metadata; don't trust caller-set headers here.
export function createAnonymousLaunchBridge({db,allowedOrigin,ipSalt,serverIngress,normalLaunchPer10m=300,
  attemptsPer10m,enabled=ANONYMOUS_BRIDGE_ENABLED}={}) {
  const originOK=typeof allowedOrigin==='string'&&/^https:\/\/[^/?#]+$/.test(allowedOrigin);
  const policy=Number.isSafeInteger(normalLaunchPer10m)&&normalLaunchPer10m>=1&&normalLaunchPer10m<=300;
  const on=enabled===true&&originOK&&typeof ipSalt==='string'&&ipSalt.length>0&&policy&&
    Number.isSafeInteger(attemptsPer10m)&&attemptsPer10m>=1&&attemptsPer10m<=300&&typeof serverIngress==='function'&&typeof db?.query==='function';
  return async function bridge(req) {
    if(!routes.has(routeOf(req)))return null;
    let identity=null;
    const handler=createAnonymousBatchEdge({allowedOrigin:originOK?allowedOrigin:null,enabled:on,
      admit:async(req,scope,_producer,count)=>{
        if(!SCOPES.has(scope)||!Number.isSafeInteger(count)||count<1||count>30)return false;
        const ip=await serverIngress(req,scope);
        if(typeof ip!=='string'||!ip||ip.length>128||/[\r\n]/.test(ip)||ip==='unknown')return false;
        identity={scope,hash:(await digest(ipSalt+'|'+ip)).slice(0,32)};
        return true;
      },
      intake:async batch=>{
        if(identity?.scope!==batch.scope)return {status:'retry'};
        const bucket=(batch.scope==='chameleol'?'launch:':'ta:launch:')+identity.hash;
        const result=await db.query(query,[batch.scope,batch.producer,batch.from,batch.total,
          JSON.stringify(batch.launches),bucket,batch.scope==='chameleol'?normalLaunchPer10m:300,attemptsPer10m]);
        return result[0]?.result;
      },
    });
    return handler(req);
  };
}
