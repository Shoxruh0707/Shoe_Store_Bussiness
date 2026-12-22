const { createHash, randomBytes } = require('node:crypto');

const CHALLENGE_TTL = 10 * 60 * 1000;
const LOCK_NAME = "CONCAT('ombor:tg:', LEFT(SHA2(DATABASE(),256),40))";
const EXPIRED = 'Verification expired. Start a new connection request.';
const CLAIMED = 'This Telegram channel is already connected to another store.';
const NOT_OWNER = 'Only the current store owner can connect a Telegram channel.';

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode, expose: true });
}

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function sqlDate(milliseconds) {
  return new Date(milliseconds).toISOString().slice(0, 19).replace('T', ' ');
}

function isoDate(value) {
  return new Date(value instanceof Date ? value : `${value.replace(' ', 'T')}Z`).toISOString();
}

function username(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/^@/, '');
  return /^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(name) ? name : null;
}

function channelId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const id = String(value);
  return /^-100[0-9]+$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}

function normalizeChannel(value) {
  const input = typeof value === 'string' ? value.trim() : value;
  const id = channelId(input);
  if (id) return id;
  if (typeof input === 'string' && input.startsWith('@') && username(input)) {
    return `@${username(input).toLowerCase()}`;
  }
  throw httpError(400, 'Enter a public @channel username or a numeric -100 channel ID.');
}

function canPost(member) {
  return member?.status === 'administrator' && member.can_post_messages === true;
}

function validUserId(id) {
  return Number.isSafeInteger(id) && id > 0;
}

