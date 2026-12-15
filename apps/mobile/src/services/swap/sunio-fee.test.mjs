import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { TronWeb, Trx, utils } from 'tronweb';
import * as routes from './universal-route.ts';
import * as indicative from './indicative-quote.ts';
import * as fees from '../wallet/operation-fee.ts';
import * as tronFees from '../wallet/tron-fee.ts';
import * as receipts from '../wallet/confirmation-poll.ts';
import { prepareRelayEnvelope } from './relay-drafts.ts';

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

class SwapEnergyRequoteError extends Error {
  constructor(energyUsed) { super('Simulated execution must requote'); this.energyUsed = energyUsed; }
}

// Run the real review and requote path with local node/provider responses.
// The executor can only return a simulated requote error; it cannot sign or send.
function fixture({ permit = true, energy = 120_000, sellFourteen = false, buyFourteen = false, buyWithUsdt = false,
  relay = false, rentalPrice, sponsor, balanceSun = 100_000_000, realBandwidth = false,
  operationRelay, swapBudget, paid = false, relayReady = true, rentalFallbackReady = false } = {}) {
  const signing = relay || operationRelay === 'true';
  let now = signing ? Date.now() : Date.parse('2026-12-10T00:00:00Z');
  const state = { permit, energy, balanceSun, tokenAllowance: '50000000', requoteEnergy: null, exactEnergy: null,
    exactSimulation: null, confirmedSimulation: null, confirmedCalls: 0, localPreviews: 0 };
  const rentals = [];
  const handedOff = [];
  const proofs = [];
  const budgetRequests = [];
  const reviewed = sellFourteen ? {
    ...input,
    sourceToken: { tokenId: fourteen, address: fourteen, symbol: '4TEEN', decimals: 6, amountRaw: '340713716', balance: 340.7 },
  } : buyFourteen ? {
    ...input,
    sourceToken: { tokenId: 'trx', address: trx, symbol: 'TRX', decimals: 6, isNative: true, amountRaw: '100000000' },
    targetToken: { tokenId: fourteen, address: fourteen, symbol: '4TEEN', decimals: 6 },
  } : buyWithUsdt ? {
    ...input, amountIn: '25', targetToken: { tokenId: fourteen, address: fourteen, symbol: '4TEEN', decimals: 6 },
  } : input;
  const quoted = sellFourteen ? {
    ...quote, tokens: [fourteen, trx], symbols: ['4TEEN', 'TRX'],
    poolKeys: [{ ...quote.poolKeys[0], token1: fourteen }], amountOutRaw: '496769',
  } : buyFourteen ? {
    ...quote, tokens: [trx, fourteen], symbols: ['TRX', '4TEEN'],
    poolKeys: [{ ...quote.poolKeys[0], token1: fourteen }], amountOutRaw: '95351917', outUsd: '0',
  } : buyWithUsdt ? {
    ...quote, tokens: [usdt, trx, fourteen], symbols: ['USDT', 'TRX', '4TEEN'],
    poolVersions: ['v4', 'v4'], poolFees: ['500', '3000', '0'],
    poolKeys: [...quote.poolKeys, { ...quote.poolKeys[0], token1: fourteen, fee: 3000 }],
    amountInRaw: '25000000', amountOutRaw: '664868249', outUsd: '0',
  } : quote;
  const unexpected = () => assert.fail('Signing and broadcasting are not available to this test');
  const rentalSun = quantity => rentalPrice ?? (buyWithUsdt ? 500_000 : sponsor && quantity === 0 ? 50_000 : 1_000_000);
  const syntheticKey = 'a'.repeat(64);
  const signingTron = new TronWeb({ fullHost: 'https://no-network.invalid' });
  signingTron.fullNode.request = unexpected;
  const activeWallet = signing ? { ...wallet, address: TronWeb.address.fromPrivateKey(syntheticKey) } : wallet;
  const paidQuote = { wallet: activeWallet.address, purpose: 'swap', mode: 'tronix', orderId: 'paid-order',
    amountSun: '1000000', energyQuantity: 64_000, bandwidthQuantity: 0, expiresAt: '2099-01-01T00:00:00Z' };
  const paidLedger = { identity: 'paid-intent', approval: { operationId: 'paid-operation', quote: paidQuote,
    paymentSun: 0 }, rentalReservedSun: 1_000_000, stages: { approval: { feeSun: 0 } } };
  signingTron.trx.getCurrentRefBlockParams = async () => ({
    ref_block_bytes: '1234', ref_block_hash: '0011223344556677', timestamp: now, expiration: now + 30_000,
  });
  class LocalTronWeb {
    static isAddress = TronWeb.isAddress;
    static sha3 = TronWeb.sha3;
    address = TronWeb.address;
    trx = {
      getContract: async () => sponsor ? { contract_address: TronWeb.address.toHex(router),
        origin_address: TronWeb.address.toHex(fourteen), consume_user_resource_percent: 1,
        origin_energy_limit: 1_000_000 } : null,
      getAccountResources: async address => address === fourteen && sponsor
        ? { EnergyLimit: sponsor.energy, EnergyUsed: 0 }
        : { EnergyLimit: sponsor?.walletEnergy ?? 200_000, EnergyUsed: 0, NetLimit: sponsor?.walletBandwidth ?? 5000, NetUsed: 0 },
      getBalance: async () => state.balanceSun,
      sign: signing ? signingTron.trx.sign.bind(signingTron.trx) : unexpected,
      _signTypedData: signing ? signingTron.trx._signTypedData.bind(signingTron.trx) : unexpected,
      signMessageV2: signing ? signingTron.trx.signMessageV2.bind(signingTron.trx) : unexpected,
      sendRawTransaction: unexpected,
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
      sendTrx: (...args) => signingTron.transactionBuilder.sendTrx(...args, { txLocal: true }),
      triggerSmartContract: async (...args) => args[2].txLocal || realBandwidth || state.exactEnergy !== null
        ? signingTron.transactionBuilder.triggerSmartContract(args[0], args[1], { ...args[2], txLocal: true }, args[3], args[4]) : ({
        result: { result: true }, transaction: { raw_data_hex: '00'.repeat(650) },
      }),
    };
    solidityNode = {
      request: async (path, body) => {
        assert.equal(path, 'walletsolidity/triggerconstantcontract');
        assert.equal(body.contract_address, router);
        const [commands] = utils.abi.decodeParams([], ['bytes', 'bytes[]', 'uint256'], '0x' + body.parameter);
        assert.ok(commands.startsWith('0x0a'), 'retry the same Permit2 call, never the unsigned preview');
        state.confirmedCalls++;
        return state.confirmedSimulation;
      },
    };
    fullNode = {
      request: async (path, body) => {
        assert.equal(path, 'wallet/triggerconstantcontract');
        if (body.function_selector.startsWith('quoteExactInputSingle')) return buyFourteen ? {
          result: { result: true }, constant_result: [(95_351_917).toString(16).padStart(64, '0') + '0'.repeat(64)],
        } : { result: { result: false } };
        state.localPreviews++;
        if (body.contract_address === reviewed.sourceToken.address && body.function_selector === 'approve(address,uint256)') {
          if (sellFourteen) assert.fail('The first approval must not even be sized after a rejected pool quote');
          return success(41_000);
        }
        assert.equal(body.contract_address, router);
        assert.equal(body.function_selector, routes.UNIVERSAL_SWAP_SELECTOR);
        assert.equal(body.call_value, buyFourteen ? 10_000_000 : 0);
        const [commands] = utils.abi.decodeParams([], ['bytes', 'bytes[]', 'uint256'],
          '0x' + body.parameter);
        if (commands.startsWith('0x0a')) {
          assert.ok(signing && state.exactEnergy !== null, 'Never simulate a placeholder permit');
          return state.exactSimulation ?? success(state.exactEnergy);
        }
        return !buyFourteen && state.permit ? missingPermit : success(state.energy);
      },
    };
  }
  const deps = {
    tronweb: { TronWeb: LocalTronWeb, utils },
    'expo-crypto': { randomUUID: () => 'fixture-operation',
      getRandomBytes: n => new Uint8Array(n).fill(27), CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
      digestStringAsync: async () => 'd'.repeat(64) },
    '../../config/tron': { FOURTEEN_API_BASE_URL: 'https://wallet.invalid',
      TRONGRID_BASE_URL: 'https://rpc.invalid', buildTrongridHeaders: () => ({}) },
    '../tron/api': { TRX_TOKEN_ID: 'trx', USDT_CONTRACT: usdt, FOURTEEN_CONTRACT: fourteen, getTrxUsdPrice: async () => 0.25 },
    '../wallet/storage': {
      getActiveWallet: async () => activeWallet,
      getWalletById: async () => activeWallet,
      getWalletSecret: async () => ({ privateKey: syntheticKey }),
    },
    '../wallet/resources': { estimateSignedTransactionBandwidth: tx => tronFees.signedTransactionBandwidth(tx.raw_data_hex),
      getResourceUnitPricing: async () => ({
      energySun: 100, bandwidthSun: 1000, maxContractFeeSun: 1_000_000_000,
    }) },
    '../../i18n': { translateNow: text => text },
    './disclosure': { SUNIO_UNIVERSAL_ROUTER_ADDRESS: router },
    './universal-route': routes,
    './swap-rental-pricing': {
      priceSwapRental: async (_owner, energyQuantity) => ({
        amountSun: rentalSun(energyQuantity), paymentBandwidth: 268,
        paymentBurnBytes: (sponsor?.walletBandwidth ?? 5000) < 268 ? 268 : 0,
      }),
      lockSwapRental: async (owner, energyQuantity, bandwidthQuantity) => {
        const order = { wallet: owner, purpose: 'swap', mode: 'tronix', orderId: 'fixture-order',
          paymentAddress: wallet.address,
          amountSun: String(rentalSun(energyQuantity)),
          energyQuantity: buyWithUsdt && energyQuantity > 0 ? Math.max(64_000, energyQuantity) : energyQuantity,
          bandwidthQuantity, expiresAt: '2099-01-01T00:00:00Z' };
        rentals.push(order);
        return order;
      },
    },
    '../energy-resale': { getPendingEnergyRentalQuote: async () => paid ? paidQuote : null,
      releaseAbsentRentalIntent: async () => false, readRecordedRental: async () => paid,
      reconcilePaidRental: async () => assert.ok(paid),
      RentalDeliveryPendingError: class extends Error {}, RentalDeliveryFailedError: class extends Error {} },
    '../wallet/operation-ledger': { clearUnstartedOperationLedger: async () => {},
      readOperationLedger: async () => paid ? paidLedger : null,
      matchesPaidSwapIntent: identity => paid && identity === 'paid-intent',
      readRenewablePaidSwap: async () => paid ? paidLedger : null },
    '../wallet/contract-operation': {
      SwapEnergyRequoteError,
      executeContractOperation: async ({ stage }) => {
        assert.equal(stage, 'swap');
        throw new SwapEnergyRequoteError(state.requoteEnergy);
      },
    },
    '../wallet/recorded-transfer': { getRecordedTransfer: async () => null },
    '../wallet/approved-operation': { withApprovedSigning: signing ? async fn => fn(7) : unexpected },
    '../wallet/operation-fee': fees,
    '../wallet/tron-fee': tronFees,
    './indicative-quote': indicative,
    '../wallet/confirmation-poll': receipts,
    './submission': { isSwapSubmissionActive: () => false, getSwapSubmissionErrorKey: () => undefined,
      SwapSubmissionPendingError: class extends Error {} },
    './relay-client': { getActiveRelaySwap: async () => null, relayAvailable: async () => relayReady,
      rentalFallbackRelayAvailable: async () => state.rentalFallbackReady ?? rentalFallbackReady,
      handoffSwap: async (envelope, secret, proof) => {
        handedOff.push(envelope);
        proofs.push({ secret, proof });
        return { txId: envelope.steps.swap.txID };
      } },
    './relay-drafts': { prepareRelayEnvelope },
  };
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require: id => { assert.ok(id in deps, id); return deps[id]; },
    fetch: async (url, init) => {
      if (url === 'https://wallet.invalid/operation-relay/swap-budget') {
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['Content-Type'], 'application/json');
        const body = JSON.parse(init.body);
        budgetRequests.push(body);
        assert.ok(swapBudget, 'No swap-budget requests expected');
        return swapBudget(body);
      }
      assert.equal(new URL(url).searchParams.get('amountIn'), buyWithUsdt ? '25000000' : '10000000');
      return { ok: true, json: async () => ({ code: 0, data: [quoted] }) };
    },
    Date: class extends Date { static now() { return now; } }, Error, Buffer, Uint8Array,
    ...(relay || operationRelay !== undefined ? { process: { env: {
      EXPO_PUBLIC_WALLET_SWAP_RELAY: relay ? 'true' : undefined,
      EXPO_PUBLIC_WALLET_OPERATION_RELAY: operationRelay,
    } } } : {}),
    URLSearchParams, AbortController, setTimeout, clearTimeout,
  });
  return {
    state, rentals, handedOff, proofs, budgetRequests, wallet: activeWallet, advance: ms => { now += ms; },
    review: () => exports.buildSwapReview(reviewed),
    execute(review) {
      return exports.executeSwap({ ...review, sourceToken: review.inputToken,
        feeLimitSun: review.resources.swap.recommendedFeeLimitSun, swapBandwidth: review.resources.swap.estimatedBandwidth,
        approvalFeeLimitSun: review.resources.approval?.recommendedFeeLimitSun,
        approvalBandwidth: review.resources.approval?.estimatedBandwidth });
    },
    async requote(review, units) {
      state.requoteEnergy = units;
      await assert.rejects(exports.executeSwap({ ...review, sourceToken: review.inputToken }), SwapEnergyRequoteError);
    },
  };
}

