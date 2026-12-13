const test = require('node:test');
const assert = require('node:assert/strict');
let chain;
try { chain = require('./chain'); }
catch (e) { if (e.code !== 'MODULE_NOT_FOUND' || !e.message.includes("'./chain'")) throw e; }

test('a stale filled status cannot substitute for original payment, expiry, or fresh resources', () => {
  assert.equal(typeof chain?.orderReady, 'function');
  const job = { wallet: 'wallet', order: { id: 'ord_ok', paymentAddress: 'broker', amountSun: 2730045,
    energy: 64000, bandwidth: 2166 }, steps: { payment: { txID: 'a'.repeat(64) } } };
  const row = { orderId: job.order.id, paymentAddress: 'broker', paymentAmountSun: '2730045',
    receiverAddress: 'wallet', energyAmount: 64000, bandwidthAmount: 2166, paymentTxHash: 'a'.repeat(64),
    paymentStatus: 'confirmed', fulfillmentStatus: 'completed', providerCode: 'wallet-funded',
    walletExecutionReady: true, walletExecutionExpiresAt: new Date(50_000).toISOString() };
  assert.equal(chain.orderReady(job, row, 10_000), true);
  assert.equal(chain.orderReady(job, { ...row, walletExecutionReady: false }, 10_000), false);
  assert.equal(chain.orderReady(job, { ...row, paymentTxHash: 'b'.repeat(64) }, 10_000), false);
  assert.equal(chain.orderReady(job, row, 49_000), false);
  assert.equal(chain.orderReady(job, { ...row, fulfillmentClosed: 'customer_stopped' }, 10_000), false);
});

test('Bandwidth buckets are not additive and Approve consumes from the funded bucket first', () => {
  assert.equal(typeof chain?.coversQuota, 'function');
  const live = { EnergyLimit: 110, EnergyUsed: 10, NetLimit: 500, NetUsed: 10, freeNetLimit: 300, freeNetUsed: 0 };
  assert.equal(chain.coversQuota(live, [{ energy: 100, bytes: 500 }]), false);
  assert.equal(chain.coversQuota(live, [{ energy: 40, bytes: 100 }, { energy: 60, bytes: 400 }]), false);
  assert.equal(chain.coversQuota(live, [{ energy: 40, bytes: 100 }, { energy: 60, bytes: 390 }]), true);
  assert.equal(chain.coversQuota({ ...live, EnergyLimit: 0 }, [{ energy: 40, bytes: 100 }]), false);
});

test('a network-fee sibling does not hold the Energy or Bandwidth of a newly delivered rental', async () => {
  const wallet = 'TPnBjYQEMo4Yd4866KCzXdi4a169KGd63n';
  const contract = '41' + '3'.repeat(40);
  const tx = { raw_data_hex: '00', raw_data: { fee_limit: 12_000,
    contract: [{ parameter: { value: { contract_address: contract, call_value: 1_000_000, owner_address: wallet } } }] } };
  const buy = { wallet, kind: 'direct_buy', feeBudgetSun: 300_000, burnBudgetSun: 300_000, steps: { swap: tx } };
  const connected = chain.makeChain({ trx: {
    getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
    getAccountResources: async () => ({ EnergyLimit: 10, NetLimit: 0, freeNetLimit: 10 }),
    getBalance: async () => 100_000_000,
  } }, {});
  const reservation = await connected.reserve(buy, []);
  const delivered = { EnergyLimit: 130, NetLimit: 135, freeNetLimit: 10 };
  const { remainingResources } = require('./reservations');
  const available = remainingResources(delivered, [{ reservation }]);
  assert.equal(chain.coversQuota(available, [{ energy: 120, bytes: 134 }]), true);
  assert.equal(available.EnergyLimit, 120, 'the sibling keeps only its pre-existing Energy');
  assert.equal(available.NetLimit, 135, 'the sibling was going to pay Bandwidth in TRX');
});

