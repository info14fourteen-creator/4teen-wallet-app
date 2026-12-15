import { TronWeb, Trx, utils, type Types } from 'tronweb';
import { signedTransactionBandwidth } from '../wallet/tron-fee.ts';
import type { ContractRelayIntent, ContractRelayKind, ContractRelayOperation } from '../wallet/contract-relay-planner';
import { SUNIO_UNIVERSAL_ROUTER_ADDRESS } from './disclosure.ts';
import { MAX_SWAP_BANDWIDTH, PERMIT2_ADDRESS, PERMIT2_TYPES, preparePermit, UNIVERSAL_SWAP_SELECTOR } from './universal-route.ts';

const MIN_VALIDITY_MS = 15_000;
const MAX_VALIDITY_MS = 8 * 60 * 1000;
const APPROVE = 'approve(address,uint256)';
const TRANSFER = 'transfer(address,uint256)';
export type TokenSendIntent = { token: string; recipient: string; amountRaw: string };

export type RelayContractCall = {
  contractAddress: string;
  functionSelector: string;
  parameters: readonly { type: string; value: unknown }[];
  callValue: number;
  feeLimitSun: number;
  maxBandwidth?: number;
};

export type RelayOrder = {
  id: string;
  paymentAddress: string;
  amountSun: number;
  /** Last time the rental quote may be paid, in Unix milliseconds. */
  expiresAt: number;
  energy: number;
  bandwidth: number;
};

export type RelayEnvelope = {
  kind?: 'swap' | 'send_transfer' | ContractRelayKind;
  intent?: TokenSendIntent | ContractRelayIntent;
  id: string;
  wallet: string;
  expiresAt: number;
  order: RelayOrder | null;
  feeBudgetSun: number;
  burnBudgetSun?: number;
  paymentBurnSun?: number;
  rentalFallbackSun?: number;
  steps: { payment?: Types.SignedTransaction; approval?: Types.SignedTransaction; swap: Types.SignedTransaction };
};

export type PrepareRelayEnvelopeInput = {
  id: string;
  owner: string;
  tron: Pick<TronWeb, 'transactionBuilder'>;
  /** Maximum approved time, in Unix milliseconds. */
  expiresAt: number;
  order: RelayOrder | null;
  /** Defaults to true if there is an order. Relay v1 requires order and payment to be paired. */
  paymentRequired?: boolean;
  /** Cumulative approved cap, including rental principal and excluding swap principal. */
  feeBudgetSun: number;
  bandwidthPriceSun: number;
  paymentMaxBandwidth?: number;
  /** Allow local expiry extension for approval and swap only, never for payment. */
  extendExecutionExpiry?: boolean;
  approval?: RelayContractCall;
  swap: RelayContractCall;
  transfer?: TokenSendIntent;
  minValidityMs?: number;
  /** Called after measuring the exact package and before signing any transaction. */
  verifyFunding?: (maximumCostSun: number) => Promise<void>;
  withApprovedSigning: <T>(action: (revision: number) => T) => Promise<Awaited<T>>;
  sign: (unsigned: Types.Transaction) => Types.SignedTransaction | Promise<Types.SignedTransaction>;
};

type Step = keyof RelayEnvelope['steps'];
type CheckedCall = {
  feeLimit: number;
  maxBandwidth: number;
  callValue: number;
  contractAddress: string;
  functionSelector: string;
  data: string;
};

const integer = (n: unknown, minimum = 0): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= minimum;
const addr = (value: unknown) => typeof value === 'string' && TronWeb.isAddress(value)
  ? TronWeb.address.toHex(value).toLowerCase() : '';
const isHex = (value: unknown, digits: number) =>
  typeof value === 'string' && value.length === digits && /^[0-9a-f]+$/i.test(value);
const unsignedInteger = (value: unknown) => {
  if (!(typeof value === 'bigint' || integer(value) || typeof value === 'string' && /^\d{1,78}$/.test(value))) return -1n;
  return BigInt(value);
};

