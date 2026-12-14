import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const compiled = new Map();
function compile(name) {
  if (!compiled.has(name)) compiled.set(name, ts.transpileModule(readFileSync(new URL(name + '.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText);
  return compiled.get(name);
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const day = 86_400_000;
const meta = (address, kind = 'private-key', id = address) => ({ address, kind, id });
const deposit = (sequence, tx = 'a') => ({
  sequence: String(sequence), key: `incoming:${tx.repeat(64)}:trx`, amount: '1.2', symbol: 'TRX', timestamp: 1_800_000_000_000,
});
const secureKey = wallet => `incoming_push_v1.${wallet}`;
const cursorKey = wallet => `incoming-push-cursor:v1:${wallet}`;

function fixture({
  wallets = [meta('A'), meta('B')], stale = false, readFeed = async () => [],
  readToken, emitNativeOnRead = false, storedKeyPrefix = '', beforeChallenge = async () => {}, revoke = async () => {},
} = {}) {
  let now = 1_800_000_000_000;
  let selected = wallets[0];
  let token = 'synthetic-token-1';
  const native = () => ({ type: 'ios', data: 'native-' + token });
  let tokenReads = 0;
  let language = 'en';
  let hookIndex = 0;
  const hooks = [];
  const subscriptions = new Map();
  const values = new Map();
  const api = [];
  const refreshed = [];
  const timers = new Map();
  const appListeners = new Set();
  const selectionListeners = new Set();
  const pushListeners = new Set();
  const tokenListeners = new Set();
  const listen = (set, fn) => {
    set.add(fn);
    return { remove: () => set.delete(fn) };
  };
  const schedule = (fn, delay, interval = false) => {
    const id = Symbol();
    timers.set(id, { fn, at: now + delay, delay, interval });
    return id;
  };
  const stopTimer = id => timers.delete(id);
  const ready = { A: 'a', B: 'b', E: 'e', F: 'f', G: '7', W: '9' };
  for (const { address } of wallets) {
    if (ready[address]) subscriptions.set(secureKey(address), JSON.stringify({
      secret: ready[address].repeat(64), token, locale: language, active: true, outgoing: address === 'A',
      refreshed: stale ? now - day : now,
    }));
  }
  subscriptions.set(secureKey('D'), JSON.stringify({ secret: 'd'.repeat(64), active: false }));
  const sdk = {
    setNotificationHandler() {},
    getPermissionsAsync: async () => ({ granted: true }),
    requestPermissionsAsync: () => assert.fail('automatic sync must not prompt'),
    getDevicePushTokenAsync: async () => {
      const value = native();
      if (emitNativeOnRead) queueMicrotask(() => tokenListeners.forEach(fn => fn(value)));
      return value;
    },
    getExpoPushTokenAsync: async ({ devicePushToken } = {}) => {
      tokenReads++;
      if (emitNativeOnRead && !devicePushToken) {
        const value = native();
        tokenListeners.forEach(fn => fn(value));
      }
      return { data: readToken ? await readToken() : token };
    },
    addNotificationReceivedListener: fn => listen(pushListeners, fn),
    addNotificationResponseReceivedListener: fn => listen(pushListeners, fn),
    addPushTokenListener: fn => listen(tokenListeners, fn),
  };
  class TronWeb {
    static address = { fromPrivateKey: key => key.replace('fake-key-for-', '') };
    trx = { signMessageV2: async () => 'synthetic-proof-do-not-send' };
  }
  const appState = { currentState: 'active', addEventListener: (_, fn) => listen(appListeners, fn) };
  const storage = {
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => values.set(key, value),
    removeItem: async key => values.delete(key),
  };
  const refresh = address => refreshed.push(address);
  const deps = {
    react: {
      useRef(initial) {
        return hooks[hookIndex++] ?? (hooks[hookIndex - 1] = { current: initial });
      },
      useEffect(fn, deps) {
        const index = hookIndex++;
        const previous = hooks[index];
        if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
        previous?.cleanup?.();
        hooks[index] = { deps, cleanup: fn() };
      },
    },
    'react-native': { Platform: { OS: 'ios' }, AppState: appState },
    'expo-constants': { expoConfig: { extra: { incomingPushEnabled: true, eas: { projectId: 'test-project' } } } },
    'expo-crypto': { CryptoDigestAlgorithm: { SHA256: 'SHA256' }, digestStringAsync: async () => 'fixture-binding' },
    'expo-notifications': sdk,
    tronweb: { TronWeb },
    '../config/tron': { FOURTEEN_API_BASE_URL: 'https://api.invalid' },
    '../i18n': { useI18n: () => ({ language, t: (key, params) => key.replace('{{amount}}', params?.amount ?? '') }) },
    '../services/wallet/storage': {
      getActiveWallet: async () => selected, listWallets: async () => wallets,
      subscribeActiveWalletChange: fn => listen(selectionListeners, fn).remove,
      getWalletSecret: async id => ({ privateKey: storedKeyPrefix + 'fake-key-for-' + id }),
    },
    '../services/wallet/operation-receipts': { operationLabels: { send_transfer: 'Send' } },
    '../privacy/deletion-barrier': { isLocalDeletionInProgress: () => false },
    '../privacy/async-storage': storage,
    '../privacy/secure-store': {
      getItemAsync: async key => subscriptions.get(key) ?? null,
      setItemAsync: async (key, value) => subscriptions.set(key, value),
      deleteItemAsync: async key => subscriptions.delete(key),
    },
    '../wallet/wallet-session': { useWalletSession: () => ({ triggerWalletDataRefresh: refresh }) },
    '../services/wallet/recorded-transfer': { setOutgoingPushRegistration: () => () => {} },
  };
  const fetch = async (url, options) => {
    const path = url.replace('https://api.invalid/incoming-push/', '');
    const body = JSON.parse(options.body);
    const expected = JSON.parse(subscriptions.get(secureKey(body.wallet)) ?? 'null')?.secret;
    assert.ok(expected, 'no request without a persisted address subscription');
    assert.equal(options.headers.Authorization, 'Bearer ' + expected);
    api.push({ path, ...body });
    if (path === 'feed') return { ok: true, status: 200, json: async () => ({
      events: await readFeed(body.wallet, body.after, options.signal),
    }) };
    if (path === 'challenge') return { ok: true, status: 200, json: async () => {
      await beforeChallenge(body);
      return { id: 'challenge-id',
        message: `4TEEN Wallet incoming ${body.outgoing ? 'and outgoing ' : ''}notifications\nRegister this device only. No transaction or payment.\n${body.wallet}\nchallenge-id\nfixture-binding` };
    } };
    if (path === 'register' || path === 'watch-outgoing') return { ok: true, status: 200, json: async () => ({ ok: true }) };
    if (path === 'subscription') {
      await revoke(body);
      return { ok: true, status: 204 };
    }
    assert.fail('unexpected endpoint ' + path);
  };
  const modules = new Map();
  function load(name) {
    if (!modules.has(name)) {
      const exports = {};
      new Function('require', 'exports', 'fetch', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date', compile(name))(
        request => {
          if (['./incoming-push-feed', './incoming-push-subscription', './operation-center'].includes(request)) return load(request);
          assert.ok(deps[request], request);
          return deps[request];
        }, exports, fetch, (fn, ms) => schedule(fn, ms, true), stopTimer, schedule, stopTimer, { now: () => now },
      );
      modules.set(name, exports);
    }
    return modules.get(name);
  }
  const push = load('./use-incoming-push');
  const center = load('./operation-center').operationCenter;
  const service = load('./incoming-push-subscription');
  return {
    api, refreshed, center, values, subscriptions, service,
    get tokenReads() { return tokenReads; },
    render(next = language) {
      language = next;
      hookIndex = 0;
      push.useIncomingPush(true);
    },
    unmount: () => hooks.forEach(hook => hook.cleanup?.()),
    state(next) { appState.currentState = next; appListeners.forEach(listener => listener(next)); },
    select(wallet) { selected = wallet; selectionListeners.forEach(listener => listener(wallet.id)); },
    push: () => pushListeners.forEach(listener => listener({ content: { data: { wallet: 'untrusted-payload' } } })),
    rotate(next = token) {
      token = next;
      tokenListeners.forEach(listener => listener(native()));
    },
    async advance(ms) {
      await flush();
      const end = now + ms;
      for (;;) {
        const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
        if (!timer || timer.at > end) break;
        now = timer.at;
        if (timer.interval) timer.at += timer.delay;
        else timers.delete(id);
        timer.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

test('native first-registration callback does not invalidate the token being exchanged', async () => {
  const f = fixture({ wallets: [meta('D', 'mnemonic')], emitNativeOnRead: true, storedKeyPrefix: '0x' });
  f.render();
  await flush();
  assert.equal(await f.service.startOrRefreshIncomingPush(meta('D', 'mnemonic'), 'en', true, () => true), true);
  assert.equal(await f.service.incomingPushStatus('D'), 'on');
  assert.equal(f.api.filter(({ path }) => path === 'register').length, 1);
  f.unmount();
});

test('a true native rotation during Expo exchange cannot register the obsolete token', async () => {
  const token = deferred();
  const f = fixture({ wallets: [meta('D')], emitNativeOnRead: true, readToken: () => token.promise });
  f.render();
  await flush();
  const registration = f.service.startOrRefreshIncomingPush(meta('D'), 'en', true, () => true);
  await flush();
  f.rotate('synthetic-token-2');
  token.resolve('synthetic-token-1');
  assert.equal(await registration, false);
  assert.equal(f.api.filter(({ path }) => path === 'register').length, 0);
  f.unmount();
});

test('while A is selected, B imports its own feed and advances only its own cursor', async () => {
  const first = deferred();
  const f = fixture({
    wallets: [meta('A'), meta('B'), meta('B', 'private-key', 'duplicate'), meta('C'), meta('D'), meta('W', 'watch-only')],
    readFeed: (wallet, after) => wallet === 'A' ? first.promise : Promise.resolve(after === '7' ? [deposit(8)] : []),
  });
  f.values.set(cursorKey('B'), '7');
  f.render();
  await flush();
  assert.deepEqual(f.api.filter(call => call.path === 'feed').map(call => [call.wallet, call.after]), [['A', '0'], ['B', '7']]);
  assert.deepEqual(f.refreshed, ['B']);
  assert.equal(f.values.get(cursorKey('B')), '8');
  assert.equal((await f.center.read('B'))[0]?.message, 'Received 1.2 TRX');
  f.select(meta('C'));
  first.resolve([deposit(1)]);
  await flush();
  assert.deepEqual(f.refreshed, ['B', 'A']);
  assert.equal(f.values.get(cursorKey('A')), '1');
  assert.equal((await f.center.read('A'))[0]?.key, (await f.center.read('B'))[0]?.key);
  assert.deepEqual(await f.center.read('C'), []);
  assert.equal(f.api.filter(call => call.path === 'register').length, 0);
  f.unmount();
});

test('only an explicit outgoing opt-in can register watches or import outgoing results; incoming-only still works', async () => {
  const hash = 'e'.repeat(64);
  const outgoing = { sequence: '1', key: hash, type: 'success', timestamp: 1_800_000_000_000, purpose: 'send_transfer' };
  const f = fixture({ readFeed: async () => [outgoing, deposit(2)] });
  await Promise.all(['A', 'B', 'D'].map(wallet =>
    f.service.registerOutgoingPush({ wallet, hash, purpose: 'send_transfer' })));
  assert.deepEqual(f.api.filter(call => call.path === 'watch-outgoing').map(call => call.wallet), ['A']);
  await Promise.all(['A', 'B', 'D'].map(wallet => f.service.syncIncomingPushFeed(wallet, key => key, () => true)));
  assert.deepEqual(f.api.filter(call => call.path === 'feed').map(call => [call.wallet, call.operationResults === true]), [['A', true], ['B', false]]);
  assert.ok((await f.center.read('A')).some(event => event.key === hash));
  assert.deepEqual((await f.center.read('B')).map(event => event.key), [deposit(2).key]);
  assert.deepEqual(await f.center.read('D'), []);
});

test('first pulls do not wait for shared native token resolution; both opted-in wallets renew', async () => {
  const token = deferred();
  const f = fixture({ stale: true, readToken: () => token.promise, readFeed: async () => [deposit(1)] });
  f.render();
  await flush();
  assert.deepEqual(f.refreshed.sort(), ['A', 'B']);
  assert.equal(f.tokenReads, 1);
  assert.deepEqual(f.api.filter(call => call.path === 'register'), []);
  token.resolve('synthetic-token-1');
  await flush();
  const registered = f.api.filter(call => call.path === 'register');
  assert.deepEqual(registered.map(call => [call.wallet, call.outgoing]).sort(), [['A', true], ['B', undefined]]);
  f.unmount();
});

test('foreground and timer use the freshness cache; changes in token or locale renew each address once', async () => {
  const f = fixture();
  const registrations = () => f.api.filter(call => call.path === 'register').map(call => [call.wallet, call.token, call.locale]).sort();
  f.render();
  await flush();
  f.state('background'); f.state('active');
  await f.advance(45_000);
  assert.equal(f.tokenReads, 0, 'ordinary wakes do not reread a fresh device token');
  assert.deepEqual(registrations(), []);
  f.rotate();
  await flush();
  assert.equal(f.tokenReads, 1);
  assert.deepEqual(registrations(), [], 'unchanged Expo token does not require a new proof');
  f.rotate('synthetic-token-2');
  await flush();
  assert.deepEqual(registrations(), [['A', 'synthetic-token-2', 'en'], ['B', 'synthetic-token-2', 'en']]);
  f.api.length = 0;
  f.render('ru');
  await flush();
  assert.deepEqual(registrations(), [['A', 'synthetic-token-2', 'ru'], ['B', 'synthetic-token-2', 'ru']]);
  assert.equal(f.tokenReads, 2);
  f.unmount();
});

test('hung feed reads consume only the bounded slots; bursts do not overlap or starve other addresses', async () => {
  const f = fixture({ wallets: ['A', 'B', 'E', 'F', 'G'].map(address => meta(address)),
    readFeed: address => ['A', 'B', 'E'].includes(address) ? new Promise(() => {}) : Promise.resolve([deposit(1)]),
  });
  f.render();
  await flush();
  for (let i = 0; i < 10; i++) f.push();
  await f.advance(8_999);
  assert.deepEqual(f.api.filter(call => call.path === 'feed').map(call => call.wallet), ['A', 'B', 'E']);
  await f.advance(1);
  assert.deepEqual(f.refreshed.sort(), ['F', 'G']);
  assert.ok(f.api.filter(call => call.path === 'feed' && call.wallet === 'A').length <= 2);
  f.unmount();
});

test('opt-out aborts a late response without recreating its cursor or re-registering it', async () => {
  const late = deferred();
  const f = fixture({ readFeed: address => address === 'A' ? late.promise : Promise.resolve([]) });
  f.render();
  await flush();
  await f.service.stopIncomingPush('A');
  late.resolve([deposit(1)]);
  await flush();
  f.rotate('synthetic-token-2');
  await flush();
  assert.equal(f.values.has(cursorKey('A')), false);
  assert.deepEqual(await f.center.read('A'), []);
  assert.deepEqual(f.api.filter(call => call.path === 'register').map(call => call.wallet), ['B']);
  f.unmount();
});

test('a failed revocation retains its retry handle but an opted-out address stays off automatic sync', async () => {
  let fail = true;
  const f = fixture({ revoke: async () => {
    if (fail) throw new Error('delete acknowledgement missing');
  } });
  f.render();
  await flush();
  await assert.rejects(f.service.stopIncomingPush('A'), /delete acknowledgement missing/);
  assert.equal(await f.service.incomingPushStatus('A'), 'pending');
  f.api.length = 0;
  f.rotate('synthetic-token-2');
  f.state('background'); f.state('active');
  await flush();
  assert.deepEqual([...new Set(f.api.map(call => call.wallet))], ['B']);
  fail = false;
  await f.service.stopIncomingPush('A');
  assert.equal(await f.service.incomingPushStatus('A'), 'off');
  f.unmount();
});

test('foreground return starts a new pull without waiting on the previous active session', async () => {
  const first = deferred();
  let attempts = 0;
  const f = fixture({ wallets: [meta('A')], readFeed: () => ++attempts === 1 ? first.promise : Promise.resolve([deposit(2, 'b')]) });
  f.render();
  await flush();
  f.state('background');
  f.push();
  await flush();
  assert.equal(attempts, 1);
  f.state('active');
  await flush();
  assert.equal(f.values.get(cursorKey('A')), '2');
  first.resolve([deposit(1)]);
  await flush();
  assert.equal((await f.center.read('A')).length, 1);
  f.unmount();
});

test('a pending challenge does not register the old locale after a locale switch', async () => {
  const challenge = deferred();
  const f = fixture({ stale: true, wallets: [meta('A')], beforeChallenge: request =>
    request.locale === 'en' ? challenge.promise : Promise.resolve() });
  f.render();
  await flush();
  assert.deepEqual(f.api.filter(call => call.path === 'challenge').map(call => call.locale), ['en']);
  f.render('ru');
  challenge.resolve();
  await flush();
  assert.deepEqual(f.api.filter(call => call.path === 'register').map(call => call.locale), ['ru']);
  f.unmount();
});
