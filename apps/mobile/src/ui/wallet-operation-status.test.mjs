import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { createPendingDebitStore } from '../services/wallet/pending-debit.ts';

test('wallet status shows separate pending principal for the selected wallet only', () => {
  const pendingDebits = createPendingDebitStore();
  const principal = { tokenId: 'trx', symbol: 'TRX', amount: '12.000001', intent: 'recipient' };
  pendingDebits.begin('alice', 'send_transfer', principal);
  pendingDebits.begin('bob', 'direct_buy', { ...principal, amount: '4.5' });
  const compiled = ts.transpileModule(readFileSync(new URL('./wallet-operation-status.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const text = ({ children }) => React.createElement('span', {}, children);
  const view = ({ children }) => React.createElement('div', {}, children);
  const deps = {
    react: React, 'react/jsx-runtime': jsxRuntime,
    'react-native': { Text: text, View: view, TouchableOpacity: view, StyleSheet: { create: x => x } },
    '../i18n': { useI18n: () => ({ t: (key, args) => key.replace('{{amount}}', args?.amount) }) },
    '../theme/tokens': { colors: {}, radius: {} },
    '../notice/operation-center': { operationCenter: {} },
    '../services/wallet/pending-debit': { pendingDebits },
  };
  const exports = {};
  new Function('require', 'exports', compiled)(id => {
    assert.ok(id in deps, id);
    return deps[id];
  }, exports);
  const render = wallet => renderToStaticMarkup(React.createElement(exports.WalletOperationStatus, { wallet }));
  assert.match(render('alice'), /Pending outgoing: 12\.000001 TRX/);
  assert.doesNotMatch(render('alice'), /4\.5/);
  assert.doesNotMatch(render('bob'), /12\.000001/);
});
