import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const path = new URL('./incoming-transfers.ts', import.meta.url);
let api = {};
try {
  const js = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function('exports', js)(api);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const wallet = 'T' + 'A'.repeat(33);
const sender = 'T' + 'B'.repeat(33);
const token = 'T' + 'C'.repeat(33);
const hash = c => c.repeat(64);
const timestamp = 1_800_000_000_000;
const trx = (c, time = timestamp, from = sender, to = wallet, status = 'SUCCESS') => ({
  txID: hash(c), block_timestamp: time, ret: [{ contractRet: status }],
  raw_data: { contract: [{ type: 'TransferContract', parameter: { value: { owner_address: from, to_address: to, amount: 1_500_001 } } }] },
});
const trc20 = (c, time = timestamp, type = 'Transfer') => ({
  transaction_id: hash(c), block_timestamp: time, type, from: sender, to: wallet,
  token_info: { address: token, symbol: 'Counterfeit label', decimals: 6 }, value: '2140000',
});
function harness(start = timestamp - 1000) {
  const storage = new Map(), notices = new Map();
  let now = start;
  const state = { native: [], tokens: [], initiatedBy: sender, fail: false, pages: [], rejectWrite: false, active: true };
  const deps = {
    now: () => now,
    read: async address => storage.get(address),
    write: async (address, value) => { if (state.rejectWrite) throw Error('disk'); storage.set(address, structuredClone(value)); },
    page: async (address, stream, request) => {
      assert.equal(address, wallet);
      state.pages.push([stream, request]);
      if (state.fail && stream === 'trc20') throw Error('offline');
      const source = stream === 'trx' ? state.native : state.tokens;
      const data = source.filter(row => row.block_timestamp >= request.min && row.block_timestamp <= request.max);
      return request.fingerprint ? { rows: data.slice(1) } :
        state.split && data.length > 1 ? { rows: data.slice(0, 1), fingerprint: 'second' } : { rows: data };
    },
    tokenTransfer: async (_address, txId) => {
      const initiator = state.initiators?.get(txId) ?? state.initiatedBy;
      return initiator ? { initiator, amount: '2140000' } : null;
    },
    notify: async (address, event) => {
      const key = address + ':' + event.key;
      if (notices.has(key)) return false;
      notices.set(key, event);
      return true;
    },
    normalizeAddress: value => value,
  };
  return {
    state, notices, storage, setNow: next => { now = next; },
    restart: () => api.createIncomingTransferScanner(deps),
    scan: scanner => scanner.scan(wallet, new Map([[token, { symbol: 'USDT', decimals: 6 }]]), () => state.active),
  };
}

test('first run establishes a baseline without publishing old history', async () => {
  assert.equal(typeof api.createIncomingTransferScanner, 'function', 'incoming scanner is not implemented');
  const h = harness();
  h.state.native = [trx('a', timestamp - 2000)];
  assert.equal(await h.scan(h.restart()), 0);
  h.setNow(timestamp + 1000);
  assert.equal(await h.scan(h.restart()), 0);
  assert.equal(h.notices.size, 0);
});

test('confirmed native and token transfers publish once after a restart, with trusted ticker and exact quantity', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 1000);
  h.state.native = [trx('a')];
  h.state.tokens = [trc20('b')];
  assert.equal(await h.scan(h.restart()), 2);
  assert.deepEqual([...h.notices.values()].map(({ amount, symbol }) => [amount, symbol]).sort(), [['1.500001', 'TRX'], ['2.14', 'USDT']]);
  assert.equal(await h.scan(h.restart()), 0);
});

test('outgoing, self, rejected, approvals, untracked tokens and a wallet-initiated swap are never incoming alerts', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 1000);
  h.state.native = [trx('a', timestamp, wallet), trx('b', timestamp, wallet, sender), trx('c', timestamp, sender, wallet, 'REVERT')];
  h.state.tokens = [trc20('d', timestamp, 'Approval'), { ...trc20('e'), token_info: { address: sender } }, trc20('f')];
  h.state.initiatedBy = wallet;
  assert.equal(await h.scan(h.restart()), 0);
});