test('a second paid rental cannot borrow against resources not yet delivered to a staged swap', async () => {
  const swap = { kind: 'swap', feeBudgetSun: 1000 };
  const reasons = [];
  const connected = chain.makeChain({ trx: { getChainParameters: async () => [] } }, {
    onReadinessBlocked: ({ reason }) => reasons.push(reason),
  });
  assert.equal(await connected.readiness(swap, 'payment', {}, [{
    payment_attempted: true, reservation: { rentalEnergy: 30_000, rentalBandwidth: 300 },
  }]), false);
  assert.deepEqual(reasons, ['rental_delivery_reserved']);
});

test('a successful RPC envelope with a VM error cannot mark a swap ready', async () => {
  const tx = { raw_data_hex: '00', raw_data: { fee_limit: 12000,
    contract: [{ parameter: { value: { contract_address: 'router', owner_address: 'wallet', data: '00' } } }] } };
  let result = { result: true };
  const tron = {
    fullNode: { request: async () => ({ result, energy_used: 100, transaction: { ret: [{ ret: 'SUCCESS' }] } }) },
    address: { fromHex: value => value },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async () => ({ contract_address: 'router', origin_address: 'wallet' }),
      getAccountResources: async () => ({ EnergyLimit: 10000, NetLimit: 10000 }),
      getBalance: async () => 1_000_000,
    },
  };
  const blockers = [];
  const connected = chain.makeChain(tron, { onReadinessBlocked: event => blockers.push(event) });
  const job = { wallet: 'wallet', feeBudgetSun: 1_000_000, steps: { swap: tx } };
  assert.equal(await connected.readiness(job, 'swap', tx), true);
  result = { result: true, message: 'REVERT opcode executed' };
  assert.equal(await connected.readiness(job, 'swap', tx), false);
  assert.deepEqual(blockers, [{ stage: 'swap', reason: 'simulation_failed' }]);
});

test('a no-rental Swap does not dispatch with an unfunded signed Energy allowance beyond approved burn', async () => {
  const tx = { raw_data_hex: '00', raw_data: { fee_limit: 430_000,
    contract: [{ parameter: { value: { contract_address: 'router', owner_address: 'wallet', data: '00' } } }] } };
  let resources = { EnergyLimit: 1_769, NetLimit: 5000 };
  const connected = chain.makeChain({
    fullNode: { request: async () => ({ result: { result: true }, energy_used: 1769, transaction: { ret: [{}] } }) },
    address: { fromHex: value => value },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async () => ({ contract_address: 'router', origin_address: 'wallet' }),
      getAccountResources: async () => resources,
      getBalance: async () => 1_000_000,
    },
  }, {});
  const job = { wallet: 'wallet', burnBudgetSun: 0, feeBudgetSun: 1_000_000, steps: { swap: tx } };
  assert.equal(await connected.readiness(job, 'swap', tx), false);
  resources = { EnergyLimit: 4300, NetLimit: 5000 };
  assert.equal(await connected.readiness(job, 'swap', tx), true);
  resources = { EnergyLimit: 0, EnergyUsed: -4300, NetLimit: 5000 };
  assert.equal(await connected.readiness(job, 'swap', tx), false);
});

