const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Pool } = require('pg');
const { randomUUID } = require('node:crypto');
const { createStore, createCodec } = require('./storage');
const { advance } = require('./worker');
const { createRepository } = require('../incoming-push/repository');
const { TronWeb } = require('tronweb');

test('different purposes reserve independently and concurrent admissions cannot overbook or reuse a rental', {
  skip: !process.env.SWAP_RELAY_TEST_DATABASE_URL,
}, async () => {
  const connectionString = process.env.SWAP_RELAY_TEST_DATABASE_URL;
  assert.match(connectionString, /^postgres(?:ql)?:\/\/[^/]*@127\.0\.0\.1:\d+\/swap_relay_test$/);
  const schema = 'parallel_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString });
  const db = new Pool({ connectionString, options: '-c search_path=' + schema });
  const expiresAt = Date.now() + 120_000;
  const id = () => randomUUID();
  const step = () => ({ txID: id().replaceAll('-', '').repeat(2), raw_data: { expiration: expiresAt } });
  const wallet = id(), capability = 'bc'.repeat(32);
  const job = kind => ({ id: id(), kind, wallet, expiresAt, feeBudgetSun: 40,
    intent: kind === 'send_transfer' ? { token: 'qa', recipient: 'qa', amountRaw: '10' } : {},
    steps: { swap: step() } });
  const swap = job('swap'), send = job('send_transfer'), buy = job('direct_buy');
  swap.steps.payment = step();
  swap.order = { id: id() };
  const reserve = async (candidate, siblings) => {
    const used = siblings.reduce((sum, row) => sum + row.reservation.trxSun, 0);
    return used + candidate.feeBudgetSun <= 100 ? { trxSun: candidate.feeBudgetSun } : null;
  };
  const store = createStore(db, createCodec('b1'.repeat(32)), { reserve, outgoingPush: () => true });
  const legacy = createStore(db, createCodec('b1'.repeat(32)));
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    for (const file of ['20261210_wallet_swap_relay.sql', '20261213_wallet_relay_reservations.sql',
      '20261213_wallet_relay_reservations_enable.sql',
      '20261209_incoming_push.sql', '20261210_outgoing_push.sql', '20261211_incoming_push_revocation_fence.sql'])
      await db.query(fs.readFileSync(require.resolve('../../db/migrations/' + file), 'utf8'));
    const stamp = Date.now();
    await db.query("INSERT INTO incoming_push_wallets(wallet,cursor) VALUES ($1, '{}')", [wallet]);
    await db.query(`INSERT INTO incoming_push_devices(wallet,token,secret_hash,locale,expires_at,start_ms,outgoing,outgoing_start_ms)
      VALUES ($1,$2,$3,'en',now() + interval '1 hour',$4,true,$4)`,
      [wallet, 'ExpoPushToken[parallel-fixture]', 'ac'.repeat(32), stamp - 5_000]);
    assert.equal((await store.accept(swap, capability)).id, swap.id);
    assert.equal((await store.accept(swap, capability)).id, swap.id);
    assert.equal((await legacy.accept(swap, capability)).id, swap.id, 'old dynos can recover the identical job');
    assert.equal(await legacy.accept(job('ambassador_withdraw'), capability), null,
      'old dynos cannot write a second, unreserved operation on a reserved wallet');
    const [a,b] = await Promise.all([store.accept(send, capability), store.accept(buy, capability)]);
    assert.equal([a,b].filter(Boolean).length, 1);
    const accepted = a ? send : buy;
    const declined = a ? buy : send;
    assert.equal(await store.accept({ ...job('liquidity_execute'), order: swap.order }, capability), null);
    assert.equal((await store.cancel(accepted.id, capability)).state, 'cancelled');
    assert.equal(await store.accept({ ...declined, order: swap.order }, capability), null, 'cannot reuse a paid-capable order');
    assert.equal((await store.accept(declined, capability)).id, declined.id);
    assert.equal((await store.status(swap.id, capability)).state, 'pending');
    const old = { ...job('direct_buy'), wallet: id() };
    assert.equal((await legacy.accept(old, capability)).id, old.id);
    assert.equal(await store.accept({ ...job('send_transfer'), wallet: old.wallet }, capability), null,
      'a previously accepted legacy operation must settle before the wallet can mix kinds');
    const terminal = async (operation, state) => store.withJob(operation.id,
      async () => ({ state, stage: 'swap', timestamp: stamp }));
    await Promise.all([terminal(swap, 'confirmed'), terminal(declined, 'failed')]);
    await Promise.all([terminal(swap, 'confirmed'), terminal(declined, 'failed')]);
    const { rows } = await db.query(`SELECT data FROM incoming_push_events WHERE wallet=$1 ORDER BY data->>'type'`, [wallet]);
    assert.deepEqual(rows.map(row => row.data), [
      { key: declined.steps.swap.txID, purpose: declined.kind, type: 'error', timestamp: stamp },
      { key: swap.steps.swap.txID, purpose: 'swap', type: 'success', timestamp: stamp },
    ]);
    assert.equal(Number((await db.query('SELECT count(*) FROM incoming_push_jobs')).rows[0].count), 2);
  } finally {
    await db.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});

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

