const test = require('node:test');
const assert = require('node:assert/strict');
const { TronWeb } = require('tronweb');

const wallet = 'TL4njPqwbSisctdtjMCRwW8vz7QacKoz4m';
const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const txId = 'a'.repeat(64);
const timestamp = 1_800_000_000_000;
const watch = { wallet, tx_id: txId, purpose: 'swap', start_ms: String(timestamp - 1000) };
const tx = { txID: txId, ret: [{ contractRet: 'SUCCESS' }], raw_data: { contract: [{
  type: 'TriggerSmartContract', parameter: { value: {
    owner_address: TronWeb.address.toHex(wallet), contract_address: TronWeb.address.toHex(router), data: '3593564c',
  } },
}] } };
const info = { id: txId, blockNumber: 50, blockTimeStamp: timestamp, receipt: { result: 'SUCCESS' } };

test('a matching solid swap creates a final outcome, including an on-chain failure', () => {
  const { classifyOutgoingReceipt } = require('./outgoing');
  assert.deepEqual(classifyOutgoingReceipt(watch, tx, info, timestamp), {
    key: txId, purpose: 'swap', type: 'success', timestamp,
  });
  const failed = { ...tx, ret: [{ contractRet: 'REVERT' }] };
  assert.equal(classifyOutgoingReceipt(watch, failed, { ...info, receipt: { result: 'REVERT' } }, timestamp).type, 'error');
});

test('another owner or method cannot satisfy the watch; missing receipt stays pending', () => {
  const { classifyOutgoingReceipt } = require('./outgoing');
  const altered = (changes) => ({ ...tx, raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: {
    ...tx.raw_data.contract[0].parameter.value, ...changes,
  } } }] } });
  assert.equal(classifyOutgoingReceipt(watch, altered({ owner_address: TronWeb.address.toHex(router) }), info, timestamp), null);
  assert.equal(classifyOutgoingReceipt(watch, altered({ data: '095ea7b3' }), info, timestamp), null);
  assert.equal(classifyOutgoingReceipt(watch, tx, {}, timestamp), null);
  assert.equal(classifyOutgoingReceipt(watch, tx, { ...info, receipt: { result: 'DEFAULT' } }, timestamp), null);
  assert.equal(classifyOutgoingReceipt(watch, tx, { ...info, blockTimeStamp: timestamp - 60_000 }, timestamp), null);
});

test('native Send requires its own successful transfer and does not stand in for a Swap', () => {
  const { classifyOutgoingReceipt } = require('./outgoing');
  const native = { ...tx, raw_data: { contract: [{ type: 'TransferContract', parameter: { value: {
    owner_address: wallet, to_address: router, amount: 15000000,
  } } }] } };
  const receipt = { ...info, receipt: {} };
  assert.equal(classifyOutgoingReceipt({ ...watch, purpose: 'send_transfer' }, native, receipt, timestamp).type, 'success');
  assert.equal(classifyOutgoingReceipt(watch, native, receipt, timestamp), null);
  const rental = { ...native, raw_data: { contract: [ { ...native.raw_data.contract[0], parameter: { value: {
    ...native.raw_data.contract[0].parameter.value, to_address: '41857fa6ff9cc8f786841596b2e915e78ecdc887e5',
  } } } ] } };
  assert.equal(classifyOutgoingReceipt({ ...watch, purpose: 'send_transfer' }, rental, receipt, timestamp), null);
});

test('token Send reports success only for the matching solid Transfer of a reviewed token', () => {
  const { classifyOutgoingReceipt } = require('./outgoing');
  const token = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const word = address => TronWeb.address.toHex(address).slice(2).toLowerCase().padStart(64, '0');
  const amount = (1500000n).toString(16).padStart(64, '0');
  const send = { ...tx, raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: {
    owner_address: wallet, contract_address: token, data: 'a9059cbb' + word(router) + amount,
  } } }] } };
  const entry = { address: TronWeb.address.toHex(token).slice(2), topics: [
    'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', word(wallet), word(router),
  ], data: amount };
  const check = (receipt, transaction = send) => classifyOutgoingReceipt(
    { ...watch, purpose: 'send_transfer' }, transaction, receipt, timestamp);
  assert.equal(check(info), null);
  assert.equal(check({ ...info, log: [{ ...entry, data: '1'.padStart(64, '0') }] }), null);
  assert.equal(check({ ...info, log: [{ ...entry, topics: [entry.topics[0], word(router), word(wallet)] }] }), null);
  assert.equal(check({ ...info, log: [entry] }).type, 'success');
  assert.equal(check({ ...info, receipt: { result: 'REVERT' } }).type, 'error');
  const spoof = structuredClone(send);
  spoof.raw_data.contract[0].parameter.value.contract_address = router;
  assert.equal(check({ ...info, log: [{ ...entry, address: TronWeb.address.toHex(router).slice(2) }] }, spoof), null);
});