const swapBudgetResponse = (limits = {}) => ({ ok: true, json: async () => ({
  energy: 150_000, bandwidth: 850, approvalEnergy: null, approvalBandwidth: null,
  feeLimitSun: 15_000_000, approvalFeeLimitSun: null, paymentBandwidth: 268, ...limits,
}) });

test('shared swap budgeting sizes an unsigned Permit2 preview and gets fee caps for the one locked rental', async () => {
  const h = fixture({ operationRelay: 'true', relay: true, buyWithUsdt: true, permit: false,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 },
    swapBudget: body => swapBudgetResponse({ energy: 6_200, bandwidth: 1_600, approvalEnergy: 41_000,
      approvalBandwidth: 400, feeLimitSun: body.rental ? 1_800_000 : 620_000, approvalFeeLimitSun: 4_100_000 }),
  });
  h.state.tokenAllowance = '0';
  const review = await h.review();
  assert.equal(h.state.localPreviews, 0);
  assert.equal(h.budgetRequests.length, 2);
  const [base, locked] = h.budgetRequests;
  const { calldata, sizedCalldata } = base;
  assert.match(calldata, /^3593564c[0-9a-f]+$/);
  assert.match(sizedCalldata, /^3593564c[0-9a-f]+$/);
  const [plainOps] = utils.abi.decodeParams([], ['bytes', 'bytes[]', 'uint256'], '0x' + calldata.slice(8));
  const [sizedOps] = utils.abi.decodeParams([], ['bytes', 'bytes[]', 'uint256'], '0x' + sizedCalldata.slice(8));
  assert.equal(sizedOps, '0x0a' + plainOps.slice(2));
  assert.ok(sizedCalldata.length > calldata.length);
  assert.deepEqual(base, { wallet: h.wallet.address, calldata, sizedCalldata, callValue: 0, usesPermit: true,
    approval: { token: usdt, amountRaw: '25000000' }, route: { hops: 2, includesV4: true }, rental: null });
  assert.deepEqual(locked, { ...base, rental: { energyQuantity: 64_000, amountSun: 500_000 },
    packageBudgetSun: review.feeApproval.maxFeeSun, exactPaymentBandwidth: true });
  assert.equal(h.rentals.length, 1);
  assert.equal(review.feeApproval.quote.bandwidthQuantity, 2_000);
  assert.equal(review.resources.swap.estimatedEnergy, 6_200);
  assert.equal(review.resources.swap.estimatedBandwidth, 1_600);
  assert.equal(review.resources.swap.recommendedFeeLimitSun, 1_800_000);
  assert.equal(review.resources.approval.estimatedEnergy, 41_000);
  assert.equal(review.resources.approval.estimatedBandwidth, 400);
  assert.equal(review.resources.approval.recommendedFeeLimitSun, 4_100_000);
  assert.equal(review.approvalRequired, true);
});

