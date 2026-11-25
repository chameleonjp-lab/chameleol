import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { openTimeAttackStore, TIME_ATTACK_DB } from '../../src/storage/time-attack-store.js';
import { StaleTimeAttackWriter } from '../../src/storage/time-attack-memory-store.js';

const launch = id => ({ id, body: { launchId: id } });
const owner = (attemptId, ownerEpoch) => ({ attemptId, ownerEpoch });
const receipt = (id, elapsedCs, reason = 'cleared') => ({ id, result: { reason, elapsedCs } });

test('TA uses its own database and count boundary; cancelling before commit leaves no launch', async () => {
  const idb = new IDBFactory();
  const store = await openTimeAttackStore(idb);
  const pending = new AbortController();
  const begin = store.begin(launch('a'), owner('a', 1), pending.signal);
  pending.abort();
  await assert.rejects(begin);
  assert.equal((await store.getAll('launches')).length, 0);
  await store.begin(launch('b'), owner('b', 2), new AbortController().signal);
  const second = await openTimeAttackStore(idb);
  assert.deepEqual(await second.getAll('launches'), []);
  await store.activate(launch('b'), owner('b', 2));
  await second.put('launches', { ...launch('b'), sent: true });
  await store.activate(launch('b'), owner('b', 2));
  assert.equal((await second.get('launches', 'b')).sent, true);
  second.close();
  store.close();
  assert.deepEqual((await idb.databases()).map(db => db.name), [TIME_ATTACK_DB]);
  const reopened = await openTimeAttackStore(idb);
  assert.deepEqual((await reopened.getAll('launches')).map(item => item.id), ['b']);
  reopened.close();
});

test('stale writer cannot finish over a newer one; result and upload commit with the best together', async () => {
  const idb = new IDBFactory();
  const a = await openTimeAttackStore(idb);
  const b = await openTimeAttackStore(idb);
  const signal = new AbortController().signal;
  await a.begin(launch('a'), owner('a', 1), signal);
  await a.activate(launch('a'), owner('a', 1));
  await b.begin(launch('b'), owner('b', 2), signal);
  await b.activate(launch('b'), owner('b', 2));
  await assert.rejects(a.finish(owner('a', 1), receipt('a', 1500), { id: 'a' }), StaleTimeAttackWriter);
  const published = await b.finish(owner('b', 2), receipt('b', 3000), { id: 'b' });
  assert.deepEqual(published, { bestElapsedCs: 3000, newBest: true });
  await a.begin(launch('c'), owner('c', 3), signal);
  await a.activate(launch('c'), owner('c', 3));
  const slower = await a.finish(owner('c', 3), receipt('c', 4000), null);
  assert.deepEqual(slower, { bestElapsedCs: 3000, newBest: false });
  assert.deepEqual((await a.getAll('launches')).map(row => row.id), ['a','b','c']);
  assert.deepEqual((await a.getAll('records')).map(row => row.id), ['b','c']);
  assert.deepEqual((await a.getAll('outbox')).map(row => row.id), ['b']);
  a.close(); b.close();
});



test('only an interrupted start prepared under the real lock can be recovered', async () => {
  const idb = new IDBFactory();
  const a = await openTimeAttackStore(idb);
  const b = await openTimeAttackStore(idb);
  const attempt = { ...owner('a', 1), preparedWithLock: true };
  const prepared = { ...launch('a'), destination: 'mock' };
  await a.put('starts', { id: 'a', ownerEpoch: 1, request: { launchId: 'a' } });
  await a.begin(prepared, attempt, new AbortController().signal);
  assert.equal(await b.recoverPrepared({ exclusive: false }), false);
  assert.equal(await b.recoverPrepared({ exclusive: true, keepAttemptId: 'a' }), false);
  assert.equal(await b.recoverPrepared({ exclusive: true }), true);
  assert.equal(await b.recoverPrepared({ exclusive: true }), false);
  assert.equal((await b.get('starts', 'a')).abandoned, true);
  await assert.rejects(a.activate(prepared, attempt), StaleTimeAttackWriter);
  assert.deepEqual(await b.getAll('launches'), []);
  a.close(); b.close();
});
