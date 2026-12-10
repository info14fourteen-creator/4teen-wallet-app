const { randomBytes, createCipheriv, createDecipheriv, createHash } = require('node:crypto');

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
const publicColumns = "id, state, stage, expires_at, swap_hash, order_id, payment_hash, (journal ? 'payment') AS payment_attempted";
function createStore(pool, codec) {
  const retainSql = `DELETE FROM wallet_swap_relay WHERE state <> 'pending' AND updated_at < now() - interval '30 days'`;
  async function status(id, secret) {
    const result = await pool.query(`SELECT ${publicColumns} FROM wallet_swap_relay
      WHERE id = $1 AND access_digest = $2`, [id, digest(secret)]);
    return result.rows[0] ?? null;
  }
  return {
    status,
    async accept(envelope, secret) {
      const { id, wallet, order, steps, expiresAt, feeBudgetSun } = envelope;
      const fingerprint = digest(JSON.stringify([wallet, order, expiresAt, feeBudgetSun, envelope.burnBudgetSun, envelope.paymentBurnSun,
        ...['payment', 'approval', 'swap'].map(name => {
          const tx = steps[name];
          return tx ? [tx.txID, tx.signature] : null;
        })]));
      const result = await pool.query(`INSERT INTO wallet_swap_relay
        (id,wallet,access_digest,fingerprint,order_id,payment_hash,swap_hash,expires_at,payload,stage)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT DO NOTHING RETURNING ${publicColumns}`,
      [id, wallet, digest(secret), fingerprint, order?.id ?? null, steps.payment?.txID ?? null,
        steps.swap.txID, new Date(expiresAt), codec.seal(id, envelope),
        steps.payment ? 'payment' : steps.approval ? 'approval' : 'swap']);
      if (result.rows[0]) return result.rows[0];
      const existing = await pool.query(`SELECT ${publicColumns} FROM wallet_swap_relay
        WHERE id = $1 AND access_digest = $2 AND fingerprint = $3`, [id, digest(secret), fingerprint]);
      return existing.rows[0] ?? null;
    },
    async cancel(id, secret) {
      const result = await pool.query(`UPDATE wallet_swap_relay SET state = 'cancelled', payload = NULL, updated_at = now()
        WHERE id = $1 AND access_digest = $2 AND state = 'pending'
          AND NOT (journal ? 'swap')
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
      try {
        // Session lock covers readiness, durable claim and dispatch. An
        // abandoned process releases it with its PostgreSQL connection.
        const lock = await db.query('SELECT pg_try_advisory_lock(hashtextextended($1, 406071)) AS ok', [id]);
        if (!(locked = lock.rows[0].ok)) return;
        const { rows: [row] } = await db.query(`SELECT payload,journal,stage,swap_hash,expires_at FROM wallet_swap_relay
          WHERE id = $1 AND state = 'pending' AND next_run_at <= now()`, [id]);
        if (!row) return;
        const claim = async (stage, tx, now) => (await db.query(`UPDATE wallet_swap_relay SET
            journal = jsonb_set(journal, ARRAY[$2::text], $3::jsonb),
            stage = $2, updated_at = now()
          WHERE id = $1 AND state = 'pending' AND expires_at > now() AND payload IS NOT NULL`,
        [id, stage, JSON.stringify({ attemptedAt: now, hash: tx.txID, expiration: tx.raw_data.expiration,
          refBytes: tx.raw_data.ref_block_bytes, refHash: tx.raw_data.ref_block_hash })])).rowCount === 1;
        const envelope = row.payload ? codec.open(id, row.payload) : null;
        const outcome = await run(envelope, row.journal, claim, row);
        if (!outcome) return;
        await db.query(`UPDATE wallet_swap_relay SET state = $2, stage = $3,
          payload = CASE WHEN $2 <> 'pending' OR expires_at <= now() THEN NULL ELSE payload END,
          next_run_at = now() + make_interval(secs => $4), updated_at = now()
          WHERE id = $1 AND state = 'pending'`, [id, outcome.state, outcome.stage, envelope ? 3 : 30]);
      } finally {
        let broken = false;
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
