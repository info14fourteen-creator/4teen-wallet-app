import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(path, deps) {
  const exported = {};
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', 'require', source)(exported, name => {
    assert.ok(name in deps, 'Unmapped dependency: ' + name);
    return deps[name];
  });
  return exported;
}

function settings(rtl, incomingPushEnabled = false) {
  const element = (type, props) => ({ type, props });
  const rn = {
    Pressable: 'Pressable', TouchableOpacity: 'TouchableOpacity', StyleSheet: { create: o => o, absoluteFillObject: {} },
    ActivityIndicator: 'Indicator', Text: 'Text', View: 'View',
  };
  const jsx = { jsx: element, jsxs: element, Fragment: 'Fragment' };
  const t = key => key;
  const i18n = { useI18n: () => ({ t, language: 'en' }), getLanguageLabel: () => 'English',
    useLocaleLayout: () => ({ isRTL: rtl, row: {}, rowBetween: { flexDirection: rtl ? 'row-reverse' : 'row' }, textStart: {} }) };
  const tokens = { colors: { lineSoft: '#333', surfaceSoft: '#191919' }, radius: { md: 16 }, layout: {}, spacing: [] };
  const dependencies = {
    'react/jsx-runtime': jsx, 'react-native': rn, '../i18n': i18n,
    '../theme/tokens': tokens, '../theme/ui': { ui: {} }, './expand-chevron': { default: 'Chevron' },
  };
  const row = load('./settings-row.tsx', dependencies);
  const routes = [];
  const { default: screen } = load('../../app/settings.tsx', {
    'react': {
      useState: v => [v, () => {}], useCallback: f => f, useRef: v => ({ current: v }), useEffect() {},
    },
    'react/jsx-runtime': jsx, 'react-native': rn,
    'expo-router': { useRouter: () => ({ push: p => routes.push(p) }), useFocusEffect() {} },
    '../src/ui/expand-chevron': { default: 'Chevron' }, '../src/i18n': i18n,
    '../src/theme/tokens': tokens, '../src/theme/ui': { ui: {} },
    '../src/notice/notice-provider': { useNotice: () => ({}) }, '../src/services/app-cache': {},
    '../src/ui/product-shell': { ProductScreen: 'Screen' },
    '../src/wallet/wallet-session': { useWalletSession: () => ({}) }, '../src/security/local-auth': {},
    '../src/settings/display-currency': { getCachedDisplayCurrency: () => 'USD' },
    '../src/ui/settings-row': row, '../src/features/native-swap-access': { isDirectBuyEnabled: () => true },
    '../src/notice/incoming-push-subscription': { incomingPushClientEnabled: incomingPushEnabled },
  });
  function buttons(value) {
    if (Array.isArray(value)) return value.flatMap(buttons);
    if (!value || typeof value !== 'object') return [];
    if (typeof value.type === 'function') return buttons(value.type(value.props));
    return typeof value.props.onPress === 'function' ? [value] : buttons(value.props.children);
  }
  function label(value) {
    if (Array.isArray(value)) return value.map(label).join('');
    if (typeof value === 'string') return value;
    return value?.props ? label(value.props.children) : '';
  }
  return { rows: buttons(screen()).map(node => ({ label: label(node), ...node.props })), routes };
}

test('Wallet alerts opens directly below Authentication Method when push is available', () => {
  const { rows, routes } = settings(false, true);
  const authIndex = rows.findIndex(row => row.label.startsWith('Authentication Method'));
  assert.notEqual(authIndex, -1);
  assert.equal(rows[authIndex + 1].label, 'Wallet alerts');
  rows[authIndex + 1].onPress();
  assert.deepEqual(routes, ['/incoming-alerts']);
  assert.ok(!settings(false).rows.some(row => row.label === 'Wallet alerts'));
});

test('App icon sits between Appearance and Clear cache and opens its own setting', () => {
  const { rows, routes } = settings(false);
  const position = rows.findIndex(row => row.label.startsWith('Appearance'));
  assert.equal(rows[position + 1].label, 'App icon');
  assert.match(rows[position + 2].label, /^Clear cache/);
  rows[position + 1].onPress();
  assert.deepEqual(routes, ['/app-icon']);
});

for (const rtl of [false, true]) {
  test(`Clear cache keeps the same outlined row and hold interaction (RTL: ${rtl})`, () => {
    const { rows } = settings(rtl);
    const appearance = rows.find(row => row.label.startsWith('Appearance'));
    const cache = rows.find(row => row.label.startsWith('Clear cache'));
    const resolve = row => Object.assign({}, ...[typeof row.style === 'function' ? row.style({ pressed: false }) : row.style].flat(2).filter(Boolean));
    for (const key of ['borderRadius', 'borderWidth', 'borderColor', 'backgroundColor', 'paddingHorizontal', 'flexDirection']) {
      assert.equal(resolve(cache)[key], resolve(appearance)[key], key);
    }
    assert.equal(typeof cache.onPressIn, 'function');
    assert.equal(typeof cache.onPressOut, 'function');
  });
}
