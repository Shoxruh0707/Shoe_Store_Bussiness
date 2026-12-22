const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createTelegramConnections } = require('../../src/social/telegram-connection');

const FIRST = '-1001234567890';
const SECOND = '-1009876543210';
const ADMIN = { status: 'administrator', can_post_messages: true };
const BOT = { id: 123, is_bot: true, username: 'store_test_bot' };
const LOCK = "CONCAT('ombor:tg:', LEFT(SHA2(DATABASE(),256),40))";

function fixture() {
  const state = {
    owners: new Map([[1, 11], [2, 22]]), integrations: new Map(), requests: new Map(),
    now: Date.parse('2026-12-21T09:00:00Z'), events: [], calls: [], busy: false, locked: false
  };
  const result = (...rows) => [structuredClone(rows)];
  const duplicate = () => Object.assign(new Error('Duplicate'), { code: 'ER_DUP_ENTRY' });

  async function execute(sql, args = [], inTransaction = false) {
    sql = sql.replace(/\s+/g, ' ').trim();
    state.events.push(sql);
    const [a, b, c, d, e, f, g] = args;
    if (sql === `SELECT GET_LOCK(${LOCK}, 5) AS acquired`) {
      assert.equal(inTransaction, false);
      if (state.busy) return result({ acquired: 0 });
      assert.equal(state.locked, false);
      state.locked = true;
      return result({ acquired: 1 });
    }
    if (sql === `SELECT RELEASE_LOCK(${LOCK}) AS released`) {
      assert.equal(inTransaction, false);
      assert.equal(state.locked, true);
      state.locked = false;
      return result({ released: 1 });
    }
    if (sql.startsWith('SELECT i.telegram_chat_id')) {
      const request = state.requests.get(a);
      return result({ ...state.integrations.get(a), status: request?.status, expires_at: request?.expires_at, error_message: request?.error_message });
    }
    if (sql.startsWith('SELECT role FROM store_users')) return result({ role: state.owners.get(a) === b ? 'owner' : 'seller' });
    if (sql === 'SELECT id FROM store WHERE id=? FOR UPDATE') {
      assert.ok(inTransaction);
      return state.owners.has(a) ? result({ id: a }) : result();
    }
    if (sql.startsWith('SELECT store_id FROM telegram_integrations WHERE telegram_chat_id=')) {
      return result(...[...state.integrations.values()].filter(row => row.telegram_chat_id === a && row.store_id !== b));
    }
    if (sql === 'SELECT * FROM telegram_connection_requests WHERE token_digest=?') {
      return result(...[...state.requests.values()].filter(row => row.token_digest === a));
    }
    assert.ok(inTransaction, sql);
    if (sql === 'DELETE FROM telegram_connection_requests WHERE store_id=?') {
      state.requests.delete(a);
    } else if (sql.startsWith('INSERT INTO telegram_connection_requests')) {
      state.requests.set(a, { store_id: a, owner_user_id: b, token_digest: c, telegram_chat_id: d,
        telegram_channel_username: e, title: f, expires_at: g, status: 'pending', error_message: null });
    } else if (sql === 'SELECT * FROM telegram_connection_requests WHERE store_id=? FOR UPDATE') {
      return state.requests.has(a) ? result(state.requests.get(a)) : result();
    } else if (sql.startsWith("UPDATE telegram_connection_requests SET status='failed'")) {
      const request = state.requests.get(b);
      assert.equal(request.token_digest, c);
      Object.assign(request, { status: 'failed', error_message: a });
    } else {
      assert.ok(state.locked, `Publishing lock required: ${sql}`);
      if (sql.startsWith('SELECT ') && sql.includes('FROM telegram_integrations WHERE store_id=? FOR UPDATE')) {
        return state.integrations.has(a) ? result(state.integrations.get(a)) : result();
      }
      if (sql.startsWith('INSERT INTO telegram_integrations') || sql.startsWith('UPDATE telegram_integrations SET telegram_chat_id=?')) {
        const inserting = sql.startsWith('INSERT');
        const [storeId, chatId, username, title, connectedAt] = inserting ? args : [f, a, b, c, d];
        if ([...state.integrations.values()].some(row => row.store_id !== storeId && row.telegram_chat_id === chatId)) throw duplicate();
        const oldVersion = state.integrations.get(storeId)?.connection_version ?? 0;
        state.integrations.set(storeId, { store_id: storeId, telegram_chat_id: chatId,
          telegram_channel_username: username, title, connected_at: connectedAt,
          is_active: 1, auto_publish: 0, connection_version: oldVersion + 1 });
      } else if (sql.startsWith('UPDATE telegram_integrations SET auto_publish=')) {
        state.integrations.get(c).auto_publish = a;
      } else if (sql.startsWith('UPDATE telegram_integrations SET telegram_chat_id=NULL')) {
        const row = state.integrations.get(b);
        if (row) Object.assign(row, { telegram_chat_id: null, telegram_channel_username: null, title: null,
          connected_at: null, is_active: 0, auto_publish: 0, connection_version: row.connection_version + 1 });
      } else {
        assert.fail(`Unexpected SQL: ${sql}`);
      }
    }
    return [{ affectedRows: 1 }];
  }

  const pool = {
    execute,
    async getConnection() {
      let snapshot = null;
      return {
        execute: (sql, params) => execute(sql, params, Boolean(snapshot)),
        async beginTransaction() {
          snapshot = structuredClone({ integrations: state.integrations, requests: state.requests });
          state.events.push('begin');
        },
        async commit() { snapshot = null; state.events.push('commit'); },
        async rollback() { Object.assign(state, snapshot); snapshot = null; state.events.push('rollback'); },
        release() { assert.equal(state.locked, false); assert.equal(snapshot, null); state.events.push('release'); },
        destroy() { assert.fail('Unexpected destroy'); }
      };
    }
  };
  const telegram = {
    async getMe() {
      assert.equal(state.locked, false);
      state.calls.push(['getMe']);
      return BOT;
    },
    async getChat(chat) {
      assert.equal(state.locked, false);
      state.calls.push(['getChat', chat]);
      return { type: 'channel', id: Number(chat === '@second' || chat === SECOND ? SECOND : FIRST), username: 'public_channel', title: 'Shoes' };
    },
    async getChatMember(chatId, userId) {
      assert.equal(state.locked, false);
      state.calls.push(['getChatMember', chatId, userId]);
      return ADMIN;
    }
  };
  const service = createTelegramConnections({ pool, telegram, botUsername: '@Store_Test_Bot', clock: () => state.now });
  const start = (storeId = 1, channel = '@FIRST') => service.start(storeId, storeId * 11, channel);
  return { state, pool, telegram, service, start };
}

