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
  t.mock.method(pool, 'query', async () => { await delay; return { rows: [] }; });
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
});
