const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');

test('recovery schema supports fresh ambassador and purchase records without invented history', async (t) => {
  if (!process.env.TEST_DATABASE_URL) return t.skip('TEST_DATABASE_URL is required');
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  const schema = `recovery_test_${randomUUID().replace(/-/g, '')}`;
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    const migrationPath = path.join(__dirname, 'migrations/20261201_recovery_core.sql');
    const sql = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : '';
    if (sql) {
      await client.query(sql);
      await client.query(sql);
    }
    const tables = await client.query(`SELECT table_name FROM information_schema.tables
      WHERE table_schema = $1 AND table_name IN
      ('ambassadors','buyers','buyer_bindings','purchases','controller_purchase_allocations','ambassador_reward_withdrawals')
      ORDER BY table_name`, [schema]);
    assert.equal(tables.rowCount, 6);
    const empty = await client.query('SELECT count(*)::int AS n FROM ambassadors');
    assert.equal(empty.rows[0].n, 0);
    await client.query(`INSERT INTO ambassadors (ambassador_wallet, slug, exists_on_chain, active, created_at_chain)
      VALUES ('TTestRecoveryWallet', 'recovery-test', true, true, 1700000000)`);
    const chainTime = await client.query(`SELECT created_at_chain::text AS value FROM ambassadors WHERE ambassador_wallet = 'TTestRecoveryWallet'`);
    assert.equal(chainTime.rows[0].value, '1700000000');
    await client.query(`INSERT INTO purchases (tx_hash, purchase_id, buyer_wallet, status)
      VALUES ('test-purchase', 'test-purchase', 'TTestBuyer', 'detected')`);
    await client.query(`INSERT INTO buyer_bindings (buyer_wallet, ambassador_wallet, binding_tx_hash)
      VALUES ('TTestBuyer', 'TTestRecoveryWallet', 'test-binding')`);
    const joined = await client.query(`SELECT a.slug, p.status, b.buyer_wallet
      FROM ambassadors a JOIN buyer_bindings b ON b.ambassador_wallet = a.ambassador_wallet
      JOIN purchases p ON p.buyer_wallet = b.buyer_wallet`);
    assert.deepEqual(joined.rows[0], { slug: 'recovery-test', status: 'detected', buyer_wallet: 'TTestBuyer' });

    process.env.PGHOST = '127.0.0.1';
    process.env.PGPORT = new URL(process.env.TEST_DATABASE_URL).port;
    process.env.PGDATABASE = new URL(process.env.TEST_DATABASE_URL).pathname.slice(1);
    process.env.PGUSER = new URL(process.env.TEST_DATABASE_URL).username;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const { pool } = require('./pool');
    const { upsertAmbassador, getAmbassadorByWallet } = require('./queries/ambassadors');
    const { upsertBuyer } = require('./queries/buyers');
    const { upsertBuyerBinding } = require('./queries/buyerBindings');
    const { upsertReconciledPurchase } = require('./queries/purchases');
    try {
      await upsertAmbassador({ ambassador_wallet: 'TAnotherWallet', slug: 'another', created_at_chain: 1700000000 });
      await upsertBuyer({ buyerWallet: 'TAnotherBuyer', boundAmbassadorWallet: 'TAnotherWallet', txHash: 'tx-two', blockTime: '2026-12-01T00:00:00Z' });
      await upsertBuyerBinding({ buyerWallet: 'TAnotherBuyer', ambassadorWallet: 'TAnotherWallet', bindingAt: '2026-12-01T00:00:00Z', source: 'chain', eventName: 'Bound', bindingTxHash: 'bind-two' });
      await upsertReconciledPurchase({ txHash: 'tx-two', purchaseId: 'purchase-two', buyerWallet: 'TAnotherBuyer', purchaseAmountSun: '100', ownerShareSun: '90', resolvedAmbassadorWallet: 'TAnotherWallet' });
      const another = await getAmbassadorByWallet('TAnotherWallet');
      assert.equal(String(another.created_at_chain), '1700000000');
      const purchase = await client.query("SELECT status FROM purchases WHERE tx_hash = 'tx-two'");
      assert.equal(purchase.rows[0].status, 'attributed');
    } finally {
      await pool.end();
    }
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  }
});