test('a delivered paid order with insufficient live Energy does not bypass the post-Approve gate', async () => {
  const payment = { txID: 'a'.repeat(64) };
  const swap = { raw_data_hex: '00', raw_data: { fee_limit: 12000,
    contract: [{ parameter: { value: { contract_address: 'router', owner_address: 'wallet', data: '00' } } }] } };
  const order = { id: 'ord_fixture', paymentAddress: 'broker', amountSun: 2000, energy: 64000, bandwidth: 1846 };
  const job = { id: 'fixture', wallet: 'wallet', order, feeBudgetSun: 1_000_000,
    steps: { payment: { ...payment, raw_data_hex: '00', raw_data: {} }, approval: swap, swap } };
  const blockers = [];
  let ledgerReadFails = false;
  let liveEnergy = 90;
  const tron = {
    fullNode: { request: async () => ({ result: { result: true }, energy_used: 100,
      transaction: { ret: [{ ret: 'SUCCESS' }] } }) },
    address: { fromHex: value => value },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async () => ({ contract_address: 'router', origin_address: 'wallet' }),
      getAccountResources: async () => ({ EnergyLimit: liveEnergy + 20, EnergyUsed: 20, NetLimit: 10000 }),
    },
  };
  const connected = chain.makeChain(tron, {
    readOrder: async () => {
      if (ledgerReadFails) throw new Error('upstream private response must not be logged');
      return { orderId: order.id, receiverAddress: job.wallet, providerCode: 'wallet-funded',
        paymentAddress: order.paymentAddress, paymentAmountSun: '2000', energyAmount: 64000, bandwidthAmount: 1846,
        paymentTxHash: payment.txID, paymentStatus: 'confirmed', fulfillmentStatus: 'completed' };
    },
    onReadinessBlocked: event => blockers.push(event),
  });
  assert.equal(await connected.readiness(job, 'swap', swap), false);
  assert.deepEqual(blockers, [{ jobId: 'fixture', stage: 'swap', reason: 'energy_shortfall' }]);
  liveEnergy = 110;
  assert.equal(await connected.readiness(job, 'swap', swap), false,
    'the simulation fits, but part of the signed Energy ceiling could still burn TRX');
  liveEnergy = 120;
  assert.equal(await connected.readiness(job, 'swap', swap), true);
  ledgerReadFails = true;
  assert.equal(await connected.readiness(job, 'swap', swap), false);
  assert.deepEqual(blockers.at(-1), { jobId: 'fixture', stage: 'swap', reason: 'rental_status_unavailable' });
});

test('do not pay for a queued Approve plus Swap if the exact swap already simulates over its signed fee limit', async () => {
  const contract = (to, fee) => ({ raw_data_hex: '00', raw_data: { fee_limit: fee,
    contract: [{ parameter: { value: { contract_address: to, owner_address: 'wallet', data: '00' } } }] } });
  const expiry = Date.parse('2026-12-13T16:00:00.000Z');
  const payment = { raw_data_hex: '00', raw_data: {} };
  const job = { wallet: 'wallet', order: { id: 'ord_fixture', paymentAddress: 'broker', amountSun: 2000,
    energy: 64000, bandwidth: 1846, expiresAt: expiry }, feeBudgetSun: 10_000_000,
    steps: { payment, approval: contract('token', 3_376_400), swap: contract('router', 147_000) } };
  let swapSimulation = { result: { result: true }, energy_used: 375327, transaction: { ret: [{}] } };
  const blockers = [];
  const tron = {
    fullNode: { request: async (_path, payload) => payload.contract_address === 'router' ? swapSimulation :
      { result: { result: true }, energy_used: 33764, transaction: { ret: [{}] } } },
    address: { fromHex: value => value },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async to => ({ contract_address: to, origin_address: to === 'router' ? 'sponsor' : 'wallet',
        consume_user_resource_percent: 1, origin_energy_limit: 1_000_000 }),
      getAccountResources: async wallet => ({ EnergyLimit: wallet === 'sponsor' ? 1_000_000 : 0, NetLimit: 2000 }),
      getAccount: async () => ({ address: 'broker' }),
      getBalance: async () => 100_000_000,
    },
  };
  const connected = chain.makeChain(tron, {
    readOrder: async () => ({ orderId: job.order.id, receiverAddress: job.wallet, providerCode: 'wallet-funded',
      paymentAddress: 'broker', paymentAmountSun: '2000', energyAmount: 64000, bandwidthAmount: 1846,
      expiresAt: new Date(expiry).toISOString(), paymentStatus: 'unpaid' }),
    onReadinessBlocked: event => blockers.push(event),
  });
  assert.equal(await connected.readiness(job, 'payment', payment), false);
  assert.deepEqual(blockers, [{ stage: 'payment', reason: 'swap_fee_limit_insufficient' }]);
  job.steps.swap.raw_data.fee_limit = 375400;
  assert.equal(await connected.readiness(job, 'payment', payment), true);
  swapSimulation = { result: { result: false }, transaction: { ret: [{ ret: 'FAILED' }] } };
  assert.equal(await connected.readiness(job, 'payment', payment), true,
    'the future calldata may not execute on current state until the separately preflighted Approve');
});

