import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as confirmationPoll from './wallet/confirmation-poll.ts';
import * as approvedOperation from './wallet/approved-operation.ts';

function load(path, deps, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: path,
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, require: name => { assert.ok(deps[name], name); return deps[name]; },
    URL, console, AbortController, clearTimeout, setTimeout: callback => { callback(); return 0; }, ...globals,
  });
  return module.exports;
}

const quote = { purpose: 'send_transfer', mode: 'tronix', wallet: 'wallet', orderId: 'order-1',
  paymentAddress: 'broker', amountTrx: '2', amountSun: '2000000', requiredEnergy: 60000, requiredBandwidth: 300,
  energyQuantity: 60000, bandwidthQuantity: 300 };
function harness() {
  const values = new Map();
  const state = { broadcasts: 0, finalBroadcasts: 0, delivered: false, failure: null, confirmationUnavailableUntilRead: 0, ready: true, bandwidth: 300, confirms: [], statusReads: 0, deliverAt: 0, fulfillmentClosed: undefined };
  const storage = {
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value); },
    removeItem: async key => { values.delete(key); },
  };
  function restart() {
    const recorded = load('./wallet/recorded-transfer.ts', { '../../privacy/async-storage': storage,
      './confirmation-poll': confirmationPoll });
    const transferFee = load('./wallet/transfer-fee.ts', {});
    const ledger = load('./wallet/operation-ledger.ts', {
      '../../privacy/async-storage': storage, './recorded-transfer': recorded, './transfer-fee': transferFee,
      '../swap/relay-client': { getActiveRelaySwap: async () => null },
    });
    const sender = {
      estimateAssetTransfer: async () => ({ wallet: { address: 'wallet' }, token: { isNative: false }, trxCoverage: { trxBalanceRaw: '100000000', requiredTrxSun: 2000000 }, resources: {
        energyShortfall: state.delivered ? 0 : 60000, bandwidthShortfall: state.delivered ? 0 : 300,
      } }),
      sendAssetTransfer: async input => {
        assert.equal(input.expectedWalletAddress, 'wallet');
        const payment = input.tokenId === 'trx';
        await input.beforeBroadcast((payment ? 'a' : 'b').repeat(64));
        if (payment) state.broadcasts++; else state.finalBroadcasts++;
        if ((payment && state.failure === 'broadcast') || (!payment && state.failure === 'final')) throw new Error('Lost broadcast response');
        return { txId: (payment ? 'a' : 'b').repeat(64) };
      },
      waitForTransferConfirmation: async txId => {
        if (state.failure === 'receipt') throw new Error('Transaction confirmation is pending');
        return { txId };
      },
    };
    const rental = load('./energy-resale.ts', {
      '../privacy/async-storage': storage,
      '../config/tron': { FOURTEEN_API_BASE_URL: 'https://test.invalid', getFourteenApiBaseUrls: () => ['https://test.invalid'] },
      '../i18n': { translateNow: text => text },
      './tron/api': { TRX_TOKEN_ID: 'trx' },
      './wallet/recorded-transfer': recorded,
      './wallet/operation-ledger': ledger,
      './wallet/approved-operation': approvedOperation,
      './wallet/transfer-fee': transferFee,
      './wallet/send': sender,
    }, {
      fetch: async (url, options) => {
        if (url.endsWith('/resources/rental/quote')) {
          assert.equal(JSON.parse(options.body).wallet, state.rentalQuote.wallet);
          return { ok: true, status: 200, json: async () => ({ ok: true, result: state.rentalQuote }) };
        }
        if (url.includes('/v1/energy/orders/')) {
          state.statusReads++;
          if (state.deliverAt && state.statusReads >= state.deliverAt) state.ready = true;
          state.delivered = state.ready && state.bandwidth >= 300;
          return { ok: true, json: async () => ({ ok: true, result: {
            orderId: 'order-1', receiverAddress: 'wallet', paymentAddress: 'broker',
            paymentAmountSun: '2000000', paymentTxHash: state.foreignPayment ? 'd'.repeat(64)
              : state.paused && state.broadcasts ? 'a'.repeat(64) : state.statusReads >= state.confirmationUnavailableUntilRead ? state.confirms.at(-1)?.paymentTxId : undefined,
            paymentStatus: state.paymentStatus ?? (state.failure === 'confirm' ? 'unpaid' : 'confirmed'),
            providerCode: state.providerCode, walletExecutionReady: state.executionReady,
            walletExecutionStage: state.executionStage,
            walletExecutionExpiresAt: state.executionExpiresAt,
            fulfillmentStatus: state.fulfillmentStatus ?? (state.ready ? 'completed' : state.paused ? 'partial' : 'pending'),
            fulfillmentPaused: state.paused === true, fulfillmentClosed: state.fulfillmentClosed, energyAmount: 60000, bandwidthAmount: state.bandwidth,
          } }) };
        }
        if (url.includes('/confirm')) {
          const payload = JSON.parse(options.body);
          if (state.requiredSlug && payload.slug !== state.requiredSlug) {
            return { ok: false, status: 400, json: async () => ({ ok: false, error: 'slug is required' }) };
          }
          state.confirms.push(payload);
          if (state.hangConfirm) return new Promise(() => {});
          if (state.failure === 'confirm') throw new Error('API unavailable');
          return { ok: true, status: 202, json: async () => ({ ok: true, result: { status: 'processing_tronix' } }) };
        }
        assert.ok(url.includes('/status'));
        state.statusReads++;
        state.delivered = state.ready && state.bandwidth >= 300;
        return { ok: true, status: 200, json: async () => ({ ok: true, result: {
          ready: state.ready, energyState: { availableEnergy: 60000, availableBandwidth: state.bandwidth },
          lastOrder: { status: state.ready ? 'completed' : 'processing_tronix' },
        } }) };
      },
    });
    const coordinator = load('./wallet/resource-transfer.ts', {
      './transfer-fee': load('./wallet/transfer-fee.ts', {}),
      './recorded-transfer': recorded, './send': sender, '../energy-resale': rental,
      './confirmation-poll': confirmationPoll,
      '../tron/api': { TRX_TOKEN_ID: 'trx', clearWalletRuntimeCaches() {} },
    });
    return { ...rental, ...coordinator, ...ledger, ...recorded };
  }
  return { state, values, restart, input: { purpose: 'send_transfer', wallet: 'wallet', quote: {
    ...quote, energyQuantity: 60000, bandwidthQuantity: 300,
  } } };
}

