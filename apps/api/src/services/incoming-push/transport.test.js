const test = require('node:test');
const assert = require('node:assert/strict');

test('a visible alert contains no wallet activity details; a receipt retry does not send again', async () => {
  const { deliver } = require('./transport');
  const ticket = { event_seq: '7', device_id: '1', tag: 'a'.repeat(24), token: 'ExpoPushToken[test_push]', locale: 'ru' };
  const calls = [];
  const repo = { ticket: async (job, id) => calls.push(['ticket', id]), finish: async (job, code) => calls.push(['finish', code]) };
  async function request(path, body) {
    calls.push([path, body]);
    if (path === 'send') return { data: [{ status: 'ok', id: 'receipt-id' }] };
    return { data: { 'receipt-id': { status: 'error', details: { error: 'DeviceNotRegistered' } } } };
  }
  await deliver(repo, ticket, request);
  assert.deepEqual(calls[0], ['send', {
    to: ticket.token, title: '4TEEN', body: 'Поступил перевод.', channelId: 'incoming-transfers',
    priority: 'high', ttl: 3600, collapseId: 'a'.repeat(24), tag: 'a'.repeat(24),
    data: { kind: 'incoming-transfer', id: 'a'.repeat(24) },
  }]);
  assert.deepEqual(calls[1], ['ticket', 'receipt-id']);
  await deliver(repo, { ...ticket, ticket: 'receipt-id' }, request);
  assert.deepEqual(calls.slice(2), [['getReceipts', { ids: ['receipt-id'] }], ['finish', 'DeviceNotRegistered']]);
});

test('missing push receipts are retried without a new send', async () => {
  const { deliver } = require('./transport');
  let retried = 0;
  await deliver({ retry: async () => { retried++; } }, { ticket: 'missing' }, async (path) => {
    assert.equal(path, 'getReceipts');
    return { data: {} };
  });
  assert.equal(retried, 1);
});
