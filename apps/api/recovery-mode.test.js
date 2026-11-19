const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.RECOVERY_PROXY_ONLY = 'true';
const app = require('./src/app');

test('recovery mode keeps health available but blocks stateful wallet endpoints', async () => {
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    const blocked = await fetch(`${base}/wallet`);
    assert.equal(blocked.status, 503);
    assert.deepEqual(await blocked.json(), { error: 'Service recovery in progress' });
  } finally {
    server.close();
  }
});