test('a fresh rental payable to the sending wallet is unavailable, not a payment to itself', async () => {
  const { state, restart } = harness();
  const hotWallet = 'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT';
  state.rentalQuote = { ...quote, wallet: hotWallet, paymentAddress: hotWallet };
  const request = { purpose: 'send_transfer', wallet: hotWallet, requiredEnergy: 60000, requiredBandwidth: 300 };
  assert.equal(await restart().getEnergyResaleQuote(request), null);
  state.rentalQuote = { ...state.rentalQuote, paymentAddress: 'TSbK3B9cgkVEYtipqZzeE9trChd8QmZkqp' };
  assert.equal((await restart().getEnergyResaleQuote(request)).paymentAddress, state.rentalQuote.paymentAddress);
});

for (const purpose of ['send_transfer', 'swap']) {
  test(`${purpose}: returning to the app recovers the recorded payment without signing, renting or sending again`, async () => {
    const h = harness();
    const original = { ...quote, purpose };
    h.state.failure = 'confirm';
    await assert.rejects(h.restart().rentEnergyForPurpose({ ...h.input, purpose, quote: original }), /pending/i);
    h.state.failure = null;
    h.state.confirms.length = 0;
    const api = h.restart();
    const outcomes = await Promise.allSettled([
      api.recoverRecordedRentalOnReturn(original, () => true),
      api.recoverRecordedRentalOnReturn(original, () => true),
    ]);
    assert.ok(outcomes.some(outcome => outcome.status === 'fulfilled' && outcome.value === 'a'.repeat(64)));
    assert.equal(h.state.confirms.length, 1);
    assert.equal(h.state.confirms[0].rentalOrderId, 'order-1');
    assert.equal(h.state.confirms[0].paymentTxId, 'a'.repeat(64));
    assert.equal(h.state.broadcasts, 1);
    assert.equal(h.state.finalBroadcasts, 0);
  });
}

