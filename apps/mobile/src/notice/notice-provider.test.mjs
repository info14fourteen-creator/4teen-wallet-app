import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as queue from './operation-notice-queue.ts';

const source = readFileSync(new URL('./notice-provider.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
} }).outputText;

function harness(values = new Map()) {
  const slots = [];
  const center = {};
  const centerSource = readFileSync(new URL('./operation-center.ts', import.meta.url), 'utf8');
  const centerCode = ts.transpileModule(centerSource, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText;
  new Function('require', 'exports', centerCode)(() => ({
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => values.set(key, value),
  }), center);
  const timers = new Map();
  let cursor = 0;
  let effects = [];
  let timerId = 0;
  let now = 10_000;
  const jsx = (type, props) => ({ type, props });
  const memo = (make, deps) => {
    const index = cursor++;
    const old = slots[index];
    if (!old || !deps || deps.length !== old.deps?.length || deps.some((d, i) => !Object.is(d, old.deps[i]))) {
      slots[index] = { deps, value: make() };
    }
    return slots[index].value;
  };
  const effect = (run, deps) => {
    const index = cursor;
    memo(() => effects.push(() => {
      slots[index].cleanup?.();
      slots[index].cleanup = run();
    }), deps);
  };
  // Native animation and layout are external to this provider. Completes
  // animations immediately; the provider still owns all notice timers.
  class Value {
    setValue() {}
    stopAnimation() {}
    interpolate() { return 0; }
  }
  const parts = {
    react: {
      createContext: () => ({ Provider: 'Provider' }),
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
      },
      useRef: initial => memo(() => ({ current: initial }), []),
      useMemo: memo,
      useCallback: (fn, deps) => memo(() => fn, deps),
      useEffect: effect,
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': {
      Animated: {
        Value, createAnimatedComponent: x => x,
        timing: () => ({ start() {} }), parallel: () => ({ start: done => done?.({ finished: true }) }),
      },
      Easing: { out: () => null },
      Pressable: 'Pressable', View: 'View', Text: 'Text', TouchableOpacity: 'Button',
      StyleSheet: { create: styles => styles, absoluteFillObject: {} },
    },
    'react-native-svg': { default: 'Svg', Rect: 'Rect' },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 42, left: 0, right: 0 }) },
    '../theme/tokens': { colors: {}, fontFamilies: {}, radius: {} },
    '../ui/navigation.constants': { NAV_HEADER_TOP_PADDING: 10, NAV_HEADER_DROP_OFFSET: 2, NAV_HEADER_HEIGHT: 52, NAV_HEADER_SIDE_PADDING: 20 },
    './operation-notice-queue': queue,
    './operation-center': center,
  };
  const exported = {};
  vm.runInNewContext(code, {
    exports: exported,
    require(name) {
      assert.ok(name in parts, `Unexpected dependency: ${name}`);
      return parts[name];
    },
    Date: { now: () => now },
    setTimeout(fn, ms) { timers.set(++timerId, { fn, at: now + ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  function render() {
    cursor = 0;
    effects = [];
    const tree = exported.NoticeProvider({ children: null });
    effects.forEach(run => run());
    return tree;
  }
  function nodes(tree) {
    if (Array.isArray(tree)) return tree.flatMap(nodes);
    if (tree == null || typeof tree !== 'object') return [];
    return [tree, ...nodes(tree.props.children)];
  }
  return {
    center: wallet => center.operationCenter.read(wallet),
    centerSnapshot: wallet => center.operationCenter.snapshot?.(wallet),
    record: (...args) => center.operationCenter.record(...args),
    markRead: (...args) => center.operationCenter.markRead(...args),
    values,
    get notice() { return render().props.value; },
    message() { return nodes(render()).find(node => node.props.accessibilityLiveRegion === 'polite')?.props.children; },
    measure() {
      const children = nodes(render());
      children.find(node => node.props.onLayout).props.onLayout({ nativeEvent: { layout: { width: 320, height: 58 } } });
      render();
    },
    dismiss() { nodes(render()).find(node => node.type === 'Button').props.onPress(); },
    advance(ms) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.fn();
      }
    },
  };
}

test('the notification center publishes one live wallet view for both reads and updates', async () => {
  const h = harness();
  await h.center('first');
  assert.deepEqual(h.centerSnapshot('first'), []);
  await h.record('first', { key: 'same-hash', type: 'success', message: 'Confirmed', timestamp: 1 });
  await h.record('first', { key: 'same-hash', type: 'success', message: 'Confirmed', timestamp: 1 });
  assert.equal(h.centerSnapshot('first').length, 1);
  assert.equal(h.centerSnapshot('second'), undefined);
  await h.markRead('first', ['same-hash']);
  assert.equal(h.centerSnapshot('first')[0].unread, false);
});

test('an identical pending notice after the dedupe window still dismisses on its original timer', () => {
  const h = harness();
  const pending = 'Confirmation is pending. Do not send another payment.';
  h.notice.showNeutralNotice(pending, 5000);
  h.measure();
  h.advance(3000);
  h.notice.showNeutralNotice(pending, 5000);
  assert.equal(h.message(), pending);
  h.advance(2000);
  assert.equal(h.message(), undefined);
});

test('processing hides transient notices and holds distinct background results until it ends', () => {
  const h = harness();
  h.notice.showNeutralNotice('Checking status');
  const overlay = Symbol();
  h.notice.setPresentationBlocked(overlay, true);
  h.notice.showNeutralNotice('Still checking');
  const tx = 'a'.repeat(64);
  h.notice.showOperationResult(tx, 'error', 'Send failed');
  h.notice.showOperationResult(tx.toUpperCase(), 'error', 'Duplicate send result');
  h.notice.showOperationResult('different-tx', 'error', 'Swap failed');
  assert.equal(h.message(), undefined);
  h.notice.setPresentationBlocked(overlay, false);
  assert.equal(h.message(), 'Send failed');
  h.dismiss();
  assert.equal(h.message(), 'Swap failed');
  h.dismiss();
  assert.equal(h.message(), undefined);
});

test('route cleanup never dismisses a real result and overlay release does not bypass the unlock screen', () => {
  const h = harness();
  const overlay = Symbol();
  h.notice.showOperationResult('tx', 'error', 'Send failed');
  h.notice.hideNotice();
  assert.equal(h.message(), 'Send failed');
  h.notice.setPresentationBlocked(overlay, true);
  h.notice.onRouteChange('/unlock');
  h.notice.setPresentationBlocked(overlay, false);
  assert.equal(h.message(), undefined);
  h.notice.onRouteChange('/wallet');
  assert.equal(h.message(), 'Send failed');
});

test('a repeated persistent error occupies one slot without dropping the following transaction result', () => {
  const h = harness();
  const warning = { type: 'error', message: 'Could not refresh transfer', persistOnRouteChange: true };
  h.notice.showNotice(warning);
  h.advance(3000);
  h.notice.showNotice(warning);
  h.notice.showOperationResult('tx', 'error', 'Send failed');
  assert.equal(h.message(), warning.message);
  h.dismiss();
  assert.equal(h.message(), 'Send failed');
});

test('a route-persistent rental delivery notice is deferred, not discarded, while processing', () => {
  const h = harness();
  const overlay = Symbol();
  const message = 'Rental delivered. Reopen the original operation to continue.';
  h.notice.setPresentationBlocked(overlay, true);
  h.notice.showNotice({ type: 'neutral', message, persistOnRouteChange: true });
  assert.equal(h.message(), undefined);
  h.notice.setPresentationBlocked(overlay, false);
  h.notice.onRouteChange('/wallet');
  assert.equal(h.message(), message);
});

test('active transaction status survives navigation for three seconds without becoming a sticky banner', () => {
  const h = harness();
  const overlay = Symbol();
  h.notice.setPresentationBlocked(overlay, true);
  const clear = h.notice.showOperationProgress('Transfer in progress');
  assert.equal(h.message(), undefined);
  h.notice.onRouteChange('/wallet');
  h.notice.setPresentationBlocked(overlay, false);
  assert.equal(h.message(), 'Transfer in progress');
  h.advance(2999);
  assert.equal(h.message(), 'Transfer in progress');
  h.advance(1);
  assert.equal(h.message(), undefined);
  clear();
  assert.equal(h.message(), undefined);
});

test('the final result replaces progress and expires even if native layout never reports dimensions', () => {
  const h = harness();
  const clear = h.notice.showOperationProgress('Transfer in progress');
  h.notice.showOperationResult('tx', 'error', 'Transfer failed');
  assert.equal(h.message(), 'Transfer failed');
  h.advance(4999);
  assert.equal(h.message(), 'Transfer failed');
  h.advance(1);
  assert.equal(h.message(), undefined, 'old progress must not return after the final result');
  clear();
});

test('operation success only enters the wallet center; failure enters the center and surfaces as a toast', async () => {
  const h = harness();
  const swap = 'a'.repeat(64);
  h.notice.showOperationResult(swap, 'success', 'Swap confirmed', 'alice');
  h.notice.showOperationResult(swap.toUpperCase(), 'success', 'Duplicate swap', 'alice');
  h.notice.onRouteChange('/wallet');
  assert.equal(h.message(), undefined);
  await h.notice.showOperationResult('buy-error', 'error', 'Buy failed', 'alice');
  assert.equal(h.message(), 'Buy failed');
  assert.deepEqual((await h.center('alice')).map(({ type, message }) => [type, message]), [
    ['error', 'Buy failed'], ['success', 'Swap confirmed'],
  ]);
  assert.deepEqual(await h.center('bob'), []);
  h.dismiss();
  assert.equal(h.message(), undefined);
  h.notice.showSuccessNotice('Address copied');
  assert.equal(h.message(), 'Address copied', 'unrelated success notices still work');
});

test('recoverable pre-broadcast errors are transient and do not take a terminal bell slot', async () => {
  const h = harness();
  h.notice.showOperationError('alice', 'Fee changed. Review and try again.', 'Buy could not complete.');
  assert.equal(h.message(), 'Fee changed. Review and try again.');
  assert.deepEqual(await h.center('alice'), []);
});

test('a receipt banner waits behind existing errors and does not resurrect an outgoing success banner', async () => {
  const h = harness();
  h.notice.showOperationResult('swap', 'success', 'Swap confirmed', 'alice');
  await h.notice.showOperationResult('send', 'error', 'Send failed', 'alice');
  const deposit = { key: 'incoming:abc:trx', message: 'Received 1.5 TRX', timestamp: 42, type: 'success' };
  assert.equal(await h.record('alice', deposit, () => false), false);
  assert.equal(await h.record('alice', deposit), true);
  assert.equal(await h.record('alice', deposit), false);
  h.notice.showIncomingTransfer(deposit.key, deposit.message);
  h.notice.showIncomingTransfer(deposit.key, deposit.message);
  assert.equal(h.message(), 'Send failed');
  h.dismiss();
  assert.equal(h.message(), 'Received 1.5 TRX');
  h.dismiss();
  assert.equal(h.message(), undefined);
  assert.equal((await h.center('alice')).filter(item => item.key === deposit.key).length, 1);
});

test('the wallet bell stops ringing only for entries that were opened on that wallet', async () => {
  const h = harness();
  const deposit = { key: 'incoming:abc:trx', message: 'Received 1.5 TRX', timestamp: 42, type: 'success' };
  await h.record('alice', deposit);
  await h.record('bob', deposit);
  const [visible] = await h.center('alice');
  assert.equal(visible.unread, true);
  await h.record('alice', { ...deposit, key: 'incoming:other:trx' });
  await h.markRead('alice', [visible.key]);
  assert.deepEqual((await h.center('alice')).map(item => item.unread), [true, false]);
  assert.equal((await h.center('bob'))[0].unread, true);
  assert.equal(await h.record('alice', deposit), false);
  assert.equal((await h.center('alice')).find(item => item.key === deposit.key).unread, false);
});

test('simultaneous terminal outcomes persist by wallet and hash; push replay does not produce more rows or toasts', async () => {
  const h = harness();
  const swap = 'a'.repeat(64), send = 'b'.repeat(64), buy = 'c'.repeat(64);
  await Promise.all([
    h.record('alice', { key: swap.toUpperCase(), type: 'success', message: 'Swap confirmed', timestamp: 10_000 }),
    h.notice.showOperationResult(swap, 'success', 'Swap confirmed again', 'alice'),
    h.notice.showOperationResult(send, 'success', 'Send confirmed', 'alice'),
    h.notice.showOperationResult(buy, 'success', 'Buy confirmed', 'alice'),
  ]);
  assert.equal(h.message(), undefined);
  const restarted = harness(h.values);
  assert.deepEqual((await restarted.center('alice')).map(row => row.key).sort(), [swap, send, buy]);
  await restarted.notice.showOperationResult(buy.toUpperCase(), 'error', 'Stale duplicate', 'alice');
  assert.equal(restarted.message(), undefined);
  assert.deepEqual(await restarted.center('bob'), []);
});

test('a delayed batch of older push receipts cannot evict the five newest bell entries', async () => {
  const h = harness();
  const newest = Array.from({ length: 5 }, (_, i) => ({ key: 'new-' + i, timestamp: 1000 + i, type: 'success', message: 'New' }));
  for (const entry of newest) await h.record('alice', entry);
  await Promise.all(Array.from({ length: 50 }, (_, i) =>
    h.record('alice', { key: 'old-' + i, timestamp: i + 1, type: 'success', message: 'Old' })));
  const items = await harness(h.values).center('alice');
  assert.deepEqual(items.slice(0, 5).map(row => row.key), newest.map(row => row.key).reverse());
});

test('layout and duplicate results do not restart the dismissal clock', () => {
  const h = harness();
  h.notice.showOperationResult('tx', 'error', 'Transfer failed');
  assert.equal(h.message(), 'Transfer failed');
  h.advance(3000);
  h.notice.showOperationResult('tx', 'error', 'Duplicate failure');
  h.measure();
  h.advance(1999);
  assert.equal(h.message(), 'Transfer failed');
  h.advance(1);
  assert.equal(h.message(), undefined);
});

test('a job that settles while the app is locked leaves no stale transaction status', () => {
  const h = harness();
  h.notice.onRouteChange('/unlock');
  const clear = h.notice.showOperationProgress('Purchase in progress');
  h.notice.showOperationResult('tx', 'error', 'Purchase failed');
  clear();
  h.notice.onRouteChange('/wallet');
  assert.equal(h.message(), 'Purchase failed');
  h.dismiss();
  assert.equal(h.message(), undefined);
});

test('a duplicate tap cannot replace the active status with a stale temporary warning', () => {
  const h = harness();
  const message = 'Transfer in progress';
  const clear = h.notice.showOperationProgress(message);
  h.notice.showNeutralNotice(message, 4500);
  clear();
  assert.equal(h.message(), undefined);
});

test('retrying while an active status was dismissed shows the status again', () => {
  const h = harness();
  const message = 'Swap in progress';
  const clear = h.notice.showOperationProgress(message);
  h.dismiss();
  assert.equal(h.message(), undefined);
  h.notice.showNeutralNotice(message, 4500);
  assert.equal(h.message(), message);
  clear();
  assert.equal(h.message(), undefined);
});
