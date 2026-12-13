const express = require('express');
const { timingSafeEqual, createHash } = require('node:crypto');
const { Trx } = require('tronweb');
const runtime = require('../services/swap-relay/runtime');

const capability = req => /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1];
const idValid = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const publicStatus = row => ({
  id: row.id, state: row.state, stage: row.stage, expiresAt: new Date(row.expires_at).getTime(), txId: row.swap_hash,
  stopRequested: row.stop_requested === true,
  paymentOutcome: row.payment_outcome,
  approvalOutcome: row.approval_outcome,
  // Older clients treat paymentAttempted as a reason to retain the card.
  // A settled nonpayment is the only safe exception to that guard.
  paymentAttempted: row.payment_attempted === true &&
    !(row.state !== 'pending' && ['absent', 'failed'].includes(row.payment_outcome)),
  ...(row.state === 'pending' && row.stage === 'swap' && row.swap_included === true ? { included: true } : {}),
  ...(row.payment_attempted ? { orderId: row.order_id, paymentTxId: row.payment_hash } : {}),
});
function authorized(envelope, proof, secret, version) {
  if (typeof proof !== 'string' || !/^(?:0x)?[a-f0-9]{130}$/i.test(proof)) return false;
  const digest = createHash('sha256').update(secret).digest('hex');
  const ids = ['payment', 'approval', 'swap'].map(step => envelope.steps[step]?.txID ?? '-');
  const { order } = envelope;
  const prefix = version === 1 ? ['4TEEN Swap Relay v1'] : ['4TEEN Operation Relay v2', envelope.kind,
    ...(envelope.kind === 'send_transfer' ? [envelope.intent.token, envelope.intent.recipient, envelope.intent.amountRaw] :
      envelope.intent ? [JSON.stringify(envelope.intent)] : [])];
  const message = [...prefix, envelope.id, digest, String(envelope.expiresAt), String(envelope.feeBudgetSun),
    String(envelope.burnBudgetSun ?? 0), String(envelope.paymentBurnSun ?? 0),
    ...(order ? [order.id, order.paymentAddress, order.amountSun, order.expiresAt, order.energy, order.bandwidth] : ['-']),
    ...ids, ...(version === 2 && envelope.rentalFallbackSun
      ? ['rentalFallbackSun:' + envelope.rentalFallbackSun] : [])].join('\n');
  const sender = Trx.verifyMessageV2(message, proof);
  return typeof sender === 'string' && sender.length === envelope.wallet.length &&
    timingSafeEqual(Buffer.from(sender), Buffer.from(envelope.wallet));
}

function createRouter(version) {
const router = express.Router();
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!runtime.enabled()) return res.status(503).json({ ok: false });
  return next();
});
router.get('/ready', (_req, res) => runtime.workerReady()
  ? res.json({ version, ...(version === 2 && { rentalFallback: true }) })
  : res.status(503).json({ ok: false }));
if (version === 2) {
  // Both planning endpoints run expensive RPCs. Bound in-flight calls, and
  // cap short bursts per origin without storing addresses beyond a minute.
  let inFlight = 0;
  const attempts = new Map();
  function planningGate(req, res, next) {
    const now = Date.now();
    for (const [key, record] of attempts) if (record.until <= now) attempts.delete(key);
    const forwarded = String(req.get('x-forwarded-for') ?? '').split(',').at(-1)?.trim();
    const key = forwarded && /^[\da-f:.]{3,45}$/i.test(forwarded) ? forwarded : req.ip;
    const record = attempts.get(key) ?? { count: 0, until: now + 60_000 };
    if (inFlight >= 24 || record.count >= 32 || (attempts.size >= 2048 && !attempts.has(key))) return res.sendStatus(429);
    inFlight++;
    record.count++;
    attempts.set(key, record);
    res.once('close', () => { inFlight--; });
    return next();
  }
  router.post('/swap-budget', planningGate, async (req, res) => {
    if (!runtime.workerReady()) return res.sendStatus(503);
    try {
      const { prepareSwapBudget } = require('../services/swap-relay/prepare-swap');
      return res.json(await prepareSwapBudget(req.body, { tron: runtime.getRelayTron(),
        reservations: wallet => runtime.getStore().reservations(wallet) }));
    } catch (error) {
      const status = [400, 409, 422].includes(error?.status) ? error.status : 503;
      return res.status(status).json({ ok: false });
    }
  });
  router.post('/prepare', planningGate, async (req, res) => {
    if (!runtime.workerReady()) return res.sendStatus(503);
    try {
      const { prepareOperation } = require('../services/swap-relay/prepare-send');
      const { quoteRelaySendRental, openRelaySendRental } = require('../services/gasstation/energyResale');
      const plan = await prepareOperation(req.body, { tron: runtime.getRelayTron(),
        reservations: wallet => runtime.getStore().reservations(wallet),
        quoteRental: quoteRelaySendRental, openRental: openRelaySendRental });
      return res.json({ plan });
    } catch (error) {
      const status = [400, 409, 422].includes(error?.status) ? error.status : 503;
      return res.status(status).json({ ok: false });
    }
  });
}
const status = row => ({ ...publicStatus(row), ...(version === 2 && { kind: row.kind ?? 'swap' }) });
router.post('/jobs', async (req, res) => {
  const secret = capability(req);
  if (!secret) return res.sendStatus(401);
  let envelope;
  try {
    const { validateEnvelope } = require('../services/swap-relay/validate');
    envelope = validateEnvelope(req.body?.envelope, Date.now(), { version });
    if (!idValid(envelope.id) || !authorized(envelope, req.body?.proof, secret, version)) return res.sendStatus(403);
  } catch { return res.sendStatus(400); }
  try {
    const row = await runtime.getStore().accept(envelope, secret);
    if (row?.state === 'pending') runtime.wakeSwapRelayWorker();
    return row ? res.status(202).json(status(row)) : res.sendStatus(409);
  } catch { return res.sendStatus(503); }
});
async function read(req, res, action) {
  const secret = capability(req);
  if (!secret || !idValid(req.params.id)) return res.sendStatus(401);
  try {
    const store = runtime.getStore();
    if (version === 1 && action === 'cancel') {
      const existing = await store.status(req.params.id, secret);
      if (!existing || (existing.kind ?? 'swap') !== 'swap') return res.sendStatus(404);
    }
    const row = await store[action](req.params.id, secret);
    return row && (version !== 1 || (row.kind ?? 'swap') === 'swap') ? res.json(status(row)) : res.sendStatus(404);
  } catch { return res.sendStatus(503); }
}
router.get('/jobs/:id', (req, res) => read(req, res, 'status'));
router.delete('/jobs/:id', (req, res) => read(req, res, 'cancel'));
return router;
}
module.exports = createRouter(1);
module.exports.operationRouter = createRouter(2);