test('a funded staged swap waits on the signed limit, not the preliminary Energy estimate', async () => {
  const swap = { raw_data_hex: '00', raw_data: { fee_limit: 375400,
    contract: [{ parameter: { value: { contract_address: 'router', owner_address: 'wallet', data: 'deadbeef' } } }] } };
  const job = { wallet: 'wallet', feeBudgetSun: 10_000_000, steps: { approval: swap, swap } };
  const request = async (path, body, method) => {
    assert.deepEqual(body, { owner_address: 'wallet', contract_address: 'router',
      data: 'deadbeef', visible: false, call_value: 0 });
    assert.equal(method, 'post');
    assert.equal(path, 'wallet/triggerconstantcontract');
    return { result: { result: true }, energy_used: 375327, constant_result: [''], transaction: { ret: [{}] } };
  };
  const tron = {
    fullNode: { request },
    address: { fromHex: value => value },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async () => ({ contract_address: 'router', origin_address: 'sponsor',
        consume_user_resource_percent: 1, origin_energy_limit: 1_000_000 }),
      getAccountResources: async () => ({ EnergyLimit: 1_000_000, NetLimit: 1846 }),
      getBalance: async () => 100_000_000,
    },
  };
  const connected = chain.makeChain(tron, {});
  swap.raw_data.fee_limit = 147_000;
  assert.equal(await connected.readiness(job, 'swap', swap), false);
  swap.raw_data.fee_limit = 375_400;
  assert.equal(await connected.readiness(job, 'swap', swap), true);
});

test('a token Send only succeeds on a solid Transfer event for the exact approved intent', async () => {
  const { TronWeb, utils } = require('tronweb');
  const wallet = utils.accounts.generateAccount().address.base58;
  const recipient = utils.accounts.generateAccount().address.base58;
  const token = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const tx = { txID: 'a'.repeat(64), raw_data: { contract: [{ type: 'TriggerSmartContract' }] } };
  const intent = { wallet, token, recipient, amountRaw: '1250000' };
  const word = a => TronWeb.address.toHex(a).slice(2).toLowerCase().padStart(64, '0');
  const log = { address: word(token).slice(24),
    topics: [TronWeb.sha3('Transfer(address,address,uint256)').slice(2), word(wallet), word(recipient)],
    data: (1250000).toString(16).padStart(64, '0') };
  let info = { id: tx.txID, blockNumber: 20, receipt: { result: 'SUCCESS' }, log: [log] };
  const connected = chain.makeChain({ solidityNode: { request: async () => info } }, {});
  assert.equal(await connected.receipt(tx, null, undefined, intent), 'solid-success');
  info = { ...info, log: [] };
  assert.equal(await connected.receipt(tx, null, undefined, intent), 'solid-failed');
  info = { ...info, log: [{ ...log, data: word(recipient) }] };
  assert.equal(await connected.receipt(tx, null, undefined, intent), 'solid-failed');
});