test('cancel fences an active dispatch and later reconciles the claimed payment without another send', {
  skip: !process.env.SWAP_RELAY_TEST_DATABASE_URL,
}, async () => {
  const connectionString = process.env.SWAP_RELAY_TEST_DATABASE_URL;
  assert.match(connectionString, /^postgres(?:ql)?:\/\/[^/]*@127\.0\.0\.1:\d+\/swap_relay_test$/);
  const db = new Pool({ connectionString });
  const one = createStore(db, createCodec('a1'.repeat(32)));
  const two = createStore(db, createCodec('a1'.repeat(32)));
  const id = randomUUID(), expiresAt = Date.now() + 120_000;
  const hash = () => randomUUID().replaceAll('-', '').repeat(2);
  const step = () => ({ txID: hash(), raw_data: { expiration: expiresAt } });
  const job = { id, expiresAt, wallet: id, order: { id: randomUUID(), expiresAt },
    feeBudgetSun: 1, steps: { payment: step(), swap: step() } };
  const capability = 'ab'.repeat(32);
  let entered, release, running;
  const enteredGate = new Promise(resolve => { entered = resolve; });
  const releaseGate = new Promise(resolve => { release = resolve; });
  let submissions = 0;
  const run = (store, receipt, send = async () => assert.fail('stopped job must not send')) =>
    store.withJob(id, (saved, journal, claim, row) => advance(saved, journal, {
      stage: row.stage, now: Date.now, receipt: async () => receipt, readiness: async () => true,
      claimDispatch: claim, submit: send,
    }));
  try {
    await db.query(fs.readFileSync(require.resolve('../../db/migrations/20261210_wallet_swap_relay.sql'), 'utf8'));
    await one.accept(job, capability);
    running = run(one, 'unknown', async () => { submissions++; entered(); await releaseGate; });
    await enteredGate;
    const busy = await two.cancel(id, capability);
    assert.equal(busy.state, 'pending');
    assert.notEqual(busy.stop_requested, true, 'a live send is not acknowledged as stopped');
    release();
    await running;
    const stopping = await two.cancel(id, capability);
    assert.equal(stopping.state, 'pending', 'old clients must not retire the job during reconciliation');
    assert.equal(stopping.stop_requested, true);
    assert.equal(stopping.payment_outcome, 'unknown');
    assert.equal((await db.query('SELECT payload FROM wallet_swap_relay WHERE id=$1', [id])).rows[0].payload, null);
    await run(two, 'unknown');
    assert.equal((await one.status(id, capability)).state, 'pending');
    await db.query('UPDATE wallet_swap_relay SET next_run_at=now() WHERE id=$1', [id]);
    await run(one, 'absent');
    const closed = await two.status(id, capability);
    assert.equal(closed.state, 'cancelled');
    assert.equal(closed.payment_outcome, 'absent');
    assert.equal(submissions, 1);
  } finally {
    release();
    await running?.catch(() => {});
    await db.query('DELETE FROM wallet_swap_relay WHERE id=$1', [id]).catch(() => {});
    await db.end();
  }
});

