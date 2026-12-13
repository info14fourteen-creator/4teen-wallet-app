const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');

test('relay readiness stays unavailable until the worker reads the queue', async t => {
  process.env.WALLET_SWAP_RELAY_ENABLED = 'true';
  process.env.WALLET_SWAP_RELAY_KEY = 'ab'.repeat(32);
  process.env.DATABASE_URL = 'postgres://qa@127.0.0.1:1/unused';
  const runtime = require('./runtime');
  const { pool } = require('../../db/pool');
  let release;
  const delay = new Promise(resolve => { release = resolve; });
  let queueReads = 0;
  t.mock.method(pool, 'query', async sql => {
    await delay;
    if (sql.includes('SELECT id FROM wallet_swap_relay')) queueReads++;
    return { rows: [] };
  });
  const app = express();
  app.use('/swap-relay', require('../../routes/swap-relay'));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { release(); server.close(); });
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/swap-relay/ready`;

  runtime.startSwapRelayWorker();
  assert.equal((await fetch(endpoint)).status, 503);
  release();
  const response = await fetch(endpoint);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { version: 1 });
  // A durable accepted job can nudge the worker without waiting on the next
  // interval. Bursts are coalesced rather than creating concurrent ticks.
  const readsBeforeWake = queueReads;
  runtime.wakeSwapRelayWorker();
  runtime.wakeSwapRelayWorker();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queueReads, readsBeforeWake + 1);
});

test('relay status preserves pending for old clients until a stop is reconciled', async t => {
  const runtime = require('./runtime');
  t.mock.method(runtime, 'enabled', () => true);
  const id = 'a'.repeat(36);
  let row = { id, expires_at: new Date(20_000), swap_hash: 'b'.repeat(64), stage: 'payment',
    order_id: 'order-fixture', payment_hash: 'c'.repeat(64), payment_attempted: true,
    stop_requested: true, payment_outcome: 'unknown', approval_outcome: 'not-attempted', state: 'pending' };
  t.mock.method(runtime, 'getStore', () => ({
    status: async () => row,
    cancel: async () => row,
  }));
  const app = express();
  app.use('/swap-relay', require('../../routes/swap-relay'));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/swap-relay/jobs/${id}`;
  const headers = { Authorization: 'Bearer ' + 'd'.repeat(64) };
  const stopped = await (await fetch(endpoint, { method: 'DELETE', headers })).json();
  assert.equal(stopped.state, 'pending');
  assert.equal(stopped.stopRequested, true);
  assert.equal(stopped.paymentOutcome, 'unknown');
  assert.equal(stopped.paymentAttempted, true);
  row = { ...row, state: 'cancelled', payment_outcome: 'absent' };
  const terminal = await (await fetch(endpoint, { headers })).json();
  assert.equal(terminal.state, 'cancelled');
  assert.equal(terminal.paymentAttempted, false, 'old clients may release a proven nonpayment');
  assert.equal(terminal.paymentOutcome, 'absent');
});

test('one shared worker advertises v2 separately and legacy status cannot expose Send jobs', async t => {
  const runtime = require('./runtime');
  t.mock.method(runtime, 'enabled', () => true);
  t.mock.method(runtime, 'workerReady', () => true);
  const id = 'a'.repeat(36);
  t.mock.method(runtime, 'getStore', () => ({ status: async () => ({
    id, kind: 'send_transfer', state: 'confirmed', stage: 'swap',
    swap_hash: 'b'.repeat(64), expires_at: new Date(20_000),
  }) }));
  const app = express();
  const routes = require('../../routes/swap-relay');
  app.use('/swap-relay', routes);
  if (routes.operationRouter) app.use('/operation-relay', routes.operationRouter);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await fetch(url + '/swap-relay/ready')).json(), { version: 1 });
  const ready = await fetch(url + '/operation-relay/ready');
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { version: 2, rentalFallback: true });
  const req = { headers: { Authorization: 'Bearer ' + 'd'.repeat(64) } };
  assert.equal((await fetch(url + '/swap-relay/jobs/' + id, req)).status, 404);
  const status = await (await fetch(url + '/operation-relay/jobs/' + id, req)).json();
  assert.equal(status.kind, 'send_transfer');
  assert.equal(status.state, 'confirmed');
});
