const test = require('node:test');
const assert = require('node:assert/strict');
const { withInventory, product } = require('../support/inventory-app');

test('new store articles enqueue one durable job; restocks and other stores do not duplicate it', () => withInventory(async ({ pool, request }) => {
  const disabled = await request(1, '/integrations/telegram');
  assert.deepEqual(disabled.body.data, { configured: false, botUsername: null, connection: null, verification: null });
  await pool.execute("INSERT INTO telegram_integrations (store_id, telegram_chat_id, telegram_channel_username, title, is_active, auto_publish, connection_version) VALUES (1, '-1001001', 'store_a', 'Store A', TRUE, TRUE, 1), (2, '-1001002', 'store_b', 'Store B', TRUE, FALSE, 1)");
  const created = await request(1, '/products', 'POST', { ...product, variants: [{ colour: 'Black', material: 'Leather' }, { colour: 'Red', material: 'Suede' }] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const restock = await request(1, '/products', 'POST', product);
  assert.equal(restock.status, 200);
  assert.equal((await request(4, '/products', 'POST', product)).status, 201);
  const [jobs] = await pool.query('SELECT store_id, target_chat_id, status FROM social_publish_jobs');
  assert.deepEqual(jobs, [{ store_id: 1, target_chat_id: '-1001001', status: 'pending' }]);
  const history = await request(1, '/integrations/telegram/jobs');
  assert.equal(history.status, 200);
  assert.equal(history.body.data.items.length, 1);
  assert.equal((await request(2, '/integrations/telegram/jobs')).status, 403);
  assert.deepEqual((await request(4, '/integrations/telegram/jobs')).body.data.items, []);
  assert.equal((await request(1, '/products', 'POST', { ...product, artNo: 'INVALID', price: -1 })).status, 400);
  await pool.execute('UPDATE telegram_integrations SET auto_publish=TRUE WHERE store_id=2');
  assert.equal((await request(4, '/products', 'POST', { ...product, artNo: 'NEW-2' })).status, 201);
  const [destinations] = await pool.query('SELECT store_id, target_chat_id FROM social_publish_jobs ORDER BY store_id');
  assert.deepEqual(destinations, [{ store_id: 1, target_chat_id: '-1001001' }, { store_id: 2, target_chat_id: '-1001002' }]);
}));

test('publication worker claims once and preserves message IDs for retry safety', () => withInventory(async ({ pool, request, uploadsDir }) => {
  const { createSocialPublisher } = require('../../src/social/publisher');
  await pool.execute("INSERT INTO telegram_integrations (store_id, telegram_chat_id, title, is_active, auto_publish, connection_version) VALUES (1, '-1001001', 'Store A', TRUE, TRUE, 1)");
  assert.equal((await request(1, '/products', 'POST', product)).status, 201);
  const calls = [];
  const worker = createSocialPublisher({ pool, uploadRoot: uploadsDir, logger: { error() {}, info() {} },
    telegram: { async publishPart(chatId, part) { calls.push(chatId); assert.match(part.text, /API shoe/); return ['123']; } },
    loadProducts: async (id, storeId) => {
      assert.equal(storeId, 1);
      assert.ok(id > 0);
      return [{ id, name: 'API shoe', artNo: 'NEW', colour: 'Black', price: 120000, inventory: [{ size: '38', quantity: 2 }], images: [] }];
    },
  });
  await Promise.all([worker.runOnce(), worker.runOnce()]);
  await worker.runOnce();
  assert.deepEqual(calls, ['-1001001']);
  const [[job]] = await pool.query('SELECT id, status, external_post_id, next_part FROM social_publish_jobs');
  assert.equal(job.status, 'published');
  assert.equal(job.external_post_id, '123');
  assert.equal(job.next_part, 1);
  assert.equal((await request(1, `/integrations/telegram/jobs/${job.id}/retry`, 'POST', {})).status, 409);
}));

test('ambiguous Telegram send failure is never retried automatically', () => withInventory(async ({ pool, request, uploadsDir }) => {
  const { createSocialPublisher } = require('../../src/social/publisher');
  await pool.execute("INSERT INTO telegram_integrations (store_id, telegram_chat_id, title, is_active, auto_publish, connection_version) VALUES (1, '-1001001', 'Store A', TRUE, TRUE, 1)");
  assert.equal((await request(1, '/products', 'POST', product)).status, 201);
  let calls = 0;
  const worker = createSocialPublisher({ pool, uploadRoot: uploadsDir, logger: { error() {}, info() {} },
    telegram: { async publishPart() { calls++; throw Object.assign(new Error('Delivery outcome unknown'), { uncertain: true }); } },
    loadProducts: async (id) => [{ id, name: 'API shoe', artNo: 'NEW', price: 120000, images: [] }],
  });
  await worker.runOnce();
  await worker.runOnce();
  assert.equal(calls, 1);
  const [[job]] = await pool.query('SELECT id, status, uncertain FROM social_publish_jobs');
  assert.equal(job.status, 'failed');
  assert.equal(Number(job.uncertain), 1);
  assert.equal((await request(1, `/integrations/telegram/jobs/${job.id}/retry`, 'POST', {})).status, 409);
  assert.equal((await request(4, `/integrations/telegram/jobs/${job.id}/retry`, 'POST', { confirmNotPublished: true })).status, 404);
  assert.equal((await request(1, `/integrations/telegram/jobs/${job.id}/retry`, 'POST', { confirmNotPublished: true })).status, 200);
}));

test('channel connect verifies the bot and Telegram admin, and cannot be claimed by a second store', () => {
  const { createTelegramConnections } = require('../../src/social/telegram-connection');
  const telegram = {
    async getMe() { return { id: 333, is_bot: true, username: 'example_bot' }; },
    async getChat() { return { id: -100123456, type: 'channel', username: 'test_channel', title: 'Test Channel' }; },
    async getChatMember(_chat, userId) { return userId === 333 || userId === 444 ? { status: 'administrator', can_post_messages: true } : { status: 'member' }; },
  };
  return withInventory(async ({ pool, request }) => {
    const connections = createTelegramConnections({ pool, telegram, botUsername: 'example_bot' });
    assert.equal((await request(2, '/integrations/telegram/connect', 'POST', { channel: '@test_channel' })).status, 403);
    assert.equal((await request(3, '/integrations/telegram')).status, 403);
    let response = await request(1, '/integrations/telegram/connect', 'POST', { channel: '@test_channel' });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const update = userId => ({ message: { chat: { type: 'private' }, from: { id: userId, is_bot: false }, text: `/start ${new URL(response.body.data.verificationUrl).searchParams.get('start')}` } });
    await connections.handleUpdate(update(123));
    assert.equal((await request(1, '/integrations/telegram')).body.data.verification.status, 'failed');
    response = await request(1, '/integrations/telegram/connect', 'POST', { channel: '@test_channel' });
    await connections.handleUpdate(update(444));
    const status = await request(1, '/integrations/telegram');
    assert.equal(status.body.data.connection.chatId, '-100123456');
    assert.equal(status.body.data.connection.autoPublish, false);
    assert.equal((await request(4, '/integrations/telegram/connect', 'POST', { channel: '@test_channel' })).status, 409);
    assert.equal((await request(1, '/integrations/telegram', 'PATCH', { autoPublish: true })).body.data.connection.autoPublish, true);
    assert.equal((await request(1, '/integrations/telegram', 'DELETE')).body.data.connection, null);
  }, { config: { SESSION_SECRET: 'synthetic-test-secret-for-cookie-signing', TELEGRAM_BOT_USERNAME: 'example_bot' }, services: { telegram } });
});

test('known rate limit retries only the remaining publication parts', () => withInventory(async ({ pool, request, uploadsDir }) => {
  const { createSocialPublisher } = require('../../src/social/publisher');
  const { TelegramError } = require('../../src/social/telegram');
  await pool.execute("INSERT INTO telegram_integrations (store_id, telegram_chat_id, title, is_active, auto_publish, connection_version) VALUES (1, '-1001001', 'Store A', TRUE, TRUE, 1)");
  assert.equal((await request(1, '/products', 'POST', product)).status, 201);
  const calls = [];
  const worker = createSocialPublisher({ pool, uploadRoot: uploadsDir, logger: { error() {}, info() {} },
    telegram: { async publishPart(_chat, part) {
      calls.push(part.photos.length);
      if (calls.length === 2) throw new TelegramError('Rate limited', { retryable: true, retryAfterMs: 60000 });
      return [String(calls.length)];
    } },
    loadProducts: async (id) => [{ id, name: 'API shoe', artNo: 'NEW', price: 120000,
      images: Array.from({ length: 11 }, (_, i) => ({ path: `/uploads/photo-${i}.png` })) }],
  });
  await worker.runOnce();
  const [[waiting]] = await pool.query('SELECT status, next_part, TIMESTAMPDIFF(SECOND, CURRENT_TIMESTAMP, next_attempt_at) AS wait_seconds FROM social_publish_jobs');
  assert.equal(waiting.status, 'pending');
  assert.equal(waiting.next_part, 1);
  assert.ok(waiting.wait_seconds >= 55);
  await worker.runOnce();
  assert.deepEqual(calls, [10, 1]);
  await pool.query('UPDATE social_publish_jobs SET next_attempt_at=CURRENT_TIMESTAMP');
  await worker.runOnce();
  assert.deepEqual(calls, [10, 1, 1]);
  const [[published]] = await pool.query('SELECT status, external_post_id, next_part FROM social_publish_jobs');
  assert.equal(published.status, 'published');
  assert.equal(published.external_post_id, '1');
  assert.equal(published.next_part, 2);
}));
