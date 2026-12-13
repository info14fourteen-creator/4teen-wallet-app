const { TronWeb } = require('tronweb');
const { readTransferSimulation } = require('./token-transfer-output');
const { MAX_EXTRA_BANDWIDTH_SUN, MAX_BANDWIDTH_SHORTFALL, MAX_ENERGY_SHORTFALL_DIVISOR,
  energyFallbackCap } = require('./rental-fallback');
const { remainingResources, remainingTrx, checkTokenFunds, tokenBalance, bandwidthRoom, energyRoom } = require('./reservations');
const MAX_EXECUTION_MARGIN_MS = 4_000;
const transferTopic = TronWeb.sha3('Transfer(address,address,uint256)').slice(2).toLowerCase();
const hexString = value => typeof value === 'string' ? value.toLowerCase().replace(/^0x/, '') : '';
const contractReceiptEvents = Object.fromEntries(Object.entries({
  direct_buy: 'BuyTokens(address,uint256,uint256)',
  ambassador_registration: 'AmbassadorRegistered(address,bytes32,bool)',
  ambassador_withdraw: 'RewardsWithdrawn(address,uint256)',
}).map(([kind, signature]) => [kind, TronWeb.sha3(signature).slice(2).toLowerCase()]));

function matchesOperationEvent(info, value, kind) {
  if (!value || !/^[a-f\d]{8,136}$/i.test(value.data ?? '')) return false;
  const addr = a => TronWeb.address.toHex(a).slice(2).toLowerCase();
  const target = addr(value.contract_address);
  const owner = addr(value.owner_address).padStart(64, '0');
  return Array.isArray(info.log) && info.log.some(entry => {
    if (hexString(entry?.address).replace(/^41(?=[a-f0-9]{40}$)/, '') !== target ||
        !Array.isArray(entry.topics) || entry.topics.length !== 2 ||
        hexString(entry.topics[0]) !== contractReceiptEvents[kind] || hexString(entry.topics[1]) !== owner) return false;
    const data = hexString(entry.data);
    if (kind === 'ambassador_registration') return /^[a-f0-9]{128}$/.test(data) &&
      data.slice(0, 64) === value.data.slice(8, 72) && data.slice(64) === '1'.padStart(64, '0');
    if (kind === 'direct_buy') return /^[a-f0-9]{128}$/.test(data) &&
      BigInt('0x' + data.slice(0, 64)) === BigInt(value.call_value ?? 0) && BigInt('0x' + data.slice(64)) > 0n;
    return /^[a-f0-9]{64}$/.test(data) && BigInt('0x' + data) > 0n;
  });
}
function matchesTransferLog(info, intent) {
  const addr = value => TronWeb.address.toHex(value).slice(2).toLowerCase();
  const token = addr(intent.token), from = addr(intent.wallet).padStart(64, '0');
  const to = addr(intent.recipient).padStart(64, '0');
  const amount = BigInt(intent.amountRaw).toString(16).padStart(64, '0');
  return Array.isArray(info.log) && info.log.some(entry =>
    hexString(entry?.address).replace(/^41(?=[a-f0-9]{40}$)/, '') === token &&
    entry?.topics?.length === 3 && hexString(entry.topics[0]) === transferTopic &&
    hexString(entry.topics[1]) === from && hexString(entry.topics[2]) === to &&
    hexString(entry.data) === amount);
}

