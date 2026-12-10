const RETRY_DELAY_MS = 8_000;
const DISPATCH_MARGIN_MS = 3_000;

async function advance(job, journal, io) {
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
    if (!await io.readiness(stage, tx)) return { state: 'pending', stage };
    const dispatchAt = io.now();
    if (dispatchAt + DISPATCH_MARGIN_MS >= expiresAt ||
        !await io.claimDispatch(stage, tx, dispatchAt)) return { state: 'pending', stage };
    // The claim is durable before the network call. Timeouts do not authorize
    // a replacement transaction: the next pass reads the same hash first.
    try { await io.submit(stage, tx); } catch { /* transport result is not finality */ }
    return { state: 'pending', stage };
  }
  return { state: 'pending', stage: 'swap' };
}

module.exports = { advance };