test('an accepted cancel while readiness is in progress defeats the stale worker claim', {
  skip: !process.env.SWAP_RELAY_TEST_DATABASE_URL,
}, async () => {
  const connectionString = process.env.SWAP_RELAY_TEST_DATABASE_URL;
  assert.match(connectionString, /^postgres(?:ql)?:\/\/[^/]*@127\.0\.0\.1:\d+\/swap_relay_test$/);
  const db = new Pool({ connectionString });
  const store = createStore(db, createCodec('a2'.repeat(32)));
  const id = randomUUID(), expiresAt = Date.now() + 120_000;
  const swap = { txID: id.replaceAll('-', '').repeat(2), raw_data: { expiration: expiresAt } };
  const capability = 'ac'.repeat(32);
  let entered, release, pending;
  const enteredGate = new Promise(resolve => { entered = resolve; });
  const releaseGate = new Promise(resolve => { release = resolve; });
  try {
    await db.query(fs.readFileSync(require.resolve('../../db/migrations/20261210_wallet_swap_relay.sql'), 'utf8'));
    await store.accept({ id, expiresAt, wallet: id, feeBudgetSun: 1, steps: { swap } }, capability);
    pending = store.withJob(id, (saved, journal, claim) => advance(saved, journal, {
      now: Date.now, receipt: async () => 'unknown',
      readiness: async () => { entered(); await releaseGate; return true; },
      claimDispatch: claim, submit: async () => assert.fail('no broadcast after a confirmed cancellation'),
    }));
    await enteredGate;
    const result = await store.cancel(id, capability);
    assert.equal(result.state, 'cancelled');
    assert.equal(result.stop_requested, true);
    release();
    await pending;
    const { rows: [row] } = await db.query('SELECT journal FROM wallet_swap_relay WHERE id=$1', [id]);
    assert.deepEqual(row.journal, { stopRequested: true });
  } finally {
    release();
    await pending?.catch(() => {});
    await db.query('DELETE FROM wallet_swap_relay WHERE id=$1', [id]).catch(() => {});
    await db.end();
  }
});

test('a finalized relay swap queues one result for an opted-in device without an app watch', {
  skip: !process.env.SWAP_RELAY_TEST_DATABASE_URL,
}, async () => {
  const connectionString = process.env.SWAP_RELAY_TEST_DATABASE_URL;
  assert.match(connectionString, /^postgres(?:ql)?:\/\/[^/]*@(?:127\.0\.0\.1|localhost):\d+\/swap_relay_test$/);
  const pool = new Pool({ connectionString });
  try {
    for (const file of ['20261209_incoming_push.sql', '20261210_outgoing_push.sql', '20261210_wallet_swap_relay.sql',
      '20261211_incoming_push_revocation_fence.sql']) {
      await pool.query(fs.readFileSync(require.resolve('../../db/migrations/' + file), 'utf8'));
    }
    const tron = new TronWeb({ fullHost: 'https://no-chain.invalid' });
    const { address, privateKey } = await tron.createAccount();
    const wallet = address.base58;
    const repo = createRepository(pool);
    const input = { wallet, token: 'ExpoPushToken[' + wallet + ']', secret: 'ca'.repeat(32), outgoing: true };
    const challenge = await repo.challenge(input);
    const proof = await tron.trx.signMessageV2(challenge.message, privateKey);
    assert.equal(await repo.register({ ...input, proof, challengeId: challenge.id }), true);
    const store = createStore(pool, createCodec('01'.repeat(32)), { outgoingPush: () => true });
    const swap = { txID: 'd'.repeat(64), raw_data: { expiration: Date.now() + 120000 } };
    const job = { id: randomUUID(), wallet, expiresAt: swap.raw_data.expiration, feeBudgetSun: 42, steps: { swap } };
    const capability = '5a'.repeat(32);
    await store.accept(job, capability);
    const due = () => pool.query('UPDATE wallet_swap_relay SET next_run_at=now() WHERE id=$1', [job.id]);
    await store.withJob(job.id, async (_job, _journal, claim) => {
      assert.equal(await claim('swap', swap, Date.now()), true);
      return { state: 'pending', stage: 'swap', included: true };
    });
    assert.equal((await store.status(job.id, capability)).swap_included, true);
    assert.deepEqual(await repo.feed(wallet, input.secret, '0', true), []);
    const timestamp = Date.now() + 1;
    await due();
    const finish = async () => ({ state: 'confirmed', stage: 'swap', timestamp });
    await store.withJob(job.id, finish);
    await store.withJob(job.id, finish);
    const [event, ...duplicates] = await repo.feed(wallet, input.secret, '0', true);
    assert.deepEqual(duplicates, []);
    assert.deepEqual({ key: event.key, type: event.type, purpose: event.purpose, timestamp: event.timestamp },
      { key: swap.txID, type: 'success', purpose: 'swap', timestamp });
    const [push] = (await repo.claimJobs()).filter(row => row.token === input.token);
    assert.equal(push.data.key, swap.txID);
    assert.equal((await repo.claimJobs()).filter(row => row.token === input.token).length, 0);
  } finally { await pool.end(); }
});

