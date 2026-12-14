export const contractOperationRelayEnabled = () => process.env.EXPO_PUBLIC_WALLET_OPERATION_RELAY === 'true';

export function selectContractRelayPath({ enabled, planIntent, activeJob, pendingRental, existingLedger, recordedTransfer }:
  { enabled: boolean; planIntent: boolean; activeJob?: boolean; pendingRental?: boolean; existingLedger?: boolean; recordedTransfer?: boolean }) {
  if (activeJob) return 'pending';
  if (!enabled || !planIntent || pendingRental || existingLedger || recordedTransfer) return 'legacy';
  return 'relay';
}