test('shared budgeting preserves the native 4TEEN route guard and sends the same calldata when no Permit2 is needed', async () => {
  const h = fixture({ operationRelay: 'true', buyFourteen: true, swapBudget: () => swapBudgetResponse() });
  const review = await h.review();
  assert.equal(review.expectedOut, '95.351917');
  assert.equal(review.resources.approval, null);
  assert.equal(review.feeApproval.quote, null);
  assert.equal(h.budgetRequests.length, 2);
  const [base, selected] = h.budgetRequests;
  assert.equal(base.callValue, 10_000_000);
  assert.equal(base.calldata, base.sizedCalldata);
  assert.equal(base.usesPermit, false);
  assert.equal(base.approval, null);
  assert.deepEqual(selected, { ...base, packageBudgetSun: review.feeApproval.maxFeeSun });
  const badSell = fixture({ operationRelay: 'true', sellFourteen: true });
  await assert.rejects(badSell.review(), /No routes available right now/);
  assert.equal(badSell.budgetRequests.length, 0);
});

test('only the exact true operation flag changes review planning', async () => {
  const h = fixture({ operationRelay: 'TRUE' });
  assert.equal((await h.review()).resources.swap.estimatedEnergy, 302_000);
  assert.equal(h.budgetRequests.length, 0);
  assert.ok(h.state.localPreviews > 0);
});