test('relay preflight recognizes zero return for canonical USDT only, and still rejects a VM revert', async () => {
  const token = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
  const other = '41' + '1'.repeat(40);
  const check = (contract_address, vmResult) => chain.simulate({
    fullNode: { request: async () => ({
      result: { result: true }, energy_used: 64_285, constant_result: ['0'.repeat(64)],
      transaction: { ret: [vmResult] },
    }) },
  }, { raw_data: { contract: [{ parameter: { value: {
    owner_address: '41' + '2'.repeat(40), contract_address, data: 'a9059cbb' + '0'.repeat(128),
  } } }] } }, true);
  assert.equal(await check(token, {}), 64_285);
  assert.equal(await check(token, { ret: 'SUCESS' }), 64_285);
  assert.equal(await check(other, {}), null);
  assert.equal(await check(token, { contractRet: 'REVERT' }), null);
  assert.equal(await check(token, true), null);
});

test('a solid registration needs the exact owner and slug hash in the controller event', async () => {
  const { TronWeb } = require('tronweb');
  const owner = '41' + '3'.repeat(40);
  const controller = TronWeb.address.toHex(require('../../config/env').FOURTEEN_CONTROLLER_CONTRACT).toLowerCase();
  const slugHash = 'ab'.repeat(32);
  const hash = 'd'.repeat(64);
  const tx = { txID: hash, raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: {
    owner_address: owner, contract_address: controller,
    data: TronWeb.sha3('registerAsAmbassador(bytes32,bytes32)').slice(2, 10) + slugHash + '0'.repeat(64), call_value: 0,
  } } }] } };
  const event = { address: controller.slice(2), topics: [
    TronWeb.sha3('AmbassadorRegistered(address,bytes32,bool)').slice(2).toLowerCase(),
    owner.slice(2).padStart(64, '0'),
  ], data: slugHash + '1'.padStart(64, '0') };
  let log = [{ ...event, data: 'bc'.repeat(32) + '1'.padStart(64, '0') }];
  const connected = chain.makeChain({ solidityNode: { request: async path =>
    path.endsWith('gettransactionbyid') ? tx : { id: hash, blockNumber: 123, receipt: { result: 'SUCCESS' }, log },
  } }, {});
  const check = call => connected.receipt(call, null, null, null, 'ambassador_registration');
  assert.equal(await check(tx), 'solid-failed');
  log = [event];
  assert.equal(await check(tx), 'solid-success');
  assert.equal(await check({ txID: hash, raw_data: { contract: [{ type: 'TriggerSmartContract' }] } }), 'solid-success');
});

test('an Energy-only Send rental may burn only the explicitly budgeted Bandwidth, not Energy', async () => {
  const swap = { raw_data_hex: '00', raw_data: { fee_limit: 10_000,
    contract: [{ parameter: { value: { contract_address: 'token', owner_address: 'wallet', data: '00' } } }] } };
  const payment = { txID: 'a'.repeat(64), raw_data_hex: '00', raw_data: {} };
  const order = { id: 'fixture', paymentAddress: 'broker', amountSun: 1_000, energy: 100, bandwidth: 0, expiresAt: 50_000 };
  const job = { kind: 'send_transfer', wallet: 'wallet', feeBudgetSun: 1_000_000, order,
    paymentBurnSun: 134_000, burnBudgetSun: 134_000, steps: { swap, payment } };
  let availableEnergy = 100;
  let paid = false;
  const connected = chain.makeChain({
    address: { fromHex: value => value },
    fullNode: { request: async () => ({ result: { result: true },
      energy_used: 100, constant_result: [''], transaction: { ret: [{}] } }) },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async () => ({ contract_address: 'token', origin_address: 'wallet' }),
      getAccountResources: async () => ({ EnergyLimit: paid ? availableEnergy : 0, NetLimit: 0 }),
      getAccount: async () => ({ address: 'broker' }),
      getBalance: async () => 1_000_000,
    },
  }, { now: () => 10_000, readOrder: async () => ({
    orderId: order.id, receiverAddress: job.wallet, paymentAddress: order.paymentAddress,
    paymentAmountSun: String(order.amountSun), energyAmount: order.energy, bandwidthAmount: order.bandwidth,
    providerCode: 'wallet-funded', expiresAt: new Date(order.expiresAt).toISOString(),
    paymentStatus: paid ? 'confirmed' : 'unpaid', paymentTxHash: paid ? payment.txID : null,
    fulfillmentStatus: paid ? 'completed' : 'pending', walletExecutionReady: paid,
    walletExecutionExpiresAt: new Date(50_000).toISOString(),
  }) });
  assert.equal(chain.signedBytes(swap), 134);
  assert.equal(await connected.readiness(job, 'payment', payment), true);
  paid = true;
  assert.equal(await connected.readiness(job, 'swap', swap), true);
  assert.equal(await connected.readiness({ ...job, burnBudgetSun: 133_999 }, 'swap', swap), false);
  availableEnergy = 99;
  assert.equal(await connected.readiness(job, 'swap', swap), false);
});