test('return recovery does not register if server already matched another payment', async () => {
  const h = harness();
  h.state.failure = 'confirm';
  await assert.rejects(h.restart().rentEnergyForPurpose(h.input), /pending/i);
  h.state.failure = null;
  h.state.foreignPayment = true;
  h.state.confirms.length = 0;
  const api = h.restart();
  await assert.rejects(api.recoverRecordedRentalOnReturn(quote, () => true), /pending/i);
  assert.equal(h.state.confirms.length, 0);
  assert.equal(h.state.broadcasts, 1);
});

test('return recovery checks the saved order again before submitting its proof', async () => {
  const h = harness();
  h.state.failure = 'confirm';
  await assert.rejects(h.restart().rentEnergyForPurpose(h.input), /pending/i);
  h.state.failure = null;
  h.state.confirms.length = 0;
  h.values.delete('pending-rental:v1:wallet:send_transfer');
  const api = h.restart();
  await assert.rejects(api.recoverRecordedRentalOnReturn(quote, () => true), /pending|reconciliation/i);
  assert.equal(h.state.confirms.length, 0);
});

test('registration forwards its original slug from the locked quote after the app is restarted', async () => {
  const h = harness();
  const registration = { ...quote, purpose: 'ambassador_registration', slug: 'original-slug' };
  h.state.requiredSlug = 'original-slug';
  h.state.failure = 'confirm';
  await assert.rejects(h.restart().rentEnergyForPurpose({ ...h.input, purpose: 'ambassador_registration', quote: registration }), /pending/i);
  assert.equal(h.state.broadcasts, 1);
  h.state.failure = null;
  h.state.confirms.length = 0;
  const client = h.restart();
  const saved = await client.getPendingEnergyRentalQuote('ambassador_registration', 'wallet');
  assert.equal(await client.reconcilePaidRental(saved), 'a'.repeat(64));
  assert.equal(h.state.confirms[0]?.slug, 'original-slug');
  assert.equal(h.state.broadcasts, 1);
});

test('does not start a new registration rental if neither the quote nor the original request contains a slug', async () => {
  const h = harness();
  await assert.rejects(h.restart().rentEnergyForPurpose({ ...h.input, purpose: 'ambassador_registration',
    quote: { ...quote, purpose: 'ambassador_registration' } }), /slug/i);
  assert.equal(h.state.broadcasts, 0);
});

test('HTTP 202 with ok:true waits for actual delivery of both resources', async () => {
  const h = harness();
  h.state.bandwidth = 0;
  await assert.rejects(h.restart().rentEnergyForPurpose(h.input));
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.statusReads, 67);
  h.state.bandwidth = 300;
  await h.restart().rentEnergyForPurpose(h.input);
  assert.equal(h.state.broadcasts, 1);
});

test('the original rental continues after certified first-block delivery before payment finality', async () => {
  const h = harness();
  h.state.paymentStatus = 'submitted';
  h.state.executionReady = true;
  h.state.executionExpiresAt = new Date(Date.now() + 60_000).toISOString();
  await h.restart().rentEnergyForPurpose(h.input);
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.confirms[0].walletAdvanceRecoveryVersion, 1);
  assert.equal(h.state.finalBroadcasts, 0);
});

test('generic submitted and stale advanced resources are never authorization to execute', async () => {
  const h = harness();
  h.state.paymentStatus = 'submitted';
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose(h.input), /pending/i);
  h.state.executionReady = true;
  h.state.executionExpiresAt = new Date(Date.now() - 60_000).toISOString();
  await assert.rejects(client.rentEnergyForPurpose(h.input), /pending|expired/i);
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.finalBroadcasts, 0);
});