test('shared Swap signs the reviewed Energy headroom instead of one lower simulation', async () => {
  const h = fixture({ operationRelay: 'true', buyWithUsdt: true, realBandwidth: true, permit: false,
    sponsor: { energy: 1_000_000, walletEnergy: 70_000, walletBandwidth: 5000 },
    swapBudget: body => swapBudgetResponse({ energy: 4_054, bandwidth: 3_000,
      feeLimitSun: body.packageBudgetSun ? 430_000 : 405_400 }),
  });
  h.state.energy = 176_900;
  const review = await h.review();
  assert.equal(review.feeApproval.quote, null);
  await assert.rejects(h.execute(review), receipts.ConfirmationPendingError);
  assert.equal(h.handedOff.length, 1);
  assert.equal(h.handedOff[0].steps.swap.raw_data.fee_limit, 430_000);
  assert.equal(h.handedOff[0].paymentBurnSun, 0);
  assert.deepEqual(h.rentals, []);
});

test('shared no-rental review does not convert safety headroom into unshown TRX burn', async () => {
  const h = fixture({ operationRelay: 'true', buyWithUsdt: true, realBandwidth: true, permit: false,
    rentalPrice: 500_000, sponsor: { energy: 1_000_000, walletEnergy: 3_000, walletBandwidth: 5000 },
    swapBudget: body => swapBudgetResponse({ energy: 4_054, bandwidth: 3_000,
      feeLimitSun: body.packageBudgetSun ? 430_000 : 405_400 }),
  });
  const review = await h.review();
  assert.equal(review.feeApproval.quote, null);
  assert.equal(review.feeApproval.feeSun, 105_400);
  assert.equal(review.feeApproval.maxExecutionBurnSun, 105_400);
  assert.equal(review.resources.swap.recommendedFeeLimitSun, 405_400);
});

