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

test('a relay swap stays on review when fees change after 3 s, and leaves once a handoff is recorded', async t => {
  const { startApprovedOperation } = await import('./approved-operation.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const navigations = [];
  let reject;
  const changed = new Promise((_resolve, fail) => { reject = fail; });
  const first = startApprovedOperation('wallet', 'swap', () => changed,
    () => navigations.push('leave'), { manualBackground: true });
  await Promise.resolve();
  t.mock.timers.tick(5000);
  const duringReview = [...navigations];
  reject(new Error('resources changed'));
  await assert.rejects(first.done, /resources changed/);
  assert.deepEqual(duringReview, []);
  const retry = startApprovedOperation('wallet', 'swap', async ({ sendToBackground }) => {
    assert.equal(sendToBackground(), true);
  }, () => navigations.push('leave'), { manualBackground: true });
  await retry.done;
  assert.deepEqual(navigations, ['leave']);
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

test('OS background pauses a confirmed job without losing it or starting a duplicate', async () => {
  const api = await import('./approved-operation.ts');
  const { startApprovedOperation } = api;
  let resume;
  const wait = new Promise(resolve => { resume = resolve; });
  const signs = [];
  const job = startApprovedOperation('wallet', 'swap', async ({ sendToBackground }) => {
    sendToBackground();
    await api.withApprovedSigning(() => signs.push('approval'));
    await wait;
    await api.withApprovedSigning(() => signs.push('swap'));
  }, () => {});
  let failure;
  void job.done.catch(error => { failure = error; });
  const frame = () => new Promise(resolve => setImmediate(resolve));
  await frame();
  const pause = api.pauseApprovedSigning;
  pause();
  resume();
  try {
    await frame();
    assert.deepEqual(signs, ['approval'], 'must not start signing when backgrounded or locked');
    assert.equal(failure?.message, undefined, 'switching apps must not fail the original job');
    assert.equal(startApprovedOperation('wallet', 'swap', () => assert.fail('duplicate'), () => {}), null);
    api.resumeApprovedSigning();
    // A second switch in the same turn must still block the queued signature.
    pause();
    await frame();
    assert.deepEqual(signs, ['approval']);
    api.setApprovedSigningWalletLocked(true);
    api.resumeApprovedSigning();
    await frame();
    assert.deepEqual(signs, ['approval'], 'foreground with wallet locked must not release signing');
  } finally {
    api.setApprovedSigningWalletLocked(false);
    api.resumeApprovedSigning();
  }
  await job.done;
  assert.deepEqual(signs, ['approval', 'swap']);
});
