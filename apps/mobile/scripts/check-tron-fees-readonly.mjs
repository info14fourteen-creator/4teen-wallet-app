import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { TronWeb } from 'tronweb';
import ts from 'typescript';
import * as simulation from '../src/services/wallet/tron-fee.ts';

const [owner, recipient] = process.argv.slice(2);
assert.ok(TronWeb.isAddress(owner) && TronWeb.isAddress(recipient), 'Pass two public TRON addresses.');
const origin = 'https://api.4teen.me/trongrid';
const tron = new TronWeb({ fullHost: origin });
const forbidden = () => { throw new Error('Signing, broadcasting and private-key access are disabled'); };
tron.trx.sign = forbidden;
tron.trx.sendRawTransaction = forbidden;
const { exports } = { exports: {} };
const module = { exports };
const file = new URL('../src/services/wallet/resources.ts', import.meta.url);
const deps = { tronweb: { TronWeb }, './tron-fee': simulation, '../../i18n': { translateNow: s => s } };
vm.runInNewContext(ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module, exports, require(name) { assert.ok(deps[name], name); return deps[name]; } });
const resources = module.exports;
const [pricing, quotas, built] = await Promise.all([
  resources.getResourceUnitPricing(tron), resources.readLiveResources(tron, owner),
  tron.transactionBuilder.sendTrx(recipient, 1000000, owner),
]);
const bandwidth = resources.estimateSignedTransactionBandwidth(built);
const native = await resources.nativeTransferBandwidthCost(tron, recipient, bandwidth, quotas, pricing);
console.log({ pricing, quotas, TRX: { bandwidth, ...native } });
const token = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
const controller = 'TF8yhohRfMxsdVRr7fFrYLh5fxK8sAFkeZ';
const bytes32Zero = '0x' + '0'.repeat(64);
const transfer = amount => [{ type: 'address', value: recipient }, { type: 'uint256', value: amount }];
const operations = [
  ['USDT 10', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'transfer(address,uint256)', transfer('10000000'), 0],
  ['4TEEN 1', token, 'transfer(address,uint256)', transfer('1000000'), 0],
  ['BUY 40 TRX', token, 'buyTokens()', [], 40000000],
  ['Ambassador registration', controller, 'registerAsAmbassador(bytes32,bytes32)',
    [{ type: 'bytes32', value: '0x' + '93'.repeat(32) }, { type: 'bytes32', value: bytes32Zero }], 0],
  ['Ambassador withdrawal', controller, 'withdrawRewards()', [], 0],
  ['Liquidity', 'TWfUee6qFV91t7KbFdYLEfpi8nprUaJ7dc', 'bootstrapAndExecute()', [], 0],
];
let sendsVerified = 0;
for (const [label, contractAddress, functionSelector, parameters, callValue] of operations) {
  try {
    const [live, estimate] = await Promise.all([
      tron.transactionBuilder.triggerConstantContract(contractAddress, functionSelector, { callValue }, parameters, owner),
      resources.estimateContractCallResources({ tronWeb: tron, ownerAddress: owner, contractAddress,
        functionSelector, parameters, callValue, feeLimitSun: 100000000 }),
    ]);
    assert.equal(estimate.estimatedEnergy, live.energy_used);
    assert.equal(estimate.estimatedBurnSun, estimate.energyShortfall * pricing.energySun +
      simulation.bandwidthCost(estimate.estimatedBandwidth, quotas, pricing.bandwidthSun).burnSun);
    if (label.startsWith('USDT ') || label.startsWith('4TEEN ')) sendsVerified++;
    console.log({ label, energy: live.energy_used, penaltyIncluded: live.energy_penalty ?? 0,
      bandwidth: estimate.estimatedBandwidth, expectedNetworkTRX: estimate.estimatedBurnSun / 1e6 });
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    console.log({ label, notVerified: String(error.message ?? error).slice(0, 180) });
  }
}
assert.ok(sendsVerified >= 1, 'No token-transfer simulation succeeded');
