const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { TronWeb } = require('tronweb');

const dbUrl = process.env.INCOMING_PUSH_TEST_DATABASE_URL;
test('a confirmed event persists once, reaches only subscribed devices, and remains in the authenticated feed', { skip: !dbUrl }, async () => {
  const { createRepository } = require('./repository');
  const pool = new Pool({ connectionString: dbUrl });
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/20261209_incoming_push.sql'), 'utf8'));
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
