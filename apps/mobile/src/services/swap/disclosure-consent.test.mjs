import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function loadConsent(store) {
  const source = readFileSync(new URL('./disclosure-consent.ts', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: () => ({ default: {
    getItem: async key => store.get(key) ?? null,
    setItem: async (key, value) => { store.set(key, value); },
  } }) });
  return module.exports;
}

test('SUN.io consent is absent until explicitly accepted and survives reopening', async () => {
  const store = new Map();
  const consent = loadConsent(store);
  assert.equal(await consent.hasAcceptedSwapDisclosure(), false);
  assert.equal(store.size, 0);
  await consent.acceptSwapDisclosure();
  assert.equal(await loadConsent(store).hasAcceptedSwapDisclosure(), true);
});