test('shared budgeting leaves a previous paid rental on the legacy recovery path', async () => {
  const h = fixture({ operationRelay: 'true', relay: true, paid: true, permit: false });
  const review = await h.review();
  assert.equal(h.budgetRequests.length, 0);
  assert.equal(h.rentals.length, 0);
  assert.equal(review.feeApproval.quote.orderId, 'paid-order');
  assert.equal(review.feeApproval.reuseRentalFromOperationId, 'paid-operation');
  assert.equal(review.feeApproval.feeSun, 1_000_000);
  assert.equal(review.resources.swap.estimatedEnergy, 120_000);
});

test('the new flag alone requires relay at execution; an unavailable relay cannot use the old sender', async () => {
  const h = fixture({ operationRelay: 'true', relayReady: false, swapBudget: () => swapBudgetResponse() });
  const review = await h.review();
  await assert.rejects(h.execute(review), /Unable to build swap review/);
  assert.equal(h.handedOff.length, 0);
  assert.equal(h.state.localPreviews, 0);
});

test('shared budgeting rejects failed and malformed responses without a heuristic, rental or handoff', async t => {
  for (const [name, swapBudget] of Object.entries({
    'unreachable': () => { throw new Error('offline'); },
    'HTTP failure': () => ({ ok: false, status: 503 }),
    'invalid JSON': () => ({ ok: true, json: async () => { throw new SyntaxError(); } }),
    'non-numeric Energy': () => swapBudgetResponse({ energy: '150000' }),
    'fractional Bandwidth': () => swapBudgetResponse({ bandwidth: 850.5 }),
    'oversized Bandwidth': () => swapBudgetResponse({ bandwidth: 4097 }),
    'fee over the network maximum': () => swapBudgetResponse({ feeLimitSun: 1_000_000_001 }),
    'unexpected Approval': () => swapBudgetResponse({ approvalEnergy: 41_000, approvalBandwidth: 300,
      approvalFeeLimitSun: 4_100_000 }),
  })) await t.test(name, async () => {
    const h = fixture({ operationRelay: 'true', swapBudget });
    await assert.rejects(h.review(), /Unable to build swap review/);
    assert.equal(h.budgetRequests.length, 1);
    assert.equal(h.state.localPreviews, 0);
    assert.equal(h.rentals.length, 0);
    assert.equal(h.handedOff.length, 0);
  });
});

