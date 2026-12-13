const test = require('node:test');
const assert = require('node:assert/strict');
let storage;
try { storage = require('./storage'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND' || !error.message.includes("'./storage'")) throw error; }

test('temporary signed transactions are authenticated, encrypted and bound to the exact job', () => {
  assert.equal(typeof storage?.createCodec, 'function');
  const codec = storage.createCodec('12'.repeat(32));
  const signed = { steps: { swap: { signature: ['something-spendable'] } } };
  const sealed = codec.seal('job-a', signed);
  assert.equal(sealed.includes('something-spendable'), false);
  assert.notEqual(sealed, codec.seal('job-a', signed), 'new random nonce');
  assert.deepEqual(codec.open('job-a', sealed), signed);
  assert.throws(() => codec.open('job-b', sealed));
  assert.throws(() => codec.open('job-a', sealed.slice(0, -4)));
  assert.throws(() => storage.createCodec('weak'));
});
