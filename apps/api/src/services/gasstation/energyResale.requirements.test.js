const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { resolveResourceRequirements } = require('./energyResale');

test('TronixRent payment must go to the configured operator wallet', () => {
  const { assertTronixPaymentAddress } = require('./energyResale');
  assert.equal(assertTronixPaymentAddress('TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT',
    'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT'), 'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT');
  assert.throws(() => assertTronixPaymentAddress('TSbK3B9cgkVEYtipqZzeE9trChd8QmZkqp',
    'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT'), error =>
    /unexpected payment address/i.test(error.message) && error.status === 409);
  assert.throws(() => assertTronixPaymentAddress('',
    'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT'), /unexpected payment address/i);
});

test('explicit zero energy is not replaced by ambassador default', () => {
  const result = resolveResourceRequirements({ requiredEnergy: 0, requiredBandwidth: 450 },
    { requiredEnergy: 100000, requiredBandwidth: 0 });
  assert.deepEqual(result, { requiredEnergy: 0, requiredBandwidth: 450 });
});

test('omitted fields retain defaults; explicit zero bandwidth remains zero', () => {
  assert.deepEqual(resolveResourceRequirements({}, { requiredEnergy: 100000, requiredBandwidth: 50 }),
    { requiredEnergy: 100000, requiredBandwidth: 50 });
  assert.deepEqual(resolveResourceRequirements({ requiredBandwidth: 0 },
    { requiredEnergy: 100000, requiredBandwidth: 50 }),
    { requiredEnergy: 100000, requiredBandwidth: 0 });
});

test('wallet rentals require the restricted provider policy before any order can open', async t => {
  const env = require('../../config/env');
  const { getEnergyResalePackage, quoteRelaySendRental, previewWalletRental } = require('./energyResale');
  const wallet = 'TL4njPqwbSisctdtjMCRwW8vz7QacKoz4m';
  const paymentAddress = 'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT';
  const requests = [];
  let confirmsPolicy = false;
  let staked = 350;
  let lastOffer;
  const { tronWeb } = require('../tron/client');
  const originalRead = tronWeb.trx.getAccountResources;
  tronWeb.trx.getAccountResources = async () => ({ NetLimit: staked, freeNetLimit: 0 });
  t.after(() => { tronWeb.trx.getAccountResources = originalRead; });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path: req.url, input });
    res.setHeader('Content-Type', 'application/json');
    const quote = { ready: true, quoteId: 'quote_fixture', receiverAddress: wallet, amountSun: '4123000',
      energyAmount: 130097, bandwidthAmount: input.bandwidthAmount,
      durationSeconds: input.durationSeconds === 3600 ? 3600 : 900,
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      ...(confirmsPolicy && { walletSwap: true }) };
    if (req.url === '/v1/energy/quote') {
      lastOffer = quote;
      res.end(JSON.stringify(quote));
    } else {
      res.end(JSON.stringify({ ...lastOffer, orderId: 'ord_fixture', paymentAddress, paymentAmountSun: '4123000' }));
    }
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const settings = {
    ENERGY_RENTAL_MODE: 'tronix', TRONIX_RENT_ENABLED: 'true', TRONIX_RENT_INTERNAL_TOKEN: '',
    TRONIX_RENT_INTERNAL_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    TRONIX_RENT_PREFUNDED_WALLET: 'true', TRONIX_RENT_AUTO_ROUTE: 'true', OPERATOR_WALLET: paymentAddress,
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, env[key]]));
  t.after(() => Object.assign(env, previous));
  Object.assign(env, settings);
  const resources = { wallet, requiredEnergy: 130097, requiredBandwidth: 349 };
  const contractOperations = ['direct_buy', 'liquidity_execute', 'ambassador_registration', 'ambassador_withdraw'];
  const operations = [
    ['Swap preview', () => previewWalletRental(resources), false],
    ...['send_transfer', ...contractOperations].map(purpose =>
      [`Relay ${purpose}`, () => quoteRelaySendRental({ ...resources, purpose }), false]),
    ...['swap', 'send_transfer', ...contractOperations].map(purpose =>
      [`Compatibility ${purpose}`, () => getEnergyResalePackage(purpose, resources), true]),
  ];
  for (const [name, request, opensOrder] of operations) {
    await t.test(name, async () => {
      confirmsPolicy = false;
      requests.length = 0;
      await assert.rejects(request(), { status: 503 });
      assert.ok(requests.length > 0);
      assert.ok(requests.every(x => x.path === '/v1/energy/quote' && x.input.walletSwap === true));

      confirmsPolicy = true;
      requests.length = 0;
      const result = await request();
      assert.equal(result.amountSun, '4123000');
      assert.ok(requests.filter(x => x.path === '/v1/energy/quote')
        .every(x => x.input.walletSwap === true));
      assert.deepEqual(requests.filter(x => x.path === '/v1/energy/orders').map(x => x.input),
        opensOrder ? [{ quoteId: 'quote_fixture' }] : []);
    });
  }
  confirmsPolicy = true;
  staked = 349;
  requests.length = 0;
  const legacy = await previewWalletRental(resources);
  assert.equal(legacy.bandwidthAmount, 617);
  assert.deepEqual(requests.map(x => x.input.bandwidthAmount), [349, 349, 617, 617]);
  assert.deepEqual(requests.filter(x => x.input.durationSeconds).map(x => x.input.durationSeconds), [600, 3600, 600, 3600]);
  requests.length = 0;
  const staged = await previewWalletRental({ ...resources, bandwidthStages: [345, 500] });
  assert.equal(staged.bandwidthAmount, 764);
  assert.equal(staged.paymentBandwidth, 268);
  assert.equal(staged.paymentBurnBytes, 0);
  assert.ok(requests.every(x => x.path === '/v1/energy/quote'));
  const contract = await getEnergyResalePackage('direct_buy', { ...resources,
    requiredBandwidth: 0, bandwidthStages: [345] });
  assert.equal(contract.bandwidthQuantity, 264);
});
