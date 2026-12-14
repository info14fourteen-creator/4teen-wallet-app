const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => {
  try { return require('./worker').advance; }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND' || !error.message.includes("'./worker'")) throw error; }
};

const expiresAt = 20_000;
const make = () => ({
  id: 'intent', order: { id: 'existing-order', expiresAt: 14_000 },
  expiresAt, steps: Object.fromEntries(['payment', 'approval', 'swap'].map((step, index) => [
    step, { txID: String(index + 1).repeat(64), raw_data: { expiration: expiresAt } },
  ])),
});
function scenario() {
  const job = make();
  const events = [], receipts = new Map();
  let now = 2000, ready = true, fail = false, owns = true;
  let journal = {};
  const run = () => load()(job, structuredClone(journal), {
    now: () => now, receipt: async tx => receipts.get(tx.txID) ?? 'unknown',
    readiness: async step => ready && Boolean(step),
    claimDispatch: async (step, tx, time, dispatch) => {
      if (!owns) return false;
      journal[step] = { attemptedAt: time, hash: tx.txID };
      events.push(['claim', step, tx.txID]);
      await dispatch?.();
      return true;
    },
    submit: async (step, tx) => {
      events.push(['submit', step, tx.txID]);
      if (fail) throw Error('ambiguous network response');
    },
  });
  return { job, events, run, confirm(step, receipt = 'solid-success') { receipts.set(job.steps[step].txID, receipt); },
    stop() { journal.stopRequested = true; },
    ready(value) { ready = value; }, fail(value) { fail = value; }, now(value) { now = value; }, owns(value) { owns = value; } };
}

test('one paid order resumes at the next step after worker restart and only solid swap can finish', async () => {
  assert.equal(typeof load(), 'function', 'the independent relay worker must exist');
  const s = scenario();
  s.fail(true);
  assert.equal((await s.run()).stage, 'payment');
  s.fail(false);
  s.confirm('payment', 'included-success');
  s.ready(false);
  assert.equal((await s.run()).stage, 'approval');
  assert.equal(s.events.length, 2, 'nothing else is sent without resources');
  s.ready(true);
  await s.run();
  s.confirm('approval', 'included-success');
  await s.run();
  s.confirm('swap', 'included-success');
  assert.deepEqual(await s.run(), { state: 'pending', stage: 'swap', included: true });
  s.confirm('swap', 'unknown');
  assert.notEqual((await s.run()).included, true, 'a reorg can remove provisional inclusion');
  s.confirm('swap');
  assert.equal((await s.run()).state, 'confirmed');
  assert.deepEqual(s.events.filter(x => x[0] === 'submit').map(x => x.slice(1)), [
    ['payment', '1'.repeat(64)], ['approval', '2'.repeat(64)], ['swap', '3'.repeat(64)],
  ]);
});

test('ambiguous payment can only retry the original signed hash, with a time bound', async () => {
  assert.equal(typeof load(), 'function');
  const s = scenario();
  s.fail(true);
  await s.run();
  await s.run();
  s.now(10_000);
  await s.run();
  s.now(15_000);
  const expired = await s.run();
  assert.equal(expired.state, 'pending', 'locally expired is not proof of chain absence');
  assert.deepEqual(s.events.filter(x => x[0] === 'submit').map(x => x[2]), ['1'.repeat(64), '1'.repeat(64)]);
});

test('a paid single-step Send survives the payment deadline and never opens or retries a rental', async () => {
  const s = scenario();
  delete s.job.steps.approval;
  s.job.kind = 'send_transfer';
  s.job.order.expiresAt = 50_000;
  s.job.steps.payment.raw_data.expiration = 50_000;
  s.job.expiresAt = s.job.steps.swap.raw_data.expiration = 480_000;
  await s.run();
  s.confirm('payment');
  s.now(51_000);
  s.ready(false);
  assert.deepEqual(await s.run(), { state: 'pending', stage: 'swap' });
  s.now(148_000);
  s.ready(true);
  await s.run();
  s.confirm('swap');
  assert.deepEqual(await s.run(), { state: 'confirmed', stage: 'swap', paymentOutcome: 'paid',
    approvalOutcome: 'not-attempted' });
  assert.deepEqual(s.events.filter(x => x[0] === 'submit').map(x => x.slice(1)), [
    ['payment', s.job.steps.payment.txID], ['swap', s.job.steps.swap.txID],
  ]);
  const unpaid = scenario();
  unpaid.now(unpaid.job.order.expiresAt + 1);
  assert.deepEqual(await unpaid.run(), { state: 'expired', stage: 'payment', paymentOutcome: 'not-attempted',
    approvalOutcome: 'not-attempted' });
  assert.deepEqual(unpaid.events, []);
});

