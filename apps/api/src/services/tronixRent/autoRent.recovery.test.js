const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('lost payment broadcast response retries one signed TX and one broker order', async () => {
  const counters = { quotes: 0, orders: 0, signs: 0, sends: 0, submitted: [] };
  let fulfillmentStatus = 'completed';
  const saved = new Map();
  const tronWeb = {
    transactionBuilder: { sendTrx: async (_to, _amount, _from) => ({ txID: 'unsigned' }) },
    trx: {
      sign: async () => { counters.signs++; return { txID: 'a'.repeat(64), raw_data_hex: 'abcd', signature: ['12'] }; },
      sendRawTransaction: async () => {
        counters.sends++;
        if (counters.sends === 1) throw new Error('lost broadcast response');
        return { result: false, code: 'DUP_TRANSACTION_ERROR' };
      },
    },
  };
  const client = {
    isEnabled: () => true,
    createEnergyQuote: async () => { counters.quotes++; return { quoteId: 'quote-1' }; },
    createEnergyOrder: async () => { counters.orders++; return {
      orderId: 'order-1', paymentAddress: 'broker-wallet', paymentAmountSun: '2000000',
    }; },
    getEnergyOrder: async () => ({ orderId: 'order-1', paymentStatus: 'confirmed', fulfillmentStatus }),
    submitEnergyOrderPayment: async input => {
      counters.submitted.push(input);
      if (counters.submitted.length === 1) throw new Error('broker reply lost');
      return { paymentStatus: 'confirmed' };
    },
  };
  const journal = {
    withPaidRentalIntent: async (_pool, key, _receiver, fn) => {
      const state = saved.get(key) || null;
      return fn({ state, save: async patch => {
        const next = { ...(saved.get(key) || {}), ...patch };
        saved.set(key, next);
        return next;
      } });
    },
  };
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, 'autoRent.js'), 'utf8');
  vm.runInNewContext(source, {
    module, exports: module.exports, console, setTimeout: callback => { callback(); return 0; },
    require: name => {
      if (name === 'node:crypto') return require('node:crypto');
      if (name === '../../config/env') return {
        OPERATOR_WALLET: 'funding-wallet', OPERATOR_WALLET_PRIVATE_KEY: 'test-only-key',
        TRONIX_RENT_DEFAULT_DURATION_SECONDS: 3600,
      };
      if (name === '../tron/client') return { tronWeb };
      if (name === './client') return client;
      if (name === './paidRentalJournal') return journal;
      if (name === '../../db/pool') return { pool: {} };
      throw new Error(`unexpected dependency ${name}`);
    },
  });
  const run = () => module.exports.rentResourcesWithTronixRent({
    receiveAddress: 'receiver-wallet', energyNum: 60000, bandwidthNum: 300,
    requestPrefix: 'legacy-paid', context: { purpose: 'legacy_paid', claimId: 42 },
  });
  await assert.rejects(run(), /broker reply lost/);
  const result = await run();
  assert.equal(result.orderId, 'order-1');
  assert.equal(counters.quotes, 1);
  assert.equal(counters.orders, 1);
  assert.equal(counters.signs, 1);
  assert.equal(counters.sends, 2);
  assert.equal(counters.submitted.length, 2);
  assert.equal(counters.submitted[0].paymentTxHash, 'a'.repeat(64));

  fulfillmentStatus = 'failed';
  await assert.rejects(module.exports.rentResourcesWithTronixRent({
    receiveAddress: 'another-receiver', energyNum: 60000,
    requestPrefix: 'legacy-paid', context: { purpose: 'legacy_paid', claimId: 43 },
  }), /fulfillment failed/);

  fulfillmentStatus = 'pending';
  await assert.rejects(module.exports.rentResourcesWithTronixRent({
    receiveAddress: 'pending-receiver', energyNum: 60000,
    requestPrefix: 'legacy-paid', context: { purpose: 'legacy_paid', claimId: 44 },
  }), /fulfillment pending/);
});
