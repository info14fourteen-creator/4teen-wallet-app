const { TronWeb, providers } = require('tronweb');
const env = require('../../config/env');
const { pool } = require('../../db/pool');
const { createCodec, createStore } = require('./storage');
const { makeChain } = require('./chain');
const { advance } = require('./worker');
const rental = require('../tronixRent/client');

const enabled = () => process.env.WALLET_SWAP_RELAY_ENABLED === 'true' && Boolean(env.DATABASE_URL) &&
  /^[a-f0-9]{64}$/i.test(process.env.WALLET_SWAP_RELAY_KEY ?? '');
let store, tron;
let lastQueueRead = 0;
let started = false;
let wake = () => {};
const wakeSwapRelayWorker = () => wake();
const workerReady = () => lastQueueRead > 0 && Date.now() - lastQueueRead < 60_000;
function getStore() {
  if (!enabled()) throw new Error('Swap relay disabled');
  return store ??= createStore(pool, createCodec(process.env.WALLET_SWAP_RELAY_KEY), {
    outgoingPush: () => env.INCOMING_PUSH_ENABLED === 'true' && env.OUTGOING_PUSH_ENABLED === 'true',
    reserve: (job, siblings) => makeChain(getRelayTron(), {}).reserve(job, siblings),
  });
}

function getRelayTron() {
  if (tron) return tron;
  const rpcKey = env.TRONGRID_API_KEY || env.TRONGRID_API_KEY_1 || env.TRONGRID_API_KEY_2 || env.TRONGRID_API_KEY_3;
  const http = new providers.HttpProvider(env.TRON_FULL_HOST, 3500);
  return tron = new TronWeb({ fullNode: http, solidityNode: http, eventServer: http,
    headers: rpcKey ? { 'TRON-PRO-API-KEY': rpcKey } : undefined });
}
function startSwapRelayWorker() {
  if (!enabled() || started) return;
  const readinessBlockers = new Map();
  const chain = makeChain(getRelayTron(), {
    readOrder: (id, ready) => rental.getEnergyOrder(id, { walletExecution: ready, timeoutMs: 3800 }),
    registerPayment: (orderId, paymentTxHash) => rental.submitEnergyOrderPayment({
      orderId, paymentTxHash, walletAdvanceRecoveryVersion: 1,
    }, { timeoutMs: 4000, retryRateLimit: false }),
    onReadinessBlocked: ({ jobId, stage, reason }) => {
      const key = stage + ':' + reason;
      if (readinessBlockers.get(jobId) === key) return;
      const maxTrackedJobs = 256;
      if (readinessBlockers.size >= maxTrackedJobs) readinessBlockers.delete(readinessBlockers.keys().next().value);
      readinessBlockers.set(jobId, key);
      // IDs and bounded reason codes only; never log calldata, signed bytes or provider payloads.
      console.warn('[swap-relay] dispatch deferred', { jobId, stage, reason });
    },
  });
  const db = getStore();
  started = true;
  let running = false;
  let queued = false;
  let nudgePending = false;
  let lastPrune = 0;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await db.shredExpired();
      if (Date.now() - lastPrune > 60 * 60_000) { await db.prune(); lastPrune = Date.now(); }
      const ids = await db.due();
      lastQueueRead = Date.now();
      for (let i = 0; i < ids.length; i += 4) {
        await Promise.allSettled(ids.slice(i, i + 4).map(id => db.withJob(id, async (job, journal, claim, row, withWallet) => {
          let timestamp;
          const outcome = await advance(job, journal, { now: Date.now, stage: row.stage,
            receipt: (tx, proof) => chain.receipt(tx, proof, time => {
              if (tx.txID === row.swap_hash) timestamp = time;
            }, tx.txID === row.swap_hash ? journal.transfer : undefined, tx.txID === row.swap_hash ? journal.kind : undefined),
            readiness: (stage, tx, siblings) => chain.readiness(job, stage, tx, siblings), withWallet,
            claimDispatch: claim, submit: (_stage, tx) => chain.submit(tx) });
          if (outcome.state !== 'pending') {
            const lastBlocker = readinessBlockers.get(id);
            if (lastBlocker && outcome.state === 'expired') console.warn('[swap-relay] expired', { jobId: id, lastBlocker });
            readinessBlockers.delete(id);
          }
          return { ...outcome, timestamp };
        })));
      }
    } catch { lastQueueRead = 0; console.error('[swap-relay] tick failed'); }
    finally {
      running = false;
      if (nudgePending) wake();
    }
  }
  wake = () => {
    nudgePending = true;
    if (running || queued) return;
    queued = true;
    setImmediate(() => {
      queued = false;
      if (running) return; // The active tick will consume the nudge.
      nudgePending = false;
      void tick();
    });
  };
  void tick();
  setInterval(tick, 2500).unref();
}

module.exports = { enabled, workerReady, getStore, getRelayTron, startSwapRelayWorker, wakeSwapRelayWorker };
