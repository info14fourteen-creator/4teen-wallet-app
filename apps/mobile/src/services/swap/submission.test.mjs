import test from 'node:test';
import assert from 'node:assert/strict';

const wallet = 'wallet-one';
test('fees and changed allowance are not reported as an on-chain token approval failure', async () => {
  const { getSwapSubmissionErrorKey } = await import('./submission.ts');
  assert.equal(getSwapSubmissionErrorKey('Transaction fee expired. Refresh before approval.'), null);
  assert.equal(getSwapSubmissionErrorKey('Insufficient balance for the approved transaction budget.'), null);
  assert.equal(getSwapSubmissionErrorKey('Token allowance changed. Review the swap again.'), null);
  assert.equal(getSwapSubmissionErrorKey('Unable to read Permit2 authorization.'), null);
  assert.equal(getSwapSubmissionErrorKey('approve transaction failed'), 'Token approval failed. Please try again.');
  assert.equal(getSwapSubmissionErrorKey('Transaction bandwidth exceeds the approved budget.'),
    'Not enough bandwidth for this transaction. Try again after wallet resources recover.');
});

async function loadSubmission() {
  const path = new URL('./submission.ts', import.meta.url);
  try {
    return await import(path);
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && error.url === path.href) return {};
    throw error;
  }
}

test('a slow approved swap leaves the review once and the same operation can still report success', async t => {
  const { startSwapSubmission, isSwapSubmissionActive } = await loadSubmission();
  assert.equal(typeof startSwapSubmission, 'function', 'approved Swap needs a screen-independent submission');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  let confirm;
  const chain = new Promise(resolve => { confirm = resolve; });
  const task = startSwapSubmission(wallet, async context => {
    events.push('submitted');
    const receipt = await chain;
    events.push([context.isBackground(), receipt]);
  }, () => { events.push('wallet'); });
  await Promise.resolve();
  t.mock.timers.tick(2999);
  assert.deepEqual(events, ['submitted']);
  t.mock.timers.tick(1);
  assert.deepEqual(events, ['submitted', 'wallet']);
  assert.equal(isSwapSubmissionActive(wallet), true);
  assert.equal(startSwapSubmission(wallet, () => assert.fail('duplicate swap'), () => {}), null);
  assert.equal(task.sendToBackground(), false);
  confirm('confirmed swap');
  await task.done;
  assert.deepEqual(events, ['submitted', 'wallet', [true, 'confirmed swap']]);
  assert.equal(isSwapSubmissionActive(wallet), false);
});

test('Continue in background leaves immediately and a rejection still reaches the result handler', async t => {
  const { startSwapSubmission } = await loadSubmission();
  assert.equal(typeof startSwapSubmission, 'function');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let navigated = 0;
  let reject;
  const waiting = new Promise((_resolve, fail) => { reject = fail; });
  const job = startSwapSubmission(wallet, () => waiting, () => { navigated += 1; });
  assert.equal(job.sendToBackground(), true);
  assert.equal(navigated, 1);
  t.mock.timers.tick(9000);
  assert.equal(navigated, 1);
  reject(new Error('provider refused'));
  await assert.rejects(job.done, /provider refused/);
});

test('a settled swap does not automatically navigate again on the timer', async t => {
  const { startSwapSubmission } = await loadSubmission();
  assert.equal(typeof startSwapSubmission, 'function');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fast = startSwapSubmission(wallet, context => {
    assert.equal(context.isBackground(), false);
    return 'done';
  }, () => assert.fail('already settled'));
  assert.equal(await fast.done, 'done');
  t.mock.timers.tick(4000);
  assert.equal(fast.sendToBackground(), false);
});