function checkCall(call: RelayContractCall, stage: 'approval' | 'swap', transfer?: TokenSendIntent,
  exactContractOperation = false): CheckedCall {
  const contract = addr(call.contractAddress);
  const maxBandwidth = call.maxBandwidth ?? MAX_SWAP_BANDWIDTH;
  if (!contract || !integer(call.feeLimitSun, 1) || !integer(call.callValue) ||
      !integer(maxBandwidth, 1) || maxBandwidth > MAX_SWAP_BANDWIDTH) throw new Error('Invalid relay call limits.');
  const args = call.parameters;
  if (!Array.isArray(args)) throw new Error('Invalid relay call parameters.');
  const types = args.map(p => p.type).join(',');
  if (transfer) {
    if (call.functionSelector !== TRANSFER || types !== 'address,uint256' || call.callValue !== 0 ||
        contract !== addr(transfer.token) || !addr(transfer.recipient) || addr(args[0].value) !== addr(transfer.recipient) ||
        !/^[1-9]\d{0,77}$/.test(transfer.amountRaw) || BigInt(transfer.amountRaw) >= 2n ** 256n ||
        unsignedInteger(args[1].value) !== BigInt(transfer.amountRaw) ||
        [addr(PERMIT2_ADDRESS), addr(SUNIO_UNIVERSAL_ROUTER_ADDRESS)].includes(contract))
      throw new Error('Invalid relay token transfer.');
  } else if (stage === 'approval') {
    if (call.functionSelector !== APPROVE || call.callValue !== 0 || types !== 'address,uint256' ||
        addr(args[0].value) !== addr(PERMIT2_ADDRESS) || unsignedInteger(args[1].value) <= 0n) {
      throw new Error('Invalid relay token approval.');
    }
  } else if (!exactContractOperation && (contract !== addr(SUNIO_UNIVERSAL_ROUTER_ADDRESS) ||
      call.functionSelector !== UNIVERSAL_SWAP_SELECTOR || types !== 'bytes,bytes[],uint256')) {
    throw new Error('Invalid relay swap call.');
  }
  const parameter = utils.abi.encodeParams(args.map(p => p.type), args.map(p =>
    p.type === 'address' ? '0x' + addr(p.value).slice(2) : p.value));
  const data = TronWeb.sha3(call.functionSelector).slice(2, 10) + parameter.slice(2);
  return { feeLimit: call.feeLimitSun, maxBandwidth, callValue: call.callValue,
    functionSelector: call.functionSelector, contractAddress: contract, data: data.toLowerCase() };
}

function checkPermit(swap: RelayContractCall, owner: string, routerDeadline: bigint) {
  const commands = swap.parameters[0].value;
  const inputs = swap.parameters[1].value;
  if (typeof commands !== 'string' || !/^0x(?:[a-f\d]{2})+$/i.test(commands) ||
      !Array.isArray(inputs)) throw new Error('Invalid relay swap commands.');
  const ops = commands.slice(2).toLowerCase().match(/../g)!;
  if (ops.length !== inputs.length) throw new Error('Invalid relay swap commands.');
  const permits = ops.filter(op => (Number.parseInt(op, 16) & 0x3f) === 0x0a);
  if (!permits.length) return null;
  if (permits.length !== 1 || ops[0] !== '0a' || swap.callValue !== 0) throw new Error('Invalid relay Permit2 command.');
  const permitType = ['((address,uint160,uint48,uint48),address,uint256)', 'bytes'];
  const abi = utils.ethersUtils.AbiCoder.defaultAbiCoder();
  const [permit, signature] = abi.decode(permitType, inputs[0]);
  const [[token, amount, expiration, nonce], spender, sigDeadline] = permit;
  const tokenHex = addr('41' + token.slice(2));
  const expectedSpender = '0x' + addr(SUNIO_UNIVERSAL_ROUTER_ADDRESS).slice(2);
  if (!tokenHex || [addr(PERMIT2_ADDRESS), addr(SUNIO_UNIVERSAL_ROUTER_ADDRESS)].includes(tokenHex) ||
      spender.toLowerCase() !== expectedSpender || amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER) ||
      expiration <= 0n || sigDeadline <= 0n || expiration > routerDeadline || sigDeadline > routerDeadline ||
      !isHex(signature.slice(2), 130) || abi.encode(permitType, [permit, signature]).toLowerCase() !== inputs[0].toLowerCase()) {
    throw new Error('Invalid relay Permit2 authorization.');
  }
  const { domain } = preparePermit(tokenHex, String(amount), SUNIO_UNIVERSAL_ROUTER_ADDRESS, nonce, Number(sigDeadline));
  const signer = utils.typedData.verifyTypedData(domain, PERMIT2_TYPES, {
    details: { token, amount, expiration, nonce }, spender, sigDeadline,
  }, signature);
  if ('41' + signer.slice(2).toLowerCase() !== owner) throw new Error('Relay Permit2 signature does not match the wallet.');
  return { tokenHex, amount, expiresAt: Number(expiration < sigDeadline ? expiration : sigDeadline) * 1000 };
}