function rentalFallbackFixture() {
  const now = 10_000;
  const payment = { txID: 'a'.repeat(64), raw_data_hex: '00', raw_data: {} };
  const call = (txID, fee_limit) => ({ txID, raw_data_hex: '00', raw_data: { fee_limit,
    contract: [{ parameter: { value: { contract_address: 'router', owner_address: 'wallet', data: '00' } } }] } });
  const swap = call('b'.repeat(64), 100_000), approval = call('c'.repeat(64), 50_000);
  const job = { kind: 'swap', wallet: 'wallet', feeBudgetSun: 4_000_000, rentalFallbackSun: 145_000,
    order: { id: 'ord_fixture', paymentAddress: 'broker', amountSun: 3_000_000, energy: 1000, bandwidth: 134 },
    steps: { payment, swap } };
  const row = { orderId: job.order.id, receiverAddress: job.wallet, providerCode: 'wallet-funded',
    paymentAddress: job.order.paymentAddress, paymentAmountSun: '3000000', energyAmount: 1000, bandwidthAmount: 134,
    paymentTxHash: payment.txID, paymentStatus: 'confirmed', fulfillmentStatus: 'completed',
    walletExecutionReady: false, walletDeliveryVerifiedUntil: new Date(50_000).toISOString() };
  const live = { EnergyLimit: 990, NetLimit: 134, freeNetLimit: 0 };
  const chainCalls = { fee: 0, receiptAvailable: true, balance: 10_000_000, now, balanceDelay: 0 };
  const connected = chain.makeChain({
    address: { fromHex: value => value },
    fullNode: { request: async () => ({ result: { result: true }, energy_used: 480, transaction: { ret: [{}] } }) },
    solidityNode: { request: async (_path, body) => chainCalls.receiptAvailable && body.value === approval.txID ?
      { id: approval.txID, blockNumber: 5, fee: chainCalls.fee,
        receipt: { result: 'SUCCESS', energy_fee: chainCalls.fee } } : {} },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async () => ({ contract_address: 'router', origin_address: 'wallet' }),
      getAccountResources: async () => ({ ...live }),
      getBalance: async () => { chainCalls.now += chainCalls.balanceDelay; return chainCalls.balance; },
    },
  }, { now: () => chainCalls.now, readOrder: async () => ({ ...row }) });
  return { job, swap, approval, connected, live, row, chainCalls };
}

