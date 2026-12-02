export function planRental(input: {
  estimatedEnergy: number;
  estimatedBandwidth: number;
  availableEnergy: number;
  availableBandwidth: number;
  paymentBandwidth: number;
}) {
  const nonnegative = (value: number) => Number.isFinite(value) ? Math.max(0, Math.ceil(value)) : 0;
  const energy = nonnegative(input.estimatedEnergy);
  const bandwidth = nonnegative(input.estimatedBandwidth);
  const availableEnergy = nonnegative(input.availableEnergy);
  const availableBandwidth = nonnegative(input.availableBandwidth);
  const requiredEnergy = Math.max(0, energy - availableEnergy);
  const finalBandwidthShortfall = Math.max(0, bandwidth - availableBandwidth);
  const needsRental = requiredEnergy > 0 || finalBandwidthShortfall > 0;
  return {
    needsRental,
    requiredEnergy,
    requiredBandwidth: needsRental
      ? Math.max(0, bandwidth + nonnegative(input.paymentBandwidth) - availableBandwidth)
      : 0,
  };
}