test('the final shared fee caps cannot exceed the approved package total', async () => {
  const h = fixture({ operationRelay: 'true', swapBudget: body => swapBudgetResponse({
    feeLimitSun: body.packageBudgetSun ?? 15_000_000,
  }) });
  await assert.rejects(h.review(), /Unable to build swap review/);
  assert.equal(h.budgetRequests.length, 2);
  assert.equal(h.state.localPreviews, 0);
  assert.equal(h.handedOff.length, 0);
});

test('updated stage needs cannot resize the rental after it is locked', async () => {
  const h = fixture({ operationRelay: 'true', sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 },
    swapBudget: body => swapBudgetResponse({ energy: body.rental ? 151_000 : 150_000 }),
  });
  await assert.rejects(h.review(), /Unable to build swap review/);
  assert.equal(h.budgetRequests.length, 2);
  assert.equal(h.rentals.length, 1);
  assert.equal(h.handedOff.length, 0);
});

test('a rented swap fee limit cannot authorize capacity beyond the wallet and the locked rental', async () => {
  const h = fixture({ operationRelay: 'true', sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 },
    swapBudget: body => swapBudgetResponse({ feeLimitSun: body.rental ? 16_000_000 : 15_000_000 }),
  });
  await assert.rejects(h.review(), /Unable to build swap review/);
  assert.equal(h.budgetRequests.length, 2);
  assert.equal(h.rentals[0].energyQuantity, 150_000);
  assert.equal(h.handedOff.length, 0);
});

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

test('25 USDT to 4TEEN reviews a sponsored Permit2 swap with the capacity already covered by the locked rental and fee ceiling', async () => {
  const h = fixture({ buyWithUsdt: true, relay: true,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } });
  const review = await h.review();
  assert.equal(review.amountIn, '25');
  assert.equal(review.expectedOut, '664.868249');
  assert.equal(review.approvalRequired, false);
  assert.equal(review.resources.swap.estimatedEnergy, 3_470);
  assert.equal(review.feeApproval.quote.energyQuantity, 64_000);
  assert.equal(review.feeApproval.feeSun, 768_000);
  assert.equal(review.feeApproval.maxFeeSun, 5_288_050);
  // 4,987 caller Energy observed on a real swap of this amount; a more
  // expensive signed simulation still fits without another order or payment.
  assert.equal(review.resources.swap.recommendedFeeLimitSun, 3_736_050);
  assert.equal(h.rentals.length, 1);
});

test('25 USDT to 4TEEN without rental can use its shown maximum but never spend more than the rental alternative', async () => {
  const h = fixture({ buyWithUsdt: true, relay: true, rentalPrice: 3_460_000,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } });
  const review = await h.review();
  assert.equal(review.feeApproval.quote, null);
  assert.equal(review.feeApproval.feeSun, 1_131_000);
  assert.equal(review.feeApproval.maxFeeSun, 4_495_050);
  assert.equal(review.feeApproval.maxExecutionBurnSun, 3_728_000);
  assert.equal(review.resources.swap.recommendedFeeLimitSun, 2_944_000);
  assert.deepEqual(h.rentals, []);
});

