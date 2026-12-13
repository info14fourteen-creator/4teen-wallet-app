const { TronWeb } = require('tronweb');
const env = require('../../config/env');

const selector = signature => TronWeb.sha3(signature).slice(2, 10);
const methods = new Map([
  ['direct_buy', [() => env.FOURTEEN_TOKEN_CONTRACT, selector('buyTokens()')]],
  ['ambassador_registration', [() => env.FOURTEEN_CONTROLLER_CONTRACT, selector('registerAsAmbassador(bytes32,bytes32)')]],
  ['ambassador_withdraw', [() => env.FOURTEEN_CONTROLLER_CONTRACT, selector('withdrawRewards()')]],
  ['liquidity_execute', [() => env.LIQUIDITY_V2_BOOTSTRAPPER_CONTRACT, selector('bootstrapAndExecute()')]],
]);

function isRelayContractKind(kind) {
  return methods.has(kind);
}

function invalidIntent() {
  throw Object.assign(new Error('Invalid relay contract intent'), { status: 400 });
}

function parseContractIntent(kind, intent) {
  if (!isRelayContractKind(kind) || !intent || typeof intent !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(intent))) invalidIntent();
  const keys = Reflect.ownKeys(intent);
  const key = kind === 'direct_buy' ? 'callValueSun' : kind === 'ambassador_registration' ? 'slugHash' : null;
  if (key === null) {
    if (keys.length !== 0) invalidIntent();
    return {};
  }
  if (keys.length !== 1 || keys[0] !== key) invalidIntent();
  const field = Object.getOwnPropertyDescriptor(intent, key);
  if (!field || !Object.hasOwn(field, 'value')) invalidIntent();
  const value = field.value;
  if (kind === 'direct_buy') {
    if (!Number.isSafeInteger(value) || value <= 0) invalidIntent();
    return { callValueSun: value };
  }
  if (typeof value !== 'string' || value.length !== 64 || !/^[a-f0-9]{64}$/.test(value)) invalidIntent();
  return { slugHash: value };
}

function getRelayContractCall(kind, normalizedIntent) {
  const intent = parseContractIntent(kind, normalizedIntent);
  const [readTarget, method] = methods.get(kind);
  const target = readTarget();
  if (typeof target !== 'string' || !TronWeb.isAddress(target)) throw new Error('Invalid relay contract configuration');
  const hex = TronWeb.address.toHex(target).toLowerCase();
  if (!/^41[0-9a-f]{40}$/.test(hex) || hex === '41' + '00'.repeat(20)) {
    throw new Error('Invalid relay contract configuration');
  }
  return {
    contract: TronWeb.address.fromHex(hex),
    // The existing registration flow always signs a zero metadata hash.
    data: kind === 'ambassador_registration' ? method + intent.slugHash + '00'.repeat(32) : method,
    callValue: kind === 'direct_buy' ? intent.callValueSun : 0,
  };
}

module.exports = { parseContractIntent, isRelayContractKind, getRelayContractCall };
