const { tronWeb } = require('./client');

function toBase58Address(value) {
  if (!value) return '';

  try {
    return tronWeb.address.fromHex(String(value));
  } catch (_) {
    return '';
  }
}

async function readTrxPayment(txid, { brokerVerifiesInclusion = false } = {}) {
  const tx = await tronWeb.trx.getTransaction(txid);
  const info = brokerVerifiesInclusion ? null : await tronWeb.trx.getTransactionInfo(txid).catch(() => null);
  const contract = tx?.raw_data?.contract?.[0];
  const value = contract?.parameter?.value || {};

  if (contract?.type !== 'TransferContract') {
    throw new Error('Payment transaction is not a TRX transfer');
  }

  if (info?.receipt?.result && info.receipt.result !== 'SUCCESS' ||
      tx?.ret?.[0]?.contractRet && tx.ret[0].contractRet !== 'SUCCESS') {
    throw new Error('Payment transaction was not successful');
  }

  const owner = toBase58Address(value.owner_address);
  const recipient = toBase58Address(value.to_address);
  const amountSun = String(value.amount || '0');

  if (!owner || !recipient || !/^\d+$/.test(amountSun) ||
      (brokerVerifiesInclusion && (String(tx.txID || '').toLowerCase() !== txid || tx.raw_data.contract.length !== 1 ||
        (typeof value.amount === 'number' && !Number.isSafeInteger(value.amount))))) {
    throw new Error('Payment transaction is invalid');
  }

  return {
    txid,
    owner,
    recipient,
    amountSun
  };
}

module.exports = {
  readTrxPayment,
  toBase58Address
};
