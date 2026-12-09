const { TronWeb } = require('tronweb');
const env = require('../../config/env');

const selector = signature => TronWeb.sha3(signature).slice(2, 10);
const methods = {
  send_transfer: [null, selector('transfer(address,uint256)')],
  swap: ['TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4', selector('execute(bytes,bytes[],uint256)')],
  direct_buy: [env.FOURTEEN_TOKEN_CONTRACT, selector('buyTokens()')],
  ambassador_registration: [env.FOURTEEN_CONTROLLER_CONTRACT, selector('registerAsAmbassador(bytes32,bytes32)')],
  ambassador_withdraw: [env.FOURTEEN_CONTROLLER_CONTRACT, selector('withdrawRewards()')],
  liquidity_execute: ['TWfUee6qFV91t7KbFdYLEfpi8nprUaJ7dc', selector('bootstrapAndExecute()')],
};
const isOutgoingPurpose = value => typeof value === 'string' && Object.hasOwn(methods, value);
const txHash = /^[a-f\d]{64}$/;
const finalFailure = new Set([
  'FAILED', 'REVERT', 'BAD_JUMP_DESTINATION', 'OUT_OF_MEMORY', 'PRECOMPILED_CONTRACT',
  'STACK_TOO_SMALL', 'STACK_TOO_LARGE', 'ILLEGAL_OPERATION', 'STACK_OVERFLOW',
  'OUT_OF_ENERGY', 'OUT_OF_TIME', 'JVM_STACK_OVER_FLOW', 'UNKNOWN', 'TRANSFER_FAILED', 'INVALID_CODE',
]);

function normalize(value) {
  if (typeof value !== 'string') return null;
  try {
    const address = /^41[a-f\d]{40}$/i.test(value) ? TronWeb.address.fromHex(value) : value;
    return TronWeb.isAddress(address) ? address : null;
  } catch { return null; }
}

function classifyOutgoingReceipt(watch, tx, info, now = Date.now()) {
  const { wallet, tx_id: hash, purpose, start_ms: startMs } = watch;
  if (!isOutgoingPurpose(purpose) || !txHash.test(hash) || tx?.txID?.toLowerCase() !== hash ||
      info?.id?.toLowerCase() !== hash || !Number.isSafeInteger(info.blockNumber) || info.blockNumber <= 0) return null;
  const timestamp = info.blockTimeStamp;
  if (!Number.isSafeInteger(timestamp) || !Number.isSafeInteger(Number(startMs)) ||
      timestamp < Number(startMs) || timestamp > now + 30_000) return null;
  const contracts = tx.raw_data?.contract;
  const c = contracts?.length === 1 ? contracts[0] : null;
  const args = c?.parameter?.value;
  if (!args || normalize(args.owner_address) !== wallet) return null;
  const native = purpose === 'send_transfer' && c.type === 'TransferContract';
  if (native) {
    const to = normalize(args.to_address);
    if (!to || to === normalize(env.OUTGOING_PUSH_RENTAL_ADDRESS) ||
        !Number.isSafeInteger(args.amount) || args.amount <= 0) return null;
  } else {
    const [expectedAddress, expectedMethod] = methods[purpose];
    const address = normalize(args.contract_address);
    if (c.type !== 'TriggerSmartContract' || !address || (expectedAddress && address !== expectedAddress) ||
        (purpose !== 'send_transfer' && !expectedAddress) ||
        typeof args.data !== 'string' || args.data.replace(/^0x/i, '').slice(0, 8).toLowerCase() !== expectedMethod) return null;
  }
  const outcome = info.result === 'FAILED' ? 'FAILED' : info.receipt?.result || (native ? tx.ret?.[0]?.contractRet : null);
  if (outcome !== 'SUCCESS' && !finalFailure.has(outcome)) return null;
  return { key: hash, purpose, type: outcome === 'SUCCESS' ? 'success' : 'error', timestamp };
}

module.exports = { classifyOutgoingReceipt, isOutgoingPurpose };