function checkDraft(transaction: Types.Transaction, owner: string, expected: CheckedCall | RelayOrder) {
  const raw = transaction?.raw_data;
  const contract = raw?.contract?.[0];
  const value = contract?.parameter?.value as unknown as Record<string, unknown> | undefined;
  const call = 'functionSelector' in expected ? expected : null;
  const type = call ? 'TriggerSmartContract' : 'TransferContract';
  if (transaction?.visible !== false || !raw || raw.contract?.length !== 1 || raw.data ||
      !isHex(raw.ref_block_bytes, 4) || !isHex(raw.ref_block_hash, 16) || !integer(raw.timestamp, 1) ||
      !integer(raw.expiration, raw.timestamp + 1) || !isHex(transaction.txID, 64) ||
      (transaction as Partial<Types.SignedTransaction>).signature?.length ||
      contract?.type !== type || contract.parameter?.type_url !== 'type.googleapis.com/protocol.' + type ||
      (contract.Permission_id ?? 0) !== 0 || !value || addr(value.owner_address) !== owner ||
      (raw.fee_limit ?? 0) !== (call?.feeLimit ?? 0) || !utils.transaction.txCheck(transaction)) {
    throw new Error('Unable to verify relay transaction draft.');
  }
  if ('functionSelector' in expected) {
    if (addr(value.contract_address) !== expected.contractAddress || value.data !== expected.data ||
        (value.call_value ?? 0) !== expected.callValue || (value.call_token_value ?? 0) !== 0 ||
        (value.token_id ?? 0) !== 0) throw new Error('Relay contract call does not match the approved call.');
  } else if (addr(value.to_address) !== addr(expected.paymentAddress) || value.amount !== expected.amountSun) {
    throw new Error('Relay payment draft does not match the approved order.');
  }
}

function canonicalDraft(transaction: Types.Transaction, expiresAt: number): Types.Transaction {
  const { contract: [item], ref_block_bytes, ref_block_hash, timestamp, fee_limit } = transaction.raw_data;
  // Only carry chain fields into the output; never forward builder or signer extras.
  const inValue = item.parameter.value as unknown as Record<string, unknown>;
  const value = (item.type === 'TransferContract'
    ? { owner_address: inValue.owner_address, to_address: inValue.to_address, amount: inValue.amount }
    : { owner_address: inValue.owner_address, contract_address: inValue.contract_address, data: inValue.data,
      ...(inValue.call_value ? { call_value: inValue.call_value } : {}) }) as Types.Transaction['raw_data']['contract'][number]['parameter']['value'];
  const draft: Types.Transaction = {
    txID: '', raw_data_hex: '', visible: false,
    raw_data: {
      contract: [{ type: item.type, parameter: { type_url: item.parameter.type_url, value } }],
      ref_block_bytes, ref_block_hash, timestamp, expiration: expiresAt,
      ...(fee_limit ? { fee_limit } : {}),
    },
  };
  const pb = utils.transaction.txJsonToPb(draft);
  draft.txID = utils.transaction.txPbToTxID(pb).slice(2);
  draft.raw_data_hex = utils.transaction.txPbToRawDataHex(pb).toLowerCase();
  return draft;
}

