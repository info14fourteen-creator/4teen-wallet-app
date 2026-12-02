import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { goBackOrReplace } from '../../ui/safe-back.ts';

test('iOS swap opens SUN.io externally only after the user taps the handoff', async () => {
  const opened = [];
  const jsx = (type, props) => ({ type, props });
  const module = { exports: {} };
  const source = readFileSync(new URL('./swap-screen.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const dependencies = {
    react: { useCallback: fn => fn },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'expo-router': { useRouter: () => ({ back() {}, replace() {}, canGoBack: () => true }) },
    'react-native': {
      Linking: { openURL: async url => { opened.push(url); } },
      ScrollView: 'ScrollView', StyleSheet: { create: x => x }, Text: 'Text',
      TouchableOpacity: 'Button', View: 'View',
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../../ui/screen-brow': { default: 'ScreenBrow' },
    '../../ui/safe-back': { goBackOrReplace },
    '../../ui/navigation': { useNavigationInsets: () => ({ top: 0 }) },
    '../../ui/use-bottom-inset': { useBottomInset: () => 0 },
    '../../notice/notice-provider': { useNotice: () => ({ showErrorNotice() {} }) },
    '../../i18n': { useI18n: () => ({ t: key => key }) },
    '../../theme/tokens': { colors: {}, layout: { screenPaddingX: 20 }, radius: {} },
    '../../services/swap/disclosure': { getSunioSwapDisclosure: () => ({
      providerRoleKey: 'third-party', custodyKey: 'no custody', signatureKey: 'own wallet',
    }) },
    '../../ui/sunio-disclosure-modal': { default: 'SunioDisclosureModal', useSunioDisclosure: () => ({
      accepted: true, visible: false, open() {}, close() {}, accept: async () => {},
    }) },
    './swap-screen.android': { default: 'NativeSwapScreen' },
  };
  vm.runInNewContext(code, {
    process,
    module, exports: module.exports,
    require: name => {
      assert.ok(name in dependencies, `unexpected import: ${name}`);
      return dependencies[name];
    },
  });
  const root = module.exports.default();
  const tree = root.type();
  assert.deepEqual(opened, []);
  const walk = node => [node, ...(
    Array.isArray(node?.props?.children) ? node.props.children : [node?.props?.children]
  ).filter(Boolean).flatMap(walk)];
  const buttons = walk(tree).filter(node => node.type === 'Button');
  assert.equal(buttons.length, 1);
  await buttons[0].props.onPress();
  assert.deepEqual(opened, ['https://sun.io/#/home']);
});

test('iOS QA swap screen renders the native flow instead of the external handoff', () => {
  const previous = process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA;
  process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA = '1';
  try {
    const jsx = (type, props) => ({ type, props });
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(new URL('./swap-screen.tsx', import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, process, require: name => {
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === './swap-screen.android') return { default: 'NativeSwapScreen' };
      if (name === 'react-native') return { StyleSheet: { create: value => value } };
      if (name === '../../theme/tokens') return { colors: {}, layout: {}, radius: {} };
      return { default: () => null };
    } });
    assert.equal(module.exports.default().type, 'NativeSwapScreen');
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA;
    else process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA = previous;
  }
});

test('closing the unaccepted iOS swap disclosure leaves swap and cannot open SUN.io', async () => {
  const events = [];
  const jsx = (type, props) => ({ type, props });
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL('./swap-screen.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const router = { back: () => events.push('back'), replace: path => events.push(path), canGoBack: () => true };
  const dependencies = {
    react: { useCallback: fn => fn },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'expo-router': { useRouter: () => router },
    '../../ui/safe-back': { goBackOrReplace },
    'react-native': { Linking: { openURL: async () => events.push('open') }, ScrollView: 'ScrollView', StyleSheet: { create: x => x }, Text: 'Text', TouchableOpacity: 'Button', View: 'View' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../../ui/screen-brow': { default: 'ScreenBrow' },
    '../../ui/navigation': { useNavigationInsets: () => ({ top: 0 }) },
    '../../ui/use-bottom-inset': { useBottomInset: () => 0 },
    '../../notice/notice-provider': { useNotice: () => ({ showErrorNotice() {} }) },
    '../../i18n': { useI18n: () => ({ t: key => key }) },
    '../../theme/tokens': { colors: {}, layout: { screenPaddingX: 20 }, radius: {} },
    '../../ui/sunio-disclosure-modal': { default: 'SunioDisclosureModal', useSunioDisclosure: () => ({ accepted: false, visible: true, open: () => events.push('reopen'), close: () => events.push('close'), accept: async () => {} }) },
    './swap-screen.android': { default: 'NativeSwapScreen' },
  };
  vm.runInNewContext(code, { process, module, exports: module.exports, require: name => {
    assert.ok(name in dependencies, `unexpected import: ${name}`);
    return dependencies[name];
  } });
  const tree = module.exports.default().type();
  const walk = node => [node, ...(Array.isArray(node?.props?.children) ? node.props.children : [node?.props?.children]).filter(Boolean).flatMap(walk)];
  const nodes = walk(tree);
  await nodes.find(node => node.type === 'Button').props.onPress();
  assert.deepEqual(events, ['reopen']);
  nodes.find(node => node.type === 'SunioDisclosureModal').props.onClose();
  assert.deepEqual(events, ['reopen', 'back']);
});
