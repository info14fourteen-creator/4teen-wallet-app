import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { TronWeb } from 'tronweb';
import ts from 'typescript';
import * as feeSimulation from '../src/services/wallet/tron-fee.ts';
import { operationFeeBreakdown } from '../src/services/wallet/operation-fee.ts';

// Run the real review/route code on public RPC and rental quote endpoints.
// No wallet storage, orders, signing, approving, or broadcast are available here.
const require = createRequire(import.meta.url);
const wallet = process.argv[2];
assert.ok(wallet && TronWeb.isAddress(wallet), 'Pass only a public TRON address.');
const origin = 'https://api.4teen.me/trongrid';
const trx = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const blocked = () => { throw new Error('Orders, keys, and broadcast are disabled in the read-only harness.'); };
function load(path, dependencies = {}) {
  const module = { exports: {} };
  const content = readFileSync(new URL(`../src/services/${path}.ts`, import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: n => Object.hasOwn(dependencies, n) ? dependencies[n] : require(n),
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout, fetch, console });
  return module.exports;
}
const router = load('swap/universal-route', { '../wallet/tron-fee.ts': feeSimulation });
const rental = load('swap/swap-rental-pricing', {
  '../energy-resale': { getEnergyResaleQuote: blocked },
  '../wallet/transfer-fee': load('wallet/transfer-fee'),
});
const tron = new TronWeb({ fullHost: origin });
const [chain, sample] = await Promise.all([
  tron.trx.getChainParameters(),
  fetch('https://rot.endjgfsv.link/swap/routerUniversal?' + new URLSearchParams({
    fromToken: trx, toToken: usdt, amountIn: '1000000', typeList: 'SUNSWAP_V4',
    includeUnverifiedV4Hook: 'false',
  })).then(res => res.json()),
]);
const trxUsd = Number(sample.data?.[0]?.inUsd);
assert.ok(Number.isFinite(trxUsd) && trxUsd > 0);
const price = key => Number(chain.find(p => p.key === key)?.value);
let offered = [];
let rentalRequirements = null;
const swap = load('swap/sunio', {
  './indicative-quote': load('swap/indicative-quote'),
  '../wallet/tron-fee': feeSimulation,
  'expo-crypto': { randomUUID: () => 'read-only-qa' },
  '../../config/tron': { TRONGRID_BASE_URL: origin, buildTrongridHeaders: () => ({}) },
  '../tron/api': { FOURTEEN_CONTRACT: 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A', TRX_TOKEN_ID: 'trx',
    USDT_CONTRACT: usdt, getTrxUsdPrice: async () => trxUsd },
  '../wallet/storage': { getActiveWallet: async () => ({ id: 'qa', address: wallet, kind: 'private-key' }), getWalletSecret: blocked },
  '../wallet/resources': { getResourceUnitPricing: async () => ({ energySun: price('getEnergyFee'), bandwidthSun: price('getTransactionFee') }) },
  '../../i18n': { translateNow: key => key },
  './disclosure': load('swap/disclosure'),
  './universal-route': { ...router, chooseNetRoute(routes, spotPrice) {
    offered = routes.map(r => ({ path: r.route.routeLabel, expectedOut: r.route.expectedOut,
      feeTrx: r.feeSun / 1e6, provisional: r.provisional }));
    return router.chooseNetRoute(routes, spotPrice);
  } },
  './swap-rental-pricing': { ...rental, lockSwapRental: async (_address, energy, bandwidth, amount) => {
    rentalRequirements = { energy, bandwidth };
    return { amountSun: String(amount), expiresAt: new Date(Date.now() + 120000).toISOString() };
  } },
  '../energy-resale': { getPendingEnergyRentalQuote: async () => null },
  '../wallet/operation-ledger': { clearUnstartedOperationLedger: async () => {}, readOperationLedger: async () => null },
  '../wallet/contract-operation': { executeContractOperation: blocked },
  '../wallet/recorded-transfer': {},
});
const token = address => ({ address, tokenId: address === trx ? 'trx' : address,
  symbol: address === trx ? 'TRX' : 'USDT', decimals: 6, balance: 10 });
const failures = [];
for (const [a, b] of [[trx, usdt], [usdt, trx]]) {
  const pair = token(a).symbol + ' → ' + token(b).symbol;
  offered = [];
  rentalRequirements = null;
  try {
    const previewStart = Date.now();
    const preview = await swap.getIndicativeSwapQuote({ amountIn: '10', sourceToken: token(a), targetToken: token(b) });
    assert.ok(preview && Number(preview) > 0);
    console.log({ pair, preview, milliseconds: Date.now() - previewStart });
    if (process.argv.includes('--preview-only')) continue;
    const r = await swap.buildSwapReview({ amountIn: '10', slippage: '0.5', sourceToken: token(a), targetToken: token(b) });
    console.log({ pair, selected: r.route.routeLabel, expectedOut: r.expectedOut, minOut: r.minReceived,
      feeTrx: r.feeApproval.feeSun / 1e6, breakdownSun: operationFeeBreakdown(r.feeApproval),
      provisional: r.provisional, rentalRequirements, offered });
  } catch (error) {
    failures.push(pair);
    console.error({ pair, error: error.message, offered });
  }
}
assert.deepEqual(failures, []);