function createTelegramConnections({ pool, telegram, botUsername, clock = Date.now }) {
  const bot = username(botUsername);
  const configured = Boolean(telegram && bot);

  async function transaction(work, publishingLock = false) {
    const connection = await pool.getConnection();
    let locked = false;
    let started = false;
    let reusable = true;
    try {
      if (publishingLock) {
        // If acquisition fails at the transport level, the session may still own the lock.
        reusable = false;
        const [[result]] = await connection.execute(`SELECT GET_LOCK(${LOCK_NAME}, 5) AS acquired`);
        reusable = true;
        if (Number(result?.acquired) !== 1) throw httpError(409, 'Publishing in progress; try again');
        locked = true;
      }
      await connection.beginTransaction();
      started = true;
      const result = await work(connection);
      await connection.commit();
      started = false;
      return result;
    } catch (error) {
      if (started) {
        try { await connection.rollback(); } catch { reusable = false; }
      }
      throw error;
    } finally {
      if (locked) {
        try {
          const [[result]] = await connection.execute(`SELECT RELEASE_LOCK(${LOCK_NAME}) AS released`);
          if (Number(result?.released) !== 1) reusable = false;
        } catch {
          reusable = false;
        }
      }
      if (reusable) connection.release();
      else connection.destroy();
    }
  }

  async function lockStore(connection, storeId) {
    const [rows] = await connection.execute('SELECT id FROM store WHERE id=? FOR UPDATE', [storeId]);
    return rows.length > 0;
  }

  async function isOwner(connection, storeId, ownerUserId, lock = false) {
    const [rows] = await connection.execute(
      `SELECT role FROM store_users WHERE store_id=? AND user_id=?${lock ? ' FOR UPDATE' : ''}`,
      [storeId, ownerUserId]
    );
    return rows[0]?.role === 'owner';
  }

  async function telegramCall(work) {
    try {
      return await work();
    } catch {
      // Transport errors may contain the bot token in the request URL.
      throw httpError(502, 'Telegram verification is unavailable. Check the channel and try again.');
    }
  }

  async function verifiedBot() {
    const me = await telegramCall(() => telegram.getMe());
    if (!validUserId(me?.id) || me.is_bot !== true || username(me.username)?.toLowerCase() !== bot.toLowerCase()) {
      throw httpError(503, 'Telegram bot configuration could not be verified.');
    }
    return me;
  }

  async function getChannel(input) {
    const chat = await telegramCall(() => telegram.getChat(input));
    const chatId = channelId(chat?.id);
    if (chat?.type !== 'channel' || !chatId || (channelId(input) && chatId !== input) ||
        typeof chat.title !== 'string' || !chat.title.trim() || chat.title.length > 255) {
      throw httpError(400, 'Telegram channel could not be verified.');
    }
    return { chatId, username: username(chat.username), title: chat.title };
  }

  async function verifyBotPosting(chatId, botId) {
    const member = await telegramCall(() => telegram.getChatMember(chatId, botId));
    if (!canPost(member)) throw httpError(400, 'Add the bot as a channel administrator with permission to post messages.');
  }

  function expired(request) {
    return Date.parse(isoDate(request.expires_at)) <= clock();
  }

  async function status(storeId) {
    const [[row]] = await pool.execute(
      `SELECT i.telegram_chat_id, i.telegram_channel_username, i.title, i.is_active, i.auto_publish, i.connected_at,
              r.status, r.expires_at, r.error_message
         FROM store s
         LEFT JOIN telegram_integrations i ON i.store_id=s.id
         LEFT JOIN telegram_connection_requests r ON r.store_id=s.id WHERE s.id=?`, [storeId]
    );
    let verification = null;
    if (row?.status) {
      const isExpired = row.status === 'pending' && expired(row);
      verification = {
        status: isExpired ? 'failed' : row.status,
        expiresAt: isoDate(row.expires_at),
        error: isExpired ? EXPIRED : row.error_message ?? null
      };
    }
    return {
      configured,
      botUsername: bot,
      connection: row?.is_active && row.telegram_chat_id ? {
        chatId: String(row.telegram_chat_id), username: row.telegram_channel_username ?? null,
        title: row.title, autoPublish: Boolean(row.auto_publish), connectedAt: row.connected_at ? isoDate(row.connected_at) : null
      } : null,
      verification
    };
  }

  async function start(storeId, ownerUserId, channel) {
    if (!configured) throw httpError(503, 'Telegram bot is not configured.');
    const input = normalizeChannel(channel);
    if (!await isOwner(pool, storeId, ownerUserId)) throw httpError(403, NOT_OWNER);
    const me = await verifiedBot();
    const target = await getChannel(input);
    await verifyBotPosting(target.chatId, me.id);

    return transaction(async (connection) => {
      if (!await lockStore(connection, storeId) || !await isOwner(connection, storeId, ownerUserId, true)) {
        throw httpError(403, NOT_OWNER);
      }
      const [claims] = await connection.execute(
        'SELECT store_id FROM telegram_integrations WHERE telegram_chat_id=? AND store_id<>?', [target.chatId, storeId]
      );
      if (claims.length) throw httpError(409, CLAIMED);
      const token = randomBytes(32).toString('base64url');
      const expiresAt = sqlDate(clock() + CHALLENGE_TTL);
      await connection.execute('DELETE FROM telegram_connection_requests WHERE store_id=?', [storeId]);
      await connection.execute(
        `INSERT INTO telegram_connection_requests
           (store_id, owner_user_id, token_digest, telegram_chat_id, telegram_channel_username, title, expires_at, status, error_message)
         VALUES (?,?,?,?,?,?,?,'pending',NULL)`,
        [storeId, ownerUserId, digest(token), target.chatId, target.username, target.title, expiresAt]
      );
      return { verificationUrl: `https://t.me/${bot}?start=${token}`, expiresAt: isoDate(expiresAt) };
    });
  }

  async function failRequest(connection, storeId, tokenDigest, message) {
    await connection.execute(
      "UPDATE telegram_connection_requests SET status='failed', error_message=? WHERE store_id=? AND token_digest=?",
      [message, storeId, tokenDigest]
    );
  }

  async function handleUpdate(update) {
    if (!configured) return;
    const msg = update?.message;
    if (msg?.chat?.type !== 'private' || msg.from?.is_bot || !validUserId(msg.from?.id) || typeof msg.text !== 'string') return;
    const match = /^\/start(?:@([a-zA-Z0-9_]+))?\s+([a-zA-Z0-9_-]{43})$/.exec(msg.text.trim());
    if (!match || (match[1] && match[1].toLowerCase() !== bot.toLowerCase())) return;
    const tokenDigest = digest(match[2]);
    const [[request]] = await pool.execute(
      'SELECT * FROM telegram_connection_requests WHERE token_digest=?', [tokenDigest]
    );
    if (!request || request.status !== 'pending') return;

    let target;
    let failure = null;
    if (expired(request)) {
      failure = EXPIRED;
    } else {
      try {
        const me = await verifiedBot();
        target = await getChannel(request.telegram_chat_id);
        const member = await telegramCall(() => telegram.getChatMember(target.chatId, msg.from.id));
        if (member?.status !== 'creator' && !canPost(member)) {
          throw httpError(403, 'Your Telegram account must be a channel administrator with permission to post messages.');
        }
        await verifyBotPosting(target.chatId, me.id);
      } catch (error) {
        failure = error.expose === true ? error.message : 'Telegram verification failed. Start a new connection request.';
      }
    }

    await transaction(async (connection) => {
      const storeId = request.store_id;
      if (!await lockStore(connection, storeId)) return;
      const [[current]] = await connection.execute(
        'SELECT * FROM telegram_connection_requests WHERE store_id=? FOR UPDATE', [storeId]
      );
      if (!current || current.token_digest !== tokenDigest || current.status !== 'pending') return;
      if (expired(current)) failure = EXPIRED;
      else if (!await isOwner(connection, storeId, current.owner_user_id, true)) failure = NOT_OWNER;
      if (failure) return failRequest(connection, storeId, tokenDigest, failure);

      const [[integration]] = await connection.execute(
        'SELECT store_id FROM telegram_integrations WHERE store_id=? FOR UPDATE', [storeId]
      );
      // Ownership or integration row locks can wait. Check expiry again at the write.
      if (expired(current)) return failRequest(connection, storeId, tokenDigest, EXPIRED);
      const now = sqlDate(clock());
      // The unique chat ID index arbitrates competing stores. Never upsert on this table:
      // a duplicate channel ID could otherwise update a different store's integration.
      try {
        if (integration) {
          await connection.execute(
            `UPDATE telegram_integrations SET telegram_chat_id=?, telegram_channel_username=?, title=?,
             is_active=1, auto_publish=0, connection_version=connection_version+1, connected_at=?, updated_at=? WHERE store_id=?`,
            [target.chatId, target.username, target.title, now, now, storeId]
          );
        } else {
          await connection.execute(
            `INSERT INTO telegram_integrations
               (store_id, telegram_chat_id, telegram_channel_username, title, is_active, auto_publish, connection_version, connected_at, updated_at)
             VALUES (?,?,?,?,1,0,1,?,?)`, [storeId, target.chatId, target.username, target.title, now, now]
          );
        }
      } catch (error) {
        if (error.code !== 'ER_DUP_ENTRY') throw error;
        return failRequest(connection, storeId, tokenDigest, CLAIMED);
      }
      await connection.execute('DELETE FROM telegram_connection_requests WHERE store_id=?', [storeId]);
    }, !failure);
  }

  async function setAutoPublish(storeId, enabled) {
    if (typeof enabled !== 'boolean') throw httpError(400, 'Auto-publish must be a boolean.');
    await transaction(async (connection) => {
      if (!await lockStore(connection, storeId)) throw httpError(404, 'Store not found.');
      const [[integration]] = await connection.execute(
        'SELECT is_active, telegram_chat_id FROM telegram_integrations WHERE store_id=? FOR UPDATE', [storeId]
      );
      if (!integration?.is_active || !integration.telegram_chat_id) throw httpError(409, 'Connect a Telegram channel first.');
      await connection.execute('UPDATE telegram_integrations SET auto_publish=?, updated_at=? WHERE store_id=?',
        [enabled ? 1 : 0, sqlDate(clock()), storeId]);
    }, true);
  }

  async function disconnect(storeId) {
    await transaction(async (connection) => {
      if (!await lockStore(connection, storeId)) throw httpError(404, 'Store not found.');
      await connection.execute(
        `UPDATE telegram_integrations SET telegram_chat_id=NULL, telegram_channel_username=NULL, title=NULL,
         is_active=0, auto_publish=0, connection_version=connection_version+1, connected_at=NULL, updated_at=? WHERE store_id=?`,
        [sqlDate(clock()), storeId]
      );
      await connection.execute('DELETE FROM telegram_connection_requests WHERE store_id=?', [storeId]);
    }, true);
  }

  return { status, start, setAutoPublish, disconnect, handleUpdate };
}

module.exports = { createTelegramConnections };
