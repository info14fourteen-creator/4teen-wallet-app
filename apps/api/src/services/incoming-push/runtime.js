const { TronWeb } = require('tronweb');
const env = require('../../config/env');
const { pool } = require('../../db/pool');
const { proxyRequest } = require('../proxy/apiProxy');
const { createRepository } = require('./repository');
const { createIncomingTransferScanner, readSolidTokenAmount } = require('./scanner');
const { createExpoRequest, deliver } = require('./transport');

const repo = createRepository(pool);
const enabled = () => env.INCOMING_PUSH_ENABLED === 'true' && Boolean(env.DATABASE_URL);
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
  let active = false, lastPrune = 0;
  const request = createExpoRequest(env.INCOMING_PUSH_EXPO_TOKEN);
  async function tick() {
    if (active) return;
    active = true;
    try {
      if (Date.now() - lastPrune > 10 * 60_000) { await repo.prune(); lastPrune = Date.now(); }
      const results = await Promise.allSettled((await repo.claimWallets()).map(scanWallet));
      if (results.some(item => item.status === 'rejected')) console.warn('[incoming-push] some TRON scans deferred');
      const jobs = await repo.claimJobs();
      for (let index = 0; index < jobs.length; index += 4) {
        await Promise.allSettled(jobs.slice(index, index + 4).map(async job => {
          if (!await repo.isCurrent(job)) return;
          try { await deliver(repo, job, request); } catch { await repo.retry(job); }
        }));
      }
    } catch { console.error('[incoming-push] tick failed'); } finally { active = false; }
  }
  void tick();
  setInterval(() => void tick(), 10_000);
}
module.exports = { repo, enabled, startIncomingPushWorker };
