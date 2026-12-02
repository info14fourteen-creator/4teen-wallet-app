import test from 'node:test';
import assert from 'node:assert/strict';

import { TRANSFER_STATUS_KEYS, TRANSFER_STATUS_SLICES } from './transfer-status-slices.ts';

test('every supported non-English locale has distinct transfer outcome notices', () => {
  const languages = ['ru', 'uz', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ar', 'hi', 'ja', 'zh-CN', 'ko'];
  for (const language of languages) {
    for (const key of TRANSFER_STATUS_KEYS) {
      const value = TRANSFER_STATUS_SLICES[language]?.[key];
      assert.ok(value && value !== key, `${language}: ${key}`);
      if (key.includes('{{token}}')) assert.ok(value.includes('{{token}}'), `${language}: token placeholder`);
    }
  }
});
