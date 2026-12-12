const { createHash, randomUUID } = require('node:crypto');
const { TronWeb } = require('tronweb');
const { isOutgoingPurpose } = require('./outgoing');
const digest = text => createHash('sha256').update(text).digest('hex');
const subscriptionScope = (wallet, secretHash) => digest(`${wallet}:${secretHash}`);
const hex = /^[a-f0-9]{64}$/;
const tokenFormat = /^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{4,160}\]$/;
const isWallet = address => typeof address === 'string' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address) && TronWeb.isAddress(address);
function registration({ wallet, token, secret, locale = 'en', outgoing = false }) {
  if (!isWallet(wallet) || typeof token !== 'string' || !tokenFormat.test(token) ||
      typeof secret !== 'string' || !hex.test(secret) || typeof outgoing !== 'boolean' ||
      typeof locale !== 'string' || !/^[a-z]{2}(?:-[A-Z]{2})?$/.test(locale)) {
    throw Object.assign(new Error('Invalid registration'), { status: 400 });
  }
  const fields = [wallet, token, secret, locale];
  return { wallet, token, secretHash: digest(secret), locale, outgoing,
    binding: digest(JSON.stringify(outgoing ? [...fields, 'outgoing'] : fields)) };
}
function createRepository(pool, { now = Date.now } = {}) {
  const tron = new TronWeb({ fullHost: 'https://api.trongrid.io' });
  const query = (sql, args) => pool.query(sql, args);
  const authenticate = (wallet, secret) => isWallet(wallet) && typeof secret === 'string' && hex.test(secret);

  async function withSubscriptionLock(scope, work) {
    const client = await pool.connect();
    try {
      // Statements after the lock must see the previous holder's commit.
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('4teen:incoming-push:' || $1::text, 0))", [scope]);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  return {
    async challenge(input) {
      const { wallet, secretHash, binding, outgoing } = registration(input);
      const scope = subscriptionScope(wallet, secretHash);
      const id = randomUUID(), expires = now() + 5 * 60_000;
      const message = [outgoing ? '4TEEN Wallet incoming and outgoing notifications' : '4TEEN Wallet incoming notifications', 'Register this device only. No transaction or payment.',
        wallet, id, binding, new Date(expires).toISOString()].join('\n');
      await withSubscriptionLock(scope, client => client.query(
        `INSERT INTO incoming_push_challenges(id,message,binding,expires_at,subscription_scope)
         VALUES($1,$2,$3,to_timestamp($4 / 1000.0),$5)`, [id, message, binding, expires, scope]));
      return { id, message };
    },
    async register(input) {
      const { wallet, token, secretHash, locale, binding, outgoing } = registration(input);
      const { challengeId, proof } = input;
      if (typeof challengeId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(challengeId) ||
          typeof proof !== 'string' || !/^(?:0x)?[a-f\d]{130}$/i.test(proof)) return false;
      const scope = subscriptionScope(wallet, secretHash);
      const check = await query(`SELECT message FROM incoming_push_challenges
        WHERE id=$1 AND binding=$2 AND subscription_scope=$3 AND expires_at>now()`, [challengeId, binding, scope]);
      if (!check.rowCount) return false;
      let address;
      try { address = await tron.trx.verifyMessageV2(check.rows[0].message, proof); } catch { return false; }
      if (address !== wallet) return false;
      return withSubscriptionLock(scope, async client => {
        // Verification may have started before revocation. Only a challenge
        // still present under the lock can authorize a device write.
        const used = await client.query(`DELETE FROM incoming_push_challenges
          WHERE id=$1 AND binding=$2 AND subscription_scope=$3 AND expires_at>clock_timestamp() RETURNING id`,
          [challengeId, binding, scope]);
        if (!used.rowCount) return false;
        const ms = now();
        await client.query('INSERT INTO incoming_push_wallets(wallet,cursor) VALUES($1,$2) ON CONFLICT DO NOTHING', [wallet, { since: ms, through: ms, seen: {} }]);
        await client.query('SELECT wallet FROM incoming_push_wallets WHERE wallet=$1 FOR UPDATE', [wallet]);
        await client.query('DELETE FROM incoming_push_devices WHERE wallet=$1 AND token=$2 AND secret_hash<>$3', [wallet, token, secretHash]);
        await client.query(`INSERT INTO incoming_push_devices(wallet,secret_hash,token,locale,start_ms,expires_at,outgoing,outgoing_start_ms)
          VALUES($1,$2,$3,$4,$5::bigint,now()+interval '90 days',$6::boolean,CASE WHEN $6::boolean THEN $5::bigint ELSE NULL END)
          ON CONFLICT(wallet,secret_hash) DO UPDATE SET token=excluded.token,locale=excluded.locale,
          start_ms=CASE WHEN incoming_push_devices.expires_at<=now() THEN excluded.start_ms ELSE incoming_push_devices.start_ms END,
          expires_at=excluded.expires_at,outgoing=excluded.outgoing,
          outgoing_start_ms=CASE WHEN NOT excluded.outgoing THEN NULL
            WHEN NOT incoming_push_devices.outgoing OR incoming_push_devices.expires_at<=now() THEN excluded.outgoing_start_ms
            ELSE incoming_push_devices.outgoing_start_ms END`, [wallet, secretHash, token, locale, ms, outgoing]);
        return true;
      });
    },
    async touch(wallet, secret) {
      if (!authenticate(wallet, secret)) return false;
      const { rowCount } = await query(`UPDATE incoming_push_devices SET expires_at=now()+interval '90 days'
        WHERE wallet=$1 AND secret_hash=$2 AND expires_at>now()`, [wallet, digest(secret)]);
      return rowCount > 0;
    },
    async feed(wallet, secret, after = '0', includeOutgoing = false) {
      if (!authenticate(wallet, secret) || typeof after !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(after) || BigInt(after) > 9223372036854775807n) return null;
      const device = await query('SELECT start_ms,outgoing_start_ms FROM incoming_push_devices WHERE wallet=$1 AND secret_hash=$2 AND expires_at>now()', [wallet, digest(secret)]);
      if (!device.rowCount) return null;
      const { rows } = await query(`SELECT data,seq FROM incoming_push_events
        WHERE wallet=$1 AND seq>$2 AND (data->>'timestamp')::bigint >= $3
        AND (event_key LIKE 'incoming:%' OR (data->>'timestamp')::bigint >= $4::bigint) ORDER BY seq LIMIT 50`,
        [wallet, after, device.rows[0].start_ms, includeOutgoing === true ? device.rows[0].outgoing_start_ms : null]);
      return rows.map(row => ({ ...row.data, sequence: row.seq }));
    },
    async revoke(wallet, secret) {
      if (!authenticate(wallet, secret)) return false;
      const secretHash = digest(secret);
      const scope = subscriptionScope(wallet, secretHash);
      return withSubscriptionLock(scope, async client => {
        // A device row need not exist yet. Invalidate all earlier challenges
        // for this subscription in the same transaction as the device delete.
        await client.query('DELETE FROM incoming_push_challenges WHERE subscription_scope=$1', [scope]);
        return (await client.query('DELETE FROM incoming_push_devices WHERE wallet=$1 AND secret_hash=$2',
          [wallet, secretHash])).rowCount > 0;
      });
    },
    async watchOutgoing(wallet, secret, hash, purpose) {
      if (!authenticate(wallet, secret) || typeof hash !== 'string' || !hex.test(hash) || !isOutgoingPurpose(purpose)) return false;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const valid = await client.query(`SELECT w.wallet FROM incoming_push_wallets w
          JOIN incoming_push_devices d ON w.wallet=d.wallet
          WHERE w.wallet=$1 AND d.secret_hash=$2 AND d.expires_at>now() AND d.outgoing FOR UPDATE OF w`, [wallet, digest(secret)]);
        if (!valid.rowCount) { await client.query('ROLLBACK'); return false; }
        const existing = await client.query(`SELECT purpose FROM outgoing_push_watches WHERE wallet=$1 AND tx_id=$2
          UNION ALL SELECT data->>'purpose' FROM incoming_push_events WHERE wallet=$1 AND event_key=$2`, [wallet, hash]);
        if (existing.rowCount) {
          await client.query('COMMIT');
          return existing.rows.every(row => row.purpose === purpose);
        }
        const result = await client.query(`INSERT INTO outgoing_push_watches(wallet,tx_id,purpose)
          SELECT $1,$2,$3 WHERE (SELECT count(*) FROM outgoing_push_watches WHERE wallet=$1)<16`, [wallet, hash, purpose]);
        await client.query('COMMIT');
        return result.rowCount > 0;
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    },
    async claimOutgoing() {
      return (await query(`WITH due AS (
        SELECT w.wallet,w.tx_id FROM outgoing_push_watches w
        WHERE w.next_at<=now() AND w.created_at>=now()-interval '20 minutes'
        AND EXISTS(SELECT 1 FROM incoming_push_devices d WHERE d.wallet=w.wallet AND d.expires_at>now() AND d.outgoing)
        ORDER BY w.next_at LIMIT 8 FOR UPDATE SKIP LOCKED)
        UPDATE outgoing_push_watches w SET attempts=w.attempts+1,
          next_at=now()+make_interval(secs=>LEAST(120,10*(1<<LEAST(w.attempts,4))))
        FROM due WHERE w.wallet=due.wallet AND w.tx_id=due.tx_id
        RETURNING w.wallet,w.tx_id,w.purpose,floor(extract(epoch FROM w.created_at)*1000)::bigint-15000 AS start_ms`)).rows;
    },
    async finishOutgoing(watch) {
      await query('DELETE FROM outgoing_push_watches WHERE wallet=$1 AND tx_id=$2 AND purpose=$3',
        [watch.wallet, watch.tx_id, watch.purpose]);
    },
    async claimWallets() {
      return (await query(`WITH due AS (SELECT w.wallet FROM incoming_push_wallets w WHERE w.next_scan<=now()
        AND EXISTS(SELECT 1 FROM incoming_push_devices d WHERE d.wallet=w.wallet AND d.expires_at>now())
        ORDER BY w.next_scan LIMIT 4 FOR UPDATE SKIP LOCKED)
        UPDATE incoming_push_wallets w SET next_scan=now()+interval '2 minutes' FROM due WHERE w.wallet=due.wallet
        RETURNING w.wallet,w.cursor`)).rows;
    },
    async checkpoint(wallet, cursor) {
      await query(`UPDATE incoming_push_wallets SET cursor=$2,next_scan=now()+interval '45 seconds' WHERE wallet=$1`, [wallet, cursor]);
    },
    async record(wallet, event) {
      const result = await query(`WITH event AS (
        INSERT INTO incoming_push_events(wallet,event_key,data) VALUES ($1,$2,$3)
        ON CONFLICT(wallet,event_key) DO NOTHING RETURNING seq)
        INSERT INTO incoming_push_jobs(event_seq,device_id)
        SELECT event.seq,d.id FROM event CROSS JOIN incoming_push_devices d
        WHERE d.wallet=$1 AND d.expires_at>now() AND d.start_ms<=$4
        AND ($5::boolean OR (d.outgoing AND d.outgoing_start_ms<=$4)) RETURNING event_seq`,
        [wallet, event.key, event, event.timestamp, event.key.startsWith('incoming:')]);
      return result.rowCount > 0;
    },
    async claimJobs() {
      return (await query(`WITH due AS (
        SELECT j.event_seq,j.device_id FROM incoming_push_jobs j JOIN incoming_push_devices d ON d.id=j.device_id
        WHERE NOT j.done AND j.next_at<=now() AND d.expires_at>now()
        ORDER BY j.next_at LIMIT 20 FOR UPDATE OF j SKIP LOCKED)
        UPDATE incoming_push_jobs j SET attempts=j.attempts+1,next_at=now()+interval '2 minutes'
        FROM due,incoming_push_devices d,incoming_push_events e
        WHERE j.event_seq=due.event_seq AND j.device_id=due.device_id AND d.id=j.device_id AND e.seq=j.event_seq
        RETURNING j.event_seq,j.device_id,j.attempts,j.ticket,d.token,d.locale,e.data`)).rows.map(job => ({
          ...job, tag: digest(JSON.stringify([job.event_seq, job.device_id])).slice(0, 24),
        }));
    },
    async isCurrent(job) {
      return (await query(`SELECT 1 FROM incoming_push_devices WHERE id=$1 AND token=$2 AND expires_at>now()
        AND ($3::bigint IS NULL OR (outgoing AND outgoing_start_ms<=$3))`,
        [job.device_id, job.token, job.data?.purpose ? job.data.timestamp : null])).rowCount > 0;
    },
    async ticket(job, ticket) {
      await query(`UPDATE incoming_push_jobs SET ticket=$3,attempts=0,next_at=now()+interval '15 minutes'
        WHERE event_seq=$1 AND device_id=$2 AND attempts=$4`, [job.event_seq, job.device_id, ticket, job.attempts]);
    },
    async retry(job) {
      await query(`UPDATE incoming_push_jobs SET done=(attempts>=7),next_at=now()+make_interval(secs=>LEAST(3600,30*(1<<LEAST(attempts, 7))))
        WHERE event_seq=$1 AND device_id=$2 AND attempts=$3`, [job.event_seq, job.device_id, job.attempts]);
    },
    async finish(job, code) {
      if (code === 'DeviceNotRegistered') await query('DELETE FROM incoming_push_devices WHERE id=$1 AND token=$2', [job.device_id, job.token]);
      await query('UPDATE incoming_push_jobs SET done=true WHERE event_seq=$1 AND device_id=$2 AND attempts=$3', [job.event_seq, job.device_id, job.attempts]);
    },
    async prune() {
      await query(`DELETE FROM incoming_push_challenges WHERE expires_at<=now();
        DELETE FROM incoming_push_devices WHERE expires_at<=now();
        DELETE FROM outgoing_push_watches WHERE created_at<now()-interval '20 minutes';
        DELETE FROM incoming_push_events WHERE created_at<now()-interval '30 days';
        DELETE FROM incoming_push_wallets w WHERE NOT EXISTS(SELECT 1 FROM incoming_push_devices d WHERE d.wallet=w.wallet);`);
    },
  };
}
module.exports = { createRepository };