export function normalizeContractRelayIntent(kind: ContractRelayKind, intent: unknown): ContractRelayIntent {
  const invalid = () => new Error('Invalid contract relay intent.');
  if (!intent || typeof intent !== 'object') throw invalid();
  const prototype = Object.getPrototypeOf(intent);
  if (prototype !== null && prototype !== Object.prototype) throw invalid();
  const keys = Reflect.ownKeys(intent);
  if (kind === 'ambassador_withdraw' || kind === 'liquidity_execute') {
    if (keys.length === 0) return Object.freeze({});
  } else if (kind === 'direct_buy' && keys.length === 1 && keys[0] === 'callValueSun') {
    const callValueSun = Object.getOwnPropertyDescriptor(intent, 'callValueSun')?.value;
    if (integer(callValueSun, 1)) return Object.freeze({ callValueSun });
  } else if (kind === 'ambassador_registration' && keys.length === 1 && keys[0] === 'slugHash') {
    const slugHash = Object.getOwnPropertyDescriptor(intent, 'slugHash')?.value;
    if (typeof slugHash === 'string' && slugHash.length === 64 && /^[a-f0-9]{64}$/.test(slugHash)) return Object.freeze({ slugHash });
  }
  throw invalid();
}

type ContractDraftInput = Omit<PrepareRelayEnvelopeInput, 'swap' | 'approval' | 'transfer'> &
  ContractRelayOperation & { feeLimitSun: number; maxBandwidth: number };
type ContractTargets = Readonly<{ token: string; controller: string; liquidity: string }>;

export async function prepareContractRelayEnvelope(input: ContractDraftInput, targets: ContractTargets): Promise<RelayEnvelope> {
  const { kind, feeLimitSun, maxBandwidth } = input;
  const intent = normalizeContractRelayIntent(kind, input.intent);
  const limits = { feeLimitSun, maxBandwidth, callValue: 0, parameters: [] };
  let swap: RelayContractCall;
  switch (kind) {
    case 'direct_buy':
      swap = { ...limits, contractAddress: targets.token, functionSelector: 'buyTokens()',
        callValue: (intent as { callValueSun: number }).callValueSun };
      break;
    case 'ambassador_registration':
      swap = { ...limits, contractAddress: targets.controller, functionSelector: 'registerAsAmbassador(bytes32,bytes32)',
        parameters: [
          { type: 'bytes32', value: '0x' + (intent as { slugHash: string }).slugHash },
          { type: 'bytes32', value: '0x' + '0'.repeat(64) },
        ] };
      break;
    case 'ambassador_withdraw':
      swap = { ...limits, contractAddress: targets.controller, functionSelector: 'withdrawRewards()' };
      break;
    case 'liquidity_execute':
      swap = { ...limits, contractAddress: targets.liquidity, functionSelector: 'bootstrapAndExecute()' };
      break;
  }
  return buildRelayEnvelope({ ...input, swap, approval: undefined, transfer: undefined }, { kind, intent });
}

/** Prepares one exact, owner-signed batch. Neither the drafts nor the signature are sent by this module. */
export async function prepareRelayEnvelope(input: PrepareRelayEnvelopeInput): Promise<RelayEnvelope> {
  return buildRelayEnvelope(input);
}

