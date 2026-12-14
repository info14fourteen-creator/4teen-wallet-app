import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

test('all icon previews are clipped to square frames instead of stretching the settings cards', () => {
  const m = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL('../../app/app-icon.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const choices = [{ id: 'black', label: 'black', image: 1 }, { id: 'graphite', label: 'graphite', image: 2 }];
  const jsx = (type, props) => ({ type, props });
  const deps = {
    'expo-router': { useFocusEffect() {} },
    react: { useCallback: f => f, useRef: current => ({ current }), useState: value => [value, () => {}] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { ActivityIndicator: 'Indicator', Image: 'Image', Pressable: 'Pressable', View: 'View', Text: 'Text',
      useWindowDimensions: () => ({ width: 360 }),
      StyleSheet: { create: s => s } },
    '@expo/vector-icons': { MaterialCommunityIcons: 'MaterialCommunityIcons' },
    '../src/i18n': { useI18n: () => ({ t: k => k }), useLocaleLayout: () => ({}) },
    '../src/notice/notice-provider': { useNotice: () => ({}) },
    '../src/settings/launcher-icon': { launcherIconChoices: choices },
    '../src/theme/tokens': { colors: {}, radius: { md: 16 } },
    '../src/theme/ui': { ui: {} },
    '../src/ui/product-shell': { ProductScreen: 'ProductScreen' },
  };
  new Function('exports', 'require', code)(m.exports, name => deps[name]);
  const tree = m.exports.default();
  const grid = tree.props.children.at(-1);
  assert.equal(grid.props.children.length, 2);
  for (const card of grid.props.children) {
    const frame = card.props.children[0];
    assert.equal(frame.type, 'View');
    const style = Object.assign({}, ...frame.props.style);
    assert.equal(style.width, style.height);
    assert.ok(style.width >= 42 && style.width <= 88);
    assert.equal(style.overflow, 'hidden');
    assert.equal(frame.props.children.props.style.position, 'absolute');
    assert.equal(frame.props.children.props.style.width, '100%');
    assert.equal(frame.props.children.props.style.height, '100%');
  }
});