test('verified paid delivery with a small shortfall is allowed only by the signed extra allowance', async () => {
  const { job, swap, connected, live, row, chainCalls } = rentalFallbackFixture();
  const ready = delta => connected.readiness({ ...job, ...delta }, 'swap', swap);
  assert.equal(await ready({ rentalFallbackSun: 999 }), false);
  assert.equal(await ready({ rentalFallbackSun: 1000 }), true);
  assert.equal(await ready({ rentalFallbackSun: undefined }), false);
  assert.equal(await ready({ rentalFallbackSun: 1000, feeBudgetSun: 3_367_999 }), false, 'full wire maximum must fit');
  live.NetLimit = 133;
  assert.equal(await ready({ rentalFallbackSun: 134_999 }), false, 'all 134 Bandwidth must be paid');
  assert.equal(await ready({ rentalFallbackSun: 135_000 }), true);
  live.NetLimit = 117;
  assert.equal(await ready({ rentalFallbackSun: 145_000 }), false, 'a material Bandwidth loss is not a small shortfall');
  live.NetLimit = 133;
  live.EnergyLimit = 0;
  assert.equal(await ready({ rentalFallbackSun: 250_000 }), false, 'a materially depleted quota is not a small shortfall');
  live.EnergyLimit = 990;
  chainCalls.balance = 134_999;
  assert.equal(await ready({ rentalFallbackSun: 135_000 }), false);
  chainCalls.balance = 1_000_000;
  for (const delta of [{ fulfillmentStatus: 'partial' }, { paymentStatus: 'submitted' },
    { paymentTxHash: 'd'.repeat(64) }, { refundStatus: 'completed' }, { fulfillmentPaused: true },
    { walletDeliveryVerifiedUntil: new Date(14_000).toISOString() }, { walletDeliveryVerifiedUntil: undefined }]) {
    const original = { ...row };
    Object.assign(row, delta);
    assert.equal(await ready({}), false, JSON.stringify(delta));
    for (const key of Object.keys(delta)) delete row[key];
    Object.assign(row, original);
  }
  chainCalls.balanceDelay = 36_000;
  assert.equal(await ready({}), false, 'window is checked again after network reads');
});

test('before Approve the relay budgets the swap too; after Approve it deducts the solid actual fee', async () => {
  const { job, swap, approval, connected, live, chainCalls } = rentalFallbackFixture();
  job.steps.approval = approval;
  live.EnergyLimit = 1490;
  live.NetLimit = 268;
  assert.equal(await connected.readiness({ ...job, rentalFallbackSun: 999 }, 'approval', approval), false);
  assert.equal(await connected.readiness({ ...job, rentalFallbackSun: 1000 }, 'approval', approval), true);
  live.EnergyLimit = 990;
  live.NetLimit = 133;
  chainCalls.fee = 10_000;
  assert.equal(await connected.readiness({ ...job, rentalFallbackSun: 144_999 }, 'swap', swap), false);
  assert.equal(await connected.readiness(job, 'swap', swap), true);
  chainCalls.receiptAvailable = false;
  assert.equal(await connected.readiness(job, 'swap', swap), false);
});

test('the same post-delivery limit applies to a single-step Buy, including its principal', async () => {
  const { job, swap, connected, chainCalls } = rentalFallbackFixture();
  job.kind = 'direct_buy';
  swap.raw_data.contract[0].parameter.value.call_value = 6_000_000;
  job.rentalFallbackSun = 1000;
  chainCalls.balance = 6_001_000;
  assert.equal(await connected.readiness(job, 'swap', swap), true);
  chainCalls.balance--;
  assert.equal(await connected.readiness(job, 'swap', swap), false);
});

test('the worker dispatches only the original signed swap when the paid delivery is slightly short', async () => {
  const { advance } = require('./worker');
  const { job, swap, approval, connected } = rentalFallbackFixture();
  job.steps.approval = approval;
  job.expiresAt = 40_000;
  swap.raw_data.expiration = 40_000;
  const sent = [];
  const journal = { approval: { hash: approval.txID }, payment: { hash: job.steps.payment.txID } };
  const io = {
    now: () => 10_000,
    receipt: async tx => tx === swap ? 'unknown' : 'solid-success',
    readiness: (stage, tx) => connected.readiness(job, stage, tx),
    claimDispatch: async (_stage, _tx, _time, dispatch) => dispatch(),
    submit: async (stage, tx) => { sent.push({ stage, tx }); },
  };
  assert.deepEqual(await advance(job, journal, io), { state: 'pending', stage: 'swap' });
  assert.deepEqual(sent, [{ stage: 'swap', tx: swap }]);
  job.rentalFallbackSun = 999;
  await advance(job, journal, io);
  assert.equal(sent.length, 1);
});

