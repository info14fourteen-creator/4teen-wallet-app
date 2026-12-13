const { TronWeb } = require('tronweb');

// No sibling can use prospective rental delivery. Once payment has been
// claimed, the lease may appear in the shared on-chain pool at any time.
function remainingResources(live, siblings) {
  if (!live || live.Error || live.error || live.code || live.success === false || Array.isArray(live)) return live;
  const result = { ...live };
  const reserve = (limit, used, units) => {
    const capacity = result[limit] ?? 0, spent = result[used] ?? 0;
    if ([capacity, spent].every(x => Number.isSafeInteger(x) && x >= 0))
      result[limit] = capacity - Math.min(Math.max(0, capacity - spent), units);
  };
  for (const { reservation: r, payment_attempted: paid } of siblings) {
    if (!r) continue; // Migration blocks new admissions next to old rows.
    if (r.walletEnergy !== undefined) {
      reserve('EnergyLimit', 'EnergyUsed', r.walletEnergy);
      reserve('NetLimit', 'NetUsed', r.walletStaked);
      reserve('freeNetLimit', 'freeNetUsed', r.walletFree);
      continue;
    }
    reserve('EnergyLimit', 'EnergyUsed', Math.max(0, r.energy - (paid ? 0 : r.rentalEnergy)));
    const staked = Math.max(0, r.bandwidth - (paid ? 0 : r.rentalBandwidth));
    reserve('NetLimit', 'NetUsed', paid ? staked : Math.max(r.paymentBytes, staked));
    // A rental never supplies free Bandwidth. Protect both possible debit
    // buckets because TRON chooses the bucket at inclusion, not at signing.
    reserve('freeNetLimit', 'freeNetUsed', r.bandwidth);
  }
  return result;
}

function remainingTrx(balance, siblings) {
  if (!Number.isSafeInteger(balance) || balance < 0) return NaN;
  for (const { reservation } of siblings) balance -= Math.min(balance, reservation?.trxSun ?? 0);
  return balance;
}

async function checkTokenFunds(spend, siblings, readBalance) {
  if (spend === null) return siblings.every(({ reservation }) => reservation?.tokenSpend &&
    Object.keys(reservation.tokenSpend).length === 0);
  return (await Promise.all(Object.entries(spend).map(async ([token, raw]) => {
    let needed = BigInt(raw);
    for (const { reservation } of siblings) {
      if (!reservation?.tokenSpend) return false;
      needed += BigInt(reservation.tokenSpend[token] ?? '0');
    }
    return (await readBalance(token)) >= needed;
  }))).every(Boolean);
}

function tokenBalance(tron, wallet, token) {
  const owner = TronWeb.address.toHex(wallet).toLowerCase();
  const contract = TronWeb.address.toHex(token).toLowerCase();
  return tron.fullNode.request('wallet/triggerconstantcontract', { owner_address: owner,
    contract_address: contract, data: '70a08231' + owner.slice(2).padStart(64, '0'), visible: false }, 'post')
    .then(response => {
      const value = response?.constant_result?.[0];
      if (response?.result?.result !== true || response.result.message || !/^[a-f0-9]{64}$/i.test(value ?? ''))
        throw new Error('Unable to verify token balance');
      return BigInt('0x' + value);
    });
}

// The node tries staked, then free, then burns; a virtual "free" or
// "burn" choice must not silently spend someone else's real staked quota.
function bandwidthRoom(actual, available, bytes) {
  const left = (view, limit, used) => Math.max(0, (view[limit] ?? 0) - (view[used] ?? 0));
  if (left(actual, 'NetLimit', 'NetUsed') >= bytes)
    return left(available, 'NetLimit', 'NetUsed') >= bytes;
  if (left(actual, 'freeNetLimit', 'freeNetUsed') >= bytes)
    return left(available, 'freeNetLimit', 'freeNetUsed') >= bytes;
  return true;
}

function energyRoom(actual, available, capacity) {
  const left = view => Math.max(0, (view.EnergyLimit ?? 0) - (view.EnergyUsed ?? 0));
  return left(available) >= Math.min(left(actual), capacity);
}

module.exports = { remainingResources, remainingTrx, checkTokenFunds, tokenBalance, bandwidthRoom, energyRoom };
