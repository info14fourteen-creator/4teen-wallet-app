import assert from 'node:assert/strict';
import test from 'node:test';

test('every approved on-chain operation leaves its review at 3 s but can finish only once', async t => {
  const path = new URL('./approved-operation.ts', import.meta.url);
  const api = await import(path).catch(error => {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && error.url === path.href) return {};
    throw error;
  });
  assert.equal(typeof api.startApprovedOperation, 'function', 'non-SWAP approvals need a shared background handoff');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flows = ['send_transfer', 'swap', 'direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'];
  for (const purpose of flows) {
    const events = [];
    let deliver;
    const receipt = new Promise(resolve => { deliver = resolve; });
    const job = api.startApprovedOperation('wallet', purpose, async context => {
      events.push('start');
      await receipt;
      events.push(context.isBackground() ? 'background result' : 'foreground result');
    }, () => events.push('leave'));
    await Promise.resolve();
    t.mock.timers.tick(2999);
    assert.deepEqual(events, ['start'], purpose);
    t.mock.timers.tick(1);
    assert.deepEqual(events, ['start', 'leave'], purpose);
    assert.equal(api.startApprovedOperation('wallet', purpose, () => assert.fail('second execution'), () => {}), null);
    deliver();
    await job.done;
    assert.deepEqual(events, ['start', 'leave', 'background result'], purpose);
  }
});

test('a fast failure does not navigate at the deadline, and can be retried explicitly', async t => {
  const { startApprovedOperation } = await import('./approved-operation.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const job = startApprovedOperation('wallet', 'send_transfer', () => { throw new Error('fee changed'); },
    () => assert.fail('review was already settled'));
  await assert.rejects(job.done, /fee changed/);
  t.mock.timers.tick(3000);
  const retry = startApprovedOperation('wallet', 'send_transfer', c => c.isBackground(), () => assert.fail());
  assert.equal(await retry.done, false);
});

test('a slow contract rejection reaches the original result handler after leaving', async t => {
  const { startApprovedOperation } = await import('./approved-operation.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  let reject;
  const chain = new Promise((_resolve, fail) => { reject = fail; });
  const job = startApprovedOperation('wallet', 'swap', async ({ isBackground }) => {
    try { await chain; } catch (error) { events.push([isBackground(), error.message]); }
  }, () => events.push('leave'));
  await Promise.resolve();
  t.mock.timers.tick(3000);
  reject(new Error('reverted'));
  await job.done;
  assert.deepEqual(events, ['leave', [true, 'reverted']]);
});

test('an early pending receipt can release the review without a second navigation at 3 s', async t => {
  const { startApprovedOperation } = await import('./approved-operation.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const job = startApprovedOperation('wallet', 'send_transfer', ({ sendToBackground, isBackground }) => {
    assert.equal(sendToBackground(), true);
    assert.equal(isBackground(), true);
  }, () => events.push('leave'));
  await job.done;
  t.mock.timers.tick(3000);
  assert.deepEqual(events, ['leave']);
});

test('navigating away inside the wallet allows an approved signature, but leaving the app revokes it', async () => {
  const { startApprovedOperation, assertApprovedSigningStillActive, invalidateApprovedSigningAfterAppBackground } =
    await import('./approved-operation.ts');
  let resume;
  const wait = new Promise(resolve => { resume = resolve; });
  const job = startApprovedOperation('wallet', 'swap', async ({ sendToBackground }) => {
    sendToBackground();
    assert.doesNotThrow(() => assertApprovedSigningStillActive('wallet', 'swap'));
    await wait;
    assertApprovedSigningStillActive('wallet', 'swap');
  }, () => {});
  await Promise.resolve();
  invalidateApprovedSigningAfterAppBackground();
  resume();
  await assert.rejects(job.done, /confirm.*again/i);
  const fresh = startApprovedOperation('wallet', 'swap', () => assertApprovedSigningStillActive('wallet', 'swap'), () => {});
  await fresh.done;
});
