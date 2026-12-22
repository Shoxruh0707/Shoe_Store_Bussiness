const crypto = require('node:crypto');
const { InstagramError, encryptToken, decryptToken, withInstagramLock, utcDate, iso } = require('./instagram-api');

const digest = state => crypto.createHash('sha256').update(state).digest('hex');

async function activeOwner(connection, storeId, sellerId, sessionVersion, lock = false) {
  const [[row]] = await connection.execute(`SELECT u.id FROM store_users su JOIN users u ON u.id=su.user_id
    JOIN store s ON s.id=su.store_id WHERE su.store_id=? AND su.user_id=? AND su.role='owner'
      AND s.is_active=TRUE AND u.session_version=?${lock ? ' FOR UPDATE' : ''}`, [storeId, sellerId, sessionVersion]);
  return Boolean(row);
}

function createInstagramAccounts({ pool, config, client, clock = Date.now }) {
  function requireConfig() {
    if (!config || !client) throw new InstagramError('Instagram integration is not configured on the server.', { statusCode: 503 });
  }

  async function status(storeId) {
    const [rows] = await pool.execute(`SELECT id,instagram_username AS username,account_type AS accountType,
      CASE WHEN connection_status='connected' AND token_expires_at<=UTC_TIMESTAMP() THEN 'expired' ELSE connection_status END AS status,
      connected_at AS connectedAt,token_expires_at AS expiresAt,auto_publish AS autoPublish
      FROM social_accounts WHERE store_id=? AND platform='instagram' ORDER BY id`, [storeId]);
    const [[pending]] = await pool.execute(`SELECT status,error_message AS error,expires_at AS expiresAt
      FROM instagram_oauth_requests WHERE store_id=?`, [storeId]);
    return { configured: Boolean(config), accounts: rows.map(row => ({ ...row, autoPublish: Boolean(row.autoPublish),
      connectedAt: iso(row.connectedAt), expiresAt: iso(row.expiresAt) })),
      authorization: pending ? { ...pending, status: ['pending','processing'].includes(pending.status) && Date.parse(iso(pending.expiresAt)) <= clock() ? 'expired' : pending.status,
        expiresAt: iso(pending.expiresAt) } : null };
  }

  async function start(storeId, sellerId, sessionVersion, reconnectAccountId = null) {
    requireConfig();
    if (!await activeOwner(pool, storeId, sellerId, sessionVersion)) throw new InstagramError('Only the store owner can connect Instagram.', { statusCode: 403 });
    if (reconnectAccountId !== null) {
      const [[account]] = await pool.execute("SELECT id FROM social_accounts WHERE id=? AND store_id=? AND seller_id=? AND platform='instagram'", [reconnectAccountId, storeId, sellerId]);
      if (!account) throw new InstagramError('Instagram account not found.', { statusCode: 404 });
    }
    const state = crypto.randomBytes(32).toString('base64url');
    const expiresAt = utcDate(clock() + 15 * 60 * 1000);
    await pool.execute(`INSERT INTO instagram_oauth_requests (store_id,seller_id,session_version,state_digest,reconnect_account_id,expires_at,status)
      VALUES (?,?,?,?,?,?,'pending') ON DUPLICATE KEY UPDATE seller_id=VALUES(seller_id),session_version=VALUES(session_version),
      state_digest=VALUES(state_digest),reconnect_account_id=VALUES(reconnect_account_id),expires_at=VALUES(expires_at),status='pending',error_message=NULL`,
    [storeId, sellerId, sessionVersion, digest(state), reconnectAccountId, expiresAt]);
    return { authorizationUrl: client.authorizationUrl(state), expiresAt: iso(expiresAt) };
  }

  async function callback({ state, code, error }) {
    requireConfig();
    if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw new InstagramError('Invalid or expired Instagram authorization.', { statusCode: 400 });
    const stateDigest = digest(state);
    const [claimed] = await pool.execute(`UPDATE instagram_oauth_requests SET status='processing'
      WHERE state_digest=? AND status='pending' AND expires_at>UTC_TIMESTAMP()`, [stateDigest]);
    if (!claimed.affectedRows) throw new InstagramError('Invalid or expired Instagram authorization.', { statusCode: 400 });
    const [[request]] = await pool.execute('SELECT * FROM instagram_oauth_requests WHERE state_digest=?', [stateDigest]);
    try {
      if (!request || !await activeOwner(pool, request.store_id, request.seller_id, request.session_version)) throw new InstagramError('Your store session has changed. Connect again.');
      if (error || typeof code !== 'string' || !code || code.length > 4096) throw new InstagramError('Instagram authorization was cancelled or denied.');
      const account = await client.exchange(code);
      await withInstagramLock(pool, async connection => {
        await connection.beginTransaction();
        try {
          const [[current]] = await connection.execute(`SELECT * FROM instagram_oauth_requests WHERE state_digest=?
            AND status='processing' AND expires_at>UTC_TIMESTAMP() FOR UPDATE`, [stateDigest]);
          if (!current || !await activeOwner(connection, request.store_id, request.seller_id, request.session_version, true)) throw new InstagramError('Your store session has changed. Connect again.');
          const [[existing]] = await connection.execute("SELECT * FROM social_accounts WHERE platform='instagram' AND instagram_user_id=? FOR UPDATE", [account.accountId]);
          if (existing && (existing.store_id !== request.store_id || existing.seller_id !== request.seller_id)) throw new InstagramError('This Instagram account is already linked to another store.');
          if (current.reconnect_account_id && existing?.id !== current.reconnect_account_id) throw new InstagramError('Reconnect using the original Instagram account.');
          const encrypted = encryptToken(config, account.token, request.store_id, account.accountId);
          const expiresAt = utcDate(clock() + account.expiresIn * 1000);
          const refreshAfter = utcDate(Math.max(clock() + 24 * 3600000, clock() + account.expiresIn * 1000 - 7 * 86400000));
          if (existing) {
            await connection.execute(`UPDATE social_accounts SET instagram_username=?,account_type=?,access_token_encrypted=?,token_expires_at=?,
              token_refreshed_at=UTC_TIMESTAMP(),refresh_after=?,connection_status='connected',connected_at=UTC_TIMESTAMP() WHERE id=?`,
            [account.username, account.accountType, encrypted, expiresAt, refreshAfter, existing.id]);
          } else {
            await connection.execute(`INSERT INTO social_accounts (store_id,seller_id,platform,instagram_user_id,instagram_username,account_type,
              access_token_encrypted,token_expires_at,token_refreshed_at,refresh_after,connection_status,connected_at)
              VALUES (?,?,'instagram',?,?,?,?,?,UTC_TIMESTAMP(),?,'connected',UTC_TIMESTAMP())`,
            [request.store_id, request.seller_id, account.accountId, account.username, account.accountType, encrypted, expiresAt, refreshAfter]);
          }
          await connection.execute("UPDATE instagram_oauth_requests SET status='connected',error_message=NULL WHERE state_digest=?", [stateDigest]);
          await connection.commit();
        } catch (e) { await connection.rollback(); throw e; }
      });
      return true;
    } catch (e) {
      const message = e instanceof InstagramError ? e.message : 'Instagram connection failed. Please try again.';
      await pool.execute("UPDATE instagram_oauth_requests SET status='failed',error_message=? WHERE state_digest=? AND status='processing'", [message, stateDigest]);
      throw new InstagramError(message);
    }
  }

  async function disconnect(storeId, sellerId, accountId) {
    await withInstagramLock(pool, async connection => {
      await connection.beginTransaction();
      try {
        const [result] = await connection.execute(`UPDATE social_accounts SET connection_status='disconnected',access_token_encrypted=NULL,
          token_expires_at=NULL,refresh_after=NULL,auto_publish=FALSE WHERE id=? AND store_id=? AND seller_id=? AND platform='instagram'`, [accountId, storeId, sellerId]);
        if (!result.affectedRows) throw new InstagramError('Instagram account not found.', { statusCode: 404 });
        await connection.execute("UPDATE instagram_posts SET status='cancelled',error_message='Instagram account disconnected.' WHERE store_id=? AND account_id=? AND status='pending'", [storeId, accountId]);
        await connection.execute("UPDATE instagram_oauth_requests SET status='failed',error_message='Instagram account disconnected.' WHERE store_id=? AND status IN ('pending','processing')", [storeId]);
        await connection.commit();
      } catch (e) { await connection.rollback(); throw e; }
    });
  }

  async function setAutoPublish(storeId, sellerId, accountId, enabled) {
    requireConfig();
    const [result] = await pool.execute(`UPDATE social_accounts SET auto_publish=? WHERE id=? AND store_id=? AND seller_id=?
      AND platform='instagram' AND connection_status='connected' AND token_expires_at>UTC_TIMESTAMP()`, [enabled, accountId, storeId, sellerId]);
    if (!result.affectedRows) throw new InstagramError('Connect the Instagram account first.');
  }

  async function expire(connection, accountId) {
    await connection.execute("UPDATE social_accounts SET connection_status='expired',access_token_encrypted=NULL,refresh_after=NULL WHERE id=? AND connection_status='connected'", [accountId]);
  }

  async function refreshDue(connection) {
    await connection.execute("UPDATE social_accounts SET connection_status='expired',access_token_encrypted=NULL,refresh_after=NULL WHERE platform='instagram' AND connection_status='connected' AND token_expires_at<=UTC_TIMESTAMP()");
    const [[account]] = await connection.query(`SELECT a.* FROM social_accounts a JOIN store s ON s.id=a.store_id AND s.is_active=TRUE
      JOIN store_users su ON su.store_id=a.store_id AND su.user_id=a.seller_id AND su.role='owner'
      WHERE a.platform='instagram' AND a.connection_status='connected' AND a.refresh_after<=UTC_TIMESTAMP()
      AND a.token_refreshed_at<=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR) ORDER BY a.refresh_after LIMIT 1`);
    if (!account) return;
    try {
      const token = decryptToken(config, account.access_token_encrypted, account.store_id, account.instagram_user_id);
      const refreshed = await client.refresh(token);
      const expiresAt = utcDate(clock() + refreshed.expiresIn * 1000);
      const refreshAfter = utcDate(Math.max(clock() + 24 * 3600000, clock() + refreshed.expiresIn * 1000 - 7 * 86400000));
      await connection.execute(`UPDATE social_accounts SET access_token_encrypted=?,token_expires_at=?,token_refreshed_at=UTC_TIMESTAMP(),refresh_after=? WHERE id=?`,
      [encryptToken(config, refreshed.token, account.store_id, account.instagram_user_id), expiresAt, refreshAfter, account.id]);
    } catch (e) {
      if (e.authorization) await expire(connection, account.id);
      else await connection.execute('UPDATE social_accounts SET refresh_after=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 HOUR) WHERE id=?', [account.id]);
    }
  }

  return { status, start, callback, disconnect, setAutoPublish, expire, refreshDue };
}

module.exports = { createInstagramAccounts };
