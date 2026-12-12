import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

test('shared button and action labels uppercase visually without changing body text', () => {
  const source = readFileSync(new URL('./ui.ts', import.meta.url), 'utf8');
  const module = { exports: {} };
  const token = new Proxy({}, { get: () => 'test-token' });
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, {
    exports: module.exports,
    require: name => name === 'react-native' ? { StyleSheet: { create: styles => styles } }
      : { colors: token, fontFamilies: token, spacing: token, radius: token, layout: token, typography: token },
  });
  const { ui } = module.exports;
  assert.equal(ui.buttonLabel.textTransform, 'uppercase');
  assert.equal(ui.actionLabel.textTransform, 'uppercase');
  assert.equal(ui.bodyStrong.textTransform, undefined);
});
