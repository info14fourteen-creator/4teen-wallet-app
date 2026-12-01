const { TronWeb } = require('tronweb');

function requireAirdropSigner({ controlWallet, privateKey }) {
  const key = String(privateKey || '').trim().replace(/^0x/i, '');
  let signerAddress = null;
  if (/^[0-9a-fA-F]{64}$/.test(key)) {
    try {
      signerAddress = TronWeb.address.fromPrivateKey(key);
    } catch (_) {}
  }

  if (!signerAddress || signerAddress !== String(controlWallet || '').trim()) {
    const error = new Error('Airdrop control wallet signer is not configured');
    error.status = 503;
    throw error;
  }

  return signerAddress;
}

module.exports = { requireAirdropSigner };
