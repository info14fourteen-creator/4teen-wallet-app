const { TronWeb } = require('tronweb');
const MAX_EXECUTION_MARGIN_MS = 4_000;
const transferTopic = TronWeb.sha3('Transfer(address,address,uint256)').slice(2).toLowerCase();
const hexString = value => typeof value === 'string' ? value.toLowerCase().replace(/^0x/, '') : '';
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
function quotaBlocker(resources, stages) {
  if (!resources || typeof resources !== 'object' || resources.Error) return 'quota_unavailable';
  const values = ['EnergyLimit', 'EnergyUsed', 'NetLimit', 'NetUsed', 'freeNetLimit', 'freeNetUsed']
    .map(key => resources[key] ?? 0);
  if (!values.every(n => Number.isSafeInteger(n) && n >= 0)) return 'quota_unavailable';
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
function signedBytes(tx) {
  const raw = tx.raw_data_hex.length / 2;
  const lengthBytes = raw >= 128 ? 2 : 1;
  return 1 + lengthBytes + raw + 64 + 67;
}
function simulate(tron, tx, checkTransferResult = false) {
  const value = tx.raw_data.contract[0].parameter.value;
  return tron.fullNode.request('wallet/triggerconstantcontract', {
    owner_address: value.owner_address, contract_address: value.contract_address,
    data: value.data, visible: false, call_value: value.call_value ?? 0,
  }, 'post').then(result => {
    const ret = result?.transaction?.ret;
    const units = result?.energy_used;
    const output = result?.constant_result;
    if (checkTransferResult && (!Array.isArray(output) || output.length !== 1 ||
      !/^(?:|0{63}1)$/.test(hexString(output[0])) || typeof output[0] !== 'string')) return null;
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
  return Math.max(job.kind === 'send_transfer' ? 0 : 1,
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
  async function receipt(tx, proof, onSolidReceipt, transfer) {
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
    const solid = classify(info, 'solid', contract !== 'TransferContract');
    if (solid) {
      if (Number.isSafeInteger(info.blockTimeStamp) && info.blockTimeStamp > 0) onSolidReceipt?.(info.blockTimeStamp);
      return solid;
    }
    if (proof && now() > proof.expiration && await verifyAbsence(proof,
      () => tron.solidityNode.request('walletsolidity/getnowblock'), (start, end) => tron.trx.getBlockRange(start, end),
      async height => (await tron.solidityNode.request(
        'walletsolidity/gettransactioncountbyblocknum', { num: height }, 'post'))?.count,
      height => tron.solidityNode.request('walletsolidity/getblockbynum', { num: height }, 'post'))) return 'absent';
    if (!contract) return 'unknown'; // expired ciphertext has already been shredded
    const included = await tron.fullNode.request('wallet/gettransactioninfobyid', body, 'post');
    return classify(included, 'included', contract === 'TriggerSmartContract') ?? 'unknown';
  }
  return {
    receipt,
    async readiness(job, stage, tx) {
      const blocked = reason => {
        onReadinessBlocked?.({ ...(job.id && { jobId: job.id }), stage, reason });
        return false;
      };
      const params = await tron.trx.getChainParameters();
      const unit = name => Number(params.find(item => item.key === name)?.value);
      const netSun = unit('getTransactionFee'), energySun = unit('getEnergyFee');
      if (![netSun, energySun, job.feeBudgetSun].every(x => Number.isSafeInteger(x) && x > 0)) return blocked('fee_parameters_unavailable');
      const exposure = (job.order?.amountSun ?? 0) + Object.values(job.steps).reduce((sum, step) =>
        sum + (step.raw_data.fee_limit ?? 0) + signedBytes(step) * netSun, 0);
      if (!Number.isSafeInteger(exposure) || exposure > job.feeBudgetSun) return blocked('fee_budget_exceeded');
      if (stage === 'payment') {
        const [row, live, account, balance] = await Promise.all([readOrder(job.order.id),
          tron.trx.getAccountResources(job.wallet), tron.trx.getAccount(job.order.paymentAddress),
          tron.trx.getBalance(job.wallet)]);
        const fields = ['EnergyLimit', 'EnergyUsed', 'NetLimit', 'NetUsed', 'freeNetLimit', 'freeNetUsed'];
        if (!live || live.Error || !fields.every(key => Number.isSafeInteger(live[key] ?? 0) && (live[key] ?? 0) >= 0) ||
            !account?.address) return false;
        const projected = { ...live, EnergyLimit: (live.EnergyLimit ?? 0) + job.order.energy,
          NetLimit: (live.NetLimit ?? 0) + job.order.bandwidth };
        const paymentBytes = signedBytes(tx);
        if ((live.NetLimit ?? 0) - (live.NetUsed ?? 0) >= paymentBytes) projected.NetUsed = (live.NetUsed ?? 0) + paymentBytes;
        else if ((live.freeNetLimit ?? 0) - (live.freeNetUsed ?? 0) >= paymentBytes)
          projected.freeNetUsed = (live.freeNetUsed ?? 0) + paymentBytes;
        else if (paymentBytes * netSun > (job.paymentBurnSun ?? 0)) return false;
        const stages = [job.steps.approval, job.steps.swap].filter(Boolean).map(step =>
          ({ energy: Math.floor(step.raw_data.fee_limit / energySun), bytes: signedBytes(step) }));
        const principal = job.steps.swap.raw_data.contract[0].parameter.value.call_value ?? 0;
        if (!matchesOrder(job, row) || row.paymentStatus !== 'unpaid' || row.paymentTxHash ||
            Date.parse(row.expiresAt) !== job.order.expiresAt || balance < exposure + principal || !coversQuota(projected, stages)) return false;
        const preflight = job.steps.approval ?? job.steps.swap;
        const estimate = await callerEnergy(tron, job, preflight, await simulate(tron, preflight, job.kind === 'send_transfer'));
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
        if (!orderReady(job, row, now(), stage === 'swap' && Boolean(job.steps.approval))) return blocked('rental_not_ready');
      }
      let estimate;
      try {
        estimate = await callerEnergy(tron, job, tx, await simulate(tron, tx, job.kind === 'send_transfer'));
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
      const available = await tron.trx.getAccountResources(job.wallet).catch(() => null);
      if (!available) return blocked('quota_unavailable');
      if (job.order) {
        const reason = quotaBlocker(available, stages);
        return reason ? blocked(reason) : true;
      }
      // For a no-rental quote, bound even total on-chain burn to the approved
      // caps; Bandwidth is accounted for separately from fee_limit.
      const accountBalance = await tron.trx.getBalance(job.wallet);
      const principal = job.steps.swap.raw_data.contract[0].parameter.value.call_value ?? 0;
      const ownBurn = Math.max(0, estimate - Math.max(0, (available?.EnergyLimit ?? 0) - (available?.EnergyUsed ?? 0))) * energySun;
      const bwBurn = coversQuota(available, [{ energy: 0, bytes: signedBytes(tx) }]) ? 0 : signedBytes(tx) * netSun;
      return ['EnergyLimit', 'EnergyUsed'].every(key => Number.isSafeInteger(available?.[key] ?? 0)) &&
        ownBurn + bwBurn <= (job.burnBudgetSun ?? 0) && accountBalance >= exposure + principal;
    },
    submit: tx => tron.trx.sendRawTransaction(tx),
  };
}

module.exports = { orderReady, coversQuota, makeChain, verifyAbsence, callerEnergy, signedBytes, simulate };