function tokenOf(request) {
  return new URL(request.verificationUrl).searchParams.get('start');
}

function update(request, type = 'private') {
  return { message: { chat: { type, id: 456 }, from: { id: 456, is_bot: false }, text: `/start ${tokenOf(request)}` } };
}

test('status is available without bot configuration and never calls Telegram', async () => {
  const { pool, state } = fixture();
  const service = createTelegramConnections({ pool });
  assert.deepEqual(await service.status(1), { configured: false, botUsername: null, connection: null, verification: null });
  await assert.rejects(service.start(1, 11, '@first'), { statusCode: 503, expose: true });
  assert.deepEqual(state.calls, []);
});

test('rejects unsafe input, non-owner, non-channel, mismatched bot and missing bot posting permission', async () => {
  const { service, state, telegram, start } = fixture();
  for (const invalid of ['https://t.me/first', '-1009007199254740999', -1009007199254740999, {}, '@bad name', '-123']) {
    await assert.rejects(start(1, invalid), { statusCode: 400, expose: true });
  }
  await assert.rejects(service.start(1, 22, '@first'), { statusCode: 403 });
  assert.deepEqual(state.calls, []);
  const originalGetMe = telegram.getMe;
  telegram.getMe = async () => ({ ...BOT, username: 'other_bot' });
  await assert.rejects(start(), { statusCode: 503 });
  telegram.getMe = originalGetMe;
  const originalGetChat = telegram.getChat;
  telegram.getChat = async () => ({ id: Number(FIRST), type: 'supergroup', title: 'Group' });
  await assert.rejects(start(), { statusCode: 400 });
  telegram.getChat = originalGetChat;
  await assert.rejects(start(1, '-100777'), { statusCode: 400 });
  telegram.getChatMember = async () => ({ status: 'administrator', can_post_messages: false });
  await assert.rejects(start(), { statusCode: 400 });
  assert.equal(state.requests.size, 0);
});

