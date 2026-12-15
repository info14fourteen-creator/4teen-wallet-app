const MIN_WALLET_RENTAL_SECONDS = 600;
const MAX_WALLET_RENTAL_SECONDS = 3600;
// These are the broker's request terms. Its routed offer can have a different
// effective term (e.g. 900 seconds) if it covers the requested minimum.
const WALLET_RENTAL_REQUEST_TERMS = [MIN_WALLET_RENTAL_SECONDS, MAX_WALLET_RENTAL_SECONDS];

function isUsableQuote(quote, request, minimumDuration, now) {
  return quote?.ready === true && typeof quote.quoteId === 'string' && quote.quoteId.length > 0
    && quote.receiverAddress === request.receiverAddress
    && Number.isSafeInteger(quote.energyAmount) && quote.energyAmount >= request.energyAmount
    && Number.isSafeInteger(quote.bandwidthAmount) && quote.bandwidthAmount >= request.bandwidthAmount
    && Number.isSafeInteger(quote.durationSeconds)
    && quote.durationSeconds >= minimumDuration && quote.durationSeconds <= MAX_WALLET_RENTAL_SECONDS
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
    if (!isUsableQuote(selected, request, MIN_WALLET_RENTAL_SECONDS, Date.now())) {
      throw Object.assign(new Error('TronixRent has no current quote covering both resource requirements'), { status: 503 });
    }
    return selected;
  }
  const results = await Promise.allSettled(WALLET_RENTAL_REQUEST_TERMS.map(async (durationSeconds) => ({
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
