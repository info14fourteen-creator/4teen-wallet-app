const MIN_ENERGY_AMOUNT = 64000;

function normalizeTronixQuoteRequirements(requiredEnergy, requiredBandwidth) {
  const energy = Math.max(0, Math.ceil(Number(requiredEnergy) || 0));
  const bandwidth = Math.max(0, Math.ceil(Number(requiredBandwidth) || 0));
  return {
    energyAmount: energy > 0 ? Math.max(MIN_ENERGY_AMOUNT, energy) : 0,
    bandwidthAmount: bandwidth
  };
}

function resolveWalletResourceRequirement(primary, alias, fallback) {
  const raw = primary ?? alias;
  if (raw === undefined || raw === null || raw === '') return fallback;
  const number = Number(raw);
  if ((typeof raw !== 'string' && typeof raw !== 'number') ||
      !Number.isFinite(number) || number < 0 || !Number.isSafeInteger(Math.ceil(number))) {
    throw Object.assign(new Error('Invalid wallet resource requirement'), { status: 400 });
  }
  return Math.ceil(number);
}

module.exports = { normalizeTronixQuoteRequirements, resolveWalletResourceRequirement };
