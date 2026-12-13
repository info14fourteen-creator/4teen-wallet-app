import test from 'node:test';
import assert from 'node:assert/strict';
import { readSimulatedEnergy, simulateContractEnergy, signedTransactionBandwidth, bandwidthCost, callerEnergyForContract, readContractEnergySponsor } from './tron-fee.ts';
import { operationFeeBreakdown } from './operation-fee.ts';

test('uses simulated total Energy once, including dynamic penalty', () => {
  assert.equal(readSimulatedEnergy({
    result: { result: true }, transaction: { ret: [{}] },
    energy_used: 130285, energy_penalty: 100635, energy_required: 230920,
  }), 130285);
});

test('an accepted RPC request is not a successful simulation', () => {
  for (const result of [
    { energy_used: 1000, result: { result: true } },
    { energy_used: 1000, result: { result: true }, transaction: { ret: [{ ret: 'FAILED' }] } },
    { energy_used: 1000, result: { result: true }, transaction: { ret: [{ contractRet: 'REVERT' }] } },
    { energy_used: 0, result: { result: true }, transaction: { ret: [{}] } },
  ]) assert.throws(() => readSimulatedEnergy(result), /simulation/i);
});

test('liquidity already executed is classified before any rental, even if the node marks the RPC accepted', async () => {
  const revert = '08c379a0' + '20'.padStart(64, '0') + 'b'.padStart(64, '0') + '414c52454144595f52554e'.padEnd(64, '0');
  const simulate = async response => simulateContractEnergy({
    tronWeb: { transactionBuilder: { triggerConstantContract: async () => response } },
    contractAddress: 'bootstrapper', functionSelector: 'bootstrapAndExecute()', parameters: [],
    ownerAddress: 'wallet', callValue: 0,
  });
  const accepted = { result: { result: true }, transaction: { ret: [{ ret: 'SUCCESS' }] }, energy_used: 1312 };
  await assert.rejects(simulate({ ...accepted, result: { result: true, message: 'REVERT opcode executed' },
    constant_result: [revert] }), { name: 'LiquidityAlreadyRunError' });
  await assert.rejects(simulate({ ...accepted, result: { result: true, message: 'REVERT opcode executed' },
    constant_result: ['invalid'] }), /simulation failed/i);
  assert.equal(await simulate(accepted), 1312);
});

test('sponsored Energy is rounded on the sponsor side and capped per execution', () => {
  assert.equal(callerEnergyForContract(498_682, { callerPercent: 1, originLimit: 1_000_000, originAvailable: 2_000_000 }), 4_987);
  assert.equal(callerEnergyForContract(498_682, { callerPercent: 1, originLimit: 400_000, originAvailable: 2_000_000 }), 98_682);
  assert.equal(callerEnergyForContract(498_682, null), 498_682);
});

test('no sponsor is assumed for a wrong contract, self-call or unavailable quota', async () => {
  const row = { contract_address: 'router', origin_address: 'deployer', consume_user_resource_percent: 1, origin_energy_limit: 1_000_000 };
  const tron = { address: { fromHex: x => x }, trx: {
    getContract: async () => row,
    getAccountResources: async () => { throw new Error('Offline'); },
  } };
  assert.equal(await readContractEnergySponsor(tron, 'wallet', 'different-router'), null);
  assert.equal(await readContractEnergySponsor(tron, 'deployer', 'router'), null);
  assert.equal(await readContractEnergySponsor(tron, 'wallet', 'router'), null);
});

test('sizes one signature and network result allowance without signing', () => {
  assert.equal(signedTransactionBandwidth('aa'.repeat(211)), 345);
  assert.equal(signedTransactionBandwidth('aa'.repeat(134)), 268);
  assert.equal(signedTransactionBandwidth('aa'.repeat(211), ['ab'.repeat(65)]), 345);
});

test('partial free/staked quotas cannot be combined; rent only the staked shortfall', () => {
  const result = bandwidthCost(345, { bandwidthFreeAvailable: 250, bandwidthStakedAvailable: 100 }, 1000);
  assert.deepEqual(result, { shortfall: 245, burnSun: 345000 });
  assert.deepEqual(bandwidthCost(345, { bandwidthFreeAvailable: 345, bandwidthStakedAvailable: 0 }, 1000),
    { shortfall: 0, burnSun: 0 });
});

test('native transfer account activation uses staked bandwidth and the fixed network fee', () => {
  const quotas = { bandwidthFreeAvailable: 600, bandwidthStakedAvailable: 269 };
  const activation = { bandwidthRate: 2, creationSun: 1000000, bandwidthSun: 100000 };
  assert.deepEqual(bandwidthCost(268, quotas, 1000, activation), { shortfall: 267, burnSun: 1100000 });
  assert.deepEqual(bandwidthCost(268, { ...quotas, bandwidthStakedAvailable: 536 }, 1000, activation),
    { shortfall: 0, burnSun: 1000000 });
});

test('fee review splits expected spend, rental, network payment and cap', () => {
  assert.deepEqual(operationFeeBreakdown({
    wallet: 'wallet', purpose: 'send', feeSun: 2800000, maxFeeSun: 17000000, paymentSun: 300000,
    quote: { amountSun: '2500000' },
  }), { rentalSun: 2500000, networkSun: 300000, limitSun: 17000000 });
});
