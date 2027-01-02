const crypto = require('node:crypto');
const { enqueueProductEdit } = require('./editor');

const OPEN = new Set(['shopping', 'awaiting_contact', 'awaiting_location']);
const callback = (value) => ({ inline_keyboard: value });
const button = (text, data) => ({ text, callback_data: data });
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { expose: true, statusCode });
const number = (value) => Number(value || 0);

function createTelegramOrders({ pool, telegram, botUsername, uploadRoot, logger = console, clock = Date.now }) {
  function botUrl() { return `https://t.me/${botUsername}`; }
  async function send(chatId, text, markup) {
    if (!telegram?.sendMessage) return;
    await telegram.sendMessage(chatId, text, markup || undefined);
  }
  async function answer(id, text) {
    try { await telegram?.answerCallbackQuery?.(String(id), text); } catch { /* Telegram UI acknowledgement is best effort. */ }
  }
  async function loadDraft(connection, token, userId, chatId, lock = false) {
    const [rows] = await connection.execute(`SELECT * FROM telegram_order_drafts WHERE token=? AND telegram_user_id=? AND telegram_chat_id=? AND status IN ('shopping','awaiting_contact','awaiting_location') AND expires_at>CURRENT_TIMESTAMP ${lock ? 'FOR UPDATE' : ''}`, [token, String(userId), String(chatId)]);
    return rows[0] || null;
  }
  async function productForJob(connection, jobId) {
    const [[row]] = await connection.execute(`SELECT j.id AS job_id,j.store_id,j.target_chat_id,j.product_id,p.art_no,p.name,pv.id AS variant_id,pv.price,c.colour_name AS colour,m.material_type AS material
      FROM social_publish_jobs j JOIN telegram_integrations ti ON ti.store_id=j.store_id AND ti.is_active=TRUE AND ti.telegram_chat_id=j.target_chat_id
      JOIN store s ON s.id=j.store_id AND s.is_active=TRUE JOIN products p ON p.id=j.product_id
      JOIN product_variant pv ON pv.product_id=p.id AND pv.store_id=j.store_id
      JOIN colours c ON c.id=pv.colour_id JOIN materials m ON m.id=pv.material_id
      WHERE j.id=? AND j.platform='telegram' AND j.status='published'`, [jobId]);
    return row;
  }
  async function variantOptions(connection, jobId, storeId) {
    const [rows] = await connection.execute(`SELECT pv.id,c.colour_name AS colour,m.material_type AS material,pv.price
      FROM social_publish_jobs j JOIN product_variant pv ON pv.product_id=j.product_id AND pv.store_id=j.store_id
      JOIN colours c ON c.id=pv.colour_id JOIN materials m ON m.id=pv.material_id
      WHERE j.id=? AND j.store_id=? AND j.status='published' ORDER BY pv.id`, [jobId, storeId]);
    return rows;
  }
  async function sizesForVariant(connection, jobId, storeId, variantId) {
    const [rows] = await connection.execute(`SELECT i.size,i.quantity FROM social_publish_jobs j
      JOIN inventory i ON i.product_variant_id=? AND i.store_id=j.store_id AND i.quantity>0
      WHERE j.id=? AND j.store_id=? AND j.status='published' ORDER BY i.size`, [variantId, jobId, storeId]);
    return rows;
  }
  async function showVariants(chatId, job) {
    const connection = await pool.getConnection();
    try {
      const variants = await variantOptions(connection, job.id, job.store_id);
      if (!variants.length) return send(chatId, 'Hozir bu mahsulot mavjud emas.');
      const rows = variants.map(v => [button(`${v.colour} · ${v.material}`, `v|${job.token}|${v.id}`)]);
      await send(chatId, `${job.product_name} (${job.art_no})\nVariantni tanlang:`, callback(rows));
    } finally { connection.release(); }
  }
  async function showSizes(chatId, token, userId, jobId, variantId) {
    const connection = await pool.getConnection();
    try {
      const draft = await loadDraft(connection, token, userId, chatId);
      if (!draft || draft.status !== 'shopping') return send(chatId, 'Savat muddati tugagan yoki checkout boshlangan. Mahsulot e’lonidan qayta boshlang.');
      const [variants] = await connection.execute(`SELECT pv.id,p.art_no,p.name,c.colour_name AS colour,m.material_type AS material FROM product_variant pv JOIN products p ON p.id=pv.product_id JOIN colours c ON c.id=pv.colour_id JOIN materials m ON m.id=pv.material_id WHERE pv.id=? AND pv.store_id=?`, [variantId, draft.store_id]);
      const variant = variants[0];
      const sizes = await sizesForVariant(connection, jobId, draft.store_id, variantId);
      if (!variant || !sizes.length) return send(chatId, 'Bu variantda hozir o‘lcham qoldig‘i yo‘q.');
      const rows = [];
      for (let i = 0; i < sizes.length; i += 4) rows.push(sizes.slice(i, i + 4).map(s => button(`${s.size} · ${s.quantity} juft`, `s|${token}|${variantId}|${s.size}`)));
      await send(chatId, `${variant.art_no} · ${variant.name}\n${variant.colour} · ${variant.material}\nO‘lchamni tanlang:`, callback(rows));
    } finally { connection.release(); }
  }
  async function cart(connection, draftId) {
    const [items] = await connection.execute(`SELECT id,product_id,product_variant_id,art_no,product_name,colour,material,size,quantity,unit_price FROM telegram_order_draft_items WHERE draft_id=? ORDER BY id`, [draftId]);
    return items;
  }
  async function showCart(chatId, draft, items, storeChannel) {
    if (!items.length) return send(chatId, 'Savatingiz bo‘sh. Mahsulot e’lonidagi Buyurtma berish tugmasini bosing.');
    const total = items.reduce((sum, x) => sum + number(x.unit_price) * number(x.quantity), 0);
    const text = ['🛒 Savatingiz:', ...items.map(x => `${x.art_no} · ${x.product_name}\n${x.colour} · ${x.material} · ${x.size} | ${x.quantity} × ${number(x.unit_price).toLocaleString('uz-UZ')} so‘m`), `Jami: ${total.toLocaleString('uz-UZ')} so‘m`].join('\n\n');
    const rows = items.map(x => [button(`Olib tashlash - ${x.art_no} - ${x.size}`, `i|${draft.token}|${x.id}|r`)]);
    rows.push([{ text: 'Yana mahsulot qo‘shish', url: storeChannel || botUrl() }]);
    rows.push([button('Buyurtmani rasmiylashtirish', `c|${draft.token}`)]);
    await send(chatId, text, callback(rows));
  }
  async function addProduct(chatId, userId, jobId) {
    const connection = await pool.getConnection();
    try {
      const job = await productForJob(connection, jobId);
      // The deep link opens the bot in the customer's private chat. Its chat ID
      // is therefore different from the channel ID stored on the publication.
      // productForJob already verifies that this is a published Telegram job
      // for an active store and its currently connected channel.
      if (!job) return send(chatId, 'Bu e’lon faol mahsulotga tegishli emas.');
      await connection.beginTransaction();
      const [drafts] = await connection.execute(`SELECT * FROM telegram_order_drafts WHERE store_id=? AND telegram_user_id=? AND checkout_mode='bot' AND status IN ('shopping','awaiting_contact','awaiting_location') AND expires_at>CURRENT_TIMESTAMP ORDER BY id DESC LIMIT 1 FOR UPDATE`, [job.store_id, String(userId)]);
      let draft = drafts[0];
      if (draft && draft.status !== 'shopping') { await connection.rollback(); return send(chatId, 'Avval boshlangan checkoutni yakunlang yoki /start orqali yangi buyurtma yarating.'); }
      if (draft) {
        await connection.execute('UPDATE telegram_order_drafts SET active_job_id=?,expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 24 HOUR) WHERE id=?', [jobId, draft.id]);
        draft.active_job_id = jobId;
      } else {
        const token = crypto.randomBytes(9).toString('base64url');
        const [result] = await connection.execute(`INSERT INTO telegram_order_drafts (token,store_id,telegram_user_id,telegram_chat_id,active_job_id,expires_at) VALUES (?,?,?,?,?,DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 24 HOUR))`, [token, job.store_id, String(userId), String(chatId), jobId]);
        draft = { id: result.insertId, token, store_id: job.store_id, active_job_id: jobId };
      }
      await connection.commit();
      const [photoRows] = await connection.execute(`SELECT pi.image_path AS path
        FROM product_images pi JOIN product_variant pv ON pv.id=pi.product_variant_id
        WHERE pv.product_id=? AND pv.store_id=? GROUP BY pi.image_path
        ORDER BY MIN(pv.id),MIN(pi.sort_order),MIN(pi.id)`, [job.product_id, job.store_id]);
      if (photoRows.length && typeof telegram?.sendPhotos === 'function') {
        try {
          await telegram.sendPhotos(chatId, photoRows.map(row => row.path), `${job.name} - Artikul: ${job.art_no}`, uploadRoot);
        } catch (error) {
          logger.error?.({ event: 'telegram_order_product_photos_failed', jobId, code: String(error?.code || error?.name || 'error').slice(0,80) });
        }
      }
      const [variants] = await connection.execute(`SELECT pv.id,c.colour_name AS colour,m.material_type AS material FROM product_variant pv JOIN colours c ON c.id=pv.colour_id JOIN materials m ON m.id=pv.material_id WHERE pv.product_id=? AND pv.store_id=? ORDER BY pv.id`, [job.product_id, job.store_id]);
      if (!variants.length) return send(chatId, 'Bu mahsulotda variant mavjud emas.');
      await send(chatId, `🛍 ${job.name} · ${job.art_no}\nVariantni tanlang:`, callback(variants.map(v => [button(`${v.colour} · ${v.material}`, `v|${draft.token}|${v.id}`)])));
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
  }
  async function handleCallback(update, cq) {
    const chatId = cq.message?.chat?.id, userId = cq.from?.id, data = String(cq.data || '');
    if (String(cq.message?.chat?.type || '') !== 'private' || !chatId || !userId) return answer(cq.id, 'Bot bilan shaxsiy chatdan foydalaning.');
    if (data === 'noop') return answer(cq.id, '');
    const parts = data.split('|');
    const connection = await pool.getConnection();
    try {
      if (parts[0] === 'v' && parts.length === 3 && /^\d+$/.test(parts[2])) {
        const draft = await loadDraft(connection, parts[1], userId, chatId);
        if (!draft || draft.status !== 'shopping') return answer(cq.id, 'Savat eskirgan. E’lonni qaytadan oching.');
        const [v] = await connection.execute(`SELECT pv.product_id FROM product_variant pv JOIN social_publish_jobs j ON j.product_id=pv.product_id AND j.store_id=pv.store_id WHERE pv.id=? AND pv.store_id=? AND j.id=? AND j.status='published'`, [parts[2], draft.store_id, draft.active_job_id]);
        if (!v.length) return answer(cq.id, 'Variant topilmadi.');
        await answer(cq.id, 'O‘lchamni tanlang');
        return showSizes(chatId, parts[1], userId, draft.active_job_id, Number(parts[2]));
      }
      if (parts[0] === 's' && parts.length === 4 && /^\d+$/.test(parts[2])) {
        const draft = await loadDraft(connection, parts[1], userId, chatId, true);
        if (!draft || draft.status !== 'shopping') return answer(cq.id, 'Savat eskirgan.');
        const [rows] = await connection.execute(`SELECT j.product_id,p.art_no,p.name,pv.price,c.colour_name AS colour,m.material_type AS material,i.quantity FROM social_publish_jobs j JOIN products p ON p.id=j.product_id JOIN product_variant pv ON pv.id=? AND pv.product_id=p.id AND pv.store_id=j.store_id JOIN colours c ON c.id=pv.colour_id JOIN materials m ON m.id=pv.material_id JOIN inventory i ON i.product_variant_id=pv.id AND i.store_id=j.store_id AND i.size=? WHERE j.id=? AND j.store_id=? AND j.status='published' FOR UPDATE`, [parts[2], parts[3], draft.active_job_id, draft.store_id]);
        const row = rows[0];
        if (!row || number(row.quantity) < 1) return answer(cq.id, 'Bu o‘lcham tugagan.');
        const [existing] = await connection.execute('SELECT id FROM telegram_order_draft_items WHERE draft_id=? AND product_id=? FOR UPDATE', [draft.id, row.product_id]);
        if (existing[0]) return answer(cq.id, "Bu mahsulot savatda bor. Boshqa olcham uchun avval uni savatdan olib tashlang.");
        await connection.execute(`INSERT INTO telegram_order_draft_items (draft_id,source_job_id,product_id,product_variant_id,art_no,product_name,colour,material,size,quantity,unit_price) VALUES (?,?,?,?,?,?,?,?,?,1,?)`, [draft.id, draft.active_job_id, row.product_id, parts[2], row.art_no, row.name, row.colour, row.material, parts[3], row.price]);
        await connection.execute('UPDATE telegram_order_drafts SET expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 24 HOUR) WHERE id=?', [draft.id]);
        await connection.commit();
        const items = await cart(connection, draft.id);
        const [[store]] = await connection.execute('SELECT channel_link_telegram FROM store WHERE id=?', [draft.store_id]);
        await answer(cq.id, 'Savatga qo‘shildi');
        return showCart(chatId, draft, items, store?.channel_link_telegram || null);
      }
      if (parts[0] === 'i' && parts.length === 4 && /^\d+$/.test(parts[2]) && parts[3] === 'r') {
        const draft = await loadDraft(connection, parts[1], userId, chatId, true);
        if (!draft || draft.status !== 'shopping') return answer(cq.id, 'Savat eskirgan.');
        const [[item]] = await connection.execute('SELECT * FROM telegram_order_draft_items WHERE id=? AND draft_id=? FOR UPDATE', [parts[2], draft.id]);
        if (!item) return answer(cq.id, 'Mahsulot topilmadi.');
        await connection.execute('DELETE FROM telegram_order_draft_items WHERE id=?', [item.id]);
        await connection.commit();
        const items = await cart(connection, draft.id);
        const [[store]] = await connection.execute('SELECT channel_link_telegram FROM store WHERE id=?', [draft.store_id]);
        await answer(cq.id, 'Savat yangilandi');
        return showCart(chatId, draft, items, store?.channel_link_telegram || null);
      }
      if (parts[0] === 'c' && parts.length === 2) {
        const draft = await loadDraft(connection, parts[1], userId, chatId, true);
        if (!draft || draft.status !== 'shopping') return answer(cq.id, 'Savat eskirgan.');
        const items = await cart(connection, draft.id);
        if (!items.length) return answer(cq.id, 'Savat bo‘sh.');
        await connection.execute(`UPDATE telegram_order_drafts SET status='awaiting_contact',expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 1 HOUR) WHERE id=?`, [draft.id]);
        await connection.commit();
        await answer(cq.id, 'Telefon raqamingizni yuboring');
        return send(chatId, 'Buyurtmani rasmiylashtirish uchun telefon raqamingizni ulashing:', { keyboard: [[{ text: 'Telefon raqamni yuborish', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true });
      }
      return answer(cq.id, 'Tugma eskirgan. Savatni qaytadan oching.');
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
  }
  async function submitOrder(connection, draft) {
    const items = await cart(connection, draft.id);
    if (!items.length) throw fail('Savat bo‘sh.');
    let total = 0;
    for (const item of items) {
      const [[stock]] = await connection.execute('SELECT quantity FROM inventory WHERE store_id=? AND product_variant_id=? AND size=? FOR UPDATE', [draft.store_id, item.product_variant_id, item.size]);
      if (!stock || number(stock.quantity) < number(item.quantity)) throw fail(`Omborda ${item.art_no} ${item.size}-o‘lcham uchun qoldiq yetarli emas. Savatni yangilang.`);
      total += number(item.unit_price) * number(item.quantity);
    }
    const [created] = await connection.execute(`INSERT INTO telegram_orders (store_id,draft_id,customer_telegram_id,customer_name,phone_number,location_lat,location_lon,total) VALUES (?,?,?,?,?,?,?,?)`, [draft.store_id, draft.id, draft.telegram_user_id, draft.customer_name, draft.phone_number, draft.location_lat, draft.location_lon, total]);
    for (const item of items) await connection.execute(`INSERT INTO telegram_order_items (order_id,product_id,product_variant_id,art_no,product_name,colour,material,size,quantity,unit_price,line_total) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [created.insertId,item.product_id,item.product_variant_id,item.art_no,item.product_name,item.colour,item.material,item.size,item.quantity,item.unit_price,number(item.unit_price)*number(item.quantity)]);
    await connection.execute(`UPDATE telegram_order_drafts SET status='submitted' WHERE id=?`, [draft.id]);
    return { id: created.insertId, total };
  }
  async function handleMessage(update, message) {
    const chat = message.chat, from = message.from;
    if (!chat || chat.type !== 'private' || !from?.id) return false;
    const start = String(message.text || '').match(/^\/start(?:@\w+)?(?:\s+order_(\d+))?/i);
    if (start) {
      if (start[1]) await addProduct(chat.id, from.id, Number(start[1]));
      else await send(chat.id, 'Mahsulot e’lonidagi Buyurtma berish tugmasini bosing. Bir nechta mahsulotni bitta savatga qo‘shishingiz mumkin.');
      return true;
    }
    if (!message.contact && !message.location) return false;
    const connection = await pool.getConnection();
    let response;
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(`SELECT * FROM telegram_order_drafts WHERE telegram_user_id=? AND telegram_chat_id=? AND status IN ('awaiting_contact','awaiting_location') AND expires_at>CURRENT_TIMESTAMP
        ORDER BY CASE WHEN status='awaiting_contact' THEN 0 ELSE 1 END,updated_at DESC,id DESC LIMIT 1 FOR UPDATE`, [String(from.id), String(chat.id)]);
      const draft = rows[0];
      if (!draft) { await connection.rollback(); return false; }
      if (message.contact) {
        const contact = message.contact;
        if (contact.user_id && String(contact.user_id) !== String(from.id)) { await connection.rollback(); await send(chat.id, 'Iltimos, o‘zingizning telefon raqamingizni yuboring.'); return true; }
        if (draft.status !== 'awaiting_contact' || !/^\+?[0-9 ()-]{7,20}$/.test(String(contact.phone_number || ''))) { await connection.rollback(); return true; }
        const phone = String(contact.phone_number).replace(/[ ()-]/g, '');
        const name = [contact.first_name || from.first_name, contact.last_name || from.last_name].filter(Boolean).join(' ').slice(0,120) || String(from.id);
        if (draft.checkout_mode === 'miniapp') {
          await connection.execute("UPDATE telegram_order_drafts SET customer_name=?,phone_number=?,status='shopping',expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 24 HOUR) WHERE id=?", [name, phone, draft.id]);
          await connection.commit();
          await send(chat.id, 'Telefon raqamingiz Mini App buyurtmasiga qo‘shildi. Yetkazib berishni Mini Appda davom ettiring.');
          return true;
        }
        await connection.execute(`UPDATE telegram_order_drafts SET customer_name=?,phone_number=?,status='awaiting_location',expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 1 HOUR) WHERE id=?`, [name, phone, draft.id]);
        await connection.commit();
        await send(chat.id, 'Yetkazib berish manzilingizni lokatsiya sifatida yuboring:', { keyboard: [[{ text: 'Lokatsiyani yuborish', request_location: true }]], resize_keyboard: true, one_time_keyboard: true });
        return true;
      }
      if (message.location) {
        const lat = Number(message.location.latitude), lon = Number(message.location.longitude);
        if (draft.status !== 'awaiting_location' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat)>90 || Math.abs(lon)>180) { await connection.rollback(); return true; }
        await connection.execute('UPDATE telegram_order_drafts SET location_lat=?,location_lon=? WHERE id=?', [lat, lon, draft.id]);
        draft.location_lat=lat; draft.location_lon=lon;
        const order = await submitOrder(connection, draft);
        await connection.commit();
        response = { chatId: chat.id, order };
      }
    } catch (error) {
      try { await connection.rollback(); } catch {}
      if (error?.expose) { await send(chat.id, error.message); return true; }
      throw error;
    } finally { connection.release(); }
    if (response) await send(response.chatId, `Buyurtmangiz #${response.order.id} qabul qilindi. Sotuvchi tasdiqlashini kuting. Jami: ${number(response.order.total).toLocaleString('uz-UZ')} so‘m`, { remove_keyboard: true });
    return Boolean(response);
  }
  async function handleUpdate(update) {
    if (!update || !Number.isSafeInteger(Number(update.update_id))) return;
    const connection = await pool.getConnection();
    try {
      const [inserted] = await connection.execute('INSERT IGNORE INTO telegram_order_updates (update_id) VALUES (?)', [String(update.update_id)]);
      if (!inserted.affectedRows) return;
      if (update.callback_query) await handleCallback(update, update.callback_query);
      else if (update.message) await handleMessage(update, update.message);
    } catch (error) {
      logger.error?.({ event: 'telegram_order_update_failed', updateId: Number(update.update_id), code: String(error?.code || error?.name || 'error').slice(0,80) });
      // A Telegram update is acknowledged by polling only after a durable attempt. A DB failure should retry.
      if (error?.code === 'ER_LOCK_DEADLOCK' || error?.code === 'PROTOCOL_CONNECTION_LOST' || error?.fatal) throw error;
    } finally { connection.release(); }
  }
  async function list(storeId, status = 'all') {
    if (!['all','pending','confirmed','rejected'].includes(status)) throw fail('Buyurtma holati noto‘g‘ri.');
    const [orders] = await pool.execute(`SELECT id,customer_name AS customerName,phone_number AS phoneNumber,location_lat AS latitude,location_lon AS longitude,
      delivery_method AS deliveryMethod,delivery_address AS deliveryAddress,uzpost_branch_index AS uzpostBranchIndex,
      uzpost_branch_name AS uzpostBranchName,uzpost_branch_address AS uzpostBranchAddress,status,total,handled_by AS handledBy,handled_at AS handledAt,created_at AS createdAt
      FROM telegram_orders WHERE store_id=? ${status==='all'?'': 'AND status=?'} ORDER BY created_at DESC,id DESC LIMIT 200`, status==='all'?[storeId]:[storeId,status]);
    if (!orders.length) return [];
    const placeholders=orders.map(()=>'?').join(',');
    const [items] = await pool.execute(`SELECT oi.order_id AS orderId,oi.product_id AS productId,oi.product_variant_id AS variantId,
      oi.art_no AS artNo,oi.product_name AS name,oi.colour,oi.material,oi.size,oi.quantity,
      oi.unit_price AS unitPrice,oi.line_total AS lineTotal,
      (SELECT pi.image_path FROM product_images pi JOIN product_variant pv ON pv.id=pi.product_variant_id
        WHERE pv.product_id=oi.product_id AND pv.store_id=o.store_id
        ORDER BY CASE WHEN pv.id=oi.product_variant_id THEN 0 ELSE 1 END,pv.id,pi.sort_order,pi.id LIMIT 1) AS imagePath
      FROM telegram_order_items oi JOIN telegram_orders o ON o.id=oi.order_id
      WHERE oi.order_id IN (${placeholders}) ORDER BY oi.order_id,oi.id`, orders.map(x=>x.id));
    const byOrder=new Map(); for(const item of items){ const a=byOrder.get(item.orderId)||[]; a.push({...item,quantity:number(item.quantity),unitPrice:number(item.unitPrice),lineTotal:number(item.lineTotal)}); byOrder.set(item.orderId,a); }
    return orders.map(order=>({...order,id:number(order.id),latitude:Number(order.latitude),longitude:Number(order.longitude),total:number(order.total),items:byOrder.get(order.id)||[]}));
  }
  async function setStatus(storeId, orderId, status, userId) {
    if (!['confirmed','rejected'].includes(status)) throw fail('Holat noto‘g‘ri.');
    const connection = await pool.getConnection(); let buyer;
    try {
      await connection.beginTransaction();
      const [[order]] = await connection.execute('SELECT * FROM telegram_orders WHERE id=? AND store_id=? FOR UPDATE', [orderId,storeId]);
      if (!order) throw fail('Buyurtma topilmadi.',404);
      if (order.status !== 'pending') throw fail('Bu buyurtma avval ko‘rib chiqilgan.');
      const [items] = await connection.execute('SELECT * FROM telegram_order_items WHERE order_id=? ORDER BY id FOR UPDATE', [orderId]);
      if (status === 'confirmed') {
        const products = new Set();
        for (const item of items) {
          const [[stock]] = await connection.execute('SELECT quantity FROM inventory WHERE store_id=? AND product_variant_id=? AND size=? FOR UPDATE', [storeId,item.product_variant_id,item.size]);
          if (!stock || number(stock.quantity)<number(item.quantity)) throw fail(`Omborda ${item.art_no} ${item.size}-o‘lcham uchun qoldiq yetarli emas. Buyurtma rad etilmadi, qoldiqni tekshiring.`,409);
          for(let i=0;i<number(item.quantity);i++) await connection.execute(`INSERT INTO sold_products_pair (store_id,seller_user_id,product_variant_id,size,sold_price,landing_price) SELECT ?,?,?,?, ?,pv.landing_price FROM product_variant pv WHERE pv.id=? AND pv.store_id=?`, [storeId,userId,item.product_variant_id,item.size,item.unit_price,item.product_variant_id,storeId]);
          await connection.execute('UPDATE inventory SET quantity=quantity-? WHERE store_id=? AND product_variant_id=? AND size=?', [item.quantity,storeId,item.product_variant_id,item.size]);
          products.add(number(item.product_id));
        }
        await connection.execute('DELETE FROM inventory WHERE store_id=? AND quantity<=0', [storeId]);
        for(const productId of products) await enqueueProductEdit(connection,storeId,productId);
      }
      await connection.execute('UPDATE telegram_orders SET status=?,handled_by=?,handled_at=CURRENT_TIMESTAMP WHERE id=? AND store_id=? AND status=\'pending\'', [status,userId,orderId,storeId]);
      buyer={id:number(order.id),telegramId:String(order.customer_telegram_id),status};
      await connection.commit();
    } catch(error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
    try { await send(buyer.telegramId, status==='confirmed' ? `Buyurtmangiz #${buyer.id} sotuvchi tomonidan tasdiqlandi.` : `Buyurtmangiz #${buyer.id} sotuvchi tomonidan qabul qilinmadi.`); }
    catch(error) { logger.error?.({event:'telegram_order_status_notify_failed',orderId:buyer.id,code:String(error?.code||error?.name||'error').slice(0,80)}); }
    return { id:buyer.id,status };
  }
  return { handleUpdate, list, setStatus };
}

module.exports = { createTelegramOrders };
