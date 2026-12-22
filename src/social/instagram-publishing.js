const { InstagramError, instagramDraft, decryptToken, withInstagramLock, utcDate, iso } = require('./instagram-api');

function parseJson(value) { return typeof value === 'string' ? JSON.parse(value) : value; }

async function enqueueInstagramProduct(connection, config, storeId, productId) {
  if (!config) return;
  await connection.execute(`INSERT INTO instagram_posts (store_id,account_id,product_id,product_name,request_key,caption,image_paths,scheduled_at,next_attempt_at,created_at)
    SELECT a.store_id,a.id,p.id,p.name,CONCAT('auto:',a.id,':',p.id),'',JSON_ARRAY(),UTC_TIMESTAMP(),UTC_TIMESTAMP(),UTC_TIMESTAMP()
      FROM social_accounts a JOIN products p ON p.id=? JOIN store_users su ON su.store_id=a.store_id AND su.user_id=a.seller_id AND su.role='owner'
      WHERE a.store_id=? AND a.platform='instagram' AND a.connection_status='connected' AND a.auto_publish=TRUE
      AND a.token_expires_at>UTC_TIMESTAMP() AND EXISTS (SELECT 1 FROM product_variant pv WHERE pv.store_id=a.store_id AND pv.product_id=p.id)
    ON DUPLICATE KEY UPDATE id=instagram_posts.id`, [productId, storeId]);
}

