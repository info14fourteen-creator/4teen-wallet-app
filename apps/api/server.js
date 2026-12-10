require('dotenv').config();

const app = require('./src/app');
const env = require('./src/config/env');
const { startOpsMonitor } = require('./src/services/ops/monitor');
const { startIncomingPushWorker } = require('./src/services/incoming-push/runtime');
const { startSwapRelayWorker } = require('./src/services/swap-relay/runtime');

app.listen(env.PORT, () => {
  console.log(`4TEEN wallet API listening on port ${env.PORT}`);
  startOpsMonitor();
  startIncomingPushWorker();
  startSwapRelayWorker();
});