test('stores only SHA256 digest, connects once, and updates version on reconnect and disconnect', async () => {
  const { state, service, start } = fixture();
  const request = await start();
  const token = tokenOf(request);
  assert.match(token, /^[\w-]{43}$/);
  assert.equal(state.requests.get(1).token_digest, createHash('sha256').update(token).digest('hex'));
  assert.ok(!JSON.stringify([...state.requests.values()]).includes(token));
  assert.ok(state.calls.some(call => call[1] === '@first'));
  assert.equal(request.expiresAt, '2026-12-21T09:10:00.000Z');
  assert.deepEqual((await service.status(1)).verification, { status: 'pending', expiresAt: request.expiresAt, error: null });
  await service.handleUpdate(update(request, 'group'));
  assert.equal(state.integrations.size, 0);
  await service.handleUpdate(update(request));
  assert.deepEqual((await service.status(1)).connection, {
    chatId: FIRST, username: 'public_channel', title: 'Shoes', autoPublish: false, connectedAt: '2026-12-21T09:00:00.000Z'
  });
  assert.equal((await service.status(1)).verification, null);
  const calls = state.calls.length;
  await service.handleUpdate(update(request));
  assert.equal(state.calls.length, calls);
  await service.setAutoPublish(1, true);
  const reconnect = await start(1, SECOND);
  assert.equal((await service.status(1)).connection.autoPublish, true);
  assert.equal((await service.status(1)).connection.chatId, FIRST);
  await service.handleUpdate(update(reconnect));
  assert.equal(state.integrations.get(1).telegram_chat_id, SECOND);
  assert.equal(state.integrations.get(1).connection_version, 2);
  assert.equal(state.integrations.get(1).auto_publish, 0);
  const pending = await start();
  await service.disconnect(1);
  assert.equal(state.integrations.get(1).connection_version, 3);
  assert.equal(state.integrations.get(1).telegram_chat_id, null);
  assert.equal((await service.status(1)).connection, null);
  await service.handleUpdate(update(pending));
  assert.equal(state.requests.size, 0);
  assert.equal(state.integrations.get(1).is_active, 0);
});

test('rechecks owner and expiry, and failed or superseded requests cannot reconnect', async () => {
  const { state, service, telegram, start } = fixture();
  const expiredRequest = await start();
  state.now += 600_000;
  assert.equal((await service.status(1)).verification.status, 'failed');
  await service.handleUpdate(update(expiredRequest));
  assert.match(state.requests.get(1).error_message, /expired/i);
  const stale = await start();
  const fresh = await start(1, SECOND);
  await service.handleUpdate(update(stale));
  assert.equal(state.requests.get(1).status, 'pending');
  const original = telegram.getChatMember;
  telegram.getChatMember = async (chat, user) => {
    if (user === 456) state.owners.set(1, 99);
    return original(chat, user);
  };
  await service.handleUpdate(update(fresh));
  assert.match(state.requests.get(1).error_message, /owner/);
  assert.equal(state.integrations.size, 0);
});

