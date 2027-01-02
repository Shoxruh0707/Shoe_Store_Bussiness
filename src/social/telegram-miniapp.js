const crypto = require('node:crypto');

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { expose: true, statusCode });
const n = value => Number(value || 0);
const safeEqualHex = (a, b) => {
  if (!/^[a-f0-9]{64}$/i.test(String(a)) || !/^[a-f0-9]{64}$/i.test(String(b))) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
};

function verifyTelegramInitData(initData, botToken, now = Date.now(), maxAgeSeconds = 900) {
  if (typeof initData !== 'string' || !initData || initData.length > 8192 || typeof botToken !== 'string' || !botToken) {
    throw fail('Telegram sessiyasi tasdiqlanmadi.', 401);
  }
  let params;
  try { params = new URLSearchParams(initData); } catch { throw fail('Telegram sessiyasi noto‘g‘ri.', 401); }
  const hash = params.get('hash');
  if (!hash) throw fail('Telegram sessiyasi tasdiqlanmadi.', 401);
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(check).digest('hex');
  if (!safeEqualHex(hash, expected)) throw fail('Telegram sessiyasi tasdiqlanmadi.', 401);
  const authDate = Number(params.get('auth_date'));
  const current = Math.floor(Number(now) / 1000);
  if (!Number.isSafeInteger(authDate) || authDate > current + 30 || current - authDate > maxAgeSeconds) {
    throw fail('Telegram sessiyasi eskirgan. Mini Appni qayta oching.', 401);
  }
  let user;
  try { user = JSON.parse(params.get('user') || ''); } catch { throw fail('Telegram foydalanuvchisi topilmadi.', 401); }
  if (!user || !/^\d{1,32}$/.test(String(user.id || ''))) throw fail('Telegram foydalanuvchisi topilmadi.', 401);
  return {
    userId: String(user.id),
    firstName: String(user.first_name || '').slice(0, 80),
    lastName: String(user.last_name || '').slice(0, 80),
    username: String(user.username || '').slice(0, 64),
    startParam: params.get('start_param') || '',
  };
}

