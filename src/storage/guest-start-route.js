export const BATCH_GUEST_ENABLED = false;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const guestKey = id => 'guestStartBatchV2:' + id;
export function guestStartPlan(launch, mode, enabled) {
  if (!enabled) return null;
  const normal = mode === 'chameleol';
  const body = normal ? launch : launch?.body;
  if (body?.ranked !== false || !UUID.test(body.launchId) || body.playId != null ||
      body.secret != null || typeof launch.destination !== 'string' ||
      !launch.destination || !/^[a-zA-Z0-9_.+-]{1,64}$/.test(body.gameVersion ?? '')) return null;
  if (!normal && (mode !== 'chameleol_time_attack' || launch.id !== body.launchId ||
      body.modeId !== mode || !['all','red','green','blue'].includes(body.family))) return null;
  return {launchId:body.launchId, mode, destination:launch.destination, gameVersion:body.gameVersion,
    ...(normal ? {} : {family:body.family}), owner:'batch', state:'planned'};
}
export function playableGuest(row, at) {
  if (!Number.isSafeInteger(at) || at<=0 || at>8.63e15) throw new TypeError('invalid guest start time');
  return {...row, state:'pending', becamePlayableAt:at,
    playDay:new Date(at+32400000).toISOString().slice(0,10)};
}
