const express = require('express');
const { timingSafeEqual, createHash } = require('node:crypto');
const { Trx } = require('tronweb');
const runtime = require('../services/swap-relay/runtime');
const router = express.Router();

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
function authorized(envelope, proof, secret) {
  if (typeof proof !== 'string' || !/^(?:0x)?[a-f0-9]{130}$/i.test(proof)) return false;
  const digest = createHash('sha256').update(secret).digest('hex');
  const ids = ['payment', 'approval', 'swap'].map(step => envelope.steps[step]?.txID ?? '-');
  const { order } = envelope;
  const message = ['4TEEN Swap Relay v1', envelope.id, digest, String(envelope.expiresAt), String(envelope.feeBudgetSun),
    String(envelope.burnBudgetSun ?? 0), String(envelope.paymentBurnSun ?? 0),
    ...(order ? [order.id, order.paymentAddress, order.amountSun, order.expiresAt, order.energy, order.bandwidth] : ['-']),
    ...ids].join('\n');
  const sender = Trx.verifyMessageV2(message, proof);
  return typeof sender === 'string' && sender.length === envelope.wallet.length &&
    timingSafeEqual(Buffer.from(sender), Buffer.from(envelope.wallet));
}

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!runtime.enabled()) return res.status(503).json({ ok: false });
  return next();
});
router.get('/ready', (_req, res) => runtime.workerReady() ? res.json({ version: 1 }) : res.status(503).json({ ok: false }));
router.post('/jobs', async (req, res) => {
  const secret = capability(req);
  if (!secret) return res.sendStatus(401);
  let envelope;
  try {
    const { validateEnvelope } = require('../services/swap-relay/validate');
    envelope = validateEnvelope(req.body?.envelope, Date.now());
    if (!idValid(envelope.id) || !authorized(envelope, req.body?.proof, secret)) return res.sendStatus(403);
  } catch { return res.sendStatus(400); }
  try {
    const row = await runtime.getStore().accept(envelope, secret);
    return row ? res.status(202).json(publicStatus(row)) : res.sendStatus(409);
  } catch { return res.sendStatus(503); }
});
async function read(req, res, action) {
  const secret = capability(req);
  if (!secret || !idValid(req.params.id)) return res.sendStatus(401);
  try {
    const row = await runtime.getStore()[action](req.params.id, secret);
    return row ? res.json(publicStatus(row)) : res.sendStatus(404);
  } catch { return res.sendStatus(503); }
}
router.get('/jobs/:id', (req, res) => read(req, res, 'status'));
router.delete('/jobs/:id', (req, res) => read(req, res, 'cancel'));
module.exports = router;
