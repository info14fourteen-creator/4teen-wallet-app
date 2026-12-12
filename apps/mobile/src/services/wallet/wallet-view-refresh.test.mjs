import assert from 'node:assert/strict';
import test from 'node:test';
import { createWalletSnapshotStore, refreshWalletView } from './wallet-view-refresh.ts';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('wallet subscribers read the same address-scoped snapshot', () => {
  const store = createWalletSnapshotStore();
  const hero = [], footer = [];
  const read = output => address => output.push([address, store.read(address).balance]);
  const unsubscribe = store.subscribe(read(hero));
  store.subscribe(read(footer));
  store.publish('a', { balance: 10 });
  store.publish('b', { balance: 20 });
  const latest = { balance: 7 };
  store.publish('a', latest);
  store.publish('a', latest);
  unsubscribe();
  store.publish('b', { balance: 18 });
  assert.deepEqual(hero, [['a', 10], ['b', 20], ['a', 7]]);
  assert.deepEqual(footer, [...hero, ['b', 18]]);
  assert.equal(store.read('a'), latest);
});

test('balance updates without waiting for history, which stays visible during a read failure', async () => {
  const balance = deferred(), history = deferred();
  const view = { balance: 5, history: ['previous'] };
  const update = refreshWalletView({
    eligible: () => true,
    loadPortfolio: () => balance.promise,
    loadHistory: () => history.promise,
    applyPortfolio: value => { view.balance = value; },
    applyHistory: value => { view.history = value; },
  });
  balance.resolve(8);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(view, { balance: 8, history: ['previous'] });
  history.reject(new Error('offline'));
  await update;
  assert.deepEqual(view, { balance: 8, history: ['previous'] });
});

test('responses from a superseded wallet or refresh cannot redraw the view', async () => {
  const balance = deferred(), history = deferred();
  let epoch = 0;
  const update = refreshWalletView({
    eligible: () => epoch === 0,
    loadPortfolio: () => balance.promise,
    loadHistory: () => history.promise,
    applyPortfolio: () => assert.fail('late balance'),
    applyHistory: () => assert.fail('late history'),
  });
  epoch++;
  balance.resolve(8);
  history.resolve(['old wallet']);
  await update;
});
