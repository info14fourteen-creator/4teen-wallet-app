const USDT = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const ABI_TRUE = '0'.repeat(63) + '1';
const ABI_ZERO = '0'.repeat(64);

function canMeasureTokenTransfer(output, { contract_address: contract, data }) {
  if (!Array.isArray(output) || output.length !== 1 || typeof output[0] !== 'string') return false;
  const word = output[0].replace(/^0x/i, '').toLowerCase();
  // A full-zero word is observable on successful mainnet USDT transfer
  // receipts. Accept it for sizing this exact contract/method only; the
  // receipt path still requires a matching on-chain Transfer event.
  return word === '' || word === ABI_TRUE ||
    (word === ABI_ZERO && typeof contract === 'string' && contract.toLowerCase() === USDT &&
      /^a9059cbb[0-9a-f]{128}$/i.test(data ?? ''));
}

function readTransferSimulation(result, call) {
  const ret = result?.transaction?.ret;
  const entry = ret?.[0];
  const energy = result?.energy_used;
  const penalty = result?.energy_penalty ?? 0;
  return result?.result?.result === true && !result.result.message &&
    (result.result.code === undefined || result.result.code === 'SUCCESS') &&
    Array.isArray(ret) && ret.length === 1 && entry && typeof entry === 'object' && !Array.isArray(entry) &&
    (entry.ret === undefined || ['SUCESS', 'SUCCESS'].includes(entry.ret)) &&
    (entry.contractRet === undefined || entry.contractRet === 'SUCCESS') &&
    Number.isSafeInteger(energy) && energy > 0 && Number.isSafeInteger(penalty) && penalty >= 0 && penalty <= energy &&
    canMeasureTokenTransfer(result.constant_result, call) ? energy : null;
}

module.exports = { readTransferSimulation };