test('a contract job reserves the same wallet fence and settles with its purpose after payload shredding', {
  skip: !process.env.SWAP_RELAY_TEST_DATABASE_URL,
}, async () => {
  const connectionString = process.env.SWAP_RELAY_TEST_DATABASE_URL;
  assert.match(connectionString, /^postgres(?:ql)?:\/\/[^/]*@(?:127\.0\.0\.1|localhost):\d+\/swap_relay_test$/);
  const pool = new Pool({ connectionString });
  const codec = createCodec('42'.repeat(32));
  const store = createStore(pool, codec, { outgoingPush: () => true });
  const successor = createStore(pool, codec, { outgoingPush: () => true });
  const capability = 'ab'.repeat(32);
  try {
    for (const file of ['20261209_incoming_push.sql', '20261210_outgoing_push.sql', '20261210_wallet_swap_relay.sql',
      '20261211_incoming_push_revocation_fence.sql']) {
      await pool.query(fs.readFileSync(require.resolve('../../db/migrations/' + file), 'utf8'));
    }
    const tron = new TronWeb({ fullHost: 'https://no-chain.invalid' });
    const { address, privateKey } = await tron.createAccount();
    const wallet = address.base58;
    const repo = createRepository(pool);
    const input = { wallet, token: 'ExpoPushToken[' + wallet + ']', secret: 'cd'.repeat(32), outgoing: true };
    const challenge = await repo.challenge(input);
    const proof = await tron.trx.signMessageV2(challenge.message, privateKey);
    assert.equal(await repo.register({ ...input, proof, challengeId: challenge.id }), true);

    const expiresAt = Date.now() + 120_000;
    const makeJob = (kind, intent) => {
      const id = randomUUID();
      return { id, wallet, kind, intent, order: null, expiresAt, feeBudgetSun: 42,
        steps: { swap: { txID: id.replaceAll('-', '').repeat(2), raw_data: { expiration: expiresAt } } } };
    };
    const registration = makeJob('ambassador_registration', { slugHash: 'ad'.repeat(32) });
    const execution = makeJob('liquidity_execute', {});
    const [regRow, execRow] = await Promise.all([store.accept(registration, capability), successor.accept(execution, capability)]);
    assert.equal(Number(Boolean(regRow)) + Number(Boolean(execRow)), 1, 'only one concurrent operation may reserve the wallet');
    if (execRow) {
      // The winner is nondeterministic. Release execution so registration can
      // exercise shredding and settlement with a nonempty intent below.
      assert.equal((await successor.cancel(execution.id, capability)).state, 'cancelled');
      assert.equal((await store.accept(registration, capability)).kind, 'ambassador_registration');
    }
    assert.equal((await successor.accept(registration, capability)).id, registration.id, 'an exact retry is idempotent');
    assert.equal((await successor.status(registration.id, capability)).kind, 'ambassador_registration');
    assert.equal(await successor.accept({ ...registration, kind: 'liquidity_execute' }, capability), null);
    assert.equal(await successor.accept({ ...registration, intent: { slugHash: 'be'.repeat(32) } }, capability), null);

    const record = async () => (await pool.query('SELECT journal,payload FROM wallet_swap_relay WHERE id=$1', [registration.id])).rows[0];
    const { journal, payload } = await record();
    assert.deepEqual(journal, { kind: 'ambassador_registration' });
    assert.equal(payload.includes(registration.intent.slugHash), false);
    assert.deepEqual(codec.open(registration.id, payload).intent, registration.intent);
    await pool.query("UPDATE wallet_swap_relay SET expires_at=now() - interval '1 second' WHERE id=$1", [registration.id]);
    await store.shredExpired();
    assert.equal((await record()).payload, null);

    const fresh = makeJob('direct_buy', { callValueSun: 100 });
    assert.equal(await successor.accept(fresh, capability), null, 'shredding must not release a pending wallet fence');
    const timestamp = Date.now();
    await successor.withJob(registration.id, async (saved, durable) => {
      assert.equal(saved, null);
      assert.equal(durable.kind, 'ambassador_registration');
      return { state: 'confirmed', stage: 'swap', timestamp };
    });
    const events = await repo.feed(wallet, input.secret, '0', true);
    assert.deepEqual(events.map(({ key, type, purpose }) => ({ key, type, purpose })),
      [{ key: registration.steps.swap.txID, type: 'success', purpose: 'ambassador_registration' }]);
    assert.deepEqual((await record()).journal, { kind: 'ambassador_registration' });
    assert.equal((await store.accept(fresh, capability)).kind, 'direct_buy');
  } finally { await pool.end(); }
});
