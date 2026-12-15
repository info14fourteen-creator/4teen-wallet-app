const test = require('node:test');
const assert = require('node:assert/strict');
const { createWalletRentalOrder, selectWalletRentalQuote } = require('./walletRentalQuote');

const request = { receiverAddress: 'TL4njPqwbSisctdtjMCRwW8vz7QacKoz4m', energyAmount: 130285, bandwidthAmount: 345 };

function quote(period, amountSun, overrides = {}) {
  return {
    quoteId: `q_${period}`, ready: true, receiverAddress: request.receiverAddress,
    energyAmount: 130285, bandwidthAmount: 350, amountSun, durationSeconds: period,
    expiresAt: new Date(Date.now() + 30_000).toISOString(), ...overrides
  };
}

test('compares both terms for the same deficit and opens only the cheaper order', async () => {
  const requested = [];
  const opened = [];
  const result = await createWalletRentalOrder(request, {
    quote: async (input) => {
      requested.push(input);
      return input.durationSeconds === 600 ? quote(600, '3900000') : quote(3600, '3000000');
    },
    createOrder: async (quoteId) => { opened.push(quoteId); return { orderId: 'ord_1' }; }
  });
  assert.deepEqual(requested, [{ ...request, durationSeconds: 600 }, { ...request, durationSeconds: 3600 }]);
  assert.deepEqual(opened, ['q_3600']);
  assert.equal(result.quote.durationSeconds, 3600);
});

test('prefers 10 minutes at equal prices', async () => {
  const result = await createWalletRentalOrder(request, {
    quote: (input) => quote(input.durationSeconds, '3000000'),
    createOrder: async (quoteId) => ({ orderId: quoteId })
  });
  assert.equal(result.order.orderId, 'q_600');
});

test('rejects incomplete or expired offers and does not create an order if both are invalid', async () => {
  let opened = 0;
  await assert.rejects(createWalletRentalOrder(request, {
    quote: (input) => input.durationSeconds === 600
      ? quote(600, '1000000', { bandwidthAmount: 344 })
      : quote(3600, '3000000', { expiresAt: '2000-01-01T00:00:00Z' }),
    createOrder: async () => { opened += 1; }
  }), (error) => error.status === 503);
  assert.equal(opened, 0);
});

test('allows a valid 10 minute offer if the hour quote fails; no second order after ambiguous creation', async () => {
  const opened = [];
  await assert.rejects(createWalletRentalOrder(request, {
    quote: async (input) => {
      if (input.durationSeconds === 3600) throw Object.assign(new Error('upstream 503'), { status: 503 });
      return quote(600, '3300000');
    },
    createOrder: async (quoteId) => { opened.push(quoteId); throw new Error('order creation timed out'); }
  }), /order creation timed out/);
  assert.deepEqual(opened, ['q_600']);
});

test('auto routing asks TronixRent once for both deficits, with no wallet-selected duration', async () => {
  const requested = [];
  const opened = [];
  const result = await createWalletRentalOrder(request, {
    autoRoute: true,
    quote: async (input) => { requested.push(input); return quote(600, '3000000'); },
    createOrder: async (quoteId) => { opened.push(quoteId); return { orderId: 'ord_single' }; }
  });
  assert.deepEqual(requested, [{ ...request, walletAutoRoute: true }]);
  assert.deepEqual(opened, ['q_600']);
  assert.equal(result.quote.durationSeconds, 600);
});

test('auto routing rejects a quote that does not cover Bandwidth without opening an order', async () => {
  let opens = 0;
  await assert.rejects(createWalletRentalOrder(request, {
    autoRoute: true,
    quote: async () => quote(600, '3000000', { bandwidthAmount: 344 }),
    createOrder: async () => { opens++; }
  }), (error) => error.status === 503);
  assert.equal(opens, 0);
});

test('preview selects the same auto route without reserving or opening an order', async () => {
  let opens = 0;
  const calls = [];
  const result = await selectWalletRentalQuote(request, {
    autoRoute: true,
    quote: async (input) => { calls.push(input); return quote(600, '2900000'); },
    createOrder: async () => { opens++; }
  });
  assert.deepEqual(calls, [{ ...request, walletAutoRoute: true }]);
  assert.equal(result.amountSun, '2900000');
  assert.equal(result.durationSeconds, 600);
  assert.equal(opens, 0);
});

test('keeps an auto-routed 15 minute offer and opens only that order', async () => {
  const offered = quote(900, '2440000');
  const opened = [];
  const result = await createWalletRentalOrder(request, {
    autoRoute: true,
    quote: async () => offered,
    createOrder: async (quoteId) => { opened.push(quoteId); return { orderId: 'ord_single' }; }
  });
  assert.equal(result.quote.durationSeconds, 900);
  assert.equal(result.quote.amountSun, '2440000');
  assert.deepEqual(opened, ['q_900']);
});

test('auto routing still rejects malformed, too short and out-of-policy durations', async () => {
  for (const duration of [599, 3601, 900.5, '900']) {
    await assert.rejects(selectWalletRentalQuote(request, {
      autoRoute: true,
      quote: async () => quote(duration, '2440000')
    }), { status: 503 });
  }
});

test('explicit term lookup can use a 15 minute offer only for the 10 minute request', async () => {
  const result = await selectWalletRentalQuote(request, {
    quote: async (input) => quote(900, input.durationSeconds === 600 ? '2440000' : '1000000')
  });
  assert.equal(result.durationSeconds, 900);
  assert.equal(result.amountSun, '2440000');
});

test('falls back to fixed terms on an auto-route pool refusal and opens one fully covered order', async () => {
  const opened = [];
  const result = await createWalletRentalOrder(request, {
    autoRoute: true,
    fallbackOnPoolUnavailable: true,
    quote: async (input) => {
      if (input.walletAutoRoute) {
        throw Object.assign(new Error('rental pool unavailable for requested amount and duration'), { status: 503 });
      }
      return input.durationSeconds === 600
        ? quote(600, '1000000', { bandwidthAmount: 344 })
        : quote(3600, '3200000');
    },
    createOrder: async (quoteId) => { opened.push(quoteId); return { orderId: 'ord_single' }; }
  });
  assert.deepEqual(opened, ['q_3600']);
  assert.equal(result.quote.durationSeconds, 3600);
});