test('failed user or bot permissions and sanitized transport errors preserve an active integration', async () => {
  const { state, service, telegram, start } = fixture();
  await service.handleUpdate(update(await start()));
  await service.setAutoPublish(1, true);
  for (const member of [{ status: 'member' }, { status: 'administrator', can_post_messages: false }]) {
    telegram.getChatMember = async () => ADMIN;
    const pending = await start(1, SECOND);
    telegram.getChatMember = async (chat, user) => user === 456 ? member : ADMIN;
    await service.handleUpdate(update(pending));
    assert.equal(state.requests.get(1).status, 'failed');
  }
  telegram.getChatMember = async () => ADMIN;
  const pending = await start(1, SECOND);
  telegram.getChatMember = async (chat, user) => user === 456 ? { status: 'creator' } : { status: 'member' };
  await service.handleUpdate(update(pending));
  assert.match(state.requests.get(1).error_message, /bot as a channel administrator/);
  telegram.getChatMember = async () => ADMIN;
  const retry = await start(1, SECOND);
  telegram.getMe = async () => { throw new Error('https://api.telegram.org/botSECRET/getMe'); };
  await service.handleUpdate(update(retry));
  assert.doesNotMatch(state.requests.get(1).error_message, /SECRET|api.telegram.org/);
  await assert.rejects(start(), error => error.expose && error.statusCode === 502 && !error.message.includes('SECRET'));
  assert.equal(state.integrations.get(1).telegram_chat_id, FIRST);
  assert.equal(state.integrations.get(1).auto_publish, 1);
  assert.equal(state.integrations.get(1).connection_version, 1);
});

test('racing channel claims cannot overwrite another store or an existing integration', async () => {
  const { state, service, start } = fixture();
  await service.handleUpdate(update(await start(2, SECOND)));
  const one = await start();
  const two = await start(2);
  await service.handleUpdate(update(one));
  await service.handleUpdate(update(two));
  assert.equal(state.integrations.get(1).telegram_chat_id, FIRST);
  assert.equal(state.integrations.get(2).telegram_chat_id, SECOND);
  assert.match(state.requests.get(2).error_message, /already connected/);
  await assert.rejects(start(2), { statusCode: 409 });
});

test('completion cannot consume a replacement request or resurrect a disconnected channel', async () => {
  const { state, service, telegram, start } = fixture();
  const first = await start();
  let replacement;
  telegram.getChatMember = async (chat, user) => {
    if (user === 456) replacement = await start(1, SECOND);
    return ADMIN;
  };
  await service.handleUpdate(update(first));
  assert.equal(state.integrations.size, 0);
  assert.equal(state.requests.get(1).token_digest, createHash('sha256').update(tokenOf(replacement)).digest('hex'));
  telegram.getChatMember = async (chat, user) => {
    if (user === 456) await service.disconnect(1);
    return ADMIN;
  };
  await service.handleUpdate(update(replacement));
  assert.equal(state.requests.size, 0);
  assert.equal(state.integrations.size, 0);
});

test('creator is authorized, but a challenge expiring during Telegram validation is rejected', async () => {
  const { state, service, telegram, start } = fixture();
  const request = await start();
  telegram.getChatMember = async (chat, user) => {
    if (user === 456) {
      state.now += 600_000;
      return { status: 'creator' };
    }
    return ADMIN;
  };
  await service.handleUpdate(update(request));
  assert.match(state.requests.get(1).error_message, /expired/i);
  assert.equal(state.integrations.size, 0);
  telegram.getChatMember = async (chat, user) => user === 456 ? { status: 'creator' } : ADMIN;
  await service.handleUpdate(update(await start()));
  assert.equal(state.integrations.get(1).telegram_chat_id, FIRST);
});

test('publisher lock contention leaves state retryable; successful mutations release after commit', async () => {
  const { state, service, start } = fixture();
  const request = await start();
  state.busy = true;
  const conflict = { statusCode: 409, expose: true, message: 'Publishing in progress; try again' };
  await assert.rejects(service.handleUpdate(update(request)), conflict);
  await assert.rejects(service.disconnect(1), conflict);
  await assert.rejects(service.setAutoPublish(1, true), conflict);
  assert.equal(state.requests.get(1).status, 'pending');
  assert.equal(state.integrations.size, 0);
  state.busy = false;
  await service.handleUpdate(update(request));
  assert.deepEqual(state.events.slice(-3), ['commit', `SELECT RELEASE_LOCK(${LOCK}) AS released`, 'release']);
  await service.setAutoPublish(1, true);
  await service.disconnect(1);
  assert.equal(state.locked, false);
  await assert.rejects(service.setAutoPublish(1, true), { statusCode: 409 });
  assert.deepEqual(state.events.slice(-3), ['rollback', `SELECT RELEASE_LOCK(${LOCK}) AS released`, 'release']);
});