test('revoked Energy after approval and an unsuccessful attempt to claim never send the swap', async () => {
  assert.equal(typeof load(), 'function');
  const s = scenario();
  s.confirm('payment');
  s.confirm('approval');
  s.ready(false);
  assert.equal((await s.run()).stage, 'swap');
  assert.deepEqual(s.events, []);
  s.ready(true);
  s.owns(false);
  await s.run();
  assert.deepEqual(s.events, []);
});

test('unsent expired swap stops but a previously sent swap must reconcile', async () => {
  assert.equal(typeof load(), 'function');
  const s = scenario();
  s.confirm('payment');
  s.confirm('approval');
  await s.run();
  s.now(expiresAt + 1);
  assert.equal((await s.run()).state, 'pending');
  s.confirm('swap', 'absent');
  assert.equal((await s.run()).state, 'expired');
  const untouched = scenario();
  untouched.now(expiresAt + 1);
  assert.equal((await untouched.run()).state, 'expired');
  assert.equal(untouched.events.length, 0);
});

test('an already-dispatched swap is reconciled before acting on an earlier reorg', async () => {
  const s = scenario();
  s.confirm('payment');
  s.confirm('approval');
  await s.run();
  s.confirm('payment', 'absent');
  assert.equal((await s.run()).state, 'pending');
  s.confirm('swap');
  assert.equal((await s.run()).state, 'confirmed');
  assert.deepEqual(s.events.filter(x => x[0] === 'submit').map(x => x[1]), ['swap']);
});

test('an accepted stop reconciles both attempted hashes and never retries or prepares another step', async () => {
  const s = scenario();
  await s.run();
  s.confirm('payment', 'included-success');
  await s.run();
  s.stop();
  s.now(12_000);
  s.ready(false);
  s.confirm('approval', 'solid-success');
  const waiting = await s.run();
  assert.equal(waiting.state, 'pending');
  assert.equal(waiting.paymentOutcome, 'unknown');
  assert.equal(waiting.approvalOutcome, 'confirmed');
  s.confirm('payment', 'solid-success');
  const outcome = await s.run();
  assert.equal(outcome.state, 'cancelled');
  assert.equal(outcome.paymentOutcome, 'paid');
  assert.deepEqual(s.events.filter(x => x[0] === 'submit').map(x => x[1]), ['payment', 'approval']);
});

for (const [receipt, outcome] of [['absent', 'absent'], ['solid-failed', 'failed']]) {
  test('a stopped payment releases on definitive ' + outcome + ', including after payload shredding', async () => {
    const events = [];
    const journal = { stopRequested: true, payment: { hash: '1'.repeat(64), expiration: 1000 } };
    const io = { now: () => 2000, stage: 'payment', receipt: async (tx, proof) => {
      events.push(tx.txID);
      assert.equal(proof.expiration, 1000);
      assert.equal(tx.raw_data.contract[0].type, 'TransferContract');
      return receipt;
    }, readiness: async () => assert.fail('reconciliation cannot prepare dispatch'),
    claimDispatch: async () => assert.fail('reconciliation cannot claim dispatch'),
    submit: async () => assert.fail('reconciliation cannot submit') };
    const result = await load()(null, journal, io);
    assert.equal(result.state, 'cancelled');
    assert.equal(result.paymentOutcome, outcome);
    assert.deepEqual(events, ['1'.repeat(64)]);
  });
}

test('expiry must reconcile all claimed stages even if the saved display stage was never dispatched', async () => {
  const attempted = { payment: { hash: '1'.repeat(64) }, approval: { hash: '2'.repeat(64) } };
  const outcome = await load()(null, attempted, {
    stage: 'swap', receipt: async tx => tx.txID === attempted.payment.hash ? 'solid-success' : 'unknown',
  });
  assert.equal(outcome.state, 'pending');
  assert.equal(outcome.stage, 'approval');
  assert.equal(outcome.paymentOutcome, 'paid');
});
