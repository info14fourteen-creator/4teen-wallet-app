// Conservative defaults shared by intake, planning and dispatch. Bandwidth
// on TRON is all-or-nothing per transaction, even for a one-byte shortfall.
const MAX_EXTRA_BANDWIDTH_SUN = 2_000_000;
const MAX_BANDWIDTH_SHORTFALL = 16;
const MAX_ENERGY_SHORTFALL_DIVISOR = 20;
const energyFallbackCap = amountSun => Math.floor(amountSun / 20);

module.exports = { MAX_EXTRA_BANDWIDTH_SUN, MAX_BANDWIDTH_SHORTFALL, MAX_ENERGY_SHORTFALL_DIVISOR, energyFallbackCap };