test('Swap and Buy proceeds from a self-initiated receipt do not become incoming alerts, but an external credit does', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 1000);
  const swap = trc20('a'), buy = trc20('b'), deposit = trc20('c');
  // In all three indexer rows the apparent sender is a third party. The
  // solid transaction initiator, not the token log sender, makes the difference.
  h.state.tokens = [swap, buy, deposit];
  h.state.initiators = new Map([[swap.transaction_id, wallet], [buy.transaction_id, wallet]]);
  assert.equal(await h.scan(h.restart()), 1);
  assert.deepEqual([...h.notices.values()].map(event => event.key), [`incoming:${deposit.transaction_id}:${token}`]);
  assert.equal(await h.scan(h.restart()), 0);
});

test('failed reads do not advance the cursor and catch-up uses all pages', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 1000);
  h.state.fail = true;
  h.state.native = [trx('a'), trx('b')];
  h.state.split = true;
  await assert.rejects(h.scan(h.restart()), /offline/);
  assert.equal(h.notices.size, 0);
  h.state.fail = false;
  assert.equal(await h.scan(h.restart()), 2);
  const pages = h.state.pages.filter(([stream]) => stream === 'trx').map(([, args]) => args);
  const last = pages.at(-1);
  assert.equal(last.fingerprint, 'second');
  assert.deepEqual([last.min, last.max], [pages.at(-2).min, pages.at(-2).max]);
});

test('delayed indexing is caught after a prior empty scan', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 30_000);
  assert.equal(await h.scan(h.restart()), 0);
  h.setNow(timestamp + 60_000);
  h.state.native = [trx('a')];
  assert.equal(await h.scan(h.restart()), 1);
});

test('center insertion is idempotent even if the cursor write fails', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 1000);
  h.state.native = [trx('a')];
  h.state.rejectWrite = true;
  await assert.rejects(h.scan(h.restart()), /disk/);
  h.state.rejectWrite = false;
  assert.equal(await h.scan(h.restart()), 0);
  assert.equal(h.notices.size, 1);
});

test('locking the wallet during a request defers publication and does not consume the event', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 1000);
  h.state.native = [trx('a')];
  h.state.active = false;
  assert.equal(await h.scan(h.restart()), 0);
  assert.equal(h.notices.size, 0);
  h.state.active = true;
  assert.equal(await h.scan(h.restart()), 1);
});

test('a solid receipt counts exact transfers for this contract and recipient only and excludes self sends', () => {
  const recipient = 'a'.repeat(40);
  const from = 'b'.repeat(40);
  const contract = 'c'.repeat(40);
  const topic = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const log = (address, source, target, value) => ({
    address, topics: [topic, source.padStart(64, '0'), target.padStart(64, '0')],
    data: value.toString(16).padStart(64, '0'),
  });
  const receipt = { id: hash('a'), blockNumber: 42, receipt: { result: 'SUCCESS' },
    log: [log(contract, from, recipient, 1_000_000), log(contract, from, recipient, 2_000_000),
      log(from, from, recipient, 900), log(contract, recipient, recipient, 900), log(contract, from, from, 900)] };
  assert.equal(api.readSolidTokenAmount(receipt, hash('a'), contract, recipient), '3000000');
  assert.equal(api.readSolidTokenAmount({ ...receipt, id: hash('b') }, hash('a'), contract, recipient), null);
  assert.equal(api.readSolidTokenAmount({ ...receipt, receipt: { result: 'REVERT' } }, hash('a'), contract, recipient), '0');
});

test('an unavailable solid proof is retried without delaying a verified native transfer', async () => {
  const h = harness();
  await h.scan(h.restart());
  h.setNow(timestamp + 1000);
  h.state.native = [trx('a')];
  h.state.tokens = [trc20('b')];
  h.state.initiatedBy = null;
  assert.equal(await h.scan(h.restart()), 1);
  h.setNow(timestamp + 8 * 60_000);
  h.state.initiatedBy = sender;
  assert.equal(await h.scan(h.restart()), 1);
  assert.equal(h.notices.size, 2);
});
