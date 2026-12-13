const { randomBytes, createCipheriv, createDecipheriv, createHash } = require('node:crypto');
const { isRelayContractKind } = require('./contract-intent');

function createCodec(keyHex) {
  if (!/^[a-f0-9]{64}$/i.test(keyHex ?? '')) throw new Error('Invalid swap relay encryption key');
  const key = Buffer.from(keyHex, 'hex');
  return {
    seal(id, job) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from('4teen:swap-relay:v1:' + id));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(job)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
    },
    open(id, payload) {
      const data = Buffer.from(payload, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAAD(Buffer.from('4teen:swap-relay:v1:' + id));
      decipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString());
    },
  };
}

const digest = value => createHash('sha256').update(value).digest('hex');
const publicColumns = `id, state, stage, expires_at, swap_hash, order_id, payment_hash,
  COALESCE(journal->>'kind', 'swap') AS kind,
  (journal ? 'payment') AS payment_attempted, (journal ? 'swapIncluded') AS swap_included,
  (journal ? 'stopRequested') AS stop_requested,
  COALESCE(journal->>'paymentOutcome', CASE WHEN journal ? 'payment' THEN 'unknown' ELSE 'not-attempted' END) AS payment_outcome,
  COALESCE(journal->>'approvalOutcome', CASE WHEN journal ? 'approval' THEN 'unknown' ELSE 'not-attempted' END) AS approval_outcome`;
// A disconnected worker may still own a call it durably claimed. Do not
// acknowledge a stop or allow another dispatch while this marker is live.
const noLiveDispatch = `(NOT (journal ? 'dispatching') OR
  (journal #>> '{dispatching,expiration}')::bigint <= extract(epoch FROM clock_timestamp()) * 1000)`;
const siblingRows = async (db, wallet, id = '') => (await db.query(`SELECT id, reservation,
    COALESCE(journal->>'kind','swap') AS kind, journal ? 'payment' AS payment_attempted
    FROM wallet_swap_relay WHERE wallet=$1 AND state='pending' AND id<>$2`, [wallet, id])).rows;
