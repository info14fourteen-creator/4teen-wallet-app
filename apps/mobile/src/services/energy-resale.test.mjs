import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as confirmationPoll from './wallet/confirmation-poll.ts';

function load(path, deps, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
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
      './wallet/transfer-fee': load('./wallet/transfer-fee.ts', {}),
      './wallet/send': sender,
    }, {
      fetch: async (url, options) => {
        if (url.includes('/v1/energy/orders/')) {
          state.statusReads++;
          if (state.deliverAt && state.statusReads >= state.deliverAt) state.ready = true;
          state.delivered = state.ready && state.bandwidth >= 300;
          return { ok: true, json: async () => ({ ok: true, result: {
            orderId: 'order-1', receiverAddress: 'wallet', paymentAddress: 'broker',
            paymentAmountSun: '2000000', paymentTxHash: state.foreignPayment ? 'd'.repeat(64)
              : state.paused && state.broadcasts ? 'a'.repeat(64) : state.statusReads >= state.confirmationUnavailableUntilRead ? state.confirms.at(-1)?.paymentTxId : undefined,
            paymentStatus: state.paymentStatus ?? (state.failure === 'confirm' ? 'unpaid' : 'confirmed'),
            fulfillmentStatus: state.ready ? 'completed' : state.paused ? 'partial' : 'pending',
            fulfillmentPaused: state.paused === true, fulfillmentClosed: state.fulfillmentClosed, energyAmount: 60000, bandwidthAmount: state.bandwidth,
          } }) };
        }
        if (url.includes('/confirm')) {
          state.confirms.push(JSON.parse(options.body));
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
    return { ...rental, ...coordinator };
  }
  return { state, restart, input: { purpose: 'send_transfer', wallet: 'wallet', quote: {
    ...quote, energyQuantity: 60000, bandwidthQuantity: 300,
  } } };
}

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

test('a new order cannot reuse an unresolved payment; a paused old order can be detached without another broadcast', async () => {
  const h = harness();
  h.state.ready = false;
  await assert.rejects(h.restart().rentEnergyForPurpose(h.input));
  const client = h.restart();
  await assert.rejects(client.rentEnergyForPurpose({ ...h.input, quote: { ...quote, orderId: 'new-order' } }));
  await assert.rejects(client.detachSettledTransferRental('wallet', 'order-1', quote));
  h.state.paused = true;
  await client.detachSettledTransferRental('wallet', 'order-1', quote);
  assert.equal(await client.getPendingEnergyRentalQuote('send_transfer', 'wallet'), null);
  assert.equal((await client.readRecordedRental(quote))?.txId, 'a'.repeat(64));
  assert.equal(h.state.broadcasts, 1, 'the original simulated payment is the only broadcast');
  assert.equal(h.state.finalBroadcasts, 0);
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
    await h.restart().rentEnergyForPurpose({ ...h.input, purpose, quote: { ...quote, purpose } });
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
