import assert from 'node:assert/strict';
import test from 'node:test';
import { selectContractRelayPath } from './contract-relay-selection.ts';

test('an existing contract job and a legacy paid or unknown rental never prepare a new checkout', () => {
  assert.equal(selectContractRelayPath({ enabled: true, planIntent: true, activeJob: true }), 'pending');
  assert.equal(selectContractRelayPath({ enabled: true, planIntent: true, pendingRental: true }), 'legacy');
  assert.equal(selectContractRelayPath({ enabled: true, planIntent: true, existingLedger: true }), 'legacy');
  assert.equal(selectContractRelayPath({ enabled: true, planIntent: true, recordedTransfer: true }), 'legacy');
});

test('new supported operations use the server only with an approved intent', () => {
  assert.equal(selectContractRelayPath({ enabled: true, planIntent: true }), 'relay');
  assert.equal(selectContractRelayPath({ enabled: true, planIntent: false }), 'legacy');
  assert.equal(selectContractRelayPath({ enabled: false, planIntent: true }), 'legacy');
});
