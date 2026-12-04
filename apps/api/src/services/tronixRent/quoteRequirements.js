const MIN_ENERGY_AMOUNT = 64000;

function normalizeTronixQuoteRequirements(requiredEnergy, requiredBandwidth) {
  const energy = Math.max(0, Math.ceil(Number(requiredEnergy) || 0));
  const bandwidth = Math.max(0, Math.ceil(Number(requiredBandwidth) || 0));
  return {
    energyAmount: energy > 0 ? Math.max(MIN_ENERGY_AMOUNT, energy) : 0,
    bandwidthAmount: bandwidth
  };
}

module.exports = { normalizeTronixQuoteRequirements };
