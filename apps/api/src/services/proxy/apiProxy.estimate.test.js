const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load(responses) {
  const calls = [];
  const module = { exports: {} };
  const source = fs.readFileSync(require.resolve('./apiProxy'), 'utf8');
  vm.runInNewContext(source, {
    module, exports: module.exports, require: () => ({ TRON_FULL_HOST: 'https://node.example' }),
    fetch: async (url, options) => {
      calls.push({ path: new URL(url).pathname, body: JSON.parse(options.body || '{}') });
      const item = responses.shift();
      return { ok: item.status < 400, status: item.status,
        headers: { get: () => 'application/json' }, text: async () => JSON.stringify(item.body) };
    },
    URL, AbortController, setTimeout, clearTimeout, Date, Buffer,
  });
  return { api: module.exports, calls };
}

test('unsupported estimateEnergy uses a successful constant call for the same unsigned request', async () => {
  const h = load([
    { status: 200, body: { result: { result: false }, message: 'this node does not support estimate energy' } },
    { status: 200, body: { result: { result: true }, energy_used: 38523, energy_penalty: 0 } },
  ]);
  const body = JSON.stringify({ owner_address: 'owner', contract_address: 'contract', data: 'transfer-data' });
  const result = await h.api.proxyRequest({ provider: 'trongrid', path: '/wallet/estimateenergy', method: 'POST', body });
  assert.equal(JSON.parse(result.body).energy_required, 38523);
  assert.deepEqual(h.calls.map(call => call.path), ['/wallet/estimateenergy', '/wallet/triggerconstantcontract']);
  assert.deepEqual(h.calls.map(call => call.body), [JSON.parse(body), JSON.parse(body)]);
});

test('real TronGrid hex-encoded unsupported response activates the verified fallback', async () => {
  const h = load([
    { status: 200, body: { result: { code: 'CONTRACT_VALIDATE_ERROR',
      message: '74686973206e6f646520646f6573206e6f7420737570706f727420657374696d61746520656e65726779' } } },
    { status: 200, body: { result: { result: true }, energy_used: 38523 } },
  ]);
  const result = await h.api.proxyRequest({ provider: 'trongrid', path: '/wallet/estimateenergy', method: 'POST', body: '{}' });
  assert.equal(JSON.parse(result.body).energy_required, 38523);
});

test('failed constant simulation never invents an Energy estimate', async () => {
  const h = load([
    { status: 200, body: { result: { result: false }, message: 'this node does not support estimate energy' } },
    { status: 200, body: { result: { result: false }, energy_used: 0 } },
  ]);
  await assert.rejects(h.api.proxyRequest({ provider: 'trongrid', path: '/wallet/estimateenergy', method: 'POST', body: '{}' }), /Energy/);
});
