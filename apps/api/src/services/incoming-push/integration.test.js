const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { TronWeb } = require('tronweb');

const dbUrl = process.env.INCOMING_PUSH_TEST_DATABASE_URL;
async function migrate(pool) {
  for (const file of ['20261209_incoming_push.sql', '20261210_outgoing_push.sql', '20261211_incoming_push_revocation_fence.sql']) {
    const filename = path.join(__dirname, '../../db/migrations', file);
    await pool.query(fs.readFileSync(filename, 'utf8'));
  }
}

test('only an authenticated subscription can persist one bounded outbound watch', { skip: !dbUrl }, async () => {
  const { createRepository } = require('./repository');
  const pool = new Pool({ connectionString: dbUrl });
  try {
    await migrate(pool);
    const repo = createRepository(pool);
    const tron = new TronWeb({ fullHost: 'https://api.trongrid.io' });
    const { address, privateKey } = await tron.createAccount();
    const input = { wallet: address.base58, token: 'ExpoPushToken[' + address.base58 + ']', secret: 'a'.repeat(64), locale: 'ru', outgoing: true };
    const challenge = await repo.challenge(input);
    const proof = await tron.trx.signMessageV2(challenge.message, privateKey);
    assert.equal(await repo.register({ ...input, proof, challengeId: challenge.id }), true);
    const legacy = { ...input, token: 'ExpoPushToken[old_' + address.base58 + ']', secret: 'd'.repeat(64), outgoing: false };
    const legacyChallenge = await repo.challenge(legacy);
    const legacyProof = await tron.trx.signMessageV2(legacyChallenge.message, privateKey);
    assert.equal(await repo.register({ ...legacy, outgoing: true, proof: legacyProof, challengeId: legacyChallenge.id }), false);
    assert.equal(await repo.register({ ...legacy, proof: legacyProof, challengeId: legacyChallenge.id }), true);
    const hash = 'b'.repeat(64);
    assert.equal(await repo.watchOutgoing(input.wallet, 'c'.repeat(64), hash, 'swap'), false);
    assert.equal(await repo.watchOutgoing(input.wallet, input.secret, hash, 'swap'), true);
    assert.equal(await repo.watchOutgoing(input.wallet, input.secret, hash, 'direct_buy'), false);
    assert.equal(await repo.watchOutgoing(input.wallet, input.secret, hash, 'swap'), true);
    const [watch] = (await repo.claimOutgoing()).filter(row => row.wallet === input.wallet);
    assert.equal(watch.tx_id, hash);
    assert.equal(watch.purpose, 'swap');
    assert.equal((await repo.claimOutgoing()).filter(row => row.wallet === input.wallet).length, 0);
    const event = { key: hash, purpose: 'swap', type: 'success', timestamp: Date.now() + 1 };
    assert.equal(await repo.record(input.wallet, event), true);
    assert.equal(await repo.record(input.wallet, event), false);
    assert.equal((await repo.feed(input.wallet, input.secret)).length, 0);
    assert.equal((await repo.feed(input.wallet, input.secret, '0', true))[0].key, hash);
    const jobs = (await repo.claimJobs()).filter(row => [input.token, legacy.token].includes(row.token));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].data.type, 'success');
    await repo.finishOutgoing(watch);
    assert.equal((await pool.query('SELECT 1 FROM outgoing_push_watches WHERE wallet=$1', [input.wallet])).rowCount, 0);
  } finally { await pool.end(); }
});

