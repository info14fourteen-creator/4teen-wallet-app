import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { TronWeb, utils } from 'tronweb';
import * as routes from './universal-route.ts';
import * as indicative from './indicative-quote.ts';
import * as fees from '../wallet/operation-fee.ts';
import * as tronFees from '../wallet/tron-fee.ts';
import * as receipts from '../wallet/confirmation-poll.ts';

const source = ts.transpileModule(readFileSync(new URL('./sunio.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const trx = routes.TRX_ROUTE_ADDRESS;
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const fourteen = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const wallet = { id: 'fixture-wallet', address: 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR', kind: 'private-key' };
const input = {
  amountIn: '10', slippage: '0.5',
  sourceToken: { tokenId: usdt, address: usdt, symbol: 'USDT', decimals: 6, balance: 50 },
  targetToken: { tokenId: 'trx', address: trx, symbol: 'TRX', decimals: 6 },
};
const quote = {
  tokens: [usdt, trx], symbols: ['USDT', 'TRX'], poolVersions: ['v4'], poolFees: ['500', '0'],
  poolKeys: [{ token0: trx, token1: usdt, hooks: trx, fee: 500, parameters: '0x' + '0'.repeat(64) }],
  amountInRaw: '10000000', amountOutRaw: '35000000', outUsd: '8.75', containsUnverifiedHook: false,
};
const success = energy_used => ({ result: { result: true }, transaction: { ret: [{ ret: 'SUCCESS' }] }, energy_used });
const missingPermit = { result: { result: true }, transaction: { ret: [{ ret: 'FAILED' }] },
  constant_result: ['d81b2f2e' + '0'.repeat(64)], energy_used: 20_000 };

// Run the real review and requote path with local node/provider responses.
// The executor can only return a simulated requote error; it cannot sign or send.
function fixture({ permit = true, energy = 120_000, sellFourteen = false, buyFourteen = false, sponsor } = {}) {
  let now = Date.parse('2026-12-10T00:00:00Z');
  const state = { permit, energy, tokenAllowance: '50000000', requoteEnergy: null };
  const rentals = [];
  const reviewed = sellFourteen ? {
    ...input,
    sourceToken: { tokenId: fourteen, address: fourteen, symbol: '4TEEN', decimals: 6, amountRaw: '340713716', balance: 340.7 },
  } : buyFourteen ? {
    ...input,
    sourceToken: { tokenId: 'trx', address: trx, symbol: 'TRX', decimals: 6, isNative: true, amountRaw: '100000000' },
    targetToken: { tokenId: fourteen, address: fourteen, symbol: '4TEEN', decimals: 6 },
  } : input;
  const quoted = sellFourteen ? {
    ...quote, tokens: [fourteen, trx], symbols: ['4TEEN', 'TRX'],
    poolKeys: [{ ...quote.poolKeys[0], token1: fourteen }], amountOutRaw: '496769',
  } : buyFourteen ? {
    ...quote, tokens: [trx, fourteen], symbols: ['TRX', '4TEEN'],
    poolKeys: [{ ...quote.poolKeys[0], token1: fourteen }], amountOutRaw: '95351917', outUsd: '0',
  } : quote;
  const unexpected = () => assert.fail('Signing and broadcasting are not available to this test');
  class LocalTronWeb {
    static isAddress = TronWeb.isAddress;
    address = TronWeb.address;
    trx = {
      getContract: async () => sponsor ? { contract_address: TronWeb.address.toHex(router),
        origin_address: TronWeb.address.toHex(fourteen), consume_user_resource_percent: 1,
        origin_energy_limit: 1_000_000 } : null,
      getAccountResources: async address => address === fourteen && sponsor
        ? { EnergyLimit: sponsor.energy, EnergyUsed: 0 }
        : { EnergyLimit: sponsor?.walletEnergy ?? 200_000, EnergyUsed: 0, NetLimit: sponsor?.walletBandwidth ?? 5000, NetUsed: 0 },
      getBalance: async () => 100_000_000,
      sign: unexpected, _signTypedData: unexpected, sendRawTransaction: unexpected,
    };
    contract = async () => ({ allowance: () => ({ call: async () => state.tokenAllowance }) });
    transactionBuilder = {
      triggerConstantContract: async (contract, selector) => {
        assert.equal(contract, routes.PERMIT2_ADDRESS);
        assert.equal(selector, 'allowance(address,address,address)');
        const word = n => n.toString(16).padStart(64, '0');
        return { ...success(100), constant_result: [
          word(state.permit ? 0 : 50_000_000) + word(state.permit ? 0 : 4_000_000_000) + word(7),
        ] };
      },
      triggerSmartContract: async () => ({
        result: { result: true }, transaction: { raw_data_hex: '00'.repeat(650) },
      }),
    };
    fullNode = {
      request: async (path, body) => {
        assert.equal(path, 'wallet/triggerconstantcontract');
        if (body.function_selector.startsWith('quoteExactInputSingle')) return buyFourteen ? {
          result: { result: true }, constant_result: [(95_351_917).toString(16).padStart(64, '0') + '0'.repeat(64)],
        } : { result: { result: false } };
        if (body.contract_address === reviewed.sourceToken.address && body.function_selector === 'approve(address,uint256)') {
          if (sellFourteen) assert.fail('The first approval must not even be sized after a rejected pool quote');
          return success(41_000);
        }
        assert.equal(body.contract_address, router);
        assert.equal(body.function_selector, routes.UNIVERSAL_SWAP_SELECTOR);
        assert.equal(body.call_value, buyFourteen ? 10_000_000 : 0);
        const [commands] = utils.abi.decodeParams([], ['bytes', 'bytes[]', 'uint256'],
          '0x' + body.parameter);
        assert.ok(!commands.startsWith('0x0a'), 'Never simulate the placeholder permit');
        return !buyFourteen && state.permit ? missingPermit : success(state.energy);
      },
    };
  }
  class SwapEnergyRequoteError extends Error {
    constructor(energyUsed) { super('Simulated execution must requote'); this.energyUsed = energyUsed; }
  }
  const deps = {
    tronweb: { TronWeb: LocalTronWeb },
    'expo-crypto': { randomUUID: () => 'fixture-operation' },
    '../../config/tron': { TRONGRID_BASE_URL: 'https://rpc.invalid', buildTrongridHeaders: () => ({}) },
    '../tron/api': { TRX_TOKEN_ID: 'trx', USDT_CONTRACT: usdt, FOURTEEN_CONTRACT: fourteen, getTrxUsdPrice: async () => 0.25 },
    '../wallet/storage': {
      getActiveWallet: async () => wallet,
      // Only a format-valid fixture for executeSwap's mocked signing context.
      getWalletSecret: async () => ({ privateKey: 'a'.repeat(64) }),
    },
    '../wallet/resources': { getResourceUnitPricing: async () => ({
      energySun: 100, bandwidthSun: 1000, maxContractFeeSun: 1_000_000_000,
    }) },
    '../../i18n': { translateNow: text => text },
    './disclosure': { SUNIO_UNIVERSAL_ROUTER_ADDRESS: router },
    './universal-route': routes,
    './swap-rental-pricing': {
      priceSwapRental: async (_owner, energyQuantity) => ({ amountSun: sponsor && energyQuantity === 0 ? 50_000 : 1_000_000 }),
      lockSwapRental: async (owner, energyQuantity, bandwidthQuantity) => {
        const order = { wallet: owner, purpose: 'swap', mode: 'tronix', orderId: 'fixture-order',
          amountSun: sponsor && energyQuantity === 0 ? '50000' : '1000000', energyQuantity, bandwidthQuantity, expiresAt: '2099-01-01T00:00:00Z' };
        rentals.push(order);
        return order;
      },
    },
    '../energy-resale': { getPendingEnergyRentalQuote: async () => null },
    '../wallet/operation-ledger': { clearUnstartedOperationLedger: async () => {}, readOperationLedger: async () => null },
    '../wallet/contract-operation': {
      SwapEnergyRequoteError,
      executeContractOperation: async ({ stage }) => {
        assert.equal(stage, 'swap');
        throw new SwapEnergyRequoteError(state.requoteEnergy);
      },
    },
    '../wallet/recorded-transfer': { getRecordedTransfer: async () => null },
    '../wallet/approved-operation': { withApprovedSigning: unexpected },
    '../wallet/operation-fee': fees,
    '../wallet/tron-fee': tronFees,
    './indicative-quote': indicative,
    '../wallet/confirmation-poll': receipts,
    './submission': { isSwapSubmissionActive: () => false, getSwapSubmissionErrorKey: () => undefined },
  };
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require: id => { assert.ok(id in deps, id); return deps[id]; },
    fetch: async url => {
      assert.equal(new URL(url).searchParams.get('amountIn'), '10000000');
      return { ok: true, json: async () => ({ code: 0, data: [quoted] }) };
    },
    Date: class extends Date { static now() { return now; } },
    URLSearchParams, AbortController, setTimeout, clearTimeout,
  });
  return {
    state, rentals, advance: ms => { now += ms; },
    review: () => exports.buildSwapReview(reviewed),
    async requote(review, units) {
      state.requoteEnergy = units;
      await assert.rejects(exports.executeSwap({ ...review, sourceToken: review.inputToken }), SwapEnergyRequoteError);
    },
  };
}

test('an unfillable first 4TEEN sale cannot create a rental or advance to Approval', async () => {
  const h = fixture({ sellFourteen: true });
  h.state.tokenAllowance = '0';
  await assert.rejects(h.review(), /No routes available right now/);
  assert.deepEqual(h.rentals, []);
});

test('a full simulated TRX to 4TEEN buy can be reviewed even when SUN.io supplies no USD valuation', async () => {
  const h = fixture({ buyFourteen: true });
  const review = await h.review();
  assert.equal(review.expectedOut, '95.351917');
  assert.equal(review.minReceived, '94.875157');
  assert.equal(review.approvalRequired, false);
  assert.equal(review.feeApproval.quote, null);
  assert.deepEqual(h.rentals, []);
});

test('live SUN.io subsidy leaves only Bandwidth to rent when the wallet covers its own Energy', async () => {
  const h = fixture({ permit: false, energy: 498_682, sponsor: { energy: 1_000_000, walletEnergy: 5_000, walletBandwidth: 0 } });
  const review = await h.review();
  assert.equal(review.resources.swap.estimatedEnergy, 4_987);
  assert.equal(review.feeApproval.quote.energyQuantity, 0);
  assert.ok(review.feeApproval.quote.bandwidthQuantity > 0);
});

test('a sponsor can cover no more than its available Energy', async () => {
  const h = fixture({ permit: false, energy: 498_682, sponsor: { energy: 400_000 } });
  const review = await h.review();
  assert.equal(review.resources.swap.estimatedEnergy, 98_682);
});

test('fresh Permit2 Energy includes the permit in both sizing and the recommended fee limit', async () => {
  const h = fixture();
  const review = await h.review();
  assert.equal(review.provisional, true);
  assert.equal(review.resources.swap.estimatedEnergy, 302_000);
  assert.equal(review.resources.swap.recommendedFeeLimitSun, 30_200_000);
  assert.equal(review.feeApproval.quote.energyQuantity, 102_000);
});

test('a lower matching authorized measurement replaces the heuristic before requesting another rental quote', async () => {
  const h = fixture();
  await h.requote(await h.review(), 155_000);
  const review = await h.review();
  assert.equal(review.resources.swap.estimatedEnergy, 155_000);
  assert.equal(review.resources.swap.recommendedFeeLimitSun, 15_500_000);
  assert.equal(review.feeApproval.maxFeeSun, 21_921_000);
  assert.equal(review.feeApproval.quote, null);
  assert.equal(h.rentals.length, 1, 'the measured requote needs no new rental order');
});

test('a fresh simulation without a permit takes precedence over a previous permit-bearing measurement', async () => {
  const h = fixture();
  await h.requote(await h.review(), 342_000);
  h.state.permit = false;
  const review = await h.review();
  assert.equal(review.usesPermit, false);
  assert.equal(review.resources.swap.estimatedEnergy, 120_000);
  assert.equal(review.resources.swap.recommendedFeeLimitSun, 12_000_000);
});

test('an authorized measurement is not reused after a change from no permit to inline permit', async () => {
  const h = fixture({ permit: false });
  await h.requote(await h.review(), 342_000);
  h.state.permit = true;
  const review = await h.review();
  assert.equal(review.usesPermit, true);
  assert.equal(review.provisional, true);
  assert.equal(review.resources.swap.estimatedEnergy, 302_000);
});

test('an earlier router measurement does not size the rental if a new token approval is now needed', async () => {
  const h = fixture();
  await h.requote(await h.review(), 155_000);
  h.state.tokenAllowance = '0';
  const review = await h.review();
  assert.equal(review.approvalRequired, true);
  assert.equal(review.provisional, true);
  assert.equal(review.resources.swap.estimatedEnergy, 302_000);
  assert.equal(review.feeApproval.quote.energyQuantity, 143_000);
});

test('a requote measurement is no longer used once the review window expires', async () => {
  const h = fixture();
  await h.requote(await h.review(), 342_000);
  assert.equal((await h.review()).resources.swap.estimatedEnergy, 342_000);
  h.advance(60_000);
  assert.equal((await h.review()).resources.swap.estimatedEnergy, 302_000);
});
