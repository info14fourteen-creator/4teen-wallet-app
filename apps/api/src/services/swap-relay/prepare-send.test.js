const assert = require('node:assert/strict');
const test = require('node:test');
const { TronWeb, utils } = require('tronweb');

const start = 1_800_000_000_000;
const wallet = 'TPnBjYQEMo4Yd4866KCzXdi4a169KGd63n';
const token = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const recipient = 'TG3XXyExBkPp9nzdajDZsozEu4BkaSJozs';
const payee = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const hex = value => TronWeb.address.toHex(value).toLowerCase();
const expiry = delta => new Date(start + delta).toISOString();
const abiTrue = '0'.repeat(63) + '1';
const input = { kind: 'send_transfer', wallet, token, recipient, amountRaw: '123' };

function setup({
  live = { EnergyLimit: 70_000, NetLimit: 1000 }, balance = 100_000_000,
  simulation = {}, contract = {}, sponsor = {}, offer = {}, order = {}, targetToken = token,
  prices = [{ key: 'getEnergyFee', value: 100 }, { key: 'getTransactionFee', value: 1000 },
    { key: 'getMaxFeeLimit', value: 15_000_000_000 }],
} = {}) {
  const calls = { rpc: [], quotes: [], opens: [], resources: [] };
  const preview = offer === null ? null : {
    quoteId: 'quote-1', receiverAddress: wallet, energyAmount: 64_000, bandwidthAmount: 0,
    amountSun: '1000000', expiresAt: expiry(60_000), ...offer,
  };
  const deps = {
    now: () => start,
    tron: {
      fullNode: { request: async (...args) => {
        calls.rpc.push(args);
        return { result: { result: true }, energy_used: 65_000, energy_penalty: 5000,
          constant_result: [abiTrue], transaction: { ret: [{ contractRet: 'SUCCESS' }] }, ...simulation };
      } },
      trx: {
        getChainParameters: async () => prices,
        getAccountResources: async address => {
          calls.resources.push(address);
          return address === wallet ? live : sponsor;
        },
        getContract: async () => ({ contract_address: hex(targetToken), origin_address: hex(recipient),
          consume_user_resource_percent: 100, origin_energy_limit: 100_000, ...contract }),
        getBalance: async () => balance,
        getAccount: async address => ({ address: hex(address) }),
      },
    },
    quoteRental: async request => {
      calls.quotes.push(request);
      return preview;
    },
    openRental: async (passed, request) => {
      calls.opens.push([passed, request]);
      return {
        purpose: 'send_transfer', mode: 'tronix', wallet, paymentAddress: payee, amountSun: passed.amountSun,
        amountTrx: '1', quoteId: passed.quoteId, orderId: 'order-1', energyQuantity: passed.energyAmount,
        bandwidthQuantity: passed.bandwidthAmount, expiresAt: expiry(50_000), ...order,
      };
    },
  };
  return { deps, calls, preview };
}

function prepare(deps, payload = input) {
  return require('./prepare-send').prepareSend(payload, deps);
}

test('a covered Send quotes only the real deficit once an independent Swap reserves Energy', async () => {
  const { deps, calls } = setup({ live: { EnergyLimit: 75_000, NetLimit: 2_000, freeNetLimit: 600 } });
  deps.reservations = async address => {
    assert.equal(address, wallet);
    return [{ kind: 'swap', reservation: { energy: 30_000, bandwidth: 500, trxSun: 4_000_000,
      rentalEnergy: 0, rentalBandwidth: 0, paymentBytes: 0 } }];
  };
  const plan = await prepare(deps);
  assert.equal(plan.estimatedBurnSun, 2_000_000);
  assert.deepEqual(calls.quotes, [{ wallet, purpose: 'send_transfer', requiredEnergy: 20_000, requiredBandwidth: 0 }]);
  assert.equal(calls.opens.length, 1);
});

