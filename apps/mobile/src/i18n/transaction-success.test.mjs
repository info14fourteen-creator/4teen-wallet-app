import test from 'node:test';
import assert from 'node:assert/strict';
import { TRANSACTION_SUCCESS_SLICES } from './transaction-success-slices.ts';

const keys = [
  '{{token}} sent. It will appear in history shortly.',
  'Swap confirmed. {{token}} will appear in your wallet shortly.',
  'Direct buy transaction sent.',
  'Liquidity trigger sent: {{tx}}',
  'Ambassador registered: {{slug}}',
  'Withdrawal sent: {{tx}}',
];

test('all transaction success notices have translations in every supported non-English language', () => {
  for (const language of ['ru', 'uz', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ar', 'hi', 'ja', 'zh-CN', 'ko']) {
    for (const key of keys) {
      const value = TRANSACTION_SUCCESS_SLICES[language]?.[key];
      assert.ok(value && value !== key, `${language}: ${key}`);
      for (const placeholder of key.match(/{{\w+}}/g) ?? []) {
        assert.ok(value.includes(placeholder), `${language}: ${key} missing ${placeholder}`);
      }
    }
  }
});
