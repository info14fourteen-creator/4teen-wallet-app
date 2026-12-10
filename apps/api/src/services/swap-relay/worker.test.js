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
    claimDispatch: async (step, tx, time) => {
      if (!owns) return false;
      journal[step] = { attemptedAt: time };
      events.push(['claim', step, tx.txID]);
      return true;
    },
    submit: async (step, tx) => {
      events.push(['submit', step, tx.txID]);
      if (fail) throw Error('ambiguous network response');
    },
  });
  return { job, events, run, confirm(step, receipt = 'solid-success') { receipts.set(job.steps[step].txID, receipt); },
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
