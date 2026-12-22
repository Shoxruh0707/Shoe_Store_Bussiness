const test = require('node:test');
const assert = require('node:assert/strict');
const { withInventory, product } = require('../support/inventory-app');
const { createSocialPublisher } = require('../../src/social/publisher');
const { createSocialEditor } = require('../../src/social/editor');
const { TelegramError } = require('../../src/social/telegram');

async function setup(pool, request, uploadsDir, hooks = {}) {
  await pool.execute("INSERT INTO telegram_integrations (store_id, telegram_chat_id, title, is_active, auto_publish, connection_version) VALUES (1, '-1001001', 'Store A', TRUE, TRUE, 1)");
  const created = await request(1, '/products', 'POST', product);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const calls = [];
  const telegram = {
    async publishPartReceipt(chat, part) {
      calls.push(['publish', chat]);
      return { ids: ['501'], messages: [{ id: '501', kind: 'text', path: null, text: part.text }] };
    },
    async editText(chat, id, text) { calls.push(['editText', chat, id, text]); return hooks.editText?.(text); },
    async editCaption(chat, id, text) { calls.push(['editCaption', chat, id, text]); },
    async editPhoto(chat, id, path, text) { calls.push(['editPhoto', chat, id, path, text]); },
  };
  const deps = { pool, telegram, uploadRoot: uploadsDir, logger: { error() {}, info() {} },
    async loadProducts(productId, storeId) {
      const [rows] = await pool.execute(`SELECT p.id,p.name,p.art_no AS artNo,pv.price,c.colour_name AS colour,m.material_type AS material,pv.id AS variantId
        FROM products p JOIN product_variant pv ON pv.product_id=p.id JOIN colours c ON c.id=pv.colour_id
        JOIN materials m ON m.id=pv.material_id WHERE p.id=? AND pv.store_id=?`, [productId, storeId]);
      for (const row of rows) {
        [row.inventory] = await pool.execute('SELECT size,quantity FROM inventory WHERE product_variant_id=? AND store_id=?',[row.variantId,storeId]);
        row.images = hooks.images?.() || [];
      }
      return rows;
    },
  };
  const publisher = createSocialPublisher(deps);
  const editor = createSocialEditor(deps);
  await publisher.runOnce();
  const [[job]] = await pool.query('SELECT id FROM social_publish_jobs');
  return { editor, calls, jobId: job.id, created: created.body.data };
}

async function due(pool) { await pool.query('UPDATE social_publish_edits SET next_attempt_at=CURRENT_TIMESTAMP'); }

test('product and price edits coalesce, update the same Telegram message and never republish', () => withInventory(async ({ pool, request, uploadsDir }) => {
  const { editor, calls, jobId, created } = await setup(pool, request, uploadsDir);
  assert.equal((await request(1, `/products/${created.id}`, 'PUT', { ...product, variantId: created.variantId, name: 'Updated shoe' })).status, 200);
  assert.equal((await request(1, '/products/prices', 'POST', { artNo: product.artNo, sellingPrice: 250000, price_unit:'units' })).status, 200);
  const [[queued]] = await pool.query('SELECT requested_revision,status FROM social_publish_edits');
  assert.equal(queued.requested_revision,2); assert.equal(queued.status,'pending');
  await due(pool); await editor.runOnce(); await editor.runOnce();
  assert.equal(calls.length,2); assert.equal(calls[1][0],'editText'); assert.equal(calls[1][2],'501');
  assert.match(calls[1][3],/Updated shoe/); assert.match(calls[1][3],/250,000 UZS/);
  const history=await request(1,'/integrations/telegram/jobs');
  assert.equal(history.body.data.items[0].editStatus,'synced');
  assert.equal(history.body.data.items[0].status,'published');
  assert.equal((await request(4,`/integrations/telegram/jobs/${jobId}/retry-edit`,'POST',{})).status,404);
}));

test('photo additions keep the original ID and warn instead of sending extra posts', () => withInventory(async ({ pool, request, uploadsDir }) => {
  let images=[];
  const { editor, calls, created } = await setup(pool, request, uploadsDir, { images:()=>images });
  images=[{path:'/uploads/one.jpg'},{path:'/uploads/two.jpg'}];
  assert.equal((await request(1,`/products/${created.id}`,'PUT',{...product,variantId:created.variantId,name:'With photos'})).status,200);
  await due(pool); await editor.runOnce();
  assert.deepEqual(calls.map(call=>call[0]),['publish','editPhoto']);
  assert.equal(calls[1][2],'501');
  const [[job]]=await pool.query('SELECT status,error_message FROM social_publish_edits');
  assert.equal(job.status,'warning'); assert.match(job.error_message,/Photo count changed/);
}));

test('failed edits retry safely and a new stock change is reflected without a duplicate post', () => withInventory(async ({ pool, request, uploadsDir }) => {
  let fail=true;
  const { editor, calls, jobId, created } = await setup(pool, request, uploadsDir, { editText:()=>{if(fail)throw new TelegramError('Forbidden');} });
  assert.equal((await request(1,`/products/${created.id}/pair-inventory`,'PUT',{variantId:created.variantId,inventory:[{size:40,quantity:1}]})).status,200);
  await due(pool); await editor.runOnce();
  assert.equal((await request(1,'/integrations/telegram/jobs')).body.data.items[0].editStatus,'failed');
  assert.equal((await request(2,`/integrations/telegram/jobs/${jobId}/retry-edit`,'POST',{})).status,403);
  fail=false;
  assert.equal((await request(1,`/integrations/telegram/jobs/${jobId}/retry-edit`,'POST',{})).status,200);
  await editor.runOnce();
  assert.equal(calls.filter(call=>call[0]==='publish').length,1);
  assert.match(calls.at(-1)[3],/Sizes: 40/);
  assert.equal((await request(1,'/integrations/telegram/jobs')).body.data.items[0].editStatus,'synced');
}));