async function buildRelayEnvelope(input: PrepareRelayEnvelopeInput,
  operation?: { kind: ContractRelayKind; intent: ContractRelayIntent }): Promise<RelayEnvelope> {
  const { tron, withApprovedSigning, sign, id, owner, feeBudgetSun, bandwidthPriceSun } = input;
  const ownerHex = addr(owner);
  const minValidity = input.minValidityMs ?? MIN_VALIDITY_MS;
  if (!id?.trim() || !ownerHex || !integer(feeBudgetSun, 1) || !integer(bandwidthPriceSun, 1) ||
      !integer(input.expiresAt, 1) || !integer(minValidity, 1)) throw new Error('Invalid relay envelope approval.');
  let order: RelayOrder | null = null;
  if (input.order) {
    const { id, paymentAddress, amountSun, expiresAt, energy, bandwidth } = input.order;
    if (!id?.trim() || !addr(paymentAddress) || addr(paymentAddress) === ownerHex || !integer(amountSun, 1) ||
        !integer(expiresAt, 1) || !integer(energy) || !integer(bandwidth) || !(energy || bandwidth)) {
      throw new Error('Invalid relay rental order.');
    }
    order = { id, paymentAddress, amountSun, expiresAt, energy, bandwidth };
  }
  const paymentRequired = input.paymentRequired ?? Boolean(order);
  if (paymentRequired !== Boolean(order)) throw new Error('Relay rental order and payment must be paired.');
  const extendExecutionExpiry = input.extendExecutionExpiry === true;
  // Snapshot approved call parameters before awaiting a builder or the signing gate.
  const copyCall = (call: RelayContractCall): RelayContractCall => ({ ...call, parameters: call.parameters.map(p => ({
    type: p.type, value: Array.isArray(p.value) ? [...p.value] : p.value,
  })) });
  const swap = copyCall(input.swap);
  const approval = input.approval && copyCall(input.approval);
  const transfer = input.transfer && { ...input.transfer };
  if (transfer && approval) throw new Error('Token transfer cannot contain an approval.');
  const expectedSwap = checkCall(swap, 'swap', transfer, operation !== undefined);
  const expectedApproval = approval && checkCall(approval, 'approval');
  const routerDeadline = operation || transfer ? BigInt(Math.floor(input.expiresAt / 1000)) : unsignedInteger(swap.parameters[2].value);
  const routerExpiresAt = operation ? BigInt(input.expiresAt) : routerDeadline * 1000n;
  if (routerExpiresAt <= 0n || routerExpiresAt > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid relay swap expiry.');
  const permit = operation || transfer ? null : checkPermit(swap, ownerHex, routerDeadline);
  if (approval && (!permit || addr(approval.contractAddress) !== permit.tokenHex ||
      unsignedInteger(approval.parameters[1].value) !== permit.amount)) {
    throw new Error('Relay approval does not match the exact Permit2 authorization.');
  }

  const approvedExpiry = Math.min(input.expiresAt, Date.now() + MAX_VALIDITY_MS);
  let expiresAt = Math.min(approvedExpiry, Number(routerExpiresAt), permit?.expiresAt ?? Infinity);
  let paymentExpiresAt = paymentRequired && order ? Math.min(approvedExpiry, order.expiresAt) : undefined;
  const requireValidity = () => {
    if (Math.min(expiresAt, paymentExpiresAt ?? Infinity) - Date.now() < minValidity) {
      throw new Error('Relay transaction validity expired. Review again.');
    }
  };
  requireValidity();
  const revision = await withApprovedSigning(current => {
    requireValidity();
    return current;
  });
  const pending: { step: Step; transaction: Types.Transaction; maxBandwidth: number }[] = [];
  if (paymentRequired && order) {
    const payment = await tron.transactionBuilder.sendTrx(order.paymentAddress, order.amountSun, owner);
    checkDraft(payment, ownerHex, order);
    pending.push({ step: 'payment', transaction: payment, maxBandwidth: input.paymentMaxBandwidth ?? MAX_SWAP_BANDWIDTH });
  }
  const buildContract = async (step: 'approval' | 'swap', call: RelayContractCall, expected: CheckedCall) => {
    const drafted = await tron.transactionBuilder.triggerSmartContract(call.contractAddress, call.functionSelector,
      { feeLimit: expected.feeLimit, callValue: expected.callValue, txLocal: true },
      [...call.parameters] as Types.ContractFunctionParameter[], owner);
    if (!drafted?.result?.result || !drafted.transaction) throw new Error('Unable to draft relay contract transaction.');
    checkDraft(drafted.transaction, ownerHex, expected);
    pending.push({ step, transaction: drafted.transaction, maxBandwidth: expected.maxBandwidth });
  };
  if (approval && expectedApproval) await buildContract('approval', approval, expectedApproval);
  await buildContract('swap', swap, expectedSwap);
  for (const { step, transaction: { raw_data: raw } } of pending) {
    if (raw.expiration <= Date.now()) throw new Error('Relay transaction draft expired. Review again.');
    expiresAt = Math.min(expiresAt, raw.timestamp + MAX_VALIDITY_MS);
    if (step === 'payment') {
      paymentExpiresAt = Math.min(paymentExpiresAt!, raw.expiration);
    } else {
      // Preserve TAPOS. Only execution steps may outlive the SDK's default deadline.
      if (!extendExecutionExpiry) expiresAt = Math.min(expiresAt, raw.expiration);
    }
  }
  // Even a still-valid quote must not allow payment after this envelope can execute.
  if (paymentExpiresAt !== undefined) paymentExpiresAt = Math.min(paymentExpiresAt, expiresAt);
  requireValidity();
  const drafts = pending.map(({ transaction, ...item }) => {
    const expiry = item.step === 'payment' ? paymentExpiresAt! : expiresAt;
    if (transaction.raw_data.timestamp >= expiry) throw new Error('Invalid relay transaction expiry.');
    const draft = canonicalDraft(transaction, expiry);
    return { ...item, draft, bytes: signedTransactionBandwidth(draft.raw_data_hex) };
  });
  const checkBudget = (sizes: readonly number[]) => {
    const maxCost = BigInt(order?.amountSun ?? 0) + BigInt(expectedApproval?.feeLimit ?? 0) + BigInt(expectedSwap.feeLimit) +
      sizes.reduce((sum, n) => sum + BigInt(n) * BigInt(bandwidthPriceSun), 0n);
    if (maxCost > BigInt(feeBudgetSun)) throw new Error('Relay transactions exceed the approved fee budget.');
    return Number(maxCost);
  };
  if (drafts.some(item => item.bytes > item.maxBandwidth)) throw new Error('Relay transaction exceeds approved Bandwidth.');
  const maximumCostSun = checkBudget(drafts.map(item => item.bytes));
  await input.verifyFunding?.(maximumCostSun);

  const stillApproved = (current: number) => {
    if (current !== revision) throw new Error('Relay signing approval changed. Review again.');
    requireValidity();
  };
  const steps: Partial<RelayEnvelope['steps']> = {};
  const signedSizes: number[] = [];
  for (const { step, draft, bytes, maxBandwidth } of drafts) {
    // TronWeb may mutate the passed draft; keep the reviewed payload separate.
    const signed = await withApprovedSigning(current => {
      stillApproved(current);
      return sign(JSON.parse(JSON.stringify(draft)) as Types.Transaction);
    });
    const signatures = signed?.signature;
    if (signed?.txID !== draft.txID || signed.raw_data_hex !== draft.raw_data_hex ||
        !Array.isArray(signatures) || signatures.length !== 1 || !isHex(signatures[0], 130) ||
        !utils.transaction.txCheck(signed)) throw new Error('Relay signer changed the transaction draft.');
    const result = { ...draft, signature: [signatures[0]] };
    if (addr(Trx.ecRecover(result)) !== ownerHex) throw new Error('Relay transaction signature does not match the wallet.');
    const signedBytes = signedTransactionBandwidth(result.raw_data_hex, result.signature);
    if (signedBytes !== bytes || signedBytes > maxBandwidth) throw new Error('Signed relay transaction exceeds approved Bandwidth.');
    signedSizes.push(signedBytes);
    steps[step] = result;
  }
  checkBudget(signedSizes);
  return withApprovedSigning(current => {
    stillApproved(current);
    if (!steps.swap) throw new Error('Missing signed relay swap.');
    return { id, wallet: owner, expiresAt, order, feeBudgetSun, steps: { ...steps, swap: steps.swap },
      ...(transfer && { kind: 'send_transfer' as const, intent: transfer }), ...operation };
  });
}
