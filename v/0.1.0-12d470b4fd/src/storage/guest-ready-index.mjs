// Derived lookup keys only: canonical records remain under guestStartBatchV2.
const READY='guestStartReadyV3:';
const LAST_EPOCH=253402214399999-32400000;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function readyPrefix(mode,destination) {
  return READY+JSON.stringify([mode,destination])+':';
}
export function readyKey({mode,destination,becamePlayableAt,launchId}) {
  if(!['chameleol','chameleol_time_attack'].includes(mode)||
    typeof destination!=='string'||!destination||!UUID.test(launchId)||
    !Number.isSafeInteger(becamePlayableAt)||becamePlayableAt<1||becamePlayableAt>LAST_EPOCH)
    throw new TypeError('invalid pending guest index identity');
  return readyPrefix(mode,destination)+String(becamePlayableAt).padStart(15,'0')+':'+launchId;
}
export function addReadyIndex(kv, receipt) {
  if(receipt.state!=='pending'||receipt.owner!=='batch')throw new TypeError('not a pending guest start');
  const key=readyKey(receipt);
  const value={kind:'guest-ready-v3',launchId:receipt.launchId};
  return kv.keyPath==='id'?kv.add({id:key,...value}):kv.add(value,key);
}