test('a confirmed event persists once, reaches only subscribed devices, and remains in the authenticated feed', { skip: !dbUrl }, async () => {
  const { createRepository } = require('./repository');
  const pool = new Pool({ connectionString: dbUrl });
  try {
    await migrate(pool);
    const repo = createRepository(pool);
    const tron = new TronWeb({ fullHost: 'https://api.trongrid.io' });
    const { address, privateKey } = await tron.createAccount();
    const wallet = address.base58;
    async function register(token, secret) {
      const request = { wallet, token, secret, locale: 'ru' };
      const challenge = await repo.challenge(request);
      assert.match(challenge.message, /^4TEEN Wallet incoming notifications\n/);
      const proof = await tron.trx.signMessageV2(challenge.message, privateKey);
      assert.equal(await repo.register({ ...request, proof, challengeId: challenge.id }), true);
      assert.equal(await repo.register({ ...request, proof, challengeId: challenge.id }), false);
    }
    const secret = 'a'.repeat(64);
    await register('ExpoPushToken[device1]', secret);
    await register('ExpoPushToken[device2]', 'b'.repeat(64));
    const event = { key: `incoming:${'a'.repeat(64)}:trx`, amount: '1.2', symbol: 'TRX', timestamp: Date.now() + 5 };
    assert.equal(await repo.record(wallet, event), true);
    assert.equal(await repo.record(wallet, event), false);
    assert.equal(await repo.feed(wallet, 'c'.repeat(64)), null);
    const [saved] = await repo.feed(wallet, secret);
    assert.match(saved.sequence, /^[1-9]\d*$/);
    assert.deepEqual(saved, { ...event, sequence: saved.sequence });
    const jobs = await repo.claimJobs();
    assert.equal(jobs.length, 2);
    assert.equal(new Set(jobs.map(job => job.token)).size, 2);
    assert.equal((await repo.claimJobs()).length, 0);
    await repo.ticket(jobs[0], 'ticket-1');
    await repo.finish(jobs[1], 'DeviceNotRegistered');
    const revokedSecret = jobs[1].token.endsWith('device2]') ? 'b'.repeat(64) : secret;
    assert.equal(await repo.feed(wallet, revokedSecret), null);
    const keptSecret = revokedSecret === secret ? 'b'.repeat(64) : secret;
    assert.equal((await repo.feed(wallet, keptSecret)).length, 1);
    if (keptSecret !== secret) assert.equal(await repo.revoke(wallet, keptSecret), true);
    else assert.equal(await repo.revoke(wallet, secret), true);
    assert.equal(await repo.feed(wallet, secret), null);
  } finally { await pool.end(); }
});

test('revocation invalidates pending challenges for only that subscription and a fresh opt-in still works', { skip: !dbUrl }, async () => {
  const { createRepository } = require('./repository');
  const pool = new Pool({ connectionString: dbUrl });
  try {
    await migrate(pool);
    const repo = createRepository(pool);
    const tron = new TronWeb({ fullHost: 'http://127.0.0.1:1' });
    const { address, privateKey } = await tron.createAccount();
    const input = { wallet: address.base58, token: 'ExpoPushToken[fixture_primary]', secret: 'a'.repeat(64) };
    const first = await repo.challenge(input);
    const renewal = await repo.challenge({ ...input, locale: 'ru', outgoing: true });
    const sibling = await repo.challenge({ ...input, token: 'ExpoPushToken[fixture_sibling]', secret: 'b'.repeat(64) });

    // Revocation must fence a first opt-in even if no device row was committed.
    assert.equal(await repo.revoke(input.wallet, input.secret), false);
    const remaining = await pool.query('SELECT id FROM incoming_push_challenges WHERE id = ANY($1::uuid[])',
      [[first.id, renewal.id, sibling.id]]);
    assert.deepEqual(remaining.rows.map(row => row.id), [sibling.id]);

    const next = await repo.challenge(input);
    const proof = await tron.trx.signMessageV2(next.message, privateKey);
    assert.equal(await repo.register({ ...input, proof, challengeId: next.id }), true);
    assert.deepEqual(await repo.feed(input.wallet, input.secret), []);
    assert.equal(await repo.revoke(input.wallet, input.secret), true);
    assert.equal(await repo.feed(input.wallet, input.secret), null);
  } finally { await pool.end(); }
});
