const { TronWeb, providers } = require('tronweb');
const env = require('../../config/env');
const { pool } = require('../../db/pool');
const { createCodec, createStore } = require('./storage');
const { makeChain } = require('./chain');
const { advance } = require('./worker');
const rental = require('../tronixRent/client');

const enabled = () => process.env.WALLET_SWAP_RELAY_ENABLED === 'true' && Boolean(env.DATABASE_URL) &&
  /^[a-f0-9]{64}$/i.test(process.env.WALLET_SWAP_RELAY_KEY ?? '');
let store;
let lastQueueRead = 0;
let started = false;
const workerReady = () => lastQueueRead > 0 && Date.now() - lastQueueRead < 60_000;
function getStore() {
  if (!enabled()) throw new Error('Swap relay disabled');
  return store ??= createStore(pool, createCodec(process.env.WALLET_SWAP_RELAY_KEY), {
    outgoingPush: () => env.INCOMING_PUSH_ENABLED === 'true' && env.OUTGOING_PUSH_ENABLED === 'true',
  });
}

function startSwapRelayWorker() {
  if (!enabled() || started) return;
  const rpcKey = env.TRONGRID_API_KEY || env.TRONGRID_API_KEY_1 || env.TRONGRID_API_KEY_2 || env.TRONGRID_API_KEY_3;
  const http = new providers.HttpProvider(env.TRON_FULL_HOST, 3500);
  const tron = new TronWeb({ fullNode: http, solidityNode: http, eventServer: http,
    headers: rpcKey ? { 'TRON-PRO-API-KEY': rpcKey } : undefined });
  const chain = makeChain(tron, {
    readOrder: (id, ready) => rental.getEnergyOrder(id, { walletExecution: ready, timeoutMs: 3800 }),
    registerPayment: (orderId, paymentTxHash) => rental.submitEnergyOrderPayment({
      orderId, paymentTxHash, walletAdvanceRecoveryVersion: 1,
    }, { timeoutMs: 4000, retryRateLimit: false }),
  });
  const db = getStore();
  started = true;
  let running = false;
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
        await Promise.allSettled(ids.slice(i, i + 4).map(id => db.withJob(id, async (job, journal, claim, row) => {
          if (!job) {
            const step = journal[row.stage];
            if (!step) return { state: 'expired', stage: row.stage };
            let timestamp;
            const observed = await chain.receipt({ txID: step.hash,
              raw_data: { contract: [{ type: row.stage === 'payment' ? 'TransferContract' : 'TriggerSmartContract' }] } },
            step, time => { timestamp = time; });
            if (observed === 'solid-success') return { state: row.stage === 'swap' ? 'confirmed' : 'expired', stage: row.stage, timestamp };
            if (observed === 'solid-failed') return { state: 'failed', stage: row.stage, timestamp };
            if (observed === 'absent') return { state: 'expired', stage: row.stage };
            return { state: 'pending', stage: row.stage, included: row.stage === 'swap' && observed === 'included-success' };
          }
          let timestamp;
          const outcome = await advance(job, journal, { now: Date.now,
            receipt: (tx, proof) => chain.receipt(tx, proof, time => {
              if (tx.txID === job.steps.swap.txID) timestamp = time;
            }),
            readiness: (stage, tx) => chain.readiness(job, stage, tx),
            claimDispatch: claim, submit: (_stage, tx) => chain.submit(tx) });
          return { ...outcome, timestamp };
        })));
      }
    } catch { lastQueueRead = 0; console.error('[swap-relay] tick failed'); } finally { running = false; }
  }
  void tick();
  setInterval(tick, 2500).unref();
}

module.exports = { enabled, workerReady, getStore, startSwapRelayWorker };
