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
  const buttonView = ({ children, accessibilityLabel, accessibilityState, accessibilityValue }) => React.createElement(
    'button', { 'aria-label': accessibilityLabel, 'aria-expanded': accessibilityState?.expanded, 'aria-valuetext': accessibilityValue?.text }, children,
  );
  const deps = {
    react: React, 'react/jsx-runtime': jsxRuntime,
    'react-native': { Text: text, View: view, TouchableOpacity: buttonView, StyleSheet: { create: x => x } },
    '../i18n': { getLanguageLocaleTag: () => 'en', useI18n: () => ({ t: (key, args) => key.replace('{{amount}}', args?.amount) }) },
    '../theme/tokens': { colors: {}, radius: {} },
    '../notice/operation-center': { operationCenter: {} },
    '../services/wallet/pending-debit': { pendingDebits },
    './lottie-icon': { default: ({ size }) => React.createElement('span', { 'data-lottie-size': size }) },
    '../../assets/icons/ui/wallet_notification_bell.json': {},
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
  assert.doesNotMatch(render('alice'), /Operation notifications/);
  const panel = renderToStaticMarkup(React.createElement(exports.WalletNotificationPanel, { items: [] }));
  assert.match(panel, /No operation notifications yet/);
  assert.doesNotMatch(panel, /Operation notifications/);
  const items = [7, 2, 3, 4, 5, 1, 6].map(i => ({
    key: String(i), message: `Event-${i}`, type: 'success', timestamp: i,
  }));
  const latest = renderToStaticMarkup(React.createElement(exports.WalletNotificationPanel, { items }));
  assert.deepEqual([...latest.matchAll(/Event-(\d)/g)].map(([, id]) => id), ['7', '6', '5', '4', '3']);
  assert.equal(items.length, 7);
  const button = renderToStaticMarkup(React.createElement(exports.WalletNotificationBell, {
    expanded: false, unread: 2, animate: true, onPress() {},
  }));
  assert.match(button, /aria-label="Operation notifications"/);
  assert.match(button, /aria-expanded="false"/);
  assert.match(button, /aria-valuetext="2"/);
  assert.match(button, /data-lottie-size="18"/);
});
