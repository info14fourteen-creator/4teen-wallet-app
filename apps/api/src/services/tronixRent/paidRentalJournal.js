const initializedPools = new WeakSet();

async function ensureTable(pool) {
  if (initializedPools.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tronix_paid_rental_intents (
      operation_key TEXT PRIMARY KEY,
      receiver_address TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unresolved',
      state JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS tronix_paid_rental_intents_receiver_status_idx
    ON tronix_paid_rental_intents (receiver_address, status)
  `);
  initializedPools.add(pool);
}

async function withPaidRentalIntent(pool, key, receiver, fn) {
  if (!key || !receiver) throw new Error('Paid rental requires operation key and receiver');
  await ensureTable(pool);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [receiver]);
    const owner = await client.query(
      'SELECT receiver_address FROM tronix_paid_rental_intents WHERE operation_key = $1',
      [key]
    );
    if (owner.rows.length && owner.rows[0].receiver_address !== receiver) {
      throw new Error('Paid rental operation key belongs to another receiver');
    }
    const existing = await client.query(
      'SELECT state, status FROM tronix_paid_rental_intents WHERE operation_key = $1 AND receiver_address = $2',
      [key, receiver]
    );
    if (!existing.rows.length) {
      const unresolved = await client.query(
        `SELECT operation_key FROM tronix_paid_rental_intents
         WHERE receiver_address = $1 AND status <> 'completed' LIMIT 1`,
        [receiver]
      );
      if (unresolved.rows.length) {
        throw new Error('Unresolved rental for receiver requires reconciliation before another payment');
      }
    }
    let state = existing.rows[0]?.state || null;
    const save = async patch => {
      state = { ...(state || {}), ...patch };
      const status = state.journalStatus === 'completed' ? 'completed' : 'unresolved';
      const saved = await client.query(
        `INSERT INTO tronix_paid_rental_intents (operation_key, receiver_address, status, state)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (operation_key) DO UPDATE SET
           status = EXCLUDED.status, state = EXCLUDED.state, updated_at = NOW()
         WHERE tronix_paid_rental_intents.receiver_address = EXCLUDED.receiver_address`,
        [key, receiver, status, JSON.stringify(state)]
      );
      if (saved.rowCount !== 1) throw new Error('Paid rental operation key belongs to another receiver');
      return state;
    };
    return await fn({ state, save });
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [receiver]).catch(() => null);
    client.release();
  }
}

module.exports = { withPaidRentalIntent };