for (const purpose of ['send_transfer', 'swap', 'direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute']) {
  test(`${purpose}: verified included resources release execution without treating the rental as settled`, async () => {
    const h = harness();
    const original = { ...quote, purpose, ...(purpose === 'ambassador_registration' ? { slug: 'test' } : {}) };
    Object.assign(h.state, { providerCode: 'wallet-funded', paymentStatus: 'submitted', executionReady: true,
      executionStage: 'included', executionExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      fulfillmentStatus: 'partial' });
    const api = h.restart();
    await api.rentEnergyForPurpose({ ...h.input, purpose, quote: original });
    await assert.rejects(api.verifyDeliveredRental(original), /pending/i, 'settlement still needs a final delivery');
    assert.equal(h.state.broadcasts, 1);
  });
}

test('a readiness flag without included evidence does not authorize a partial managed rental', async () => {
  const h = harness();
  Object.assign(h.state, { providerCode: 'wallet-funded', paymentStatus: 'confirmed', executionReady: true,
    executionExpiresAt: new Date(Date.now() + 60_000).toISOString(), fulfillmentStatus: 'partial' });
  await assert.rejects(h.restart().rentEnergyForPurpose(h.input), /pending/i);
  assert.equal(h.state.broadcasts, 1);
});

test('a blocked proof HTTP request does not block the delivery status check', { timeout: 1000 }, async () => {
  const h = harness();
  h.state.hangConfirm = true;
  const client = h.restart();
  await client.rentEnergyForPurpose(h.input);
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.confirms.length, 1);
  assert.ok(h.state.statusReads > 1);
});

test('a matching paused order ends the wait on the first check with no repeat payment or transfer', async () => {
  const h = harness();
  h.state.ready = false;
  h.state.paused = true;
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose(h.input), error =>
    error instanceof client.RentalDeliveryFailedError && error.status === 'paused');
  assert.equal(h.state.statusReads, 1);
  assert.equal(h.state.confirms.length, 0, 'does not resubmit payment proof for a paused order');
  assert.equal(h.state.broadcasts, 1, 'only the original simulated rental payment');
  assert.equal(h.state.finalBroadcasts, 0);
  assert.equal((await client.readRecordedRental(quote))?.txId, 'a'.repeat(64));
});

test('an expired paid Swap can be closed locally without claiming delivery or paying again', async () => {
  const h = harness();
  const swapQuote = { ...quote, purpose: 'swap' };
  h.state.ready = false;
  h.state.paused = true;
  h.state.fulfillmentClosed = 'resources_expired';
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose({ ...h.input, purpose: 'swap', quote: swapQuote }),
    error => error instanceof client.RentalDeliveryFailedError && error.status === 'expired');
  await assert.rejects(client.verifyDeliveredRental(swapQuote));
  await client.verifySwapRentalCanBeClosed(swapQuote);
  await client.detachDeliveredSwapRental('wallet', 'order-1');
  assert.equal(await client.getPendingEnergyRentalQuote('swap', 'wallet'), null);
  assert.equal((await client.readRecordedRental(swapQuote))?.txId, 'a'.repeat(64));
  assert.equal(h.state.broadcasts, 1, 'only the original simulated rental payment');
  assert.equal(h.state.finalBroadcasts, 0);
});

test('a previously completed rental is terminal when its delivered resources expire', async () => {
  const h = harness();
  const client = h.restart();
  await client.rentEnergyForPurpose(h.input);
  h.state.ready = true;
  h.state.executionReady = false;
  h.state.fulfillmentClosed = 'resources_expired';
  await assert.rejects(client.verifyDeliveredRental(h.input.quote),
    error => error instanceof client.RentalDeliveryFailedError && error.status === 'expired');
  assert.equal(h.state.broadcasts, 1);
});

