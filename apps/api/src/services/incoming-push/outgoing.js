const { TronWeb } = require('tronweb');
const env = require('../../config/env');

const selector = signature => TronWeb.sha3(signature).slice(2, 10);
const methods = {
  send_transfer: [null, selector('transfer(address,uint256)')],
  swap: ['TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4', selector('execute(bytes,bytes[],uint256)')],
  direct_buy: [env.FOURTEEN_TOKEN_CONTRACT, selector('buyTokens()')],
  ambassador_registration: [env.FOURTEEN_CONTROLLER_CONTRACT, selector('registerAsAmbassador(bytes32,bytes32)')],
  ambassador_withdraw: [env.FOURTEEN_CONTROLLER_CONTRACT, selector('withdrawRewards()')],
  liquidity_execute: [env.LIQUIDITY_V2_BOOTSTRAPPER_CONTRACT, selector('bootstrapAndExecute()')],
};
const isOutgoingPurpose = value => typeof value === 'string' && Object.hasOwn(methods, value);
const txHash = /^[a-f\d]{64}$/;
const verifiedSendTokens = new Set(['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', env.FOURTEEN_TOKEN_CONTRACT]);
const transferTopic = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const hexString = value => typeof value === 'string' ? value.toLowerCase().replace(/^0x/, '') : '';
const finalFailure = new Set([
  'FAILED', 'REVERT', 'BAD_JUMP_DESTINATION', 'OUT_OF_MEMORY', 'PRECOMPILED_CONTRACT',
  'STACK_TOO_SMALL', 'STACK_TOO_LARGE', 'ILLEGAL_OPERATION', 'STACK_OVERFLOW',
  'OUT_OF_ENERGY', 'OUT_OF_TIME', 'JVM_STACK_OVER_FLOW', 'TRANSFER_FAILED', 'INVALID_CODE',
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
  if (!isOutgoingPurpose(purpose) || typeof hash !== 'string' || hash.length !== 64 || !txHash.test(hash) ||
      typeof tx?.txID !== 'string' || tx.txID.toLowerCase() !== hash ||
      typeof info?.id !== 'string' || info.id.toLowerCase() !== hash ||
      !Number.isSafeInteger(info.blockNumber) || info.blockNumber <= 0) return null;
  const timestamp = info.blockTimeStamp;
  if (!Number.isSafeInteger(timestamp) || !Number.isSafeInteger(Number(startMs)) ||
      timestamp < Number(startMs) || timestamp > now + 30_000) return null;
  const contracts = tx.raw_data?.contract;
  const c = Array.isArray(contracts) && contracts.length === 1 ? contracts[0] : null;
  const args = c?.parameter?.value;
  if (!args || normalize(args.owner_address) !== wallet) return null;
  const native = purpose === 'send_transfer' && c.type === 'TransferContract';
  let tokenSend = null;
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
    if (purpose === 'direct_buy' && (hexString(args.data) !== expectedMethod ||
        !Number.isSafeInteger(args.call_value) || args.call_value <= 0 ||
        (args.call_token_value ?? 0) !== 0 || (args.token_id ?? 0) !== 0)) return null;
    if (purpose === 'send_transfer') {
      const encoded = hexString(args.data);
      if (!verifiedSendTokens.has(address) || !/^[a-f0-9]{136}$/.test(encoded) ||
          !/^0{24}/.test(encoded.slice(8)) || BigInt('0x' + encoded.slice(72)) === 0n) return null;
      tokenSend = {
        address: TronWeb.address.toHex(address).toLowerCase().slice(2),
        owner: TronWeb.address.toHex(wallet).toLowerCase().slice(2).padStart(64, '0'),
        to: encoded.slice(8, 72),
        amount: encoded.slice(72),
      };
    }
  }
  const outcome = info.result === 'FAILED' ? 'FAILED' : info.receipt?.result || (native ? tx.ret?.[0]?.contractRet : null);
  if (outcome !== 'SUCCESS' && !finalFailure.has(outcome)) return null;
  if (outcome === 'SUCCESS' && tokenSend) {
    // A successful TVM call is not enough: a token may return false or do nothing.
    const moved = Array.isArray(info.log) && info.log.some(entry =>
      hexString(entry?.address).replace(/^41(?=[a-f0-9]{40}$)/, '') === tokenSend.address &&
      Array.isArray(entry?.topics) && entry.topics.length === 3 &&
      hexString(entry.topics[0]) === transferTopic && hexString(entry.topics[1]) === tokenSend.owner &&
      hexString(entry.topics[2]) === tokenSend.to && hexString(entry.data) === tokenSend.amount);
    if (!moved) return null;
  }
  return { key: hash, purpose, type: outcome === 'SUCCESS' ? 'success' : 'error', timestamp };
}

module.exports = { classifyOutgoingReceipt, isOutgoingPurpose };
