import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../../app/incoming-alerts.tsx', import.meta.url), 'utf8');
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const wallets = [
  { id: 'a', address: 'TFirstWallet1111111111111111111111', name: 'Main', kind: 'mnemonic', createdAt: '2026-12-10' },
  { id: 'b', address: 'TSecondWallet222222222222222222222', name: 'Savings', kind: 'private-key', createdAt: '2026-12-09' },
  { id: 'c', address: 'TThirdWallet3333333333333333333331', name: 'Watch', kind: 'watch-only', createdAt: '2026-12-08' },
];
const tick = () => new Promise(resolve => setImmediate(resolve));
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];

async function mount({ failEnable = false, savingsStatus = 'off', waitEnable, waitSavingsRead } = {}) {
  const calls = [], errors = [], hooks = [];
  const statuses = new Map([[wallets[0].address, 'incoming-only']]);
  statuses.set(wallets[1].address, savingsStatus);
  let cursor, root, focus, cleanup;
  const jsx = (type, props) => ({ type, props });
  const deps = {
    react: {
      useState(initial) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
        return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }];
      },
      useRef: value => hooks[cursor++] ??= { current: value },
      useCallback: fn => fn,
      useEffect() {},
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { AppState: { currentState: 'active' }, Text: 'Text', View: 'View', Pressable: 'Pressable', ActivityIndicator: 'Spinner', StyleSheet: { create: x => x } },
    'expo-router': { useFocusEffect: fn => { focus ??= fn; } },
    '../src/i18n': { useI18n: () => ({ t: key => key, language: 'ru' }), useLocaleLayout: () => ({}) },
    '../src/notice/notice-provider': { useNotice: () => ({ showErrorNotice: text => errors.push(text) }) },
    '../src/services/wallet/storage': { listWallets: async () => wallets, getActiveWallet: async () => wallets[0] },
    '../src/notice/incoming-push-subscription': {
      incomingPushClientEnabled: true,
      incomingPushStatus: async address => {
        const status = statuses.get(address) ?? 'off';
        if (address === wallets[1].address) await waitSavingsRead?.();
        return status;
      },
      startOrRefreshIncomingPush: async (wallet, locale, explicit, allowed) => {
        calls.push(['enable', wallet.address, locale, explicit, allowed()]);
        await waitEnable?.();
        if (failEnable) return false;
        statuses.set(wallet.address, 'on');
        return true;
      },
      stopIncomingPush: async address => { calls.push(['disable', address]); statuses.delete(address); },
    },
    '../src/ui/product-shell': { ProductScreen: 'Screen' },
    '../src/ui/settings-row': { default: 'SettingsRow' },
    '../src/ui/ui-icons': { ToggleOnIcon: 'On', ToggleOffIcon: 'Off' },
    '../src/ui/settings-choice-styles': { settingsChoiceStyles: {} },
    '../src/theme/tokens': { colors: {} },
  };
  const compiled = {};
  new Function('exports', 'require', output)(compiled, name => { assert.ok(name in deps, name); return deps[name]; });
  function render() { cursor = 0; root = compiled.default(); }
  function switches() { return nodes(root).filter(node => node.props.accessibilityRole === 'switch'); }
  async function press(walletName) {
    const row = switches().find(node => node.props.accessibilityLabel === walletName);
    assert.ok(row && !row.props.disabled, walletName);
    row.props.onPress();
    await tick();
    render();
  }
  render(); cleanup = focus(); await tick(); render();
  return {
    calls, errors, switches, press,
    refocus() { cleanup(); cleanup = focus(); render(); },
    async update() { await tick(); render(); },
    async pressAction(label) {
      const row = nodes(root).find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label);
      assert.ok(row && !row.props.disabled, label);
      row.props.onPress();
      await tick();
      render();
    },
  };
}

test('opening Wallet alerts lists active, inactive and watch-only wallets without changing any subscription', async () => {
  const screen = await mount();
  assert.deepEqual(screen.switches().map(x => [x.props.accessibilityLabel, x.props.accessibilityState.checked, x.props.disabled]), [
    ['Main', true, false], ['Savings', false, false], ['Watch', false, true],
  ]);
  assert.deepEqual(screen.calls, []);
});

test('enabling an inactive wallet and disabling another change only their own subscriptions', async () => {
  const screen = await mount();
  await screen.press('Savings');
  assert.deepEqual(screen.switches().map(x => x.props.accessibilityState.checked), [true, true, false]);
  await screen.press('Main');
  assert.deepEqual(screen.switches().map(x => x.props.accessibilityState.checked), [false, true, false]);
  assert.deepEqual(screen.calls, [['enable', wallets[1].address, 'ru', true, true], ['disable', wallets[0].address]]);
});

test('failed opt-in leaves the wallet off and reports the failure', async () => {
  const screen = await mount({ failEnable: true });
  await screen.press('Savings');
  assert.deepEqual(screen.switches().map(x => x.props.accessibilityState.checked), [true, false, false]);
  assert.equal(screen.errors.length, 1);
});

test('legacy opt-in can be upgraded without revoking, and pending opt-in can be revoked without registering again', async () => {
  const screen = await mount({ savingsStatus: 'pending' });
  await screen.pressAction('Turn on alerts: Main');
  await screen.pressAction('Turn off alerts: Savings');
  assert.deepEqual(screen.calls, [['enable', wallets[0].address, 'ru', true, true], ['disable', wallets[1].address]]);
});

test('a reloaded list does not overwrite the status of a toggle that completed during the reload', async () => {
  let finishEnable, finishRead, wait = false;
  const enabling = new Promise(resolve => { finishEnable = resolve; });
  const reading = new Promise(resolve => { finishRead = resolve; });
  const screen = await mount({ waitEnable: () => enabling, waitSavingsRead: () => wait ? reading : undefined });
  await screen.press('Savings');
  wait = true;
  screen.refocus();
  await screen.update();
  finishEnable();
  await screen.update();
  finishRead();
  await screen.update();
  assert.equal(screen.switches().find(x => x.props.accessibilityLabel === 'Savings').props.accessibilityState.checked, true);
});