const walletLockSql = 'hashtextextended($1, 406072)';
function createStore(pool, codec, { outgoingPush = () => false, reserve } = {}) {
  const retainSql = `DELETE FROM wallet_swap_relay WHERE state <> 'pending' AND updated_at < now() - interval '30 days'`;
  async function status(id, secret) {
    const result = await pool.query(`SELECT ${publicColumns} FROM wallet_swap_relay
      WHERE id = $1 AND access_digest = $2`, [id, digest(secret)]);
    return result.rows[0] ?? null;
  }
  return {
    status,
    async reservations(wallet) { return reserve ? siblingRows(pool, wallet) : []; },
    async accept(envelope, secret) {
      const { id, wallet, order, steps, expiresAt, feeBudgetSun } = envelope;
      const kind = envelope.kind ?? 'swap';
      const send = kind === 'send_transfer';
      const typed = send || isRelayContractKind(kind);
      const fingerprint = digest(JSON.stringify([wallet, order, expiresAt, feeBudgetSun, envelope.burnBudgetSun, envelope.paymentBurnSun,
        ...(typed ? [kind, envelope.intent] : []),
        ...['payment', 'approval', 'swap'].map(name => {
          const tx = steps[name];
          return tx ? [tx.txID, tx.signature] : null;
        })]));
      const access = digest(secret);
      const lookup = async db => (await db.query(`SELECT ${publicColumns} FROM wallet_swap_relay
        WHERE id = $1 AND access_digest = $2 AND fingerprint = $3`, [id, access, fingerprint])).rows[0] ?? null;
      const insert = async (db, reservation) => (await db.query(`INSERT INTO wallet_swap_relay
        (id,wallet,access_digest,fingerprint,order_id,payment_hash,swap_hash,expires_at,payload,stage,journal${reserve ? ',reservation' : ''})
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb${reserve ? ',$12::jsonb' : ''})
        ON CONFLICT DO NOTHING RETURNING ${publicColumns}`,
      [id, wallet, access, fingerprint, order?.id ?? null, steps.payment?.txID ?? null,
        steps.swap.txID, new Date(expiresAt), codec.seal(id, envelope),
        steps.payment ? 'payment' : steps.approval ? 'approval' : 'swap',
        JSON.stringify(send ? { kind, transfer: { ...envelope.intent, wallet } } : typed ? { kind } : {}),
        ...(reserve ? [JSON.stringify(reservation)] : [])])).rows[0] ?? lookup(db);
      if (!reserve) return insert(pool);
      const db = await pool.connect();
      let broken = false;
      try {
        await db.query('BEGIN');
        await db.query(`SELECT pg_advisory_xact_lock(${walletLockSql})`, [wallet]);
        let row = await lookup(db);
        if (!row) {
          const siblings = await siblingRows(db, wallet);
          // Pre-migration jobs remain recoverable, but their unknown spend is
          // never shared with a newly accepted operation.
          if (!siblings.some(pending => pending.kind === kind || !pending.reservation)) {
            const reservation = await reserve(envelope, siblings);
            if (reservation) row = await insert(db, reservation);
          }
        }
        await db.query('COMMIT');
        return row;
      } catch (error) {
        try { await db.query('ROLLBACK'); } catch { broken = true; }
        throw error;
      } finally { db.release(broken); }
    },
    async cancel(id, secret) {
      const result = await pool.query(`UPDATE wallet_swap_relay SET
          state = CASE WHEN journal ?| ARRAY['payment', 'approval'] THEN 'pending' ELSE 'cancelled' END,
          ${reserve ? "reservation = CASE WHEN journal ?| ARRAY['payment', 'approval'] THEN reservation ELSE NULL END," : ''}
          journal = journal || '{"stopRequested":true}'::jsonb,
          payload = NULL, next_run_at = now(), updated_at = now()
        WHERE id = $1 AND access_digest = $2 AND state = 'pending'
          AND NOT (journal ?| ARRAY['swap', 'stopRequested']) AND ${noLiveDispatch}
        RETURNING ${publicColumns}`, [id, digest(secret)]);
      return result.rows[0] ?? status(id, secret);
    },
    async due() {
      const { rows } = await pool.query(`SELECT id FROM wallet_swap_relay
        WHERE state = 'pending' AND next_run_at <= now() ORDER BY next_run_at LIMIT 20`);
      return rows.map(row => row.id);
    },
    async withJob(id, run) {
      const db = await pool.connect();
      let locked = false;
      let broken = false;
      try {
        // Session lock covers readiness, durable claim and dispatch. An
        // abandoned process releases it with its PostgreSQL connection.
        const lock = await db.query('SELECT pg_try_advisory_lock(hashtextextended($1, 406071)) AS ok', [id]);
        if (!(locked = lock.rows[0].ok)) return;
        const { rows: [row] } = await db.query(`SELECT wallet,payload,journal,stage,swap_hash,expires_at FROM wallet_swap_relay
          WHERE id = $1 AND state = 'pending' AND next_run_at <= now()`, [id]);
        if (!row) return;
        const claim = async (stage, tx, now, dispatch) => {
          const expiration = tx.raw_data.expiration;
          const claimed = await db.query(`UPDATE wallet_swap_relay SET
            journal = jsonb_set(journal, ARRAY[$2::text], $3::jsonb)
              || jsonb_build_object('dispatching', jsonb_build_object('expiration', $4::bigint)),
            stage = $2, updated_at = now()
          WHERE id = $1 AND state = 'pending' AND expires_at > now() AND payload IS NOT NULL
            AND NOT (journal ?| ARRAY['stopRequested', 'reconcileOnly'])
            AND ${noLiveDispatch} AND $4 > extract(epoch FROM clock_timestamp()) * 1000`,
          [id, stage, JSON.stringify({ attemptedAt: now, hash: tx.txID, expiration,
            refBytes: tx.raw_data.ref_block_bytes, refHash: tx.raw_data.ref_block_hash }), expiration]);
          if (claimed.rowCount !== 1) return false;
          try { await dispatch?.(); }
          finally {
            await db.query("UPDATE wallet_swap_relay SET journal = journal - 'dispatching' WHERE id=$1", [id]);
          }
          return true;
        };
        const envelope = row.payload ? codec.open(id, row.payload) : null;
        const withWallet = async work => {
          if (!reserve) return work([]);
          const lock = await db.query(`SELECT pg_try_advisory_lock(${walletLockSql}) AS ok`, [row.wallet]);
          if (!lock.rows[0].ok) return false;
          try { return await work(await siblingRows(db, row.wallet, id)); }
          finally {
            try { await db.query(`SELECT pg_advisory_unlock(${walletLockSql})`, [row.wallet]); }
            catch { broken = true; }
          }
        };
        const outcome = await run(envelope, row.journal, claim, row, withWallet);
        if (!outcome) return;
        const patch = Object.fromEntries(['paymentOutcome', 'approvalOutcome', 'reconcileOnly']
          .filter(key => Object.hasOwn(outcome, key)).map(key => [key, outcome[key]]));
        const update = `UPDATE wallet_swap_relay SET state = $2, stage = $3,
          ${reserve ? "reservation = CASE WHEN $2 = 'pending' THEN reservation ELSE NULL END," : ''}
          payload = CASE WHEN $2 <> 'pending' OR expires_at <= now() OR $6::jsonb ? 'reconcileOnly' THEN NULL ELSE payload END,
          next_run_at = now() + make_interval(secs => $4), updated_at = now(),
          journal = ((CASE WHEN $5::boolean THEN jsonb_set(journal, '{swapIncluded}', 'true'::jsonb)
                           ELSE journal - 'swapIncluded' END) || $6::jsonb)
                    - (CASE WHEN $2 <> 'pending' THEN 'transfer' ELSE '' END)
          WHERE id = $1 AND state = 'pending' AND (journal ? 'stopRequested') = $7::boolean`;
        const args = [id, outcome.state, outcome.stage, envelope ? 3 : 30, outcome.included === true,
          JSON.stringify(patch), row.journal.stopRequested === true];
        if (!outgoingPush() || outcome.stage !== 'swap' || !['confirmed', 'failed'].includes(outcome.state) ||
            !Number.isSafeInteger(outcome.timestamp) || outcome.timestamp <= 0) {
          await db.query(update, args);
          return;
        }
        // Persist the terminal status and make its push durable in one statement.
        // An app watch or another relay pass can never enqueue a duplicate hash.
        await db.query(`WITH settlement AS (${update} RETURNING wallet,swap_hash,COALESCE(journal->>'kind','swap') AS kind),
          event AS (
            INSERT INTO incoming_push_events(wallet,event_key,data)
          SELECT s.wallet,s.swap_hash,jsonb_build_object('key',s.swap_hash,'type',$8::text,
            'purpose',s.kind,'timestamp',$9::bigint)
            FROM settlement s WHERE EXISTS (
              SELECT 1 FROM incoming_push_devices d WHERE d.wallet=s.wallet AND d.outgoing AND d.expires_at>now()
              AND d.start_ms<=$9 AND d.outgoing_start_ms<=$9)
            ON CONFLICT (wallet,event_key) DO NOTHING RETURNING seq,wallet)
          INSERT INTO incoming_push_jobs(event_seq,device_id)
          SELECT e.seq,d.id FROM event e JOIN incoming_push_devices d ON d.wallet=e.wallet
          WHERE d.outgoing AND d.expires_at>now() AND d.start_ms<=$9 AND d.outgoing_start_ms<=$9`,
        [...args, outcome.state === 'confirmed' ? 'success' : 'error', outcome.timestamp]);
      } finally {
        if (locked) {
          try { await db.query('SELECT pg_advisory_unlock(hashtextextended($1, 406071))', [id]); }
          catch { broken = true; }
        }
        db.release(broken);
      }
    },
    async shredExpired() {
      await pool.query(`UPDATE wallet_swap_relay SET payload = NULL WHERE expires_at <= now() AND payload IS NOT NULL`);
    },
    async prune() { await pool.query(retainSql); },
  };
}

module.exports = { createCodec, createStore };