test('independent Swap, Send and Buy receipts classify only their own terminal chain evidence', async () => {
  const { classifyOutgoingReceipt } = require('./outgoing');
  const { FOURTEEN_TOKEN_CONTRACT } = require('../../config/env');
  const make = (letter, purpose, type, value) => {
    const key = letter.repeat(64);
    return {
      watch: { ...watch, tx_id: key, purpose },
      tx: { ...tx, txID: key, raw_data: { contract: [{ type, parameter: { value: { owner_address: wallet, ...value } } }] } },
      info: { ...info, id: key },
    };
  };
  const swap = { watch, tx, info };
  const send = make('b', 'send_transfer', 'TransferContract', { to_address: router, amount: 15 });
  const buy = make('c', 'direct_buy', 'TriggerSmartContract', {
    contract_address: FOURTEEN_TOKEN_CONTRACT, data: TronWeb.sha3('buyTokens()').slice(2, 10), call_value: 15000000,
  });
  const check = item => classifyOutgoingReceipt(item.watch, item.tx, item.info, timestamp);
  assert.deepEqual((await Promise.all([swap, send, buy].map(async item => check(item)))).map(event => [event.key, event.purpose, event.type]),
    [[swap.watch.tx_id, 'swap', 'success'], [send.watch.tx_id, 'send_transfer', 'success'], [buy.watch.tx_id, 'direct_buy', 'success']]);
  assert.equal(check({ ...buy, watch: { ...buy.watch, tx_id: send.watch.tx_id } }), null);
  assert.equal(check({ ...swap, info: { ...info, receipt: { result: 'UNKNOWN' } } }), null);
  assert.equal(check({ ...buy, info: { ...buy.info, blockNumber: 0 } }), null);
  assert.equal(check({ ...buy, info: { ...buy.info, id: 123 } }), null);
  for (const patch of [{ call_value: 0 }, { call_value: 2 ** 53 }, { data: buy.tx.raw_data.contract[0].parameter.value.data + 'ff' }]) {
    const changed = structuredClone(buy);
    Object.assign(changed.tx.raw_data.contract[0].parameter.value, patch);
    assert.equal(check(changed), null);
  }
});

test('outgoing terminal push copy has distinct success and failure text for all 15 translations plus English', async () => {
  const { deliver } = require('./transport');
  const locales = ['en', 'ru', 'uz', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ar', 'hi', 'ja', 'zh-CN', 'ko'];
  for (const locale of locales) {
    const send = async type => {
      let message;
      await deliver({ ticket() {} }, { tag: 'locale-test', token: 'ExpoPushToken[locale_test]', locale,
        data: { purpose: 'direct_buy', type } }, async (path, body) => {
        assert.equal(path, 'send');
        assert.equal(body.data.kind, 'outgoing-operation');
        message = body.body;
        return { data: { status: 'ok', id: 'fixture-ticket' } };
      });
      assert.ok(message?.trim(), `${locale}: ${type}`);
      assert.doesNotMatch(message, /{{|undefined/);
      return message;
    };
    const [confirmed, failed] = await Promise.all([send('success'), send('error')]);
    assert.notEqual(confirmed, failed, locale);
    if (locale === 'en') assert.deepEqual([confirmed, failed], ['Operation confirmed.', 'Operation failed.']);
    else {
      assert.notEqual(confirmed, 'Operation confirmed.', locale);
      assert.notEqual(failed, 'Operation failed.', locale);
    }
  }
});
