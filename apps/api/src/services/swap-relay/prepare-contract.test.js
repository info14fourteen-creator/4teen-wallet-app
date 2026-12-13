const assert = require('node:assert/strict');
const test = require('node:test');
const { TronWeb } = require('tronweb');
const env = require('../../config/env');

const wallet = 'TPnBjYQEMo4Yd4866KCzXdi4a169KGd63n';
const toHex = a => TronWeb.address.toHex(a).toLowerCase();
const selector = s => TronWeb.sha3(s).slice(2, 10);
const slugHash = 'ab'.repeat(32);
const cases = [
  ['direct_buy', env.FOURTEEN_TOKEN_CONTRACT, 'buyTokens()', { callValueSun: 19_000_000 }, '', 19_000_000],
  ['ambassador_registration', env.FOURTEEN_CONTROLLER_CONTRACT, 'registerAsAmbassador(bytes32,bytes32)',
    { slugHash }, slugHash + '0'.repeat(64), 0],
  ['ambassador_withdraw', env.FOURTEEN_CONTROLLER_CONTRACT, 'withdrawRewards()', {}, '', 0],
  ['liquidity_execute', 'TF1HfU8fwr4h8pm3nKnf9id7y3FEpaUvWa', 'bootstrapAndExecute()', {}, '', 0],
];

function fixture({ availableBalance = 30_000_000, result = true } = {}) {
  const calls = [];
  const deps = {
    now: () => 1_800_000_000_000,
    tron: {
      fullNode: { request: async (...args) => {
        calls.push(args);
        return { result: { result }, energy_used: 74_000, energy_penalty: 49_000, transaction: { ret: [{}] } };
      } },
      trx: {
        getChainParameters: async () => [{ key: 'getEnergyFee', value: 100 },
          { key: 'getTransactionFee', value: 1000 }, { key: 'getMaxFeeLimit', value: 15_000_000_000 }],
        getBalance: async () => availableBalance, getAccountResources: async () => ({ EnergyLimit: 80_000, NetLimit: 1_000 }),
        getContract: async contract => ({ contract_address: toHex(contract), origin_address: toHex(wallet) }),
      },
    },
    quoteRental: () => assert.fail('no rental quote on a funded or reverted call'),
    openRental: () => assert.fail('no rental order on a funded or reverted call'),
  };
  return { calls, deps };
}

for (const [kind, address, abi, intent, args, callValue] of cases) {
  test(`prepares canonical ${kind} on the existing relay without signing or paying`, async () => {
    const { prepareOperation } = require('./prepare-send');
    const { deps, calls } = fixture();
    const plan = await prepareOperation({ kind, wallet, intent, allowNetworkBandwidth: true }, deps);
    assert.deepEqual(calls, [['wallet/triggerconstantcontract', {
      owner_address: toHex(wallet), contract_address: toHex(address), data: selector(abi) + args,
      visible: false, call_value: callValue,
    }, 'post']]);
    assert.equal(plan.kind, kind);
    assert.deepEqual(plan.intent, intent);
    assert.equal(plan.energy, 74_000);
    assert.equal(plan.quote, null);
    assert.equal(plan.burnBudgetSun, 0);
    assert.ok(plan.bandwidth >= (callValue ? 200 : 180));
  });
}

test('Buy reserves principal in addition to the fee budget', async () => {
  const { prepareOperation } = require('./prepare-send');
  const { deps } = fixture({ availableBalance: 20_000_000 });
  await assert.rejects(prepareOperation({ kind: 'direct_buy', wallet, intent: { callValueSun: 19_000_000 } }, deps),
    { status: 409 });
});

test('a reverted liquidity call cannot open an order and native TRX is not a relay operation', async () => {
  const { prepareOperation } = require('./prepare-send');
  const { deps, calls } = fixture({ result: false });
  await assert.rejects(prepareOperation({ kind: 'liquidity_execute', wallet, intent: {} }, deps), { status: 422 });
  await assert.rejects(prepareOperation({ kind: 'send_trx', wallet, intent: {} }, deps), { status: 400 });
  assert.equal(calls.length, 1);
});
