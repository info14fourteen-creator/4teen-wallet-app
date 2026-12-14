import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSwapAssetChoices } from './asset-choices.ts';

test('a funded portfolio asset remains spendable when opening swap review', () => {
  const assets = [{
    id: 'USDT_CONTRACT', name: 'Tether USD', symbol: 'USDT', amount: 25,
    amountDisplay: '25', valueDisplay: '$24.96', deltaDisplay: '—',
    deltaTone: 'dim', valueInUsd: 24.96, deltaUsd24h: 0,
  }];

  const choices = buildSwapAssetChoices({
    assets,
    trc20Assets: [{ tokenId: 'USDT_CONTRACT', tokenDecimal: 6 }],
    trx: { tokenId: 'TRX', contract: 'TRX_CONTRACT', logo: 'trx.png' },
  });

  assert.equal(choices[0].tokenId, 'USDT_CONTRACT');
  assert.equal(choices[0].balance, 25);
  assert.equal(choices[0].decimals, 6);
});