function createInstagramPublishing({ pool, config, client, accounts, loadProducts, clock = Date.now, logger = console }) {
  function requireConfig() {
    if (!config || !client) throw new InstagramError('Instagram integration is not configured on the server.', { statusCode: 503 });
  }
  async function draft(storeId, productId) {
    requireConfig();
    return instagramDraft(await loadProducts(productId, storeId), config);
  }
  async function create(storeId, sellerId, input) {
    requireConfig();
    const { accountId, productId, requestKey, caption, photos, scheduledAt } = input || {};
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || !Number.isSafeInteger(productId) || productId <= 0 ||
        typeof requestKey !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestKey) ||
        typeof caption !== 'string' || caption.length > 2200 || !Array.isArray(photos) || !photos.length ||
        photos.some(photo => typeof photo !== 'string') || new Set(photos).size !== photos.length) {
      throw new InstagramError('Invalid Instagram post details.', { statusCode: 400 });
    }
    const schedule = scheduledAt == null ? clock() : Date.parse(scheduledAt);
    if (scheduledAt != null && (typeof scheduledAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(scheduledAt) || !Number.isFinite(schedule))) {
      throw new InstagramError('Choose a valid future publishing date and time.', { statusCode: 400 });
    }
    const key = `manual:${requestKey.toLowerCase()}`;
    function verifyExisting(prior) {
      if (prior.account_id !== accountId || prior.product_id !== productId || prior.caption !== caption ||
          JSON.stringify(parseJson(prior.image_paths)) !== JSON.stringify(photos) ||
          (scheduledAt != null && utcDate(schedule) !== prior.scheduled_at)) {
        throw new InstagramError('This publishing request was already used for a different post.');
      }
    }
    const [[prior]] = await pool.execute('SELECT id,account_id,product_id,caption,image_paths,scheduled_at FROM instagram_posts WHERE store_id=? AND request_key=?', [storeId, key]);
    if (prior) {
      verifyExisting(prior);
      return { id: prior.id };
    }
    const template = await draft(storeId, productId);
    if (photos.length > template.maxPhotos || photos.some(photo => !template.photos.includes(photo))) throw new InstagramError('Choose valid JPEG photos from this product.', { statusCode: 400 });
    if (scheduledAt != null && (schedule < clock() || schedule > clock() + 365 * 86400000)) {
      throw new InstagramError('Choose a valid future publishing date and time.', { statusCode: 400 });
    }
    const when = utcDate(schedule);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [[account]] = await connection.execute(`SELECT id FROM social_accounts WHERE id=? AND store_id=? AND seller_id=? AND platform='instagram'
        AND connection_status='connected' AND token_expires_at>UTC_TIMESTAMP() FOR UPDATE`, [accountId, storeId, sellerId]);
      if (!account) throw new InstagramError('Connect your Instagram account first.');
      const [result] = await connection.execute(`INSERT INTO instagram_posts (store_id,account_id,product_id,product_name,image_path,request_key,caption,image_paths,scheduled_at,next_attempt_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`,
      [storeId, accountId, productId, template.productName, photos[0], key, caption, JSON.stringify(photos), when, when]);
      const [[saved]] = await connection.execute('SELECT id,account_id,product_id,caption,image_paths,scheduled_at FROM instagram_posts WHERE id=?', [result.insertId]);
      verifyExisting(saved);
      await connection.commit();
      return { id: result.insertId };
    } catch (e) { await connection.rollback(); throw e; }
    finally { connection.release(); }
  }

  async function history(storeId) {
    const [rows] = await pool.execute(`SELECT p.id,p.account_id AS accountId,a.instagram_username AS username,p.product_id AS productId,
      p.product_name AS productName,p.image_path AS imagePath,p.status,p.caption,p.scheduled_at AS scheduledAt,
      p.created_at AS createdAt,p.published_at AS publishedAt,p.retry_count AS retryCount,p.uncertain,
      p.external_post_id AS externalPostId,p.permalink,p.error_message AS errorMessage
      FROM instagram_posts p JOIN social_accounts a ON a.id=p.account_id AND a.store_id=p.store_id WHERE p.store_id=?
      ORDER BY p.created_at DESC,p.id DESC LIMIT 100`, [storeId]);
    return { items: rows.map(row => ({ ...row, uncertain: Boolean(row.uncertain), scheduledAt: iso(row.scheduledAt),
      createdAt: iso(row.createdAt), publishedAt: iso(row.publishedAt) })) };
  }

  async function retry(storeId, postId, confirmed) {
    requireConfig();
    const [result] = await pool.execute(`UPDATE instagram_posts p JOIN social_accounts a ON a.id=p.account_id AND a.store_id=p.store_id
      SET p.status='pending',p.publish_plan=IF(p.uncertain,p.publish_plan,NULL),p.sending=FALSE,p.uncertain=FALSE,p.error_message=NULL,
        p.automatic_attempts=0,p.next_attempt_at=UTC_TIMESTAMP()
      WHERE p.id=? AND p.store_id=? AND p.status='failed' AND p.product_id IS NOT NULL AND (p.uncertain=FALSE OR ?=TRUE)
      AND a.connection_status='connected' AND a.token_expires_at>UTC_TIMESTAMP()`, [postId, storeId, confirmed]);
    if (!result.affectedRows) throw new InstagramError('Publication cannot be retried. Check the account and previous delivery.');
  }

  async function cancel(storeId, postId) {
    const [result] = await pool.execute("UPDATE instagram_posts SET status='cancelled' WHERE id=? AND store_id=? AND status='pending'", [postId, storeId]);
    if (!result.affectedRows) throw new InstagramError('Only queued publications can be cancelled.');
  }

  async function processJob(connection, job) {
    const token = decryptToken(config, job.access_token_encrypted, job.store_id, job.instagram_user_id);
    const api = client.forAccount(token, job.instagram_user_id);
    const template = await draft(job.store_id, job.product_id);
    let photos = parseJson(job.image_paths);
    let caption = job.caption;
    if (!photos.length && job.request_key.startsWith('auto:')) {
      photos = template.photos.slice(0, template.maxPhotos);
      caption = template.caption;
      await connection.execute('UPDATE instagram_posts SET image_paths=?,image_path=?,caption=? WHERE id=?', [JSON.stringify(photos), photos[0] || null, caption, job.id]);
    }
    if (!photos.length || photos.some(photo => !template.photos.includes(photo))) throw new InstagramError('Product photos are no longer available. Create a new post with current photos.');
    const save = plan => connection.execute('UPDATE instagram_posts SET publish_plan=? WHERE id=?', [JSON.stringify(plan), job.id]);
    let plan = parseJson(job.publish_plan) || { children: [], container: null, checks: 0 };
    async function waitForMedia(container) {
      const status = await api.status(container);
      if (status === 'FINISHED') return false;
      if (status === 'PUBLISHED') throw new InstagramError('Instagram reports this container was already published. Check your account.', { uncertain: true });
      if (status !== 'IN_PROGRESS' || plan.checks >= 5) throw new InstagramError('Instagram media processing did not finish. Check the photo and retry.');
      plan.checks++;
      await save(plan);
      await connection.execute("UPDATE instagram_posts SET status='pending',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 60 SECOND) WHERE id=?", [job.id]);
      return true;
    }
    if (!plan.container) {
      if (photos.length === 1) {
        plan.container = await api.create({ image_url: config.mediaOrigin + photos[0], caption });
      } else {
        for (const photo of photos.slice(plan.children.length)) {
          plan.children.push(await api.create({ image_url: config.mediaOrigin + photo, is_carousel_item: true }));
          await save(plan);
        }
        for (const child of plan.children) if (await waitForMedia(child)) return;
        plan.container = await api.create({ media_type: 'CAROUSEL', children: plan.children.join(','), caption });
        plan.checks = 0;
      }
      await save(plan);
    }
    if (await waitForMedia(plan.container)) return;
    // Persist the ambiguous delivery window before any public posting request.
    await connection.execute('UPDATE instagram_posts SET sending=TRUE WHERE id=?', [job.id]);
    const postId = await api.publish(plan.container);
    await connection.execute(`UPDATE instagram_posts SET status='published',sending=FALSE,uncertain=FALSE,
      external_post_id=?,error_message=NULL,published_at=UTC_TIMESTAMP(),next_attempt_at=UTC_TIMESTAMP() WHERE id=?`, [postId, job.id]);
    await fetchPermalink(connection, api, job.id, postId);
  }

  async function fetchPermalink(connection, api, jobId, postId) {
    try {
      const permalink = await api.permalink(postId);
      await connection.execute('UPDATE instagram_posts SET permalink=?,error_message=NULL WHERE id=? AND status=\'published\'', [permalink, jobId]);
    } catch {
      await connection.execute(`UPDATE instagram_posts SET error_message='Published; Instagram permalink is temporarily unavailable.',
        next_attempt_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 HOUR) WHERE id=? AND status='published'`, [jobId]);
    }
  }

  async function runOnce() {
    return withInstagramLock(pool, async connection => {
      await accounts.refreshDue(connection);
      await connection.query(`UPDATE instagram_posts SET status='failed',sending=FALSE,uncertain=TRUE,
        error_message='Instagram delivery outcome unknown. Check the account before retrying.' WHERE status='processing' AND sending=TRUE`);
      await connection.query("UPDATE instagram_posts SET status='pending' WHERE status='processing' AND sending=FALSE");
      const activeAccounts = `JOIN social_accounts a ON a.id=p.account_id AND a.store_id=p.store_id
        JOIN store s ON s.id=p.store_id AND s.is_active=TRUE JOIN store_users su ON su.store_id=a.store_id AND su.user_id=a.seller_id AND su.role='owner'`;
      const [[job]] = await connection.query(`SELECT p.*,a.instagram_user_id,a.access_token_encrypted FROM instagram_posts p ${activeAccounts}
        WHERE p.status='pending' AND p.next_attempt_at<=UTC_TIMESTAMP() AND p.scheduled_at<=UTC_TIMESTAMP()
        AND a.connection_status='connected' AND a.token_expires_at>UTC_TIMESTAMP() ORDER BY p.next_attempt_at,p.id LIMIT 1`);
      if (!job) {
        const [[published]] = await connection.query(`SELECT p.id,p.store_id,p.external_post_id,a.instagram_user_id,a.access_token_encrypted
          FROM instagram_posts p ${activeAccounts} WHERE p.status='published' AND p.permalink IS NULL AND p.external_post_id IS NOT NULL
          AND p.next_attempt_at<=UTC_TIMESTAMP() AND a.connection_status='connected' AND a.token_expires_at>UTC_TIMESTAMP() ORDER BY p.next_attempt_at LIMIT 1`);
        if (published) {
          const token = decryptToken(config, published.access_token_encrypted, published.store_id, published.instagram_user_id);
          await fetchPermalink(connection, client.forAccount(token, published.instagram_user_id), published.id, published.external_post_id);
        }
        return false;
      }
      const [claimed] = await connection.execute("UPDATE instagram_posts SET status='processing' WHERE id=? AND status='pending'", [job.id]);
      if (!claimed.affectedRows) return false;
      try { await processJob(connection, job); }
      catch (e) {
        const [[state]] = await connection.execute('SELECT sending,status FROM instagram_posts WHERE id=?', [job.id]);
        if (state.status === 'published') return true;
        const known = e instanceof InstagramError;
        const uncertain = e.uncertain === true || (!known && Boolean(state.sending));
        const retryable = !uncertain && (!known || e.retryable) && job.automatic_attempts < 5;
        if (e.authorization) await accounts.expire(connection, job.account_id);
        const message = uncertain ? 'Instagram delivery outcome unknown. Check the account before retrying.' : known ? e.message : 'Instagram publishing could not be completed.';
        await connection.execute(`UPDATE instagram_posts SET status=?,sending=FALSE,uncertain=?,error_message=?,retry_count=retry_count+1,
          automatic_attempts=automatic_attempts+1,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 60 SECOND) WHERE id=?`,
        [retryable ? 'pending' : 'failed', uncertain, message, job.id]);
        logger.error?.({ event: 'instagram_publish_failed', jobId: job.id, retryable, uncertain });
      }
      return true;
    }, 0);
  }

  return { draft, create, history, retry, cancel, runOnce };
}

function startInstagramRuntime(publisher, logger = console) {
  let stopped = false, timer, task;
  function loop() {
    task = publisher.runOnce().catch(error => {
      if (!error.retryable) logger.error?.({ event: 'instagram_queue_poll_failed' });
    }).finally(() => { if (!stopped) { timer = setTimeout(loop, 5000); timer.unref(); } });
  }
  loop();
  return async () => { stopped = true; clearTimeout(timer); await task; };
}

module.exports = { enqueueInstagramProduct, createInstagramPublishing, startInstagramRuntime };