function matchesOrder(job, row) {
  const q = job.order;
  return q && row?.orderId === q.id && row.receiverAddress === job.wallet && row.providerCode === 'wallet-funded' &&
    row.paymentAddress === q.paymentAddress && String(row.paymentAmountSun) === String(q.amountSun) &&
    Number(row.energyAmount) === q.energy && Number(row.bandwidthAmount) === q.bandwidth &&
    !row.fulfillmentClosed && row.fulfillmentPaused !== true;
}
function orderReady(job, row, now, approvalConsumed = false) {
  // The broker's readiness comparison uses the original rented quantities.
  // After our own Approve consumes them, a settled delivery plus remaining
  // live quota for the exact swap can still be valid.
  if (approvalConsumed && matchesOrder(job, row) && row.paymentTxHash === job.steps.payment?.txID &&
      row.paymentStatus === 'confirmed' && row.fulfillmentStatus === 'completed') return true;
  return matchesOrder(job, row) && row.paymentTxHash === job.steps.payment?.txID &&
    row.walletExecutionReady === true &&
    Date.parse(row.walletExecutionExpiresAt) > now + MAX_EXECUTION_MARGIN_MS &&
    ((row.paymentStatus === 'confirmed' && row.fulfillmentStatus === 'completed') ||
      (['submitted', 'confirmed'].includes(row.paymentStatus) && row.fulfillmentStatus === 'partial' &&
        row.walletExecutionStage === 'included'));
}
function resourceCounters(resources) {
  if (!resources || typeof resources !== 'object' || Array.isArray(resources) ||
      resources.Error || resources.error || resources.code || resources.success === false) return null;
  const values = ['EnergyLimit', 'EnergyUsed', 'NetLimit', 'NetUsed', 'freeNetLimit', 'freeNetUsed']
    .map(key => resources[key] ?? 0);
  return values.every(n => Number.isSafeInteger(n) && n >= 0) ? values : null;
}
function quotaBlocker(resources, stages) {
  const values = resourceCounters(resources);
  if (!values) return 'quota_unavailable';
  const [limit, used, net, netUsed, freeNet, freeUsed] = values;
  let energy = Math.max(0, limit - used), staked = Math.max(0, net - netUsed), free = Math.max(0, freeNet - freeUsed);
  for (const step of stages) {
    if (![step.energy, step.bytes].every(n => Number.isSafeInteger(n) && n >= 0)) return 'quota_unavailable';
    if (energy < step.energy) return 'energy_shortfall';
    energy -= step.energy;
    if (staked >= step.bytes) staked -= step.bytes;
    else if (free >= step.bytes) free -= step.bytes;
    else return 'bandwidth_shortfall';
  }
  return null;
}
function coversQuota(resources, stages) {
  return quotaBlocker(resources, stages) === null;
}
function rentedQuotaBlocker(job, resources, stages, netSun, energySun) {
  const reason = quotaBlocker(resources, stages);
  if (reason !== 'bandwidth_shortfall' || !['send_transfer', 'direct_buy', 'ambassador_registration',
    'ambassador_withdraw', 'liquidity_execute'].includes(job.kind) ||
      job.order.energy <= 0 || job.order.bandwidth !== 0 || stages.length !== 1) return reason;
  // A mixed order only permits the exact wire Bandwidth fee. Its entire
  // signed Energy limit must be backed by live or projected rented quota.
  const energy = Math.floor(job.steps.swap.raw_data.fee_limit / energySun);
  return quotaBlocker(resources, [{ energy: Math.max(energy, stages[0].energy), bytes: 0 }]) ||
    (stages[0].bytes * netSun <= (job.burnBudgetSun ?? 0) ? null : reason);
}
function useBandwidth(resources, bytes) {
  if ((resources.NetLimit ?? 0) - (resources.NetUsed ?? 0) >= bytes) {
    resources.NetUsed = (resources.NetUsed ?? 0) + bytes;
    return true;
  }
  if ((resources.freeNetLimit ?? 0) - (resources.freeNetUsed ?? 0) >= bytes) {
    resources.freeNetUsed = (resources.freeNetUsed ?? 0) + bytes;
    return true;
  }
  return false;
}
function verifiedRentalDelivery(job, row, now) {
  return matchesOrder(job, row) && row.paymentTxHash === job.steps.payment?.txID &&
    row.paymentStatus === 'confirmed' && row.fulfillmentStatus === 'completed' && !row.refundStatus &&
    Date.parse(row.walletDeliveryVerifiedUntil) > now + MAX_EXECUTION_MARGIN_MS;
}
function executionBurn(resources, stages, netSun, energySun) {
  const view = { ...resources };
  let energy = Math.max(0, (view.EnergyLimit ?? 0) - (view.EnergyUsed ?? 0));
  let energyBurn = 0n, bandwidthBurn = 0n, extraBandwidthSteps = 0, bandwidthShortfall = 0;
  for (const step of stages) {
    const fromQuota = Math.min(energy, step.energy);
    energy -= fromQuota;
    energyBurn += BigInt(step.energy - fromQuota) * BigInt(energySun);
    const bestBucket = Math.max(0, (view.NetLimit ?? 0) - (view.NetUsed ?? 0),
      (view.freeNetLimit ?? 0) - (view.freeNetUsed ?? 0));
    if (!useBandwidth(view, step.bytes)) {
      bandwidthBurn += BigInt(step.bytes) * BigInt(netSun);
      extraBandwidthSteps++;
      bandwidthShortfall = Math.max(bandwidthShortfall, step.bytes - bestBucket);
    }
  }
  return { energyBurn, bandwidthBurn, bandwidthShortfall, extraBandwidthSteps };
}
function signedBytes(tx) {
  const raw = tx.raw_data_hex.length / 2;
  const lengthBytes = raw >= 128 ? 2 : 1;
  return 1 + lengthBytes + raw + 64 + 67;
}
function simulate(tron, tx, checkTransferResult = false, contractOperation = false) {
  const value = tx.raw_data.contract[0].parameter.value;
  return tron.fullNode.request('wallet/triggerconstantcontract', {
    owner_address: value.owner_address, contract_address: value.contract_address,
    data: value.data, visible: false, call_value: value.call_value ?? 0,
  }, 'post').then(result => {
    if (checkTransferResult) return readTransferSimulation(result, value);
    if (contractOperation) return require('./prepare-send').readContractSimulation(result);
    const ret = result?.transaction?.ret;
    const units = result?.energy_used;
    return result?.result?.result === true && !result.result.message && Array.isArray(ret) && ret.length > 0 &&
      ret.every(r => r && (!r.ret || r.ret === 'SUCCESS') && (!r.contractRet || r.contractRet === 'SUCCESS')) &&
      Number.isSafeInteger(units) && units > 0 ? units : null;
  });
}
async function callerEnergy(tron, job, tx, total) {
  if (!total) return null;
  const to = tron.address.fromHex(tx.raw_data.contract[0].parameter.value.contract_address);
  const meta = await tron.trx.getContract(to);
  if (!meta?.origin_address || tron.address.fromHex(meta.contract_address) !== to) return null;
  const origin = tron.address.fromHex(meta.origin_address);
  const percent = meta.consume_user_resource_percent ?? 0;
  const max = meta.origin_energy_limit;
  if (origin === job.wallet || !Number.isSafeInteger(percent) || percent < 0 || percent >= 100 ||
      !Number.isSafeInteger(max) || max <= 0) return total;
  const resources = await tron.trx.getAccountResources(origin);
  const limit = resources.EnergyLimit ?? 0, used = resources.EnergyUsed ?? 0;
  if (![limit, used].every(x => Number.isSafeInteger(x) && x >= 0)) return null;
  return Math.max(job.kind && job.kind !== 'swap' ? 0 : 1,
    total - Math.min(Math.floor(total * (100 - percent) / 100), max, Math.max(0, limit - used)));
}

