import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as browserUrl from './browser-url.ts';

import {
  getBrowserAddressLabel,
  getReadableDomain,
  normalizeBrowserUrl,
  shouldOpenExternally,
} from './browser-url.ts';

test('opens the browser home without loading an external website when no URL is provided', () => {
  assert.equal(normalizeBrowserUrl(undefined), null);
  assert.equal(normalizeBrowserUrl(''), null);
  assert.equal(normalizeBrowserUrl('   '), null);
  assert.equal(getBrowserAddressLabel(null, 'Browser'), 'Browser');
});

test('normalizes typed domains while preserving supported URL schemes', () => {
  assert.equal(normalizeBrowserUrl('tronscan.org'), 'https://tronscan.org');
  assert.equal(normalizeBrowserUrl(['https://4teen.me']), 'https://4teen.me');
  assert.equal(normalizeBrowserUrl('mailto:genesis@4teen.me'), 'mailto:genesis@4teen.me');
  assert.equal(normalizeBrowserUrl('tronlinkoutside://pull.activity'), 'tronlinkoutside://pull.activity');
});

test('keeps external-only schemes out of the embedded webview', () => {
  assert.equal(shouldOpenExternally('mailto:genesis@4teen.me'), true);
  assert.equal(shouldOpenExternally('tel:+998957920287'), true);
  assert.equal(shouldOpenExternally('sms:+998957920287'), true);
  assert.equal(shouldOpenExternally('intent://scan/#Intent;scheme=zxing;end'), true);
  assert.equal(shouldOpenExternally('https://4teen.me'), false);
});

test('formats the address label from the active URL', () => {
  assert.equal(getReadableDomain('https://www.tronscan.org/#/address/TN95', 'Browser'), 'tronscan.org');
  assert.equal(getBrowserAddressLabel('https://4teen.me/support', 'Browser'), '4teen.me');
});

test('TronScan links retain the transaction hash and open in the system browser, while other websites stay embedded', async () => {
  const file = new URL('../utils/open-in-app-browser.ts', import.meta.url);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const opened = [], routes = [], exports = {};
  const deps = { 'react-native': { Linking: { openURL: async url => { opened.push(url); } } }, '../features/browser-url': browserUrl };
  new Function('require', 'exports', compiled)(name => deps[name], exports);
  const router = { push: value => routes.push(value) };
  const txUrl = 'https://tronscan.org/#/transaction/' + 'a'.repeat(64);
  const contractUrl = 'https://www.tronscan.org/#/contract/TVKBLwg222skKnZ3F3boTiH35KC7nvYEuZ';
  await exports.openInAppBrowser(router, txUrl);
  await exports.openInAppBrowser(router, contractUrl);
  await exports.openInAppBrowser(router, 'https://tronscan.org.example.com');
  await exports.openInAppBrowser(router, 'https://4teen.me');
  assert.deepEqual(opened, [txUrl, contractUrl]);
  assert.deepEqual(routes.map(route => route.params.url), ['https://tronscan.org.example.com', 'https://4teen.me']);
});

test('only the real TronScan hostname requests external navigation', () => {
  assert.equal(shouldOpenExternally('https://tronscan.org/#/transaction/hash'), true);
  assert.equal(shouldOpenExternally('https://www.tronscan.org/'), true);
  assert.equal(shouldOpenExternally('https://tronscan.org.attacker.example/'), false);
  assert.equal(shouldOpenExternally('https://tronscan.org@attacker.example/'), false);
  assert.equal(shouldOpenExternally('https://tronscan.org:443@attacker.example/'), false);
  assert.equal(shouldOpenExternally('https://attacker.example/#@tronscan.org/'), false);
});
