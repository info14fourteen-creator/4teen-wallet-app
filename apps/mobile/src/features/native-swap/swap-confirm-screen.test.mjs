import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

test('iOS QA swap confirmation uses the native review screen', () => {
  const previous = process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA;
  process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA = '1';
  try {
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(new URL('./swap-confirm-screen.tsx', import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, process, require: name => {
      if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }) };
      if (name === 'expo-router') return { Redirect: 'Redirect' };
      if (name === './swap-confirm-screen.android') return { default: 'NativeSwapConfirm' };
      throw new Error(name);
    } });
    assert.equal(module.exports.default().type, 'NativeSwapConfirm');
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA;
    else process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA = previous;
  }
});
