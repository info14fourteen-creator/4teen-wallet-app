const RETRY_DELAY_MS = 8_000;
const DISPATCH_MARGIN_MS = 3_000;

async function advanceActive(job, journal, io) {
  // A previously submitted final swap cannot be undone by a failure or
  // reorg of any earlier step. Do not release its financial guard.
  if (journal.swap) {
    const status = await io.receipt(job.steps.swap, journal.swap);
    if (status === 'solid-success') return { state: 'confirmed', stage: 'swap' };
    if (status === 'solid-failed') return { state: 'failed', stage: 'swap' };
    if (status === 'absent') return { state: 'expired', stage: 'swap' };
    if (status === 'included-success') return { state: 'pending', stage: 'swap', included: true };
    return { state: 'pending', stage: 'swap' };
  }
  if (journal.approval) {
    const status = await io.receipt(job.steps.approval, journal.approval);
    if (status === 'solid-failed') return { state: 'failed', stage: 'approval' };
    if (status === 'absent') return { state: 'expired', stage: 'approval' };
    if (status !== 'solid-success' && status !== 'included-success')
      return { state: 'pending', stage: 'approval' };
  }
  for (const stage of ['payment', 'approval', 'swap']) {
    const tx = job.steps[stage];
    if (!tx) continue;
    const status = await io.receipt(tx, journal[stage]);
    if (status === 'solid-success') {
      if (stage === 'swap') return { state: 'confirmed', stage };
      continue;
    }
    if (status === 'solid-failed') return { state: journal.approval ? 'pending' : 'failed', stage };
    if (status === 'included-success' && stage === 'swap')
      return { state: 'pending', stage: 'swap', included: true };
    if (status === 'included-failed')
      return { state: 'pending', stage };
    if (status === 'included-success') continue;
    const now = io.now();
    const expiresAt = Math.min(job.expiresAt, tx.raw_data.expiration,
      stage === 'payment' ? job.order.expiresAt : Infinity);
    if (status === 'absent' || now + DISPATCH_MARGIN_MS >= expiresAt)
      return { state: (status === 'absent' || !journal[stage]) ? 'expired' : 'pending',
        stage: journal.approval && stage === 'payment' ? 'approval' : stage };
    if (journal[stage] && now < journal[stage].attemptedAt + RETRY_DELAY_MS) return { state: 'pending', stage };
    const dispatch = async (siblings = []) => {
      if (!await io.readiness(stage, tx, siblings)) return;
      const dispatchAt = io.now();
      if (dispatchAt + DISPATCH_MARGIN_MS >= expiresAt) return;
      // Storage brackets the network call with a durable dispatch marker. A
      // cancelled or ambiguous job must never acquire a new send authorization.
      await io.claimDispatch(stage, tx, dispatchAt, async () => {
        if (io.now() + DISPATCH_MARGIN_MS >= expiresAt) return;
        try { await io.submit(stage, tx); } catch { /* transport result is not finality */ }
      });
    };
    if (io.withWallet) await io.withWallet(dispatch); else await dispatch();
    return { state: 'pending', stage };
  }
  return { state: 'pending', stage: 'swap' };
}

async function reconcileClaimed(journal, receipt, terminal) {
  let pending, included;
  let { state, stage } = terminal;
  const outcomes = {};
  // The display stage may not have been dispatched. Reconcile the journal,
  // even after the signed payload was shredded and regardless of that stage.
  for (const step of ['swap', 'approval', 'payment']) {
    const proof = journal[step];
    const key = step + 'Outcome';
    const success = step === 'payment' ? 'paid' : 'confirmed';
    if (!proof) {
      if (step !== 'swap') outcomes[key] = 'not-attempted';
      continue;
    }
    const cached = journal[key];
    let status;
    if ([success, 'failed', 'absent'].includes(cached)) {
      status = cached === success ? 'solid-success' : cached === 'failed' ? 'solid-failed' : 'absent';
    } else {
      const type = step === 'payment' ? 'TransferContract' : 'TriggerSmartContract';
      status = await receipt({ txID: proof.hash, raw_data: { contract: [{ type }] } }, proof).catch(() => 'unknown');
    }
    const result = { 'solid-success': success, 'solid-failed': 'failed', absent: 'absent' }[status] ?? 'unknown';
    if (step !== 'swap') outcomes[key] = result;
    if (result === 'unknown') {
      pending ??= step;
      if (step === 'swap' && status === 'included-success') included = true;
    } else if (step === 'swap') {
      // No cancellation is possible after a final swap claim.
      state = result === 'absent' ? 'expired' : result;
      stage = 'swap';
    }
  }
  if (pending && !(journal.swap && state === 'confirmed')) {
    return { ...outcomes, state: 'pending', stage: pending, ...(included && { included }),
      ...(state !== 'cancelled' && { reconcileOnly: { state, stage } }) };
  }
  return { ...outcomes, state, stage };
}

async function advance(job, journal, io) {
  const observed = new Map();
  const receipt = (tx, proof) => {
    if (!observed.has(tx.txID)) observed.set(tx.txID, Promise.resolve().then(() => io.receipt(tx, proof)));
    return observed.get(tx.txID);
  };
  if (journal.stopRequested) return reconcileClaimed(journal, receipt, { state: 'cancelled', stage: io.stage ?? 'swap' });
  if (journal.reconcileOnly || !job) return reconcileClaimed(journal, receipt,
    journal.reconcileOnly ?? { state: 'expired', stage: io.stage ?? 'swap' });
  const outcome = await advanceActive(job, journal, { ...io, receipt });
  return outcome.state === 'pending' ? outcome : reconcileClaimed(journal, receipt, outcome);
}

module.exports = { advance };
