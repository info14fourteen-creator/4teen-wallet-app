const { readFileSync } = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');

const txid = 'a'.repeat(64);
function fixture({ txID = txid, receipt } = {}) {
  const reads = [];
  const module = { exports: {} };
  const tronWeb = {
    address: { fromHex: value => value },
    trx: {
      getTransaction: async () => ({ txID, raw_data: { contract: [{
        type: 'TransferContract', parameter: { value: { owner_address: 'sender', to_address: 'broker', amount: 123 } },
      }] } }),
      getTransactionInfo: async () => { reads.push('receipt'); return receipt; },
    },
  };
  new Function('require', 'module', readFileSync(require.resolve('./payments'), 'utf8'))(name => {
    assert.equal(name, './client');
    return { tronWeb };
  }, module);
  return { read: module.exports.readTrxPayment, reads };
}

test('wallet advance validates transfer data without waiting for a solidity RPC at the gateway', async () => {
  const f = fixture();
  assert.deepEqual(await f.read(txid, { brokerVerifiesInclusion: true }), {
    txid, owner: 'sender', recipient: 'broker', amountSun: '123',
  });
  assert.deepEqual(f.reads, []);
  const different = fixture({ txID: 'b'.repeat(64) });
  await assert.rejects(different.read(txid, { brokerVerifiesInclusion: true }), /invalid/);
});

test('the existing payment reader still checks the receipt outside the wallet advance path', async () => {
  const f = fixture({ receipt: { receipt: { result: 'REVERT' } } });
  await assert.rejects(f.read(txid), /not successful/);
  assert.deepEqual(f.reads, ['receipt']);
});
