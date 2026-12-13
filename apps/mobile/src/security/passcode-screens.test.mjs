import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const code = Object.fromEntries(['authentication-method', 'create-passcode', 'confirm-passcode'].map(name => [name,
  ts.transpileModule(readFileSync(new URL(`../../app/${name}.tsx`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText,
]));
const input = '582396';
const turn = () => new Promise(resolve => setImmediate(resolve));
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];

async function screen(name, params, auth) {
  const values = [], routes = [], focus = [];
  const stateListeners = new Set();
  const appState = {
    currentState: 'active',
    addEventListener(event, listener) {
      assert.equal(event, 'change');
      stateListeners.add(listener);
      return { remove: () => stateListeners.delete(listener) };
    },
  };
  let i = 0, tree;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState(initial) {
        const n = i++;
        if (!(n in values)) values[n] = typeof initial === 'function' ? initial() : initial;
        return [values[n], value => { values[n] = typeof value === 'function' ? value(values[n]) : value; }];
      },
      useRef(initial) { return values[i++] ??= { current: initial }; },
      useEffect() {}, useMemo: run => run(), useCallback: run => run,
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { AppState: appState, ScrollView: 'Scroll', StyleSheet: { create: value => value }, Text: 'Text', TouchableOpacity: 'Button', Pressable: 'Button', View: 'View', useWindowDimensions: () => ({ width: 400, height: 800 }) },
    'expo-router': { Stack: { Screen: 'StackScreen' }, useFocusEffect: run => { if (!focus.length) focus.push(run); }, useLocalSearchParams: () => params, useRouter: () => ({ push: input => routes.push(input), replace: input => routes.push(input) }) },
    'react-native-safe-area-context': { SafeAreaView: 'Safe', useSafeAreaInsets: () => ({}) },
    '../src/i18n': { useI18n: () => ({ t: text => text }), useLocaleLayout: () => ({}) },
    '../src/security/local-auth': { passcodeReturnPath: input => input ?? '/import-wallet', clearPasscodeDraft() {}, ...auth },
    '../src/theme/tokens': { colors: {}, layout: {}, radius: {} }, '../src/theme/ui': { ui: {} },
    '../src/ui/numeric-keypad': { default: 'Keypad' }, '../src/ui/ui-icons': {},
    '../src/ui/screen-brow': { default: 'Brow' }, '../src/ui/passcode-layout': { getPasscodeContentInsets: () => ({}), getPasscodeLayoutMode: () => 'normal' },
    '../src/ui/product-shell': { ProductScreen: 'ProductScreen' }, '../src/ui/settings-row': { default: 'Row' },
    '../src/notice/notice-provider': { useNotice: () => ({ showSuccessNotice() {} }) },
  };
  const exports = {};
  new Function('require', 'exports', code[name])(key => {
    assert.ok(key in modules, key);
    return modules[key];
  }, exports);
  const render = () => { i = 0; tree = exports.default(); };
  const action = label => nodes(tree).find(node => typeof node.props.onPress === 'function' && (node.props.label === label ||
    (node.type === 'Button' && nodes(node).some(child => child.type === 'Text' && child.props.children === label))));
  render();
  focus[0]?.();
  await turn();
  render();
  return {
    routes,
    fill(value) { for (const digit of value) nodes(tree).find(node => node.type === 'Keypad').props.onDigitPress(digit); render(); },
    enabled(label) { const target = action(label); return Boolean(target && !target.props.disabled); },
    state(value) {
      appState.currentState = value;
      for (const listener of stateListeners) listener(value);
      render();
    },
    async press(label) {
      const target = action(label);
      assert.ok(target && !target.props.disabled, label);
      await target.props.onPress();
      await turn();
      render();
    },
  };
}

test('Wallet Lock keeps both authorized change and turn-off actions reachable', async () => {
  const h = await screen('authentication-method', {}, {
    hasPasscode: async () => true, getAutoLockMode: async () => '1m', getAutoLockModeLabel: value => value,
    getBiometricsStatus: async () => ({ enabled: false, available: false, label: 'Biometrics' }),
    disableWalletProtection: async () => { throw new Error('Settings must not remove a PIN directly'); },
  });
  await h.press('Wallet Lock');
  await h.press('CHANGE PASSCODE');
  await h.press('Turn Off Protection');
  assert.deepEqual(h.routes.map(route => [route.pathname, route.params.flow]), [
    ['/create-passcode', 'change-passcode'], ['/create-passcode', 'disable-protection'],
  ]);
});

test('the turn-off keypad submits the current PIN and returns only on authorized completion', async () => {
  let complete = false;
  const submitted = [];
  const h = await screen('create-passcode', { flow: 'disable-protection' }, {
    setPasscodeDraft() {},
    async disableWalletProtection(value) { submitted.push(value === input); return complete; },
  });
  h.fill(input);
  await h.press('Turn Off Protection');
  assert.deepEqual(h.routes, []);
  complete = true;
  h.fill(input);
  await h.press('Turn Off Protection');
  assert.deepEqual(submitted, [true, true]);
  assert.deepEqual(h.routes, ['/authentication-method']);
});

test('confirmation follows the shared result and does not advance an expired draft', async () => {
  const discontinued = await screen('confirm-passcode', { flow: 'change-passcode' }, {
    getPasscodeDraft: () => '', confirmPasscodeDraft: async () => 'restart',
  });
  discontinued.fill(input);
  await discontinued.press('Save Passcode');
  assert.deepEqual(discontinued.routes, []);
  const authorized = await screen('confirm-passcode', {}, {
    getPasscodeDraft: () => '', confirmPasscodeDraft: async value => value === input ? 'changed' : 'mismatch',
  });
  authorized.fill(input);
  await authorized.press('Save Passcode');
  assert.deepEqual(authorized.routes, ['/authentication-method']);
});

test('leaving active clears the current PIN even if the change screen stays focused', async () => {
  const h = await screen('create-passcode', { flow: 'change-passcode' }, {});
  h.fill(input);
  assert.equal(h.enabled('Verify Current Passcode'), true);
  h.state('inactive');
  h.state('active');
  assert.equal(h.enabled('Verify Current Passcode'), false);
});

test('a verdict from an earlier foreground visit cannot advance change, removal, or confirmation', async () => {
  const cases = [
    ['create-passcode', 'change-passcode', 'Verify Current Passcode', 'authorizePasscodeChange', Symbol()],
    ['create-passcode', 'disable-protection', 'Turn Off Protection', 'disableWalletProtection', true],
    ['confirm-passcode', 'change-passcode', 'Save Passcode', 'confirmPasscodeDraft', 'changed'],
  ];
  for (const [name, flow, actionLabel, method, verdict] of cases) {
    const { promise, resolve } = Promise.withResolvers();
    const h = await screen(name, { flow }, { [method]: () => promise });
    h.fill(input);
    const press = h.press(actionLabel);
    h.state('background');
    h.state('active');
    resolve(verdict);
    await press;
    assert.deepEqual(h.routes, [], method);
    h.fill(input);
    assert.equal(h.enabled(actionLabel), true, method);
  }
});