async function verifyAbsence(proof, readSolidHead, readBlocks, readCount, readSolidBlock) {
  if (!proof || !/^[a-f0-9]{4}$/i.test(proof.refBytes ?? '') ||
      !/^[a-f0-9]{16}$/i.test(proof.refHash ?? '') || !/^[a-f0-9]{64}$/.test(proof.hash ?? '') ||
      !Number.isSafeInteger(proof.expiration)) return false;
  const solid = await readSolidHead();
  const head = solid?.block_header?.raw_data;
  if (!Number.isSafeInteger(head?.number) || !Number.isSafeInteger(head.timestamp) || head.timestamp < proof.expiration) return false;
  const suffix = parseInt(proof.refBytes, 16);
  const start = head.number - ((head.number - suffix + 65536) % 65536);
  if (start < 0) return false;
  const limit = Math.min(head.number, start + 399);
  let previous, timestamp;
  for (let from = start; from <= limit; from += 50) {
    const to = Math.min(from + 49, limit);
    const blocks = await readBlocks(from, to);
    if (!Array.isArray(blocks) || blocks.length !== to - from + 1) return false;
    for (const [offset, block] of blocks.entries()) {
      const raw = block?.block_header?.raw_data, id = block?.blockID?.toLowerCase();
      const height = from + offset;
      if (!/^[a-f0-9]{64}$/.test(id ?? '') || raw?.number !== height ||
          id.slice(0, 16) !== height.toString(16).padStart(16, '0') ||
          !Number.isSafeInteger(raw.timestamp) || previous && (raw.parentHash?.toLowerCase() !== previous || raw.timestamp <= timestamp) ||
          !previous && id.slice(16, 32) !== proof.refHash.toLowerCase()) return false;
      if (block.transactions !== undefined && !Array.isArray(block.transactions)) return false;
      const count = await readCount(height);
      if (!Number.isSafeInteger(count) || count !== (block.transactions?.length ?? 0)) return false;
      const hashes = (block.transactions ?? []).map(tx => tx?.txID?.toLowerCase());
      if (new Set(hashes).size !== count || hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash ?? '') ||
          hash === proof.hash)) return false;
      previous = id;
      timestamp = raw.timestamp;
      if (timestamp >= proof.expiration) {
        // A historical window must link to an independently read solid
        // expiry block, not merely a block returned by the full node.
        const anchor = height === head.number ? solid : await readSolidBlock?.(height);
        const anchorRaw = anchor?.block_header?.raw_data;
        return anchor?.blockID?.toLowerCase() === id && anchorRaw?.number === height &&
          anchorRaw.timestamp === timestamp;
      }
    }
  }
  return false;
}

