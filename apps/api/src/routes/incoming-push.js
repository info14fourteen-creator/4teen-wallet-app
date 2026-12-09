const express = require('express');
const { repo, enabled } = require('../services/incoming-push/runtime');
const router = express.Router();
const secret = req => /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1];

router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  // Revoking an existing subscription must work during a disabled rollout.
  if (!enabled() && req.method !== 'DELETE') return res.status(503).json({ ok: false });
  next();
});
function handle(run) {
  return async (req, res) => {
    try { return await run(req, res); } catch (error) {
      const badInput = error.status === 400;
      return res.status(badInput ? 400 : 503).json({ ok: false });
    }
  };
}
router.post('/challenge', handle(async (req, res) => {
  if (!secret(req)) return res.status(401).json({ ok: false });
  const challenge = await repo.challenge({ ...req.body, secret: secret(req) });
  return res.json(challenge);
}));
router.post('/register', handle(async (req, res) => {
  if (!secret(req)) return res.status(401).json({ ok: false });
  const ok = await repo.register({ ...req.body, secret: secret(req) });
  return res.status(ok ? 200 : 401).json({ ok });
}));
router.post('/feed', handle(async (req, res) => {
  const auth = secret(req);
  if (!auth) return res.status(401).json({ ok: false });
  const events = await repo.feed(req.body?.wallet, auth, req.body?.after);
  if (!events) return res.status(401).json({ ok: false });
  await repo.touch(req.body.wallet, auth);
  return res.json({ events });
}));
router.delete('/subscription', handle(async (req, res) => {
  const auth = secret(req);
  if (!auth) return res.status(401).json({ ok: false });
  await repo.revoke(req.body?.wallet, auth);
  return res.sendStatus(204);
}));
module.exports = router;