test('25 USDT to 4TEEN signs the exact measured fee for the original rental, without broadcasting', async () => {
  const h = fixture({ buyWithUsdt: true, relay: true,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } });
  h.state.exactEnergy = 498_682;
  const review = await h.review();
  await assert.rejects(h.execute(review), receipts.ConfirmationPendingError);
  assert.equal(h.handedOff.length, 1);
  const [job] = h.handedOff;
  assert.equal(job.order.id, review.feeApproval.quote.orderId);
  assert.equal(job.steps.swap.raw_data.fee_limit, 498_700);
  assert.equal(job.feeBudgetSun, review.feeApproval.maxFeeSun);
  assert.equal(job.steps.approval, undefined);
  assert.equal(job.rentalFallbackSun, undefined, 'legacy readiness never opts into a v2 fallback');
  assert.equal(job.kind, undefined);
  const o = job.order;
  const message = ['4TEEN Swap Relay v1', job.id, 'd'.repeat(64), job.expiresAt,
    review.feeApproval.maxFeeSun, 0, 268_000, o.id, o.paymentAddress, o.amountSun, o.expiresAt, o.energy, o.bandwidth,
    job.steps.payment.txID, '-', job.steps.swap.txID].join('\n');
  assert.equal(Trx.verifyMessageV2(message, h.proofs[0].proof), h.wallet.address);
  assert.equal(h.rentals.length, 1);
});

test('capable Swap signs the reviewed v2 fallback and keeps the old maximum total unchanged', async () => {
  const settings = { buyWithUsdt: true, relay: true, sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } };
  const old = fixture(settings);
  old.state.exactEnergy = 498_682;
  const legacy = await old.review();
  const h = fixture({ ...settings, rentalFallbackReady: true });
  h.state.exactEnergy = 498_682;
  const review = await h.review();
  assert.equal(legacy.feeApproval.rentalFallbackSun, undefined);
  assert.equal(review.feeApproval.rentalFallbackSun, 2_025_000); // 25,000 Energy + capped 2,000,000 Bandwidth.
  assert.equal(review.feeApproval.maxFeeSun, legacy.feeApproval.maxFeeSun);
  await assert.rejects(h.execute(review), receipts.ConfirmationPendingError);
  const [job] = h.handedOff;
  assert.equal(job.kind, 'swap');
  assert.equal(job.rentalFallbackSun, 2_025_000);
  assert.equal(job.feeBudgetSun, legacy.feeApproval.maxFeeSun);
  assert.equal(job.burnBudgetSun, 0);
  const o = job.order;
  const message = ['4TEEN Operation Relay v2', 'swap', job.id, 'd'.repeat(64), job.expiresAt,
    legacy.feeApproval.maxFeeSun, 0, 268_000, o.id, o.paymentAddress, o.amountSun, o.expiresAt, o.energy, o.bandwidth,
    job.steps.payment.txID, '-', job.steps.swap.txID, 'rentalFallbackSun:2025000'].join('\n');
  assert.equal(Trx.verifyMessageV2(message, h.proofs[0].proof), h.wallet.address);
});

test('first-use Swap reserves at most 2 TRX for the largest stage, not both stages or rental payment', async () => {
  const h = fixture({ operationRelay: 'true', relay: true, rentalFallbackReady: true, buyWithUsdt: true, permit: false,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 },
    swapBudget: body => swapBudgetResponse({ energy: 6_200, bandwidth: 3_000, approvalEnergy: 41_000,
      approvalBandwidth: 500, feeLimitSun: body.rental ? 1_800_000 : 620_000, approvalFeeLimitSun: 4_100_000 }),
  });
  h.state.tokenAllowance = '0';
  const review = await h.review();
  assert.equal(review.feeApproval.rentalFallbackSun, 2_025_000);
  assert.equal(h.budgetRequests.at(-1).packageBudgetSun, review.feeApproval.maxFeeSun);
  await assert.rejects(h.execute(review), receipts.ConfirmationPendingError);
  assert.equal(h.handedOff[0].rentalFallbackSun, 2_025_000);
  assert.equal(h.handedOff[0].feeBudgetSun, review.feeApproval.maxFeeSun);
  assert.ok(h.handedOff[0].steps.approval);
});

