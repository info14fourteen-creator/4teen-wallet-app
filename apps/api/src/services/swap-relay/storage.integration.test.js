const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Pool } = require('pg');
const { randomUUID } = require('node:crypto');
const { createStore, createCodec } = require('./storage');
const { advance } = require('./worker');

test('Postgres restart, idempotent acceptance, exclusive worker claim and cancellation', {
  skip: !process.env.SWAP_RELAY_TEST_DATABASE_URL,
}, async () => {
  const connectionString = process.env.SWAP_RELAY_TEST_DATABASE_URL;
  assert.match(connectionString, /^postgres(?:ql)?:\/\/[^/]*@(?:127\.0\.0\.1|localhost):\d+\/swap_relay_test$/, 'isolated DB only');
  const pool = new Pool({ connectionString }), successor = new Pool({ connectionString });
  const codec = createCodec('ab'.repeat(32)), secret = 'cd'.repeat(32);
  const expiry = Date.now() + 120000;
  const makeStep = n => ({ txID: n.repeat(64), raw_data: { expiration: expiry,
    ref_block_bytes: 'aabb', ref_block_hash: 'ccdd'.repeat(4) }, signature: ['sensitive-signed-bytes'] });
  const job = { id: randomUUID(), wallet: 'qa-test-wallet', expiresAt: expiry, feeBudgetSun: 42,
    order: { id: randomUUID(), expiresAt: expiry }, steps: { payment: makeStep('a'), swap: makeStep('b') } };
  const submits = [], observed = new Map();
  async function tick(store, opts = {}) {
    await store.withJob(job.id, (stored, journal, claim) => advance(stored, journal, {
      now: Date.now, receipt: async tx => observed.get(tx.txID) ?? 'unknown',
      readiness: opts.ready ?? (async () => true), claimDispatch: claim,
      submit: async (stage, tx) => { submits.push([stage, tx.txID]); if (opts.drop) throw Error('response lost'); },
    }));
  }
  try {
    await pool.query(fs.readFileSync(require.resolve('../../db/migrations/20261210_wallet_swap_relay.sql'), 'utf8'));
    const one = createStore(pool, codec), two = createStore(successor, codec);
    assert.equal((await one.accept(job, secret)).stage, 'payment');
    assert.equal((await two.accept(job, secret)).id, job.id);
    assert.equal(await two.accept({ ...job, id: randomUUID() }, secret), null);
    assert.equal(await two.accept({ ...job, feeBudgetSun: 43 }, secret), null);
    assert.equal(await two.status(job.id, 'e'.repeat(64)), null);
    const { rows: [db] } = await pool.query('SELECT payload FROM wallet_swap_relay WHERE id=$1', [job.id]);
    assert.equal(db.payload.includes('sensitive-signed-bytes'), false);
    let release, entered;
    const enteredGate = new Promise(resolve => { entered = resolve; });
    const wait = new Promise(resolve => { release = resolve; });
    const first = tick(one, { drop: true, ready: async () => { entered(); await wait; return true; } });
    await enteredGate;
    await tick(two);
    assert.deepEqual(submits, []);
    release();
    await first;
    observed.set(job.steps.payment.txID, 'included-success');
    await pool.query('UPDATE wallet_swap_relay SET next_run_at = now() WHERE id=$1', [job.id]);
    await tick(two);
    assert.equal((await two.cancel(job.id, secret)).state, 'pending', 'swap dispatch already owns the job');
    observed.set(job.steps.swap.txID, 'solid-success');
    await pool.query('UPDATE wallet_swap_relay SET next_run_at = now() WHERE id=$1', [job.id]);
    await tick(two);
    assert.equal((await one.status(job.id, secret)).state, 'confirmed');
    assert.deepEqual(submits, [['payment', 'a'.repeat(64)], ['swap', 'b'.repeat(64)]]);
    const closed = await pool.query('SELECT payload FROM wallet_swap_relay WHERE id=$1', [job.id]);
    assert.equal(closed.rows[0].payload, null);
    const next = { ...job, id: randomUUID(), order: null, steps: { swap: makeStep('c') } };
    await two.accept(next, secret);
    assert.equal((await two.cancel(next.id, secret)).state, 'cancelled');
  } finally {
    await pool.end();
    await successor.end();
  }
});
