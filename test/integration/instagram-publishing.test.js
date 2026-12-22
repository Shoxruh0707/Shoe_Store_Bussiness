const test = require('node:test');
const assert = require('node:assert/strict');
const { withInventory, product } = require('../support/inventory-app');
const { instagramConfig, createInstagramClient, encryptToken, decryptToken, InstagramError } = require('../../src/social/instagram-api');
const { createInstagramAccounts } = require('../../src/social/instagram-accounts');
const { createInstagramPublishing } = require('../../src/social/instagram-publishing');

const env = { SESSION_SECRET: 'synthetic-test-secret-for-cookie-signing', INSTAGRAM_PUBLISHING_ENABLED: 'true',
  META_APP_ID: '123456', META_APP_SECRET: 'test-only-secret', META_REDIRECT_URI: 'https://media.example.com/api/integrations/instagram/callback',
  INSTAGRAM_MEDIA_BASE_URL: 'https://media.example.com', INSTAGRAM_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') };
const config = instagramConfig(env);

function testTransport() {
  // Test-only transport exercises the actual protocol without a live Meta app.
  return createInstagramClient(config, async (url, options) => {
    if (url.origin === 'https://api.instagram.com') {
      assert.equal(url.pathname, '/oauth/access_token');
      assert.equal(options.body.get('client_id'), env.META_APP_ID);
      const code = options.body.get('code');
      return { ok: true, json: async () => ({ data: [{ access_token: `short-${code}`, user_id: code, permissions: 'instagram_business_basic,instagram_business_content_publishing' }] }) };
    }
    assert.equal(url.origin, 'https://graph.instagram.com');
    if (url.pathname === '/access_token') {
      assert.equal(url.searchParams.get('grant_type'), 'ig_exchange_token');
      return { ok: true, json: async () => ({ access_token: url.searchParams.get('access_token').replace('short-', 'long-'), expires_in: 5184000 }) };
    }
    assert.match(url.pathname, /\/me$/);
    const account = options.headers.Authorization.replace('Bearer long-', '');
    return { ok: true, json: async () => ({ data: [{ user_id: account, id: account, username: `shop_${account}`, account_type: 'Business' }] }) };
  });
}

test('OAuth state is single-use and independent owners connect distinct encrypted accounts', () => withInventory(async ({ pool, request, origin }) => {
  const accounts = createInstagramAccounts({ pool, config, client: testTransport() });
  const start = async owner => {
    const response = await request(owner, '/integrations/instagram/connect', 'POST', {});
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const url = new URL(response.body.data.authorizationUrl);
    assert.equal(url.origin, 'https://www.instagram.com');
    assert.equal(url.searchParams.get('scope'), 'instagram_business_basic,instagram_business_content_publishing');
    return url.searchParams.get('state');
  };
  assert.equal((await request(2, '/integrations/instagram/connect', 'POST', {})).status, 403);
  const state1 = await start(1);
  assert.equal((await fetch(`${origin}/api/integrations/instagram/callback?state=invalid&code=1`)).status, 400);
  await accounts.callback({ state: state1, code: '111' });
  await assert.rejects(accounts.callback({ state: state1, code: '111' }), /Invalid or expired/);
  await assert.rejects(accounts.callback({ state: await start(4), code: '111' }), /already linked/);
  await accounts.callback({ state: await start(4), code: '222' });
  const [rows] = await pool.query('SELECT * FROM social_accounts ORDER BY store_id');
  assert.deepEqual(rows.map(row => [row.store_id,row.seller_id,row.instagram_user_id]), [[1,1,'111'],[2,4,'222']]);
  assert.equal(decryptToken(config, rows[0].access_token_encrypted, 1, '111'), 'long-111');
  assert.equal(decryptToken(config, rows[1].access_token_encrypted, 2, '222'), 'long-222');
  assert.throws(() => decryptToken(config, rows[0].access_token_encrypted, 2, '111'));
  const status = await request(1, '/integrations/instagram');
  assert.equal(status.body.data.accounts.length, 1);
  assert.equal(status.body.data.accounts[0].username, 'shop_111');
  assert.ok(!JSON.stringify(status.body).includes('long-111'));
  assert.equal((await request(4, `/integrations/instagram/accounts/${rows[0].id}`, 'DELETE')).status, 404);
  assert.equal((await request(1, `/integrations/instagram/accounts/${rows[0].id}`, 'DELETE')).status, 200);
  const [[disconnected]] = await pool.query('SELECT connection_status,access_token_encrypted FROM social_accounts WHERE store_id=1');
  assert.deepEqual(disconnected, { connection_status: 'disconnected', access_token_encrypted: null });
  const expiredState = await start(1);
  await pool.query('UPDATE instagram_oauth_requests SET expires_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 MINUTE) WHERE store_id=1');
  await assert.rejects(accounts.callback({ state: expiredState, code: '111' }), /Invalid or expired/);
}, { config: env }));

test('posts use their own account credentials, enforce product ownership, schedule and deduplicate', () => withInventory(async ({ pool, request }) => {
  for (const [store, seller, ig] of [[1,1,'111'],[2,4,'222']]) {
    await pool.execute(`INSERT INTO social_accounts (store_id,seller_id,platform,instagram_user_id,instagram_username,access_token_encrypted,token_expires_at,token_refreshed_at,refresh_after,connection_status,connected_at)
      VALUES (?,?,'instagram',?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 60 DAY),UTC_TIMESTAMP(),DATE_ADD(UTC_TIMESTAMP(),INTERVAL 53 DAY),'connected',UTC_TIMESTAMP())`,
    [store,seller,ig,`shop_${ig}`,encryptToken(config, `token-${ig}`, store, ig)]);
  }
  const image = name => ({ name, type: 'image/jpeg', data: Buffer.from('fixture-photo').toString('base64') });
  const created1 = await request(1, '/products', 'POST', { ...product, artNo: 'IG-A', images: [image('a.jpg'),image('b.jpg')] });
  const created2 = await request(4, '/products', 'POST', { ...product, artNo: 'IG-B', images: [image('c.jpg')] });
  assert.equal(created1.status, 201, JSON.stringify(created1.body));
  assert.equal(created2.status, 201, JSON.stringify(created2.body));
  const id1 = created1.body.data.id, id2 = created2.body.data.id;
  const draft1 = (await request(1, `/integrations/instagram/draft/${id1}`)).body.data;
  const draft2 = (await request(4, `/integrations/instagram/draft/${id2}`)).body.data;
  assert.equal(draft1.photos.length, 2);
  assert.equal((await request(4, `/integrations/instagram/draft/${id1}`)).status, 404);
  const body = (accountId, productId, draft, scheduledAt = null) => ({ accountId,productId,requestKey:draft.requestKey,caption:draft.caption,photos:draft.photos,scheduledAt });
  assert.equal((await request(4, '/integrations/instagram/jobs','POST',body(1,id2,draft2))).status, 409);
  const first = await request(1, '/integrations/instagram/jobs','POST',body(1,id1,draft1));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal((await request(1,'/integrations/instagram/jobs','POST',body(1,id1,draft1))).body.data.id, first.body.data.id);
  const second = await request(4, '/integrations/instagram/jobs','POST',body(2,id2,draft2));
  assert.equal(second.status, 201);
  const futureDraft = (await request(1, `/integrations/instagram/draft/${id1}`)).body.data;
  const future = await request(1,'/integrations/instagram/jobs','POST',body(1,id1,futureDraft,new Date(Date.now()+3600000).toISOString()));
  assert.equal(future.status, 201);
  const publishCalls = [], createCalls = [];
  let media = 1000;
  const client = { forAccount(token, ig) {
    assert.equal(token, `token-${ig}`);
    return { create: async params => { createCalls.push({ ig, params }); return String(++media); }, status: async () => 'FINISHED',
      publish: async () => { publishCalls.push(ig); return String(++media); }, permalink: async id => `https://www.instagram.com/p/${id}/` };
  } };
  const accounts = createInstagramAccounts({ pool, config, client });
  const builder = createInstagramPublishing({ pool, config, client, accounts, logger: { error() {} },
    loadProducts: async (id, store) => {
      const result = await request(store === 1 ? 1 : 4, `/products/${id}`);
      return result.status === 200 ? [result.body.data] : [];
    } });
  await Promise.allSettled([builder.runOnce(), builder.runOnce()]);
  await builder.runOnce(); await builder.runOnce();
  assert.deepEqual(publishCalls.sort(), ['111','222']);
  assert.equal(createCalls.filter(call => call.params.media_type === 'CAROUSEL').length, 1);
  const history = (await request(1, '/integrations/instagram/jobs')).body.data.items;
  assert.equal(history.length, 2);
  assert.ok(history.some(job => job.status === 'published' && job.permalink));
  assert.ok(history.some(job => job.status === 'pending' && job.id === future.body.data.id));
  assert.equal((await request(4, `/integrations/instagram/jobs/${future.body.data.id}/cancel`, 'POST', {})).status, 409);
  assert.equal((await request(1, `/integrations/instagram/jobs/${future.body.data.id}/cancel`, 'POST', {})).status, 200);
  await request(1, '/integrations/instagram/accounts/1', 'PATCH', { autoPublish: true });
  await request(1, '/products', 'POST', { ...product, artNo:'AUTO-IG',images:[image('auto.jpg')] });
  await builder.runOnce();
  assert.equal(publishCalls.filter(ig => ig === '111').length, 2);
}, { config: env }));

test('lost media publishing response is marked uncertain and account tokens stay in bearer headers', async () => {
  const client = createInstagramClient(config, async (url, options) => {
    assert.equal(url.origin, 'https://graph.instagram.com');
    assert.equal(url.searchParams.has('access_token'), false);
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    if (url.pathname.endsWith('/media_publish')) throw new Error('network lost');
    return { ok: true, json: async () => ({ id: '123' }) };
  }).forAccount('test-token', '111');
  assert.equal(await client.create({ image_url: 'https://media.example.com/uploads/a.jpg' }), '123');
  await assert.rejects(client.publish('123'), error => error instanceof InstagramError && error.uncertain && !error.retryable);
});

test('long-lived Instagram tokens refresh independently and revoked tokens require reconnection', () => withInventory(async ({ pool, request }) => {
  for (const [store,seller,ig] of [[1,1,'111'],[2,4,'222']]) {
    await pool.execute(`INSERT INTO social_accounts (store_id,seller_id,platform,instagram_user_id,instagram_username,access_token_encrypted,token_expires_at,token_refreshed_at,refresh_after,connection_status,connected_at)
      VALUES (?,?,'instagram',?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 3 DAY),DATE_SUB(UTC_TIMESTAMP(),INTERVAL 50 DAY),UTC_TIMESTAMP(),'connected',UTC_TIMESTAMP())`,
    [store,seller,ig,`shop_${ig}`,encryptToken(config, `old-${ig}`, store, ig)]);
  }
  const client = createInstagramClient(config, async url => {
    assert.equal(url.origin, 'https://graph.instagram.com');
    assert.equal(url.pathname, '/refresh_access_token');
    assert.equal(url.searchParams.get('grant_type'), 'ig_refresh_token');
    const token = url.searchParams.get('access_token');
    if (token === 'old-111') return { ok: true, json: async () => ({ access_token:'new-111',expires_in:5184000 }) };
    assert.equal(token, 'old-222');
    return { ok: false, status: 400, json: async () => ({ error: { code:190 } }) };
  });
  const accounts = createInstagramAccounts({ pool, config, client });
  const connection = await pool.getConnection();
  try { await accounts.refreshDue(connection); await accounts.refreshDue(connection); }
  finally { connection.release(); }
  const [rows] = await pool.query('SELECT * FROM social_accounts ORDER BY store_id');
  assert.equal(decryptToken(config, rows[0].access_token_encrypted, 1, '111'), 'new-111');
  assert.equal(rows[0].connection_status, 'connected');
  assert.equal(rows[1].connection_status, 'expired');
  assert.equal(rows[1].access_token_encrypted, null);
  assert.equal((await request(4, '/integrations/instagram')).body.data.accounts[0].status, 'expired');
}, { config: env }));