function makeChain(tron, { readOrder, registerPayment, now = Date.now, onReadinessBlocked }) {
  const spend = job => job.kind === 'send_transfer' ? { [job.intent.token]: job.intent.amountRaw } :
    !job.kind || job.kind === 'swap' ? require('./swap-spend').swapTokenSpend(job) : {};
  const funds = (job, siblings) => checkTokenFunds(spend(job), siblings, token => tokenBalance(tron, job.wallet, token));
  const rates = async () => {
    const params = await tron.trx.getChainParameters();
    const unit = name => Number(params.find(item => item.key === name)?.value);
    return { netSun: unit('getTransactionFee'), energySun: unit('getEnergyFee') };
  };
  const valueOf = job => job.steps.swap.raw_data.contract[0].parameter.value.call_value ?? 0;
  const energyCap = (step, energySun) => Math.floor((step.raw_data.fee_limit ?? 0) / energySun);
  async function confirmedApprovalFee(tx) {
    const info = await tron.solidityNode.request('walletsolidity/gettransactioninfobyid', { value: tx.txID }, 'post')
      .catch(() => null);
    // Protobuf omits zero fields. Only accept an exact, solid, successful
    // receipt, and reject contradictory nonzero fees if the total is absent.
    const fee = info?.fee ?? 0;
    if (info?.id !== tx.txID || !Number.isSafeInteger(info.blockNumber) || info.blockNumber <= 0 ||
        info.result === 'FAILED' || info.receipt?.result !== 'SUCCESS' ||
        ![fee, info.receipt.energy_fee ?? 0, info.receipt.net_fee ?? 0].every(n => Number.isSafeInteger(n) && n >= 0) ||
        BigInt(info.receipt.energy_fee ?? 0) + BigInt(info.receipt.net_fee ?? 0) > BigInt(fee)) return null;
    return { fee, bandwidth: info.receipt.net_fee ?? 0 };
  }
  async function receipt(tx, proof, onSolidReceipt, transfer, operationKind) {
    const body = { value: tx.txID };
    const info = await tron.solidityNode.request('walletsolidity/gettransactioninfobyid', body, 'post');
    const contract = tx.raw_data?.contract?.[0]?.type;
    const classify = (r, stage, contractCall) => {
      if (r?.id !== tx.txID || !Number.isSafeInteger(r.blockNumber)) return null;
      if (r.result === 'FAILED' || r.receipt?.result && r.receipt.result !== 'SUCCESS') return stage + '-failed';
      if (!contractCall || r.receipt?.result === 'SUCCESS')
        return stage + (transfer && !matchesTransferLog(r, transfer) ? '-failed' : '-success');
      return null;
    };
    const validateEvent = async (r, classification, node, path) => {
      if (!classification?.endsWith('-success') || !Object.hasOwn(contractReceiptEvents, operationKind ?? '')) return classification;
      let params = tx.raw_data?.contract?.[0]?.parameter?.value;
      if (!params) {
        const source = await node.request(path, body, 'post').catch(() => null);
        if (!source || source.txID !== tx.txID) return null;
        params = source.raw_data?.contract?.[0]?.parameter?.value;
      }
      return matchesOperationEvent(r, params, operationKind) ? classification : classification.replace(/success$/, 'failed');
    };
    const solid = await validateEvent(info, classify(info, 'solid', contract !== 'TransferContract'),
      tron.solidityNode, 'walletsolidity/gettransactionbyid');
    if (solid) {
      if (Number.isSafeInteger(info.blockTimeStamp) && info.blockTimeStamp > 0) onSolidReceipt?.(info.blockTimeStamp);
      return solid;
    }
    if (info?.id === tx.txID && Number.isSafeInteger(info.blockNumber)) return 'unknown';
    if (proof && now() > proof.expiration && await verifyAbsence(proof,
      () => tron.solidityNode.request('walletsolidity/getnowblock'), (start, end) => tron.trx.getBlockRange(start, end),
      async height => (await tron.solidityNode.request(
        'walletsolidity/gettransactioncountbyblocknum', { num: height }, 'post'))?.count,
      height => tron.solidityNode.request('walletsolidity/getblockbynum', { num: height }, 'post'))) return 'absent';
    if (!contract) return 'unknown'; // expired ciphertext has already been shredded
    const included = await tron.fullNode.request('wallet/gettransactioninfobyid', body, 'post');
    return await validateEvent(included, classify(included, 'included', contract === 'TriggerSmartContract'),
      tron.fullNode, 'wallet/gettransactionbyid') ?? 'unknown';
  }
  return {
    receipt,
    async reserve(job, siblings) {
      const [balance, { netSun, energySun }] = await Promise.all([tron.trx.getBalance(job.wallet), rates()]);
      if (![netSun, energySun].every(x => Number.isSafeInteger(x) && x > 0)) throw new Error('Unknown resource price');
      const steps = Object.values(job.steps), trxSun = valueOf(job) + (job.order?.amountSun ?? 0) + steps.reduce((sum, step) =>
        sum + (step.raw_data.fee_limit ?? 0) + signedBytes(step) * netSun, 0);
      if (!Number.isSafeInteger(trxSun) || trxSun - valueOf(job) > job.feeBudgetSun ||
          !(remainingTrx(balance, siblings) >= trxSun)) return null;
      const tokenSpend = spend(job);
      if (!await checkTokenFunds(tokenSpend, siblings, token => tokenBalance(tron, job.wallet, token))) return null;
      const actual = await tron.trx.getAccountResources(job.wallet);
      const available = remainingResources(actual, siblings);
      if (!resourceCounters(available)) throw new Error('Unknown wallet quota');
      const stages = [job.steps.approval, job.steps.swap].filter(Boolean).map(step =>
        ({ energy: energyCap(step, energySun), bytes: signedBytes(step) }));
      let walletEnergy, walletStaked, walletFree;
      if (job.order) {
        if (siblings.length) {
          const paymentBytes = signedBytes(job.steps.payment);
          if (!bandwidthRoom(actual, available, paymentBytes)) return null;
          if (!useBandwidth(available, paymentBytes) && paymentBytes * netSun > (job.paymentBurnSun ?? 0)) return null;
          available.EnergyLimit = (available.EnergyLimit ?? 0) + job.order.energy;
          available.NetLimit = (available.NetLimit ?? 0) + job.order.bandwidth;
          if (rentedQuotaBlocker(job, available, stages, netSun, energySun)) return null;
        }
      } else {
        // A no-rental operation owns only what it can actually use now.
        // Its already-authorized network fee cannot claim a future rental
        // belonging to another order, even when that rental lands later.
        const capacity = stages.reduce((total, step) => total + step.energy, 0);
        walletEnergy = Math.min(capacity, Math.max(0, (available.EnergyLimit ?? 0) - (available.EnergyUsed ?? 0)));
        if (!energyRoom(actual, available, capacity)) return null;
        const actualBandwidth = { ...actual };
        const [stakedUsed, freeUsed] = [available.NetUsed ?? 0, available.freeNetUsed ?? 0];
        let burn = (capacity - walletEnergy) * energySun;
        for (const { bytes } of stages) {
          if (!bandwidthRoom(actualBandwidth, available, bytes)) return null;
          useBandwidth(actualBandwidth, bytes);
          if (!useBandwidth(available, bytes)) burn += bytes * netSun;
        }
        walletStaked = (available.NetUsed ?? 0) - stakedUsed;
        walletFree = (available.freeNetUsed ?? 0) - freeUsed;
        if (burn > (job.burnBudgetSun ?? 0)) return null;
      }
      return { trxSun, tokenSpend, bandwidth: steps.reduce((sum, step) => sum + signedBytes(step), 0),
        energy: steps.reduce((sum, step) => sum + energyCap(step, energySun), 0),
        ...(walletEnergy === undefined ? {} : { walletEnergy, walletStaked, walletFree }),
        rentalEnergy: job.order?.energy ?? 0, rentalBandwidth: job.order?.bandwidth ?? 0,
        paymentBytes: job.steps.payment ? signedBytes(job.steps.payment) : 0 };
    },
    async readiness(job, stage, tx, siblings = []) {
      const typed = Boolean(job.kind && !['swap', 'send_transfer'].includes(job.kind));
      const blocked = reason => {
        onReadinessBlocked?.({ ...(job.id && { jobId: job.id }), stage, reason });
        return false;
      };
      // Two rental deliveries on one account are indistinguishable in the
      // live quota until reconciliation. Do not pay a second order while a
      // sibling's rental is already paid or potentially in flight. Only
      // payment is gated: separately funded jobs can still dispatch.
      if (stage === 'payment' && siblings.some(({ payment_attempted, reservation }) =>
        payment_attempted && (reservation?.rentalEnergy > 0 || reservation?.rentalBandwidth > 0)))
        return blocked('rental_delivery_reserved');
      const { netSun, energySun } = await rates();
      if (![netSun, energySun, job.feeBudgetSun].every(x => Number.isSafeInteger(x) && x > 0)) return blocked('fee_parameters_unavailable');
      const exposure = (job.order?.amountSun ?? 0) + Object.values(job.steps).reduce((sum, step) =>
        sum + (step.raw_data.fee_limit ?? 0) + signedBytes(step) * netSun, 0);
      if (!Number.isSafeInteger(exposure) || exposure > job.feeBudgetSun) return blocked('fee_budget_exceeded');
      if (stage === 'payment') {
        const [row, actual, account, balance] = await Promise.all([readOrder(job.order.id),
          tron.trx.getAccountResources(job.wallet), tron.trx.getAccount(job.order.paymentAddress),
          tron.trx.getBalance(job.wallet)]);
        const live = remainingResources(actual, siblings);
        if (!resourceCounters(live) || !account?.address) return false;
        const projected = { ...live };
        const paymentBytes = signedBytes(tx);
        if (!bandwidthRoom(actual, live, paymentBytes)) return blocked('bandwidth_reserved');
        if (!useBandwidth(projected, paymentBytes) && paymentBytes * netSun > (job.paymentBurnSun ?? 0)) return false;
        projected.EnergyLimit = (projected.EnergyLimit ?? 0) + job.order.energy;
        projected.NetLimit = (projected.NetLimit ?? 0) + job.order.bandwidth;
        const stages = [job.steps.approval, job.steps.swap].filter(Boolean).map(step =>
          ({ energy: Math.floor(step.raw_data.fee_limit / energySun), bytes: signedBytes(step) }));
        const principal = job.steps.swap.raw_data.contract[0].parameter.value.call_value ?? 0;
        if (!matchesOrder(job, row) || row.paymentStatus !== 'unpaid' || row.paymentTxHash ||
            Date.parse(row.expiresAt) !== job.order.expiresAt || !(remainingTrx(balance, siblings) >= exposure + principal) ||
            rentedQuotaBlocker(job, projected, stages, netSun, energySun)) return false;
        if (siblings.length && !await funds(job, siblings)) return blocked('token_balance_reserved');
        const preflight = job.steps.approval ?? job.steps.swap;
        const estimate = await callerEnergy(tron, job, preflight, await simulate(tron, preflight, job.kind === 'send_transfer', typed));
        if (estimate === null || estimate * energySun > preflight.raw_data.fee_limit) return false;
        if (job.steps.approval) {
          // Allowance might already be sufficient, even though the signed
          // package includes Approve. Don't pay for an already measurable
          // swap that cannot fit its immutable signed limit. A pre-Approve VM
          // revert can't estimate the future call: check it again afterwards.
          const swap = job.steps.swap;
          const swapEstimate = await callerEnergy(tron, job, swap, await simulate(tron, swap));
          if (swapEstimate && swapEstimate * energySun > swap.raw_data.fee_limit)
            return blocked('swap_fee_limit_insufficient');
        }
        return true;
      }
      let delivery;
      if (job.order) {
        let row;
        try {
          row = await readOrder(job.order.id, true);
          if (row?.paymentStatus === 'unpaid' && !row.paymentTxHash && matchesOrder(job, row)) {
            await registerPayment(job.order.id, job.steps.payment.txID).catch(() => {});
            row = await readOrder(job.order.id, true);
          }
        } catch {
          return blocked('rental_status_unavailable');
        }
        delivery = job.rentalFallbackSun && verifiedRentalDelivery(job, row, now()) ? row : null;
        if ((!delivery && !orderReady(job, row, now(), stage === 'swap' && Boolean(job.steps.approval))) ||
            (job.rentalFallbackSun && row?.refundStatus)) return blocked('rental_not_ready');
      }
      let estimate;
      try {
        estimate = await callerEnergy(tron, job, tx, await simulate(tron, tx, job.kind === 'send_transfer', typed));
      } catch {
        return blocked('simulation_unavailable');
      }
      if (estimate === null) return blocked('simulation_failed');
      if (estimate * energySun > tx.raw_data.fee_limit) return blocked('fee_limit_insufficient');
      const stages = [{ energy: estimate, bytes: signedBytes(tx) }];
      if (stage === 'approval') {
        // An exact call can revert until the pending Approve takes effect.
        // Before it, require both stages' signed capacity; after it use the
        // exact swap simulation and no longer rely on the preview.
        const next = job.steps.swap;
        const nextCapacity = Math.floor(next.raw_data.fee_limit / energySun);
        if (!Number.isSafeInteger(nextCapacity) || nextCapacity <= 0) return false;
        stages.push({ energy: nextCapacity, bytes: signedBytes(next) });
      }
      const actual = await tron.trx.getAccountResources(job.wallet).catch(() => null);
      const available = remainingResources(actual, siblings);
      if (!resourceCounters(available)) return blocked('quota_unavailable');
      if (!bandwidthRoom(actual, available, stages[0].bytes)) return blocked('bandwidth_reserved');
      if (!energyRoom(actual, available, energyCap(tx, energySun))) return blocked('energy_reserved');
      if (siblings.length && !await funds(job, siblings)) return blocked('token_balance_reserved');
      if (job.order) {
        // The rental must back the entire signed Energy capacity, even if
        // the latest simulation happens to be lower. Otherwise TVM could burn
        // TRX under its fee_limit after a resource/state change.
        stages[0].energy = Math.floor(tx.raw_data.fee_limit / energySun);
        const reason = rentedQuotaBlocker(job, available, stages, netSun, energySun);
        if (reason) {
          if (!delivery || !['energy_shortfall', 'bandwidth_shortfall'].includes(reason)) return blocked(reason);
          // Require settled delivery before using the small extra allowance.
          // Approve must leave enough for BOTH calls; after it, count the
          // entire actual network fee, never an estimate or an included receipt.
          const previous = stage === 'swap' && job.steps.approval
            ? await confirmedApprovalFee(job.steps.approval) : { fee: 0, bandwidth: 0 };
          if (previous === null) return blocked('approval_fee_unconfirmed');
          const priorFee = BigInt(previous.fee), priorBandwidth = BigInt(previous.bandwidth);
          const { energyBurn, bandwidthBurn, bandwidthShortfall, extraBandwidthSteps } =
            executionBurn(available, stages, netSun, energySun);
          const energyCap = BigInt(energyFallbackCap(job.order.amountSun));
          const ordinaryBandwidth = BigInt(job.burnBudgetSun ?? 0);
          const totalBandwidth = bandwidthBurn + priorBandwidth;
          const maxEnergyGap = stages.reduce((sum, step) => sum + BigInt(step.energy), 0n) /
            BigInt(MAX_ENERGY_SHORTFALL_DIVISOR);
          if (energyBurn > maxEnergyGap * BigInt(energySun) || energyBurn + priorFee - priorBandwidth > energyCap ||
              (totalBandwidth > ordinaryBandwidth &&
                (!job.order.bandwidth || extraBandwidthSteps + Number(priorBandwidth > 0n) > 1 ||
                 bandwidthShortfall > MAX_BANDWIDTH_SHORTFALL ||
                 totalBandwidth - ordinaryBandwidth > BigInt(MAX_EXTRA_BANDWIDTH_SUN))))
            return blocked('rental_fallback_shortfall_too_large');
          const needed = energyBurn + bandwidthBurn;
          const permitted = BigInt(job.rentalFallbackSun) + BigInt(job.burnBudgetSun ?? 0);
          if (needed + priorFee > permitted) return blocked('rental_fallback_budget_exceeded');
          const paidAndReserved = BigInt(job.order.amountSun) + BigInt(job.paymentBurnSun ?? 0) + priorFee;
          if (paidAndReserved + needed > BigInt(job.feeBudgetSun)) return blocked('fee_budget_exceeded');
          const balance = remainingTrx(await tron.trx.getBalance(job.wallet), siblings);
          if (!Number.isSafeInteger(balance) || BigInt(balance) < BigInt(valueOf(job)) + needed)
            return blocked('insufficient_balance');
          if (!verifiedRentalDelivery(job, delivery, now())) return blocked('rental_not_ready');
          return true;
        }
        if (typed || siblings.length) {
          const principal = tx.raw_data.contract[0].parameter.value.call_value ?? 0;
          const netBurn = coversQuota(available, [{ energy: 0, bytes: signedBytes(tx) }]) ? 0 : signedBytes(tx) * netSun;
          if (!(remainingTrx(await tron.trx.getBalance(job.wallet), siblings) >= principal + netBurn))
            return blocked('insufficient_balance');
        }
        return true;
      }
      // For a no-rental quote, bound even total on-chain burn to the approved
      // caps; Bandwidth is accounted for separately from fee_limit.
      const accountBalance = await tron.trx.getBalance(job.wallet);
      const principal = job.steps.swap.raw_data.contract[0].parameter.value.call_value ?? 0;
      const energyCapacity = Math.floor(tx.raw_data.fee_limit / energySun);
      const ownBurn = Math.max(0, energyCapacity - Math.max(0, (available.EnergyLimit ?? 0) - (available.EnergyUsed ?? 0))) * energySun;
      const bwBurn = coversQuota(available, [{ energy: 0, bytes: signedBytes(tx) }]) ? 0 : signedBytes(tx) * netSun;
      return ownBurn + bwBurn <= (job.burnBudgetSun ?? 0) && remainingTrx(accountBalance, siblings) >= exposure + principal;
    },
    submit: tx => tron.trx.sendRawTransaction(tx),
  };
}

module.exports = { orderReady, coversQuota, makeChain, verifyAbsence, callerEnergy, signedBytes, simulate };
