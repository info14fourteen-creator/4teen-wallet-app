const test = require('node:test');
const assert = require('node:assert/strict');
const { TronWeb, utils } = require('tronweb');
const wallet = 'TL4njPqwbSisctdtjMCRwW8vz7QacKoz4m';
const token = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const owner = 'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT';
const now = 1_800_000_000_000;
function call(commands, inputs) {
  return '3593564c' + utils.abi.encodeParams(['bytes', 'bytes[]', 'uint256'], [commands, inputs, (now + 240_000) / 1000]).slice(2);
}
const raw = call('0x10', ['0x12']);
const boxed = call('0x0a10', ['0x' + '11'.repeat(288), '0x12']);

test('prices one fresh staged swap on the server without simulating a placeholder Permit2', async () => {
  let revert = 'd81b2f2e';
  const requests = [];
  const tron = {
    address: TronWeb.address,
    fullNode: { request: async (_path, input) => {
      requests.push(input.data);
      if (input.data.startsWith('095ea7b3')) return {
        result: { result: true }, transaction: { ret: [{}] }, energy_used: 33764, constant_result: [''],
      };
      return { result: { result: true, message: 'revert' }, transaction: { ret: [{ ret: 'FAILED' }] },
        energy_used: 4500, constant_result: [revert + '0'.repeat(64)] };
    } },
    trx: { getChainParameters: async () => [
      { key: 'getEnergyFee', value: 100 }, { key: 'getTransactionFee', value: 1000 },
      { key: 'getMaxFeeLimit', value: 15_000_000_000 },
    ], getContract: async to => ({ contract_address: TronWeb.address.toHex(to), origin_address: TronWeb.address.toHex(to === router ? owner : wallet),
      origin_energy_limit: 1_000_000, consume_user_resource_percent: 1 }),
    getAccountResources: async () => ({ EnergyLimit: 1_000_000 }) },
  };
  const input = { wallet, calldata: raw, sizedCalldata: boxed, callValue: 0, usesPermit: true,
    approval: { token, amountRaw: '12000000' }, route: { hops: 1, includesV4: false }, rental: null };
  const run = body => require('./prepare-swap').prepareSwapBudget(body, { tron, now: () => now });
  const plan = await run(input);
  assert.ok(requests.includes(raw));
  assert.ok(!requests.includes(boxed));
  assert.equal(plan.approvalEnergy, 33764);
  assert.ok(plan.bandwidth > plan.approvalBandwidth);
  assert.ok(plan.feeLimitSun >= plan.energy * 100);
  const rental = { energyQuantity: 20_000, amountSun: 2_440_000 };
  const packageBudgetSun = rental.amountSun + plan.feeLimitSun + plan.approvalFeeLimitSun +
    (plan.bandwidth + plan.approvalBandwidth + 268) * 1000;
  await assert.rejects(run({ ...input, rental, packageBudgetSun }), /Insufficient swap fee ceiling/);
  const funded = await run({ ...input, rental, packageBudgetSun, exactPaymentBandwidth: true });
  assert.equal(funded.paymentBandwidth, 268);
  assert.equal(funded.feeLimitSun, plan.feeLimitSun);
  revert = '08c379a0';
  await assert.rejects(run(input), /simulation/i);
  await assert.rejects(run({ ...input, sizedCalldata: call('0x0a10', ['0x1234', '0x34']) }), /sizing/i);
});
