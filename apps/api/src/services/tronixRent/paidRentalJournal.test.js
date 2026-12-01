const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { withPaidRentalIntent } = require('./paidRentalJournal');

const localUrl = process.env.TEST_DATABASE_URL;

test('paid rental journal persists signed payment and reuses it after restart', { skip: !localUrl }, async () => {
  const schema = `rental_test_${process.pid}_${Date.now()}`;
  const admin = new Pool({ connectionString: localUrl });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: localUrl, options: `-c search_path=${schema}` });
  try {
    await assert.rejects(withPaidRentalIntent(pool, 'claim-1', 'receiver-a', async intent => {
      assert.equal(intent.state, null);
      await intent.save({ orderId: 'order-1', signedTx: { txID: 'a'.repeat(64) } });
      throw new Error('lost broadcast reply');
    }), /lost broadcast reply/);
    await withPaidRentalIntent(pool, 'claim-1', 'receiver-a', async intent => {
      assert.equal(intent.state.orderId, 'order-1');
      assert.equal(intent.state.signedTx.txID, 'a'.repeat(64));
    });
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('a second operation cannot pay while first receiver order is unresolved', { skip: !localUrl }, async () => {
  const schema = `rental_test_${process.pid}_${Date.now()}`;
  const admin = new Pool({ connectionString: localUrl });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: localUrl, options: `-c search_path=${schema}` });
  try {
    await withPaidRentalIntent(pool, 'claim-1', 'receiver-a', intent => intent.save({ orderId: 'order-1', signedTx: { txID: 'a'.repeat(64) } }));
    await assert.rejects(withPaidRentalIntent(pool, 'claim-2', 'receiver-a', async () => {
      assert.fail('second payment path must not run');
    }), /Unresolved rental/);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('the same operation key cannot be rebound to another receiver', { skip: !localUrl }, async () => {
  const schema = `rental_test_${process.pid}_${Date.now()}`;
  const admin = new Pool({ connectionString: localUrl });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: localUrl, options: `-c search_path=${schema}` });
  try {
    await withPaidRentalIntent(pool, 'claim-1', 'receiver-a', intent => intent.save({ orderId: 'order-1' }));
    await assert.rejects(withPaidRentalIntent(pool, 'claim-1', 'receiver-b', intent =>
      intent.save({ orderId: 'order-2' })
    ), /another receiver/);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