test('explicit cancellation releases a paused paid Swap while preserving its payment and rejecting a foreign hash', async () => {
  const h = harness();
  const swapQuote = { ...quote, purpose: 'swap' };
  const client = h.restart();
  await client.rentEnergyForPurpose({ ...h.input, purpose: 'swap', quote: swapQuote });
  const approval = { wallet: 'wallet', purpose: 'swap', operationId: 'swap-20', quote: swapQuote };
  await client.writeOperationLedger({ identity: 'swap-20', approval, rentalReservedSun: 2000000, stages: {} });
  h.state.ready = false;
  h.state.paused = true;
  h.state.foreignPayment = true;
  await assert.rejects(client.verifySwapRentalCanBeClosed(swapQuote, { explicitCancel: true }));
  h.state.foreignPayment = false;
  await assert.rejects(client.verifyDeliveredRental(swapQuote), error => error.status === 'paused');
  await client.verifySwapRentalCanBeClosed(swapQuote, { explicitCancel: true });
  assert.equal(await client.archiveUnsentSwap('wallet', 'swap-20', 'order-1',
    () => client.detachDeliveredSwapRental('wallet', 'order-1')), true);
  assert.equal((await client.readPendingWalletOperations('wallet')).swap, null);
  assert.equal(await client.getPendingEnergyRentalQuote('swap', 'wallet'), null);
  assert.equal(await client.isSupersededOperation(approval), true);
  assert.equal((await client.readRecordedRental(swapQuote))?.txId, 'a'.repeat(64));
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.finalBroadcasts, 0);
});

test('history can cancel an expired BUY rental without resending its payment or the purchase', async () => {
  const h = harness();
  const client = h.restart();
  const purpose = 'direct_buy';
  const rental = { ...quote, purpose };
  await client.rentEnergyForPurpose({ ...h.input, purpose, quote: rental });
  await client.writeOperationLedger({ identity: 'buy', approval: { wallet: 'wallet', purpose, operationId: 'buy-1', quote: rental },
    rentalReservedSun: 2000000, stages: {} });
  h.state.fulfillmentClosed = 'resources_expired';
  assert.equal(await client.closeContractRentalFromHistory('wallet', purpose, 'order-1', 'not-buy-1'), 'changed');
  assert.equal(await client.closeContractRentalFromHistory('wallet', purpose, 'order-1', 'buy-1'), 'canceled');
  assert.equal((await client.readPendingWalletOperations('wallet')).contracts.length, 0);
  assert.equal(await client.getPendingEnergyRentalQuote(purpose, 'wallet'), null);
  assert.equal((await client.readRecordedRental(rental))?.txId, 'a'.repeat(64));
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.finalBroadcasts, 0);
});

test('managed status without an explicit fresh readiness flag cannot continue a paid operation', async () => {
  const h = harness();
  const client = h.restart();
  await client.rentEnergyForPurpose(h.input);
  h.state.providerCode = 'wallet-funded';
  h.state.executionExpiresAt = new Date(Date.now() + 60_000).toISOString();
  await assert.rejects(client.verifyDeliveredRental(h.input.quote), /pending/);
  assert.equal(h.state.broadcasts, 1);
});

test('a generic pause or mismatched payment cannot unlock a paid Swap', async () => {
  const h = harness();
  const swapQuote = { ...quote, purpose: 'swap' };
  h.state.ready = false;
  h.state.paused = true;
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose({ ...h.input, purpose: 'swap', quote: swapQuote }));
  await assert.rejects(client.verifySwapRentalCanBeClosed(swapQuote), /paused/);
  h.state.fulfillmentClosed = 'resources_expired';
  h.state.foreignPayment = true;
  await assert.rejects(client.verifySwapRentalCanBeClosed(swapQuote), /pending|reconciliation/i);
  assert.equal((await client.getPendingEnergyRentalQuote('swap', 'wallet')).orderId, 'order-1');
  assert.equal(h.state.broadcasts, 1);
});

test('a new order cannot reuse an unresolved payment; a generic pause does not release the SEND rental', async () => {
  const h = harness();
  h.state.ready = false;
  await assert.rejects(h.restart().rentEnergyForPurpose(h.input));
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose({ ...h.input, quote: { ...quote, orderId: 'new-order' } }));
  await assert.rejects(client.detachSettledTransferRental('wallet', 'order-1', quote));
  h.state.paused = true;
  await assert.rejects(client.detachSettledTransferRental('wallet', 'order-1', quote));
  assert.equal((await client.getPendingEnergyRentalQuote('send_transfer', 'wallet')).orderId, 'order-1');
  assert.equal((await client.readRecordedRental(quote))?.txId, 'a'.repeat(64));
  assert.equal(h.state.broadcasts, 1, 'the original simulated payment is the only broadcast');
  assert.equal(h.state.finalBroadcasts, 0);
});