test('simulates the exact uint256 transfer for the originating wallet and recipient; owns no rental when covered', async () => {
  const amountRaw = (2n ** 256n - 1n).toString(10);
  const { deps, calls } = setup();
  const result = await prepare(deps, { ...input, wallet: hex(wallet), token: hex(token), recipient: hex(recipient), amountRaw });
  assert.deepEqual(calls.rpc, [['wallet/triggerconstantcontract', {
    owner_address: hex(wallet), contract_address: hex(token),
    data: 'a9059cbb' + '0'.repeat(24) + hex(recipient).slice(2) + 'f'.repeat(64), visible: false, call_value: 0,
  }, 'post']]);
  assert.deepEqual({ ...result, id: null, expiresAt: null, bandwidth: null }, {
    kind: 'send_transfer', wallet, token, recipient, amountRaw, energy: 65_000, bandwidth: null,
    energyPriceSun: 100, bandwidthPriceSun: 1000, feeLimitSun: 6_500_000, estimatedBurnSun: 0,
    burnBudgetSun: 0, paymentBurnSun: 0, feeBudgetSun: 6_500_000 + result.bandwidth * 1000,
    expiresAt: null, id: null, quote: null,
  });
  assert.match(result.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.ok(result.expiresAt > start && result.expiresAt <= start + 8 * 60_000);
  assert.deepEqual(calls.quotes, []);
  // Size must cover the canonical, one-signature v2 trigger with its explicit fee limit.
  const pb = utils.transaction.txJsonToPb({ raw_data: { ref_block_bytes: '1234', ref_block_hash: '12'.repeat(8),
    timestamp: start, expiration: result.expiresAt, fee_limit: result.feeLimitSun,
    contract: [{ type: 'TriggerSmartContract', parameter: { type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
      value: { owner_address: hex(wallet), contract_address: hex(token), data: calls.rpc[0][1].data } } }],
  }, visible: false });
  pb.addSignature(new Uint8Array(65));
  assert.ok(result.bandwidth >= pb.serializeBinary().length + 64);
  assert.ok(result.bandwidth <= pb.serializeBinary().length + 72);
});

test('supports explicitly empty TRC20 return, not false, noncanonical, missing or reverted output', async () => {
  assert.equal((await prepare(setup({ simulation: { constant_result: [''] } }).deps)).energy, 65_000);
  for (const simulation of [
    { constant_result: ['1'] }, { constant_result: undefined },
    { constant_result: [abiTrue, abiTrue] }, { result: { result: false } }, { result: { result: true, message: 'revert' } },
    { transaction: undefined }, { transaction: { ret: [true] } },
    { transaction: { ret: [{ contractRet: 'REVERT' }] } },
  ]) {
    const { deps, calls } = setup({ simulation });
    await assert.rejects(() => prepare(deps), { status: 422 });
    assert.deepEqual(calls.quotes, []);
  }
});

test('accepts the canonical USDT zero word as an Energy sample, not a general TRC20 false result', async () => {
  const simulation = { constant_result: ['0'.repeat(64)], transaction: { ret: [{}] } };
  const usdt = setup({ simulation });
  assert.equal((await prepare(usdt.deps)).energy, 65_000);
  const targetToken = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
  const other = setup({ simulation, targetToken });
  await assert.rejects(() => prepare(other.deps, { ...input, token: targetToken }), { status: 422 });
  assert.deepEqual(other.calls.opens, []);
});

test('uses direct burn on an all-in price tie and never opens the rental', async () => {
  const h = setup({ live: { EnergyLimit: 64_999, NetLimit: 1000 }, offer: { amountSun: '100' } });
  const result = await prepare(h.deps);
  assert.equal(result.quote, null);
  assert.equal(result.burnBudgetSun, 100);
  assert.deepEqual(h.calls.opens, []);
});

test('compares one Energy rental plus network Bandwidth with the complete provider package', async () => {
  const h = setup({ live: { EnergyLimit: 0, NetLimit: 500 },
    offer: { energyAmount: 65_000, bandwidthAmount: 1_000, amountSun: '5560000' } });
  const quote = h.deps.quoteRental;
  let completeStarted = false, energyStarted = false, releaseComplete;
  const energyStartedPromise = new Promise(resolve => { releaseComplete = resolve; });
  h.deps.quoteRental = async request => {
    const offer = await quote(request);
    if (request.requiredBandwidth) {
      completeStarted = true;
      await energyStartedPromise;
      return offer;
    }
    energyStarted = true;
    releaseComplete();
    return { ...offer, quoteId: 'energy-only', amountSun: '4840000', bandwidthAmount: 0 };
  };
  const result = await prepare(h.deps, { ...input, allowNetworkBandwidth: true });
  assert.equal(h.calls.quotes.length, 2);
  assert.ok(completeStarted && energyStarted);
  assert.deepEqual(h.calls.opens.map(([offer]) => offer.quoteId), ['energy-only']);
  assert.equal(result.quote.amountSun, '4840000');
  assert.equal(result.quote.bandwidthQuantity, 0);
  assert.equal(result.paymentBurnSun, 0);
  assert.equal(result.burnBudgetSun, result.bandwidth * 1000);
});

test('does not open a draft when the matching suffix could erase the savings', async () => {
  const h = setup({ live: { EnergyLimit: 55_000, NetLimit: 100, freeNetLimit: 300 },
    offer: { bandwidthAmount: 1_000, amountSun: '1300000' }, order: { amountSun: '1399999' } });
  const result = await prepare(h.deps, { ...input, allowNetworkBandwidth: true });
  assert.equal(h.calls.quotes.length, 2);
  assert.equal(result.quote, null);
  assert.deepEqual(h.calls.opens, []);
});

test('shared intent validation rejects native transfer, bad addresses, and uint256 overflow before chain work', async () => {
  for (const overrides of [{ kind: 'swap' }, { wallet: 'not-a-wallet' }, { token: 'TRX' },
    { amountRaw: (2n ** 256n).toString(10) }, { amountRaw: '0123' }]) {
    const { deps, calls } = setup();
    await assert.rejects(() => prepare(deps, { ...input, ...overrides }), { status: 400 });
    assert.deepEqual(calls.rpc, []);
  }
});

test('credits only live deployer energy bounded by the contract share and limit', async () => {
  const { deps, calls } = setup({ contract: { consume_user_resource_percent: 40, origin_energy_limit: 2000 },
    sponsor: { EnergyLimit: 99_000, EnergyUsed: 98_800 } });
  assert.equal((await prepare(deps)).energy, 64_800);
  assert.deepEqual(calls.resources, [wallet, recipient]);
  const self = setup({ contract: { origin_address: hex(wallet), consume_user_resource_percent: 0 } });
  assert.equal((await prepare(self.deps)).energy, 65_000);
  assert.deepEqual(self.calls.resources, [wallet]);
});

test('unavailable or ambiguous chain prices fail closed before quoting', async () => {
  for (const prices of [
    [], [{ key: 'getEnergyFee', value: 100 }, { key: 'getTransactionFee', value: '' }],
    [{ key: 'getEnergyFee', value: true }, { key: 'getTransactionFee', value: 1000 }],
    [{ key: 'getEnergyFee', value: 100 }, { key: 'getEnergyFee', value: 200 },
      { key: 'getTransactionFee', value: 1000 }],
  ]) {
    const { deps, calls } = setup({ live: {}, prices });
    await assert.rejects(() => prepare(deps), { status: 503 });
    assert.deepEqual(calls.quotes, []);
  }
});

test('supports BW-only quotes and treats staked and free Bandwidth as separate buckets', async () => {
  const { deps, calls, preview } = setup({
    live: { EnergyLimit: 65_000, NetLimit: 200, freeNetLimit: 200 },
    offer: { energyAmount: 0, bandwidthAmount: 600, amountSun: '1' },
  });
  const result = await prepare(deps);
  assert.equal(calls.quotes.length, 1);
  const request = calls.quotes[0];
  assert.deepEqual(request, { wallet, requiredEnergy: 0, requiredBandwidth: result.bandwidth - 200, purpose: 'send_transfer' });
  assert.deepEqual(calls.opens, [[preview, request]]);
  assert.equal(result.paymentBurnSun > 0, true);
  assert.equal(result.feeBudgetSun, result.feeLimitSun + result.bandwidth * 1000 + result.paymentBurnSun + 1);
  assert.equal(result.estimatedBurnSun, result.bandwidth * 1000);
  assert.equal(result.burnBudgetSun, 0);
  assert.equal(result.expiresAt, start + 8 * 60_000);
  assert.equal(result.quote.expiresAt, expiry(50_000));
  assert.equal(result.quote.orderId, 'order-1');
  assert.equal(result.quote.amountTrx, '0.000001');
});

test('a Send with paid Energy and budgeted network Bandwidth can outlive its rental payment window', async () => {
  const { deps } = setup({ live: { EnergyLimit: 715, freeNetLimit: 481 }, offer: { energyAmount: 64_285 } });
  const plan = await prepare(deps, { ...input, allowNetworkBandwidth: true, allowRentalFallback: true });
  assert.equal(plan.quote.bandwidthQuantity, 0);
  assert.equal(plan.burnBudgetSun, plan.bandwidth * plan.bandwidthPriceSun);
  assert.equal(plan.quote.expiresAt, expiry(50_000));
  // Preserve the original payment deadline, but the originally signed Send
  // must still be usable when the delegation is verified more than 2 min later.
  assert.ok(plan.expiresAt >= start + 150_000);
  assert.equal(plan.expiresAt, start + 8 * 60_000);
});

test('does not silently substitute a bundled Energy package for a Bandwidth-only request', async () => {
  const { deps, calls } = setup({ live: { EnergyLimit: 65_000, freeNetLimit: 300 },
    offer: { bandwidthAmount: 600, amountSun: '1' } });
  await assert.rejects(() => prepare(deps), { status: 503 });
  assert.equal(calls.quotes[0].requiredEnergy, 0);
  assert.deepEqual(calls.opens, []);
});

test('binds the displayed payment and budget to a bounded broker matching suffix before signing', async () => {
  const h = setup({ live: { EnergyLimit: 0, NetLimit: 1000 },
    offer: { energyAmount: 65_000 }, order: { amountSun: '1012345' } });
  const result = await prepare(h.deps);
  assert.equal(h.calls.opens.length, 1);
  assert.equal(result.quote.amountTrx, '1.012345');
  assert.equal(result.quote.amountSun, '1012345');
  assert.ok(result.feeBudgetSun > 1012345 + result.feeLimitSun);
});

test('reserves the rental payment before calculating Send deficits, accounting for existing usage in the rented bucket', async () => {
  const { deps, calls } = setup({
    live: { EnergyLimit: 100, EnergyUsed: 110, NetLimit: 100, NetUsed: 130, freeNetLimit: 400 },
    offer: { energyAmount: 70_000, bandwidthAmount: 600 },
  });
  const result = await prepare(deps);
  assert.equal(calls.quotes[0].requiredEnergy, 65_010);
  assert.equal(calls.quotes[0].requiredBandwidth, result.bandwidth + 30);
});

test('opens only a complete positive-deficit offer if the all-in expected rental cost is cheaper', async () => {
  const covered = { EnergyLimit: 64_999, NetLimit: 1000 };
  const expensive = setup({ live: covered, offer: { amountSun: '101' } });
  const direct = await prepare(expensive.deps);
  assert.equal(direct.quote, null);
  assert.equal(direct.estimatedBurnSun, 100);
  assert.equal(direct.burnBudgetSun, 100);
  assert.deepEqual(expensive.calls.opens, []);

  const incomplete = setup({ live: covered, offer: { amountSun: '1', energyAmount: 63_999 } });
  await assert.rejects(() => prepare(incomplete.deps), { status: 503 });
  assert.deepEqual(incomplete.calls.opens, []);

  const paymentCostsMore = setup({ live: { EnergyLimit: 64_999, NetLimit: 0, freeNetLimit: 0 },
    offer: { amountSun: '200000', bandwidthAmount: 600 } });
  const burn = await prepare(paymentCostsMore.deps);
  assert.equal(burn.quote, null);
  assert.deepEqual(paymentCostsMore.calls.opens, []);
});

test('does not authorize payment burn if losing payment quota would erase the rental savings', async () => {
  const { deps } = setup({ live: { EnergyLimit: 64_999, NetLimit: 1000 }, offer: { amountSun: '75' } });
  const result = await prepare(deps);
  assert.equal(result.quote.amountSun, '75');
  assert.equal(result.paymentBurnSun, 0);
  // The aggregate relay ceiling still reserves both full wire sizes.
  assert.ok(result.feeBudgetSun > result.feeLimitSun + result.bandwidth * 1000 + 75);
});

test('a fully sponsored transfer with funded Bandwidth never rents a minimum Energy package', async () => {
  const { deps, calls } = setup({ live: { NetLimit: 1000 },
    contract: { consume_user_resource_percent: 0 }, sponsor: { EnergyLimit: 65_000 } });
  const result = await prepare(deps);
  assert.equal(result.energy, 0);
  assert.equal(result.feeLimitSun, 1, 'positive wire minimum, but no whole unit of Energy can burn');
  assert.equal(result.quote, null);
  assert.deepEqual(calls.quotes, []);
});

test('missing, invalid and stale offers cannot create a rental or imply an approved fallback', async () => {
  for (const offer of [null, { amountSun: '1e6' }, { amountSun: 0 }, { expiresAt: expiry(-1) },
    { expiresAt: '2027-02-30T00:00:00Z' }, { receiverAddress: recipient }, { quoteId: ' ' }, { ready: false }]) {
    const { deps, calls } = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 }, offer });
    await assert.rejects(() => prepare(deps), { status: 503 });
    assert.deepEqual(calls.opens, []);
  }
});

