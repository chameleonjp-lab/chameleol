import {buildGuestDrainLifecycle, INSTALL_GUEST_DRAIN} from '../../src/storage/guest-start-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAnonymousLaunchBridge, ANONYMOUS_BRIDGE_ENABLED} from '../../supabase/functions/_shared/kamereoru/anonymous-launch-bridge.mjs';

test('the staged anonymous bridge is isolated from legacy routes and cannot call the DB by default', async () => {
 const origin = 'https://fixture.invalid';
 let calls=0, ingress=0;
 const make = (options={}) => createAnonymousLaunchBridge({db:{query:async()=>{calls++;return [];}},allowedOrigin:origin,
   ipSalt:'test-only',serverIngress:()=>{ingress++;return '192.0.2.10';},...options});
 const request = (path) => new Request(origin+path,{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'});
 assert.equal(ANONYMOUS_BRIDGE_ENABLED,false);
 const off=make();
 for (const p of ['/launch','/start','/complete','/time-attack-launch','/time-attack-complete'])
    assert.equal(await off(request(p)),null);
 for (const p of ['/launch-batch','/time-attack-launch-batch']){
    assert.equal((await off(request(p))).status,503);
    assert.equal((await make({enabled:true,attemptsPer10m:1,serverIngress:undefined})(request(p))).status,503);
 }
 assert.equal(calls,0);
 assert.equal(ingress,0);
});

test('an unusable binding does not block the other guest mode', async () => {
 let storageChecks=0, sends=0;
 const bindings={
   chameleol:{db:{transaction(){throw Error('must not open invalid binding');}},destination:''},
   chameleol_time_attack:{db:{transaction(){storageChecks++;throw Error('fixture storage unavailable');}},destination:'fixture-ta'},
 };
 const send=async()=>{sends++;throw Error('fixture never sends');};
 assert.equal(INSTALL_GUEST_DRAIN,false);
 assert.deepEqual(await buildGuestDrainLifecycle({bindings,send})('boot'),{status:'disabled'});
 assert.equal(storageChecks,0);
 const pump=buildGuestDrainLifecycle({bindings,send,enable:true,reviewedIndexedOnly:true});
 assert.deepEqual(await pump('online'),{status:'checked',results:[
   {mode:'chameleol',status:'binding-unavailable'},
   {mode:'chameleol_time_attack',status:'retry-later'},
 ]});
 assert.equal(storageChecks,1);
 assert.equal(sends,0);
});
