// Private integration candidate. Disabled unless supplied a reviewed explicit transport.
import {createGuestStartDrain} from './guest-start-drain.mjs';

export const INSTALL_GUEST_DRAIN = false;

// Project-owned caller supplies the exact existing DB handles and canonical
// destination; the only network capability is the explicit injected function.
// No URL, fetch, timer, named path, or store-opening call is hidden here.
export function buildGuestDrainLifecycle({bindings,send,enable=INSTALL_GUEST_DRAIN,reviewedIndexedOnly=false}={}) {
  const modes=['chameleol','chameleol_time_attack'];
  if(enable!==true || reviewedIndexedOnly!==true)return async()=>({status:'disabled'});
  if(typeof send!=='function')throw new TypeError('an explicit private send adapter is required');
  const drains=new Map();
  for(const mode of modes){
    const b=bindings?.[mode];
    if(!b)continue; // unavailable store must not block the other mode
    if (typeof b.db?.transaction !== "function" || typeof b.destination !== "string" || !b.destination) {
      // A partially restored profile may have lost only this mode's binding.
      // Do not invent a destination or prevent the independent mode from running.
      drains.set(mode,{pump:async()=>({status:'binding-unavailable'})});
      continue;
    }
    drains.set(mode,createGuestStartDrain({db:b.db,destination:b.destination,send,mode,enabled:true,reviewedIndexedOnly}));
  }
  const ordinary=new Set(['boot','online','foreground','heartbeat','playable']);
  return async function pump(event,mode) {
    const closing=event==='pagehide';
    if(!closing&&!ordinary.has(event))return {status:'ignored'};
    if(mode!==undefined&&!modes.includes(mode))return {status:'ignored'};
    const selected=mode===undefined?[...drains]:drains.has(mode)?[[mode,drains.get(mode)]]:[];
    const results=await Promise.all(selected.map(async([key,drain])=>{
      try{return {mode:key,...await drain.pump({closing})};}
      catch{return {mode:key,status:'retry-later'};}
    }));
    return {status:'checked',results};
  };
}