test('a broker outage before an order exists returns a fresh, explicitly priced burn-only review', async () => {
  for (const status of [429, 502, 503, 504]) {
    const { deps, calls } = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 } });
    deps.quoteRental = async () => { throw Object.assign(new Error('broker temporarily unavailable'), { status }); };
    const plan = await prepare(deps);
    assert.equal(plan.quote, null);
    assert.equal(plan.estimatedBurnSun, 6_400_000);
    assert.equal(plan.burnBudgetSun, plan.estimatedBurnSun);
    assert.equal(plan.paymentBurnSun, 0);
    assert.deepEqual(calls.opens, []);
  }
});

test('only an opted-in review receives the small additional rental burn allowance', async () => {
  const { deps } = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 } });
  const legacy = await prepare(deps);
  const plan = await prepare(deps, { ...input, allowRentalFallback: true });
  assert.equal(legacy.rentalFallbackSun, undefined);
  assert.equal(plan.quote.amountSun, '1000000');
  assert.equal(plan.rentalFallbackSun, 50_000);
  assert.equal(plan.burnBudgetSun, legacy.burnBudgetSun);
  assert.equal(plan.feeBudgetSun, legacy.feeBudgetSun);
});

test('an opted-in combined rental includes a full Bandwidth fee for a small delivery shortfall', async () => {
  const { deps } = setup({ live: { EnergyLimit: 1000, NetLimit: 200 },
    offer: { energyAmount: 64_000, bandwidthAmount: 600 } });
  const plan = await prepare(deps, { ...input, allowRentalFallback: true });
  assert.equal(plan.quote.bandwidthQuantity, 600);
  assert.equal(plan.rentalFallbackSun, 50_000 + plan.bandwidth * 1000);
});

