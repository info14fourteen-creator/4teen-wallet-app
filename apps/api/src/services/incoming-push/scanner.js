"use strict";
// Server copy of apps/mobile/src/notice/incoming-transfers.ts. Keep event keys
// and solid proof checks identical so the foreground scan and feed deduplicate.
Object.defineProperty(exports, "__esModule", { value: true });
exports.readSolidTokenAmount = readSolidTokenAmount;
exports.createIncomingTransferScanner = createIncomingTransferScanner;
const INDEX_OVERLAP_MS = 5 * 60_000;
const MAX_PAGES = 12;
const MAX_PROOFS_PER_SCAN = 12;
const hexHash = /^[a-f0-9]{64}$/i;
const tronAddress = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const safeSymbol = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,19}$/;
const transferTopic = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const obj = (value) => value && typeof value === 'object' ? value : {};
const positiveAmount = (value) => {
    if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value)))
        return;
    const amount = String(value);
    return /^[1-9][0-9]{0,77}$/.test(amount) ? amount : undefined;
};
const format = (raw, decimals) => {
    if (!decimals)
        return raw;
    const padded = raw.padStart(decimals + 1, '0');
    const fraction = padded.slice(-decimals).replace(/0+$/, '');
    return padded.slice(0, -decimals) + (fraction ? '.' + fraction : '');
};
function readSolidTokenAmount(value, txId, contractHex, walletHex) {
    const receipt = obj(value);
    if (String(receipt.id ?? '').toLowerCase() !== txId || !Number.isSafeInteger(receipt.blockNumber) ||
        receipt.blockNumber <= 0)
        return null;
    if (receipt.result === 'FAILED' || (receipt.receipt?.result && receipt.receipt.result !== 'SUCCESS'))
        return '0';
    if (receipt.receipt?.result !== 'SUCCESS')
        return null;
    const hex = (field) => String(field ?? '').toLowerCase().replace(/^0x/, '');
    const contract = hex(contractHex).replace(/^41(?=[a-f0-9]{40}$)/, '');
    const recipient = hex(walletHex).replace(/^41(?=[a-f0-9]{40}$)/, '');
    if (!/^[a-f0-9]{40}$/.test(contract) || !/^[a-f0-9]{40}$/.test(recipient))
        return null;
    let total = 0n;
    for (const entry of Array.isArray(receipt.log) ? receipt.log : []) {
        const log = obj(entry);
        if (hex(log.address).replace(/^41(?=[a-f0-9]{40}$)/, '') !== contract ||
            !Array.isArray(log.topics) || log.topics.length !== 3 ||
            hex(log.topics[0]) !== transferTopic || hex(log.topics[2]) !== recipient.padStart(64, '0') ||
            !/^0{24}[a-f0-9]{40}$/.test(hex(log.topics[1])) || hex(log.topics[1]) === hex(log.topics[2]) ||
            !hexHash.test(hex(log.data)))
            continue;
        total += BigInt('0x' + hex(log.data));
    }
    return String(total);
}
function createIncomingTransferScanner(deps) {
    const running = new Map();
    async function readPageRange(wallet, stream, min, max) {
        const rows = [];
        let fingerprint;
        const visited = new Set();
        for (let index = 0; index < MAX_PAGES; index++) {
            const page = await deps.page(wallet, stream, { min, max, fingerprint });
            rows.push(...page.rows);
            fingerprint = page.fingerprint;
            if (!fingerprint)
                return rows;
            if (visited.has(fingerprint))
                throw new Error('Repeated incoming transfer page');
            visited.add(fingerprint);
        }
        return null;
    }
    async function scan(wallet, tokens, allowed) {
        if (!allowed() || !tronAddress.test(wallet))
            return 0;
        const now = deps.now();
        const saved = await deps.read(wallet);
        if (!allowed())
            return 0;
        if (saved == null) {
            await deps.write(wallet, { since: now, through: now, seen: {} });
            return 0;
        }
        const cursor = obj(saved);
        if (!Number.isSafeInteger(cursor.since) || !Number.isSafeInteger(cursor.through) ||
            cursor.since > cursor.through || !cursor.seen || now <= cursor.since)
            return 0;
        const min = Math.max(cursor.since + 1, cursor.through - INDEX_OVERLAP_MS);
        let max = now;
        if (max < min)
            return 0;
        let pages;
        for (let attempt = 0; attempt < 3; attempt++) {
            if (!allowed())
                return 0;
            const pair = await Promise.all([readPageRange(wallet, 'trx', min, max), readPageRange(wallet, 'trc20', min, max)]);
            if (pair[0] && pair[1]) {
                pages = pair;
                break;
            }
            // Keep the same lower bound. A busy account can drain a shorter complete
            // interval without skipping pages or advancing through unread history.
            max = min + Math.floor((max - min) / 4);
        }
        if (!pages || !allowed())
            return 0;
        const seen = new Map(Object.entries(cursor.seen).filter(([, time]) => Number.isSafeInteger(time) && time >= min));
        const candidates = new Map();
        for (const [source, rows] of [['trx', pages[0]], ['trc20', pages[1]]]) {
            for (const value of rows) {
                const row = obj(value);
                const blockTime = row.block_timestamp;
                const hash = source === 'trx' ? row.txID : row.transaction_id;
                if (typeof hash !== 'string' || !hexHash.test(hash) || !Number.isSafeInteger(blockTime) ||
                    blockTime < min || blockTime > max)
                    continue;
                const txId = hash.toLowerCase();
                if (source === 'trx') {
                    const contracts = obj(row.raw_data).contract;
                    const contract = Array.isArray(contracts) && contracts.length === 1 ? obj(contracts[0]) : {};
                    const args = obj(obj(contract.parameter).value);
                    const sender = deps.normalizeAddress(args.owner_address);
                    const amount = positiveAmount(args.amount);
                    if (contract.type !== 'TransferContract' || row.ret?.[0]?.contractRet !== 'SUCCESS' ||
                        deps.normalizeAddress(args.to_address) !== wallet || !tronAddress.test(sender) || sender === wallet || !amount)
                        continue;
                    const key = `incoming:${txId}:trx`;
                    if (!seen.has(key))
                        candidates.set(key, { event: { key, txId, timestamp: blockTime, amount: format(amount, 6), symbol: 'TRX' } });
                }
                else {
                    const tokenInfo = obj(row.token_info);
                    const token = deps.normalizeAddress(tokenInfo.address);
                    const trusted = tokens.get(token);
                    const decimals = trusted?.decimals ?? tokenInfo.decimals;
                    const sender = deps.normalizeAddress(row.from);
                    if (!trusted || !safeSymbol.test(trusted.symbol) || !Number.isInteger(decimals) || decimals < 0 || decimals > 36 ||
                        row.type !== 'Transfer' || deps.normalizeAddress(row.to) !== wallet || !tronAddress.test(sender) ||
                        sender === wallet || !positiveAmount(row.value))
                        continue;
                    const key = `incoming:${txId}:${token}`;
                    if (!seen.has(key))
                        candidates.set(key, { token, decimals, event: { key, txId, timestamp: blockTime, amount: '', symbol: trusted.symbol } });
                }
            }
        }
        let posted = 0, proofs = 0, incomplete = false;
        for (const { event, token, decimals } of [...candidates.values()].sort((a, b) => a.event.timestamp - b.event.timestamp)) {
            if (!allowed())
                return posted;
            if (token) {
                if (++proofs > MAX_PROOFS_PER_SCAN) {
                    incomplete = true;
                    break;
                }
                // The indexer is discovery only: show the value from a solid receipt.
                const proof = await deps.tokenTransfer(wallet, event.txId, token).catch(() => null);
                if (!allowed())
                    return posted;
                if (!proof) {
                    incomplete = true;
                    continue;
                }
                const amount = positiveAmount(proof.amount);
                if (!amount || proof.initiator === wallet) {
                    seen.set(event.key, event.timestamp);
                    continue;
                }
                event.amount = format(amount, decimals);
            }
            if (await deps.notify(wallet, event, allowed))
                posted++;
            if (!allowed())
                return posted;
            seen.set(event.key, event.timestamp);
        }
        const through = incomplete ? cursor.through : Math.max(cursor.through, max);
        await deps.write(wallet, { since: cursor.since, through, seen: Object.fromEntries([...seen].filter(([, time]) => time >= through - INDEX_OVERLAP_MS)) });
        return posted;
    }
    return {
        scan(wallet, tokens, allowed) {
            const existing = running.get(wallet);
            if (existing)
                return existing;
            const pending = scan(wallet, tokens, allowed).finally(() => { running.delete(wallet); });
            running.set(wallet, pending);
            return pending;
        },
    };
}