function createTelegramMiniAppCheckout({ pool, botToken, telegram, logger = console, clock = Date.now, fetcher = globalThis.fetch }) {
  const officeCache = { until: 0, value: null };
  const detailCache = new Map();
  function identity(initData) {
    return verifyTelegramInitData(initData, botToken, clock());
  }
  async function publishedJob(connection, jobId) {
    const [[job]] = await connection.execute(`SELECT j.id,j.store_id,j.product_id,s.store_name AS store_name
      FROM social_publish_jobs j JOIN telegram_integrations ti ON ti.store_id=j.store_id AND ti.is_active=TRUE AND ti.telegram_chat_id=j.target_chat_id
      JOIN store s ON s.id=j.store_id AND s.is_active=TRUE JOIN products p ON p.id=j.product_id
      WHERE j.id=? AND j.platform='telegram' AND j.status='published'`, [jobId]);
    return job || null;
  }
  async function ownedDraft(connection, token, userId, lock = false) {
    const [[draft]] = await connection.execute(`SELECT * FROM telegram_order_drafts WHERE token=? AND telegram_user_id=? AND checkout_mode='miniapp'
      AND status IN ('shopping','awaiting_contact','awaiting_location') AND expires_at>CURRENT_TIMESTAMP ${lock ? 'FOR UPDATE' : ''}`, [token, userId]);
    if (!draft) throw fail('Buyurtma savati topilmadi yoki muddati tugagan. E’londan qayta oching.', 404);
    return draft;
  }
  async function cart(connection, draftId) {
    const [rows] = await connection.execute(`SELECT id,source_job_id AS sourceJobId,product_id AS productId,product_variant_id AS variantId,
      art_no AS artNo,product_name AS name,colour,material,size,quantity,unit_price AS unitPrice FROM telegram_order_draft_items WHERE draft_id=? ORDER BY id`, [draftId]);
    return rows.map(row => ({ ...row, quantity: n(row.quantity), unitPrice: n(row.unitPrice) }));
  }
  async function catalogue(connection, storeId) {
    const [rows] = await connection.execute(`SELECT j.id AS jobId,p.id AS productId,p.art_no AS artNo,p.name,st.type,
      pv.id AS variantId,pv.price,c.colour_name AS colour,m.material_type AS material,
      i.size,i.quantity,pi.image_path AS imagePath
      FROM social_publish_jobs j JOIN products p ON p.id=j.product_id
      JOIN shoe_type st ON st.id=p.type_id
      JOIN product_variant pv ON pv.product_id=p.id AND pv.store_id=j.store_id
      JOIN colours c ON c.id=pv.colour_id JOIN materials m ON m.id=pv.material_id
      LEFT JOIN inventory i ON i.product_variant_id=pv.id AND i.store_id=pv.store_id AND i.quantity>0
      LEFT JOIN product_images pi ON pi.product_variant_id=pv.id
      WHERE j.store_id=? AND j.platform='telegram' AND j.status='published'
        AND EXISTS (SELECT 1 FROM telegram_integrations ti WHERE ti.store_id=j.store_id AND ti.is_active=TRUE AND ti.telegram_chat_id=j.target_chat_id)
      ORDER BY j.id DESC,p.id,pv.id,i.size,pi.sort_order,pi.id`, [storeId]);
    const products = new Map();
    for (const row of rows) {
      let product = products.get(row.productId);
      if (!product) {
        product = { jobId: n(row.jobId), productId: n(row.productId), artNo: row.artNo, name: row.name, type: row.type, images: [], variants: [] };
        products.set(row.productId, product);
      }
      if (row.imagePath && !product.images.includes(row.imagePath)) product.images.push(row.imagePath);
      let variant = product.variants.find(item => item.variantId === n(row.variantId));
      if (!variant) {
        variant = { variantId: n(row.variantId), colour: row.colour, material: row.material, price: n(row.price), sizes: [] };
        product.variants.push(variant);
      }
      if (row.size !== null && row.size !== undefined && !variant.sizes.some(item => String(item.size) === String(row.size))) {
        variant.sizes.push({ size: String(row.size), quantity: n(row.quantity) });
      }
    }
    return [...products.values()];
  }
  async function snapshot(connection, draft) {
    const [[store]] = await connection.execute('SELECT store_name AS storeName FROM store WHERE id=? AND is_active=TRUE', [draft.store_id]);
    if (!store) throw fail('Do‘kon hozir faol emas.', 404);
    return {
      token: draft.token, status: draft.status, storeName: store.storeName,
      customerName: draft.customer_name || '', phoneNumber: draft.phone_number || '',
      activeJobId: n(draft.active_job_id), delivery: draft.delivery_method ? {
        method: draft.delivery_method, address: draft.delivery_address || '', latitude: draft.location_lat === null ? null : n(draft.location_lat),
        longitude: draft.location_lon === null ? null : n(draft.location_lon), branchIndex: draft.uzpost_branch_index,
        branchName: draft.uzpost_branch_name, branchAddress: draft.uzpost_branch_address,
      } : null,
      items: await cart(connection, draft.id), products: await catalogue(connection, draft.store_id),
    };
  }
  async function bootstrap(initData) {
    const user = identity(initData);
    const match = user.startParam.match(/^order_(\d{1,10})$/);
    if (!match) throw fail('Mahsulot e’loni topilmadi. Telegram kanalidagi buyurtma tugmasidan oching.', 400);
    const jobId = Number(match[1]);
    const connection = await pool.getConnection();
    try {
      const job = await publishedJob(connection, jobId);
      if (!job) throw fail('Bu e’lon faol emas yoki topilmadi.', 404);
      await connection.beginTransaction();
      const [[existing]] = await connection.execute(`SELECT * FROM telegram_order_drafts WHERE store_id=? AND telegram_user_id=? AND checkout_mode='miniapp'
        AND status IN ('shopping','awaiting_contact','awaiting_location') AND expires_at>CURRENT_TIMESTAMP ORDER BY id DESC LIMIT 1 FOR UPDATE`, [job.store_id, user.userId]);
      let draft = existing;
      if (draft) {
        await connection.execute('UPDATE telegram_order_drafts SET active_job_id=?,telegram_chat_id=?,expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 24 HOUR) WHERE id=?', [jobId, user.userId, draft.id]);
        draft.active_job_id = jobId;
        draft.telegram_chat_id = user.userId;
      } else {
        const token = crypto.randomBytes(9).toString('base64url');
        const [created] = await connection.execute(`INSERT INTO telegram_order_drafts (token,store_id,telegram_user_id,telegram_chat_id,active_job_id,checkout_mode,expires_at)
          VALUES (?,?,?,?,?,'miniapp',DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 24 HOUR))`, [token, job.store_id, user.userId, user.userId, jobId]);
        draft = { id: created.insertId, token, store_id: job.store_id, telegram_user_id: user.userId, telegram_chat_id: user.userId, active_job_id: jobId, status: 'shopping' };
      }
      await connection.commit();
      return await snapshot(connection, draft);
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
  }
  async function getDraft(initData, token) {
    const user = identity(initData), connection = await pool.getConnection();
    try { const draft = await ownedDraft(connection, token, user.userId); return await snapshot(connection, draft); }
    finally { connection.release(); }
  }
  async function contactStatus(initData, token) {
    const user = identity(initData), connection = await pool.getConnection();
    try {
      const draft = await ownedDraft(connection, token, user.userId);
      return { contactReady: Boolean(draft.phone_number), phoneNumber: draft.phone_number || '', customerName: draft.customer_name || '' };
    } finally { connection.release(); }
  }
  async function addItem(initData, token, input) {
    const user = identity(initData), connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const draft = await ownedDraft(connection, token, user.userId, true);
      const job = await publishedJob(connection, Number(input?.jobId));
      const variantId = Number(input?.variantId), size = String(input?.size || '');
      if (!job || job.store_id !== draft.store_id) throw fail('Mahsulot bu do‘konga tegishli emas.', 404);
      if (!Number.isSafeInteger(variantId) || !/^\d{2}$/.test(size)) throw fail('Variant yoki o‘lcham noto‘g‘ri.');
      const [[row]] = await connection.execute(`SELECT p.id AS productId,p.art_no AS artNo,p.name,pv.id AS variantId,pv.price,c.colour_name AS colour,m.material_type AS material,i.quantity
        FROM social_publish_jobs j JOIN products p ON p.id=j.product_id JOIN product_variant pv ON pv.id=? AND pv.product_id=p.id AND pv.store_id=j.store_id
        JOIN colours c ON c.id=pv.colour_id JOIN materials m ON m.id=pv.material_id
        JOIN inventory i ON i.product_variant_id=pv.id AND i.store_id=pv.store_id AND i.size=? AND i.quantity>0
        WHERE j.id=? AND j.store_id=? AND j.status='published'`, [variantId, size, job.id, draft.store_id]);
      if (!row) throw fail('Tanlangan variant yoki o‘lcham omborda yo‘q.', 409);
      const [[existing]] = await connection.execute('SELECT id FROM telegram_order_draft_items WHERE draft_id=? AND product_id=? FOR UPDATE', [draft.id, row.productId]);
      if (existing) throw fail('Bu mahsulot savatda bor. Uni avval olib tashlang yoki savatdagi variantni o‘zgartiring.', 409);
      await connection.execute(`INSERT INTO telegram_order_draft_items (draft_id,source_job_id,product_id,product_variant_id,art_no,product_name,colour,material,size,quantity,unit_price)
        VALUES (?,?,?,?,?,?,?,?,?,1,?)`, [draft.id, job.id, row.productId, variantId, row.artNo, row.name, row.colour, row.material, size, row.price]);
      await connection.execute('UPDATE telegram_order_drafts SET expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 24 HOUR) WHERE id=?', [draft.id]);
      await connection.commit();
      return await snapshot(connection, draft);
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
  }
  async function removeItem(initData, token, itemId) {
    const user = identity(initData), connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const draft = await ownedDraft(connection, token, user.userId, true);
      const [result] = await connection.execute('DELETE FROM telegram_order_draft_items WHERE id=? AND draft_id=?', [Number(itemId), draft.id]);
      if (!result.affectedRows) throw fail('Savatdagi mahsulot topilmadi.', 404);
      await connection.commit();
      return await snapshot(connection, draft);
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
  }
  async function beginContactShare(initData, token) {
    const user = identity(initData), connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const draft = await ownedDraft(connection, token, user.userId, true);
      await connection.execute(`UPDATE telegram_order_drafts SET status='shopping' WHERE telegram_user_id=? AND id<>? AND status='awaiting_contact'
        AND expires_at>CURRENT_TIMESTAMP`, [user.userId, draft.id]);
      await connection.execute(`UPDATE telegram_order_drafts SET checkout_mode='miniapp',status='awaiting_contact',expires_at=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 1 HOUR) WHERE id=?`, [draft.id]);
      await connection.commit();
      return { awaitingContact: true };
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
  }
  async function setDelivery(initData, token, value) {
    const user = identity(initData);
    const branchIndex = value?.method === 'uzpost' ? String(value.branchIndex || '') : '';
    const selectedOffice = value?.method === 'uzpost' ? await officeByIndex(branchIndex) : null;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const draft = await ownedDraft(connection, token, user.userId, true);
      if (!draft.phone_number) throw fail('Avval Telegram kontakt orqali telefon raqamingizni ulashing.', 409);
      let method, address = null, lat, lon, index = null, name = null, branchAddress = null;
      if (value?.method === 'yandex') {
        method = 'yandex'; lat = Number(value.latitude); lon = Number(value.longitude); address = String(value.address || '').trim().slice(0, 500);
        if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180 || address.length < 5) throw fail('Manzil va xaritadagi nuqtani to‘liq kiriting.');
      } else if (value?.method === 'uzpost') {
        method = 'uzpost'; index = branchIndex;
        if (!selectedOffice) throw fail('UzPost filiali topilmadi. Filialni qayta tanlang.', 409);
        lat = selectedOffice.latitude; lon = selectedOffice.longitude; name = selectedOffice.name; branchAddress = selectedOffice.address;
      } else throw fail('Yetkazib berish turini tanlang.');
      await connection.execute(`UPDATE telegram_order_drafts SET delivery_method=?,delivery_address=?,location_lat=?,location_lon=?,
        uzpost_branch_index=?,uzpost_branch_name=?,uzpost_branch_address=? WHERE id=?`, [method,address,lat,lon,index,name,branchAddress,draft.id]);
      await connection.commit();
      draft.delivery_method = method; draft.delivery_address = address; draft.location_lat = lat; draft.location_lon = lon;
      draft.uzpost_branch_index = index; draft.uzpost_branch_name = name; draft.uzpost_branch_address = branchAddress;
      return await snapshot(connection, draft);
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
  }
  async function fetchOfficeList() {
    if (officeCache.value && officeCache.until > clock()) return officeCache.value;
    const response = await fetcher('https://new.pochta.uz/api/v1/maps/new/post/offices/', { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw fail('UzPost filiallari hozir yuklanmadi. Keyinroq qayta urinib ko‘ring.', 502);
    const data = await response.json();
    if (!Array.isArray(data?.result)) throw fail('UzPost filiallari ro‘yxati noto‘g‘ri formatda.', 502);
    const list = data.result.map(item => ({ index: String(item.index || ''), latitude: Number(item.lat), longitude: Number(item.lng) }))
      .filter(item => /^\d{5,6}$/.test(item.index) && Number.isFinite(item.latitude) && Math.abs(item.latitude) <= 90 && Number.isFinite(item.longitude) && Math.abs(item.longitude) <= 180);
    officeCache.value = list; officeCache.until = clock() + 6 * 60 * 60 * 1000;
    return list;
  }
  async function officeByIndex(index) {
    if (!/^\d{5,6}$/.test(index)) return null;
    const base = (await fetchOfficeList()).find(item => item.index === index);
    if (!base) return null;
    if (detailCache.has(index)) return { ...base, ...detailCache.get(index) };
    const response = await fetcher(`https://new.pochta.uz/api/v1/maps/new/post/offices/detail/${encodeURIComponent(index)}/`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw fail('UzPost filiali ma’lumotlari yuklanmadi. Qayta urinib ko‘ring.', 502);
    const office = (await response.json())?.result?.postal_office;
    if (!office) return null;
    const value = { name: String(office.name_uz || office.name_ru || office.name_eng || `Pochta bo‘limi ${index}`).slice(0,160), address: [office.region,office.city,office.district,office.street,office.house].filter(Boolean).join(', ').slice(0,500) };
    detailCache.set(index, value);
    return { ...base, ...value };
  }
  async function listUzpostOffices() { return await fetchOfficeList(); }
  async function officeDetail(index) { return await officeByIndex(String(index || '')); }
  async function submit(initData, token) {
    const user = identity(initData), connection = await pool.getConnection();
    let createdOrder = null;
    try {
      await connection.beginTransaction();
      const draft = await ownedDraft(connection, token, user.userId, true);
      if (!draft.phone_number || !draft.delivery_method || draft.location_lat === null || draft.location_lon === null) throw fail('Telefon va yetkazib berish ma’lumotlarini to‘ldiring.', 409);
      const [items] = await connection.execute('SELECT * FROM telegram_order_draft_items WHERE draft_id=? ORDER BY id FOR UPDATE', [draft.id]);
      if (!items.length) throw fail('Savat bo‘sh.', 409);
      let total = 0;
      for (const item of items) {
        const [[current]] = await connection.execute(`SELECT pv.price,i.quantity FROM product_variant pv JOIN inventory i ON i.product_variant_id=pv.id AND i.store_id=pv.store_id AND i.size=?
          JOIN social_publish_jobs j ON j.id=? AND j.product_id=pv.product_id AND j.store_id=pv.store_id AND j.platform='telegram' AND j.status='published'
          JOIN telegram_integrations ti ON ti.store_id=j.store_id AND ti.is_active=TRUE AND ti.telegram_chat_id=j.target_chat_id
          WHERE pv.id=? AND pv.store_id=? FOR UPDATE`, [item.size,item.source_job_id,item.product_variant_id,draft.store_id]);
        if (!current || n(current.quantity) < n(item.quantity)) throw fail(`${item.art_no} ${item.size}-o‘lcham qoldig‘i yetarli emas. Savatni yangilang.`, 409);
        if (n(current.price) !== n(item.unit_price)) throw fail(`${item.art_no} narxi o‘zgargan. Savatni yangilang va qayta yuboring.`, 409);
        total += n(current.price) * n(item.quantity);
      }
      const [order] = await connection.execute(`INSERT INTO telegram_orders (store_id,draft_id,customer_telegram_id,customer_name,phone_number,location_lat,location_lon,
        delivery_method,delivery_address,uzpost_branch_index,uzpost_branch_name,uzpost_branch_address,total)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [draft.store_id,draft.id,user.userId,draft.customer_name || [user.firstName,user.lastName].filter(Boolean).join(' ') || user.userId,
          draft.phone_number,draft.location_lat,draft.location_lon,draft.delivery_method,draft.delivery_address,draft.uzpost_branch_index,draft.uzpost_branch_name,draft.uzpost_branch_address,total]);
      for (const item of items) await connection.execute(`INSERT INTO telegram_order_items (order_id,product_id,product_variant_id,art_no,product_name,colour,material,size,quantity,unit_price,line_total)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [order.insertId,item.product_id,item.product_variant_id,item.art_no,item.product_name,item.colour,item.material,item.size,item.quantity,item.unit_price,n(item.unit_price)*n(item.quantity)]);
      await connection.execute("UPDATE telegram_order_drafts SET status='submitted' WHERE id=?", [draft.id]);
      await connection.commit();
      createdOrder = { id: n(order.insertId), total };
    } catch (error) { try { await connection.rollback(); } catch {} throw error; }
    finally { connection.release(); }
    try { await telegram?.sendMessage?.(user.userId, `Buyurtmangiz #${createdOrder.id} qabul qilindi. Sotuvchi tasdiqlashini kuting. Jami: ${createdOrder.total.toLocaleString('uz-UZ')} so‘m`); }
    catch (error) { logger.error?.({ event: 'telegram_miniapp_order_notice_failed', orderId: createdOrder.id, code: String(error?.code || error?.name || 'error').slice(0,80) }); }
    return { ...createdOrder, status: 'pending' };
  }
  return { bootstrap, getDraft, contactStatus, addItem, removeItem, beginContactShare, setDelivery, listUzpostOffices, officeDetail, submit };
}

module.exports = { verifyTelegramInitData, createTelegramMiniAppCheckout };