test('does not switch to burn or another order when the opening response is ambiguous or changes the winning offer', async () => {
  for (const order of [{ amountSun: '2' }, { energyQuantity: 63_999 }, { quoteId: 'another' },
    { wallet: recipient }, { paymentAddress: wallet }, { expiresAt: 'tomorrow' }]) {
    const { deps, calls } = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 }, order });
    await assert.rejects(() => prepare(deps), { status: 503 });
    assert.equal(calls.opens.length, 1);
  }
  const { deps } = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 } });
  deps.openRental = async () => { throw new Error('lost response'); };
  await assert.rejects(() => prepare(deps), { status: 503 });
});

test('never returns a reviewable order for an inactive payee or a lease that expired while opening', async () => {
  const unactivated = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 } });
  unactivated.deps.tron.trx.getAccount = async () => ({});
  await assert.rejects(() => prepare(unactivated.deps), { status: 503 });
  const expired = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 } });
  let clock = start;
  expired.deps.now = () => clock;
  const open = expired.deps.openRental;
  expired.deps.openRental = (...args) => {
    clock += 55_000;
    return open(...args);
  };
  await assert.rejects(() => prepare(expired.deps), { status: 503 });
});

test('requires sufficient TRX for the relay exposure before opening a rental or choosing burn', async () => {
  for (const amountSun of ['1', '10000000']) {
    const { deps, calls } = setup({ live: { EnergyLimit: 1000, NetLimit: 1000 }, balance: 5, offer: { amountSun } });
    await assert.rejects(() => prepare(deps), { status: 409 });
    assert.deepEqual(calls.opens, []);
  }
});