test('SEND recovery distinguishes a paid processing rental from a terminal expiry without releasing either', async () => {
  const h = harness();
  h.state.ready = false;
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose(h.input));
  const confirmsBeforeCheck = h.state.confirms.length;
  await assert.rejects(client.detachSettledTransferRental('wallet', 'order-1', quote),
    error => error instanceof client.RentalDeliveryPendingError && error.paymentConfirmed && error.orderId === 'order-1');
  h.state.paused = true;
  h.state.fulfillmentClosed = 'resources_expired';
  await assert.rejects(client.detachSettledTransferRental('wallet', 'order-1', quote),
    error => error instanceof client.RentalDeliveryFailedError && error.status === 'expired' && error.orderId === 'order-1');
  await assert.rejects(client.verifyDeliveredRental(quote),
    error => error instanceof client.RentalDeliveryFailedError && error.status === 'expired');
  h.state.foreignPayment = true;
  await assert.rejects(client.detachSettledTransferRental('wallet', 'order-1', quote),
    error => error instanceof client.RentalDeliveryPendingError && !error.paymentConfirmed);
  assert.equal((await client.getPendingEnergyRentalQuote('send_transfer', 'wallet')).orderId, 'order-1');
  assert.equal((await client.readRecordedRental(quote)).txId, 'a'.repeat(64));
  assert.equal(h.state.confirms.length, confirmsBeforeCheck, 'status checks do not register the payment again');
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.finalBroadcasts, 0);
});

async function expiredSendFixture() {
  const h = harness();
  h.state.ready = false;
  h.state.paused = true;
  h.state.fulfillmentClosed = 'resources_expired';
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose(h.input), /expired|paused/i);
  const ledger = {
    identity: JSON.stringify(['send', 'token', 'recipient', '1000000']),
    approval: { wallet: 'wallet', purpose: 'send_transfer', operationId: 'old-send', quote },
    stages: {}, rentalReservedSun: 2_000_000,
  };
  await client.writeOperationLedger(ledger);
  return { ...h, client, ledger };
}

test('explicit close retires only a proven expired SEND while preserving the original rental payment', async () => {
  const { client, ledger, state } = await expiredSendFixture();
  const checksBeforeClose = state.statusReads;
  assert.equal(await client.closeExpiredSendTransfer('wallet', 'order-1'), true);
  assert.equal(state.statusReads, checksBeforeClose + 1, 'checks fresh broker proof');
  assert.equal(await client.readOperationLedger('wallet', 'send_transfer'), null);
  assert.equal(await client.isSupersededOperation(ledger.approval), true);
  assert.equal(await client.getPendingEnergyRentalQuote('send_transfer', 'wallet'), null);
  assert.equal((await client.readRecordedRental(quote)).txId, 'a'.repeat(64));
  assert.equal(await client.closeExpiredSendTransfer('wallet', 'order-1'), false);
  assert.equal(state.broadcasts, 1, 'only the original simulated rental payment');
  assert.equal(state.finalBroadcasts, 0);
  assert.equal(state.confirms.length, 0);
});

test('a new SEND review auto-archives an unsent transfer after the broker confirms the resource lease expired', async () => {
  const { client, ledger, state } = await expiredSendFixture();
  const outcome = await client.recoverSendRentalForReview(quote, () => true);
  assert.equal(outcome.status, 'closed');
  assert.equal(await client.readOperationLedger('wallet', 'send_transfer'), null);
  assert.equal(await client.isSupersededOperation(ledger.approval), true);
  assert.equal((await client.readRecordedRental(quote)).txId, 'a'.repeat(64));
  assert.equal(state.broadcasts, 1);
  assert.equal(state.finalBroadcasts, 0);
});

test('automatic SEND close never uses the payment deadline as the resource lease expiry', async () => {
  const { client, state } = await expiredSendFixture();
  state.fulfillmentClosed = undefined;
  await assert.rejects(client.recoverSendRentalForReview({ ...quote, expiresAt: '2000-01-01T00:00:00Z' }, () => true),
    error => error instanceof client.RentalDeliveryFailedError && error.status === 'paused');
  assert.ok(await client.readOperationLedger('wallet', 'send_transfer'));
  assert.equal(state.broadcasts, 1);
});

