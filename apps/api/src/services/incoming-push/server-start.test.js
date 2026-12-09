const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

test('the web process starts the push worker after it starts listening, without a clock dyno', () => {
  const calls = [];
  let onListening;
  const dependencies = {
    dotenv: { config() {} },
    './src/app': { listen(port, ready) { assert.equal(port, 3000); onListening = ready; } },
    './src/config/env': { PORT: 3000 },
    './src/services/ops/monitor': { startOpsMonitor() { calls.push('ops'); } },
    './src/services/incoming-push/runtime': { startIncomingPushWorker() { calls.push('push'); } },
  };
  runInNewContext(readFileSync(path.resolve(__dirname, '../../../server.js'), 'utf8'), {
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
    console: { log() {} },
  });
  assert.deepEqual(calls, []);
  onListening();
  assert.deepEqual(calls, ['ops', 'push']);
});
