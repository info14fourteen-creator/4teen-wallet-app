const test = require('node:test');
const assert = require('node:assert/strict');
const { TronWeb } = require('tronweb');
const { requireAirdropSigner } = require('./airdropSigner');

const key = '1'.repeat(64);
const wallet = TronWeb.address.fromPrivateKey(key);

test('rejects a signer for a different airdrop control wallet', () => {
  assert.throws(
    () => requireAirdropSigner({ controlWallet: 'TQt7e4cbCU7cTVAvhNC6Na5T55BYAk5fUy', privateKey: key }),
    error => error.status === 503 && /signer/.test(error.message)
  );
});

test('rejects a missing airdrop signer', () => {
  assert.throws(
    () => requireAirdropSigner({ controlWallet: wallet, privateKey: '' }),
    error => error.status === 503
  );
});

test('accepts only the key matching the airdrop control wallet', () => {
  assert.equal(requireAirdropSigner({ controlWallet: wallet, privateKey: key }), wallet);
});
