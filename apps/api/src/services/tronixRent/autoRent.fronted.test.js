const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('airdrop uses one authenticated fronted order and rejects unfulfilled delivery', async () => {
  const calls = [];
  let status = 'completed';
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'autoRent.js'), 'utf8'), {
    module, exports: module.exports, console, setTimeout,
    require: name => {
      if (name === 'node:crypto') return require('node:crypto');
      if (name === '../../config/env') return { TRONIX_RENT_DEFAULT_DURATION_SECONDS: 3600 };
      if (name === '../../db/pool') return { pool: {} };
      if (name === '../tron/client') return { tronWeb: {} };
      if (name === './paidRentalJournal') return { withPaidRentalIntent: () => { throw new Error('paid path used'); } };
      if (name === './client') return {
        isEnabled: () => true,
        createFrontedEnergyOrder: async input => {
          calls.push(input);
          return { quote: { quoteId: 'quote-1' }, order: {
            orderId: 'order-1', paymentStatus: 'fronted', fulfillmentStatus: status,
            energyAmount: 65000, bandwidthAmount: 350
          } };
        }
      };
      throw new Error(`unexpected dependency ${name}`);
    }
  });
  const run = () => module.exports.rentResourcesWithTronixRent({
    receiveAddress: 'receiver-wallet', energyNum: 65000, bandwidthNum: 350,
    requestPrefix: 'airdrop-telegram', context: { purpose: 'airdrop_send', claimId: 42 }
  });
  const delivered = await run();
  assert.equal(delivered.fulfillmentStatus, 'completed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].settlementType, 'wallet-airdrop');
  assert.match(calls[0].idempotencyKey, /^wallet-airdrop:/);
  status = 'failed';
  await assert.rejects(run(), /fulfillment failed/);
});
