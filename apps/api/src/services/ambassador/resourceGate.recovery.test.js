const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('missing operator signer rejects allocation before renting resources', async () => {
  let rentals = 0;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'resourceGate.js'), 'utf8'), {
    module,
    exports: module.exports,
    require: name => {
      if (name === '../../config/env') return {
        OPERATOR_WALLET: 'TOperator',
        TRON_PRIVATE_KEY: '',
        AMBASSADOR_ALLOCATION_REQUIRED_ENERGY: 120000,
        AMBASSADOR_ALLOCATION_REQUIRED_BANDWIDTH: 500
      };
      if (name === '../tron/client') return { tronWeb: {
        address: { fromPrivateKey: () => 'TOperator' },
        trx: { getAccountResources: async () => ({ EnergyLimit: 0, freeNetLimit: 600 }) }
      } };
      if (name === '../tronixRent/autoRent') return { rentResourcesWithTronixRent: async () => { rentals += 1; return {}; } };
      throw new Error(`unexpected dependency ${name}`);
    }
  });
  await assert.rejects(module.exports.ensureAmbassadorAllocationResources(), error => error.status === 503);
  assert.equal(rentals, 0);
});
