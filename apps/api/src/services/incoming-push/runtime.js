const { TronWeb } = require('tronweb');
const env = require('../../config/env');
const { pool } = require('../../db/pool');
const { proxyRequest } = require('../proxy/apiProxy');
const { createRepository } = require('./repository');
const { createIncomingTransferScanner, readSolidTokenAmount } = require('./scanner');
const { createExpoRequest, deliver } = require('./transport');
const { classifyOutgoingReceipt } = require('./outgoing');

const repo = createRepository(pool);
const enabled = () => env.INCOMING_PUSH_ENABLED === 'true' && Boolean(env.DATABASE_URL);
const outgoingEnabled = () => enabled() && env.OUTGOING_PUSH_ENABLED === 'true';
const tokens = new Map([
  ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', { symbol: 'USDT', decimals: 6 }],
  [env.FOURTEEN_TOKEN_CONTRACT, { symbol: '4TEEN', decimals: 6 }],
]);
function normalizeAddress(value) {
  if (typeof value !== 'string') return '';
  try {
    const hex = value.replace(/^0x/i, '');
    const address = /^[a-f\d]{40}$/i.test(hex) ? TronWeb.address.fromHex('41' + hex)
      : /^41[a-f\d]{40}$/i.test(hex) ? TronWeb.address.fromHex(hex) : value;
    return TronWeb.isAddress(address) ? address : '';
  } catch { return ''; }
}
async function readChain(path, query, body) {
  const response = await proxyRequest({ provider: 'trongrid', path, query,
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined });
  return JSON.parse(response.body);
}
async function checkOutgoing(watch) {
  const params = { value: watch.tx_id };
  const info = await readChain('/walletsolidity/gettransactioninfobyid', undefined, params);
  if (info?.id?.toLowerCase() !== watch.tx_id || !Number.isSafeInteger(info?.blockNumber)) return;
  const tx = await readChain('/walletsolidity/gettransactionbyid', undefined, params);
  if (tx?.txID?.toLowerCase() !== watch.tx_id) return;
  const event = classifyOutgoingReceipt(watch, tx, info);
  if (!event) return; // Stale, missing or mismatched results never become an alert.
  await repo.record(watch.wallet, event);
  await repo.finishOutgoing(watch);
}
function scanWallet({ wallet, cursor }) {
  const allowed = () => Date.now() < deadline;
  const deadline = Date.now() + 60_000;
  const scanner = createIncomingTransferScanner({
    now: Date.now, normalizeAddress, read: async () => cursor,
    write: (address, next) => allowed() ? repo.checkpoint(address, next) : undefined,
    notify: (address, event) => allowed() ? repo.record(address, event) : false,
    async page(address, stream, window) {
      const suffix = stream === 'trc20' ? '/trc20' : '';
      const data = await readChain('/v1/accounts/' + address + '/transactions' + suffix, {
        only_confirmed: 'true', only_to: 'true', order_by: 'block_timestamp,asc',
        min_timestamp: window.min, max_timestamp: window.max, limit: 100, fingerprint: window.fingerprint,
      });
      if (data.success !== true || !Array.isArray(data.data)) throw new Error('Invalid incoming TRON page');
      return { rows: data.data, fingerprint: typeof data.meta?.fingerprint === 'string' ? data.meta.fingerprint : undefined };
    },
    async tokenTransfer(address, txId, token) {
      const [tx, receipt] = await Promise.all([
        readChain('/walletsolidity/gettransactionbyid', undefined, { value: txId }),
        readChain('/walletsolidity/gettransactioninfobyid', undefined, { value: txId }),
      ]);
      const contracts = tx.raw_data?.contract;
      const initiator = Array.isArray(contracts) && contracts.length === 1
        ? normalizeAddress(contracts[0]?.parameter?.value?.owner_address) : '';
      if (tx.txID?.toLowerCase() !== txId || !initiator) return null;
      const amount = readSolidTokenAmount(receipt, txId, TronWeb.address.toHex(token), TronWeb.address.toHex(address));
      return amount === null ? null : { initiator, amount };
    },
  });
  return scanner.scan(wallet, tokens, allowed);
}

function startIncomingPushWorker() {
  if (!enabled()) return;
  let lastPrune = 0;
  const request = createExpoRequest(env.INCOMING_PUSH_EXPO_TOKEN);
  function lane(name, run) {
    let active = false;
    return async () => {
      if (active) return;
      active = true;
      try { await run(); }
      catch { console.error('[incoming-push] %s failed', name); }
      finally { active = false; }
    };
  }
  const deliverReady = lane('deliver', async () => {
    const jobs = await repo.claimJobs();
    for (let index = 0; index < jobs.length; index += 4) {
      await Promise.allSettled(jobs.slice(index, index + 4).map(async job => {
        if ((!outgoingEnabled() && job.data?.purpose) || !await repo.isCurrent(job)) return;
        try { await deliver(repo, job, request); } catch { await repo.retry(job); }
      }));
    }
  });
  const scan = lane('scan', async () => {
    const results = await Promise.allSettled((await repo.claimWallets()).map(scanWallet));
    if (results.some(item => item.status === 'rejected')) console.warn('[incoming-push] some TRON scans deferred');
    if (results.length) void deliverReady();
  });
  const watch = lane('watch', async () => {
    const watched = await repo.claimOutgoing();
    for (let index = 0; index < watched.length; index += 4) {
      await Promise.allSettled(watched.slice(index, index + 4).map(checkOutgoing));
    }
    if (watched.length) void deliverReady();
  });
  const prune = lane('prune', async () => {
    if (Date.now() - lastPrune > 10 * 60_000) { await repo.prune(); lastPrune = Date.now(); }
  });
  function tick() {
    void deliverReady();
    void scan();
    if (outgoingEnabled()) void watch();
    void prune();
  }
  tick();
  setInterval(tick, 10_000);
}
module.exports = { repo, enabled, outgoingEnabled, startIncomingPushWorker };