test('explicit close refuses a generic pause or an expiry for a different payment', async () => {
  const { client, ledger, state } = await expiredSendFixture();
  state.fulfillmentClosed = undefined;
  assert.equal(await client.closeExpiredSendTransfer('wallet', 'order-1'), false);
  state.fulfillmentClosed = 'resources_expired';
  state.foreignPayment = true;
  assert.equal(await client.closeExpiredSendTransfer('wallet', 'order-1'), false);
  assert.equal(await client.isSupersededOperation(ledger.approval), false);
  assert.ok(await client.readOperationLedger('wallet', 'send_transfer'));
  assert.equal((await client.getPendingEnergyRentalQuote('send_transfer', 'wallet')).orderId, 'order-1');
  assert.equal(state.broadcasts, 1);
});

for (const key of ['send:wallet', 'operation:wallet:send_transfer:execute']) {
  test(`explicit close refuses a signed SEND in ${key} even when its rental expired`, async () => {
    const { client, ledger, state } = await expiredSendFixture();
    const hash = 'b'.repeat(64);
    await assert.rejects(client.runRecordedTransfer({ key, identity: ledger.identity,
      send: async save => { await save(hash); throw new Error('receipt unknown'); },
      confirm: async () => assert.fail('receipt unknown'),
    }), /receipt unknown/);
    const checksBeforeClose = state.statusReads;
    assert.equal(await client.closeExpiredSendTransfer('wallet', 'order-1'), false);
    assert.equal(state.statusReads, checksBeforeClose, 'signed records stop close before broker IO');
    assert.equal((await client.getRecordedTransfer(key)).txId, hash);
    assert.equal(await client.isSupersededOperation(ledger.approval), false);
  });
}

test('explicit close refuses even an active SEND that has not written its hash yet', async () => {
  const { client, ledger } = await expiredSendFixture();
  let release;
  const waiting = client.runRecordedTransfer({ key: 'send:wallet', identity: ledger.identity,
    send: async () => { await new Promise(resolve => { release = resolve; }); throw new Error('cancelled fixture'); },
    confirm: async () => assert.fail('no signature'),
  });
  const rejected = assert.rejects(waiting, /cancelled fixture/);
  try { assert.equal(await client.closeExpiredSendTransfer('wallet', 'order-1'), false); }
  finally { release(); }
  await rejected;
  assert.equal(await client.isSupersededOperation(ledger.approval), false);
});

test('explicit close refuses a confirmed SEND stage even if its broadcast journal is gone', async () => {
  const { client, ledger, state } = await expiredSendFixture();
  const txId = 'c'.repeat(64);
  await client.writeOperationLedger({ ...ledger, stages: { execute: { txId, feeSun: 10 } } });
  const checksBeforeClose = state.statusReads;
  assert.equal(await client.closeExpiredSendTransfer('wallet', 'order-1'), false);
  assert.equal(state.statusReads, checksBeforeClose);
  assert.equal((await client.readOperationLedger('wallet', 'send_transfer')).stages.execute.txId, txId);
});
for (const failure of ['confirm']) {
  test(`${failure} failure resumes the same paid order and rejects a different quote`, async () => {
    const h = harness();
    h.state.failure = failure;
    await assert.rejects(h.restart().rentEnergyForPurpose(h.input));
    h.state.failure = null;
    await assert.rejects(h.restart().rentEnergyForPurpose({ ...h.input, quote: { ...quote, orderId: 'new-order', amountTrx: '5' } }));
    await h.restart().rentEnergyForPurpose(h.input);
    assert.equal(h.state.broadcasts, 1);
    assert.equal(h.state.confirms.at(-1).rentalOrderId, 'order-1');
    assert.equal(h.state.confirms.at(-1).paymentTxId, 'a'.repeat(64));
  });
}
test('a lost rental broadcast response continues with the saved hash', async () => {
  const h = harness();
  h.state.failure = 'broadcast';
  await h.restart().rentEnergyForPurpose(h.input);
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.confirms.at(-1).paymentTxId, 'a'.repeat(64));
});

