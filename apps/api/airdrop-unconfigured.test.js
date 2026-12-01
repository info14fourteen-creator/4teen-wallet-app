const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.RECOVERY_PROXY_ONLY = 'false';
process.env.TELEGRAM_BOT_TOKEN = '';
const app = require('./src/app');

test('unconfigured Telegram airdrop rejects new sessions before accepting a claim', async () => {
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/airdrop/telegram/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ walletAddress: 'TSbK3B9cgkVEYtipqZzeE9trChd8QmZkqp' })
    });
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.ok, false);
  } finally {
    server.close();
  }
});