test('if fallback readiness disappears after review, Swap cannot hand off or silently use v1', async () => {
  const h = fixture({ buyWithUsdt: true, relay: true, rentalFallbackReady: true,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } });
  const review = await h.review();
  h.state.rentalFallbackReady = false;
  await assert.rejects(h.execute(review), /Unable to build swap review/);
  assert.equal(h.handedOff.length, 0);
});

test('a reviewed Swap fallback does not bypass the strict local rental quota preflight', async () => {
  const h = fixture({ buyWithUsdt: true, relay: true, rentalFallbackReady: true,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } });
  h.state.exactEnergy = 498_682;
  const review = await h.review();
  assert.ok(review.feeApproval.rentalFallbackSun);
  h.state.exactEnergy = 50_000_000;
  await assert.rejects(h.execute(review), SwapEnergyRequoteError);
  assert.equal(h.handedOff.length, 0);
});

test('a first-use swap signs enough of the same rental for the swap after Approve', async () => {
  const h = fixture({ buyWithUsdt: true, relay: true, realBandwidth: true,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } });
  h.state.tokenAllowance = '0';
  const review = await h.review();
  assert.equal(review.approvalRequired, true);
  const approvalLimit = review.resources.approval.recommendedFeeLimitSun;
  const swapLimit = review.resources.swap.recommendedFeeLimitSun;
  assert.ok(swapLimit >= 498_700, 'the live-equivalent route needs 4,987 caller Energy after approval');
  assert.ok(approvalLimit + swapLimit <= 64_000 * 100, 'signed capacity must fit the same paid rental');
  await assert.rejects(h.execute(review), receipts.ConfirmationPendingError);
  assert.equal(h.handedOff.length, 1);
  const [job] = h.handedOff;
  assert.equal(job.steps.approval.raw_data.fee_limit, approvalLimit);
  assert.equal(job.steps.swap.raw_data.fee_limit, swapLimit);
  assert.equal(job.order.id, review.feeApproval.quote.orderId);
  assert.equal(h.rentals.length, 1);
});

test('a relay swap can proceed when the exact maximum cost is funded but the larger approval ceiling is not', async () => {
  const settings = { relay: true, rentalPrice: 5_000_000, realBandwidth: true,
    sponsor: { energy: 1_000_000, walletEnergy: 0, walletBandwidth: 0 } };
  const funded = fixture({ ...settings, balanceSun: 4_000_000 });
  const review = await funded.review();
  funded.state.exactEnergy = 498_682;
  assert.equal(review.feeApproval.quote, null);
  assert.ok(review.feeApproval.maxFeeSun > 4_000_000);
  await assert.rejects(funded.execute(review), receipts.ConfirmationPendingError);
  assert.equal(funded.handedOff.length, 1);
  const underfunded = fixture({ ...settings, balanceSun: 4_000_000 });
  const underfundedReview = await underfunded.review();
  underfunded.state.exactEnergy = 498_682;
  // The exact package, including its signed Bandwidth, is no longer funded.
  underfunded.state.balanceSun = 200_000;
  await assert.rejects(underfunded.execute(underfundedReview), /Insufficient TRX balance/);
  assert.equal(underfunded.handedOff.length, 0);
});

test('an incomplete exact simulation retries read-only on the confirmed node; an explicit revert never does', async () => {
  const h = fixture({ relay: true, realBandwidth: true, sponsor: { energy: 1_000_000 } });
  const review = await h.review();
  h.state.exactEnergy = 498_682;
  h.state.exactSimulation = { result: { result: true }, energy_used: 498_682, constant_result: [''] };
  h.state.confirmedSimulation = success(498_682);
  await assert.rejects(h.execute(review), receipts.ConfirmationPendingError);
  assert.equal(h.state.confirmedCalls, 1);
  h.state.exactSimulation.result.message = 'REVERT opcode executed';
  await assert.rejects(h.execute(review), /TRON simulation failed/);
  assert.equal(h.state.confirmedCalls, 1);
  assert.equal(h.handedOff.length, 1);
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