for (const purpose of ['send_transfer', 'swap', 'direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute']) {
  test(`${purpose} keeps the same paid order through a delivery later than the old timeout`, async () => {
    const h = harness();
    h.state.ready = false;
    h.state.deliverAt = 38;
    await h.restart().rentEnergyForPurpose({ ...h.input, purpose, quote: { ...quote, purpose,
      ...(purpose === 'ambassador_registration' ? { slug: 'original-slug' } : {}) } });
    assert.equal(h.state.statusReads, 38);
    assert.equal(h.state.broadcasts, 1);
    assert.ok(h.state.confirms.length > 0);
    assert.ok(h.state.confirms.every(proof => proof.rentalOrderId === 'order-1' && proof.paymentTxId === 'a'.repeat(64)));
  });
}
test('concurrent rental calls pay once', async () => {
  const h = harness();
  const api = h.restart();
  await Promise.all([api.rentEnergyForPurpose(h.input), api.rentEnergyForPurpose(h.input)]);
  assert.equal(h.state.broadcasts, 1);
});

test('a late local receipt cannot prevent the original Swap payment from being reconciled with TronixRent', async () => {
  const h = harness();
  h.state.failure = 'receipt';
  const input = { ...h.input, purpose: 'swap', quote: { ...quote, purpose: 'swap', energyQuantity: 60000, bandwidthQuantity: 300 } };
  await h.restart().rentEnergyForPurpose(input);
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.confirms.at(-1).paymentTxId, 'a'.repeat(64));
  assert.equal(h.state.confirms.at(-1).rentalOrderId, 'order-1');
});

test('Swap cannot continue on insufficient delivery or a different payment hash, and never pays again', async () => {
  const h = harness();
  const input = { ...h.input, purpose: 'swap', quote: { ...quote, purpose: 'swap', energyQuantity: 60000, bandwidthQuantity: 300 } };
  h.state.bandwidth = 2;
  await assert.rejects(h.restart().rentEnergyForPurpose(input), /pending/i);
  h.state.bandwidth = 300;
  h.state.foreignPayment = true;
  await assert.rejects(h.restart().rentEnergyForPurpose(input), /pending/i);
  h.state.foreignPayment = false;
  await h.restart().rentEnergyForPurpose(input);
  assert.equal(h.state.broadcasts, 1);
});
test('wrong wallet, legacy provider and expired quote reject before payment', async () => {
  for (const patch of [{ wallet: 'other' }, { mode: 'api' }, { expiresAt: '2000-01-01T00:00:00Z' }]) {
    const h = harness();
    await assert.rejects(h.restart().rentEnergyForPurpose({ ...h.input, quote: { ...quote, ...patch } }));
    assert.equal(h.state.broadcasts, 0);
  }
});

test('full transfer workflow survives delivery timeout and final broadcast response loss with one payment and one transfer', async () => {
  const h = harness();
  const input = { wallet: 'wallet', tokenId: 'usdt', toAddress: 'recipient', amount: '1', quote };
  h.state.ready = false;
  await assert.rejects(h.restart().sendWithResources(input));
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.finalBroadcasts, 0);
  h.state.ready = true;
  h.state.failure = 'final';
  await assert.rejects(h.restart().sendWithResources(input), /confirmation is pending/);
  h.state.failure = null;
  const result = await h.restart().sendWithResources(input);
  assert.equal(result.txId, 'b'.repeat(64));
  assert.equal(h.state.broadcasts, 1);
  assert.equal(h.state.finalBroadcasts, 1);
});

test('newly broadcast payments retry registration during the first few status checks', async () => {
  const h = harness();
  h.state.confirmationUnavailableUntilRead = 3;
  h.state.ready = false;
  h.state.deliverAt = 4;
  await h.restart().rentEnergyForPurpose(h.input);
  assert.equal(h.state.broadcasts, 1);
  assert.ok(h.state.confirms.length >= 2);
  assert.ok(h.state.confirms.every(p => p.rentalOrderId === 'order-1' && p.paymentTxId === 'a'.repeat(64)));
});