test('absence requires complete transaction lists from the signed TAPOS block through a solid expiry block', async () => {
  assert.equal(typeof chain?.verifyAbsence, 'function');
  const h = (n, suffix) => n.toString(16).padStart(16, '0') + suffix.repeat(48);
  const first = { blockID: h(21, 'a'), block_header: { raw_data: { number: 21, timestamp: 6000, txTrieRoot: '0'.repeat(64) } }, transactions: [] };
  const last = { blockID: h(22, 'b'), block_header: { raw_data: { number: 22, timestamp: 9000, parentHash: first.blockID, txTrieRoot: '0'.repeat(64) } }, transactions: [] };
  const proof = { hash: 'c'.repeat(64), expiration: 8000,
    refBytes: first.blockID.slice(12, 16), refHash: first.blockID.slice(16, 32) };
  const run = (blocks, head = last, counts = async () => 0) => chain.verifyAbsence(proof, async () => head, async () => blocks, counts);
  assert.equal(await run([first,last]), true);
  assert.equal(await run([last]), false);
  assert.equal(await run([first, { ...last, transactions: [{ txID: proof.hash }] }]), false);
  assert.equal(await run([first,last], first), false);
  assert.equal(await run([first, {...last, transactions: undefined }], last, async () => 1), false);
});

test('an expired signed hash is reconciled with the real SolidityNode count response shape', async () => {
  const blockID = '0000000000000015' + 'a'.repeat(48);
  const block = { blockID, block_header: { raw_data: { number: 21, timestamp: 9000 } },
    transactions: [{ txID: 'b'.repeat(64) }] };
  const txID = 'c'.repeat(64);
  const provider = { request: async (path, body, method) => {
    if (path === 'walletsolidity/gettransactioninfobyid' || path === 'wallet/gettransactioninfobyid') {
      assert.deepEqual(body, { value: txID });
      return {};
    }
    if (path === 'walletsolidity/getnowblock') return block;
    assert.equal(path, 'walletsolidity/gettransactioncountbyblocknum');
    assert.deepEqual(body, { num: 21 });
    assert.equal(method, 'post');
    return { count: 1 };
  } };
  const connected = chain.makeChain({ solidityNode: provider, fullNode: provider,
    trx: { getBlockRange: async () => [block] } }, { now: () => 10000 });
  const tx = { txID, raw_data: { contract: [{ type: 'TransferContract' }] } };
  assert.equal(await connected.receipt(tx, { hash: txID, expiration: 8000,
    refBytes: '0015', refHash: 'a'.repeat(16) }), 'absent');
});

test('late absence verification scans only through an independently pinned solid expiry block', async () => {
  const block = (height, time = height * 3000) => ({ blockID: height.toString(16).padStart(16, '0') + 'a'.repeat(48),
    block_header: { raw_data: { number: height, timestamp: time,
      parentHash: (height - 1).toString(16).padStart(16, '0') + 'a'.repeat(48) } }, transactions: [] });
  const proof = { hash: 'b'.repeat(64), expiration: 64_000, refBytes: '0015', refHash: 'a'.repeat(16) };
  const heights = [];
  const readBlocks = async (from, to) => Array.from({ length: to - from + 1 }, (_, i) => block(from + i));
  const verify = pinned => chain.verifyAbsence(proof, async () => block(900), readBlocks,
    async height => { heights.push(height); return 0; }, pinned);
  assert.equal(await verify(async height => block(height)), true);
  assert.deepEqual(heights, [21, 22], 'do not scan up to the current head');
  assert.equal(await verify(async height => ({ ...block(height), blockID: block(height).blockID.slice(0, -1) + 'c' })), false);
  assert.equal(await verify(undefined), false, 'historical full-node block is not enough');
});
