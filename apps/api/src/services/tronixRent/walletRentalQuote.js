const WALLET_RENTAL_TERMS = [600, 3600];

function isUsableQuote(quote, request, minimumDuration, now) {
  return quote?.ready === true && typeof quote.quoteId === 'string' && quote.quoteId.length > 0
    && quote.receiverAddress === request.receiverAddress
    && Number.isSafeInteger(quote.energyAmount) && quote.energyAmount >= request.energyAmount
    && Number.isSafeInteger(quote.bandwidthAmount) && quote.bandwidthAmount >= request.bandwidthAmount
    && WALLET_RENTAL_TERMS.includes(quote.durationSeconds) && quote.durationSeconds >= minimumDuration
    && typeof quote.amountSun === 'string' && /^[1-9]\d*$/.test(quote.amountSun)
    && Date.parse(quote.expiresAt) > now;
}

async function selectWalletRentalQuote(request, { quote, autoRoute = false, fallbackOnPoolUnavailable = false }) {
  if (autoRoute) {
    let selected;
    try {
      selected = await quote({ ...request, walletAutoRoute: true });
    } catch (error) {
      if (!fallbackOnPoolUnavailable || error.status !== 503 ||
          error.message !== 'rental pool unavailable for requested amount and duration') {
        throw error;
      }
      return selectWalletRentalQuote(request, { quote });
    }
    if (!isUsableQuote(selected, request, WALLET_RENTAL_TERMS[0], Date.now())) {
      throw Object.assign(new Error('TronixRent has no current quote covering both resource requirements'), { status: 503 });
    }
    return selected;
  }
  const results = await Promise.allSettled(WALLET_RENTAL_TERMS.map(async (durationSeconds) => ({
    durationSeconds,
    offer: await quote({ ...request, durationSeconds })
  })));
  const now = Date.now();
  const offers = results.flatMap((result) => result.status === 'fulfilled'
    && isUsableQuote(result.value.offer, request, result.value.durationSeconds, now)
    ? [result.value.offer] : []);
  offers.sort((left, right) => {
    const delta = BigInt(left.amountSun) - BigInt(right.amountSun);
    return delta === 0n ? left.durationSeconds - right.durationSeconds : delta < 0n ? -1 : 1;
  });
  const winner = offers[0];
  if (!winner) {
    throw Object.assign(new Error('TronixRent has no current 10-minute or 1-hour quote for the requested resources'), { status: 503 });
  }

  return winner;
}

async function createWalletRentalOrder(request, dependencies) {
  const winner = await selectWalletRentalQuote(request, dependencies);
  // Open one order only. A timeout creating it cannot authorize a second order.
  return { quote: winner, order: await dependencies.createOrder(winner.quoteId) };
}

module.exports = { createWalletRentalOrder, selectWalletRentalQuote };
