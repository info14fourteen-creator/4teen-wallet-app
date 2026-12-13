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

test('a delivered paid order with insufficient live Energy does not bypass the post-Approve gate', async () => {
  const payment = { txID: 'a'.repeat(64) };
  const swap = { raw_data_hex: '00', raw_data: { fee_limit: 12000,
    contract: [{ parameter: { value: { contract_address: 'router', owner_address: 'wallet', data: '00' } } }] } };
  const order = { id: 'ord_fixture', paymentAddress: 'broker', amountSun: 2000, energy: 64000, bandwidth: 1846 };
  const job = { id: 'fixture', wallet: 'wallet', order, feeBudgetSun: 1_000_000,
    steps: { payment: { ...payment, raw_data_hex: '00', raw_data: {} }, approval: swap, swap } };
  const blockers = [];
  let ledgerReadFails = false;
  const tron = {
    fullNode: { request: async () => ({ result: { result: true }, energy_used: 100,
      transaction: { ret: [{ ret: 'SUCCESS' }] } }) },
    address: { fromHex: value => value },
    trx: {
      getChainParameters: async () => [{ key: 'getTransactionFee', value: 1000 }, { key: 'getEnergyFee', value: 100 }],
      getContract: async () => ({ contract_address: 'router', origin_address: 'wallet' }),
      getAccountResources: async () => ({ EnergyLimit: 110, EnergyUsed: 20, NetLimit: 10000 }),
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
  ledgerReadFails = true;
  assert.equal(await connected.readiness(job, 'swap', swap), false);
  assert.deepEqual(blockers[1], { jobId: 'fixture', stage: 'swap', reason: 'rental_status_unavailable' });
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
