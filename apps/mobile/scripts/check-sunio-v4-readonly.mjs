import assert from 'node:assert/strict';
import { TronWeb } from 'tronweb';
import { buildUniversalCall, simulateSwapCall, simulationSucceeded, validateRoute } from '../src/services/swap/universal-route.ts';
import { SUNIO_UNIVERSAL_ROUTER_ADDRESS } from '../src/services/swap/disclosure.ts';

const owner = process.argv[2];
assert.ok(owner && TronWeb.isAddress(owner), 'Pass a public TRON address with a TRX balance.');
const tron = new TronWeb({ fullHost: 'https://api.4teen.me/trongrid' });
const trx = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
for (const [from, to, amount] of [[trx, usdt, '1000000'], [usdt, trx, '10000000']]) {
  const params = new URLSearchParams({
    fromToken: from, toToken: to, amountIn: amount, typeList: 'SUNSWAP_V4', includeUnverifiedV4Hook: 'false',
  });
  const response = await fetch(`https://rot.endjgfsv.link/swap/routerUniversal?${params}`);
  const json = await response.json();
  const raw = json.data.find(route => route.poolVersions.length === 1);
  const route = validateRoute(raw, from, to, amount);
  const call = buildUniversalCall(route, 50n, Math.floor(Date.now() / 1000) + 300);
  const result = await simulateSwapCall(tron, owner, { ...call, contractAddress: SUNIO_UNIVERSAL_ROUTER_ADDRESS });
  console.log({ pair: route.symbols.join(' → '), pools: route.poolVersions, outputRaw: route.amountOutRaw,
    simulated: simulationSucceeded(result), energy: result.energy_used, bytes: result.transaction?.raw_data_hex?.length / 2,
    ret: result.transaction?.ret, constantResult: result.constant_result?.map(value => value.slice(0, 24)),
    error: result.result?.message ? Buffer.from(result.result.message, 'hex').toString('utf8') : undefined });
  if (from === trx) assert.equal(simulationSucceeded(result), true, 'Native-TRX V4 simulation failed.');
}
