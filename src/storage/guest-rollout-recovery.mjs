export function planGuestRolloutRecovery(reply, claim, currentAck, modeId) {
  const body=claim?.body;
  if(reply?.status!=='invalid'||reply.reason!=='before_rollout'||reply.modeId!==modeId||
     !Array.isArray(body?.launches)||!Number.isSafeInteger(currentAck)||body.from!==currentAck+1) return null;
  const {acceptedThrough:cursor,rejectedSlot:slot,firstPlayDay:day}=reply;
  if(!Number.isSafeInteger(cursor)||cursor<currentAck||!Number.isSafeInteger(slot)||cursor>=slot||
     slot<body.from||slot>=body.from+body.launches.length||typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ts=Date.parse(day+'T00:00:00.000Z');
  if(!Number.isFinite(ts)||new Date(ts).toISOString().slice(0,10)!==day) return null;
  const index=slot-body.from;
  if(body.launches[index].playDay>=day||body.launches.slice(cursor-body.from+1,index).some(x=>x.playDay<day)) return null;
  return index===0?{hold:body.launches[0].launchId,playDay:body.launches[0].playDay}:{sendPrefix:index};
}