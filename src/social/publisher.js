const { buildAnnouncement } = require('./announcement');
const { inferReceipts } = require('./message-layout');

const LOCK = "CONCAT('ombor:tg:', LEFT(SHA2(DATABASE(),256),40))";
const MAX_RETRIES = 5;

function failure(message, statusCode = 409) {
  return Object.assign(new Error(message), { expose: true, statusCode });
}

function json(value, fallback) {
  if (value == null) return fallback;
  return typeof value === 'string' ? JSON.parse(value) : value;
}

// The transactional outbox is written in the same transaction as the product.
// No Telegram request is ever made from the product creation endpoint.
async function enqueueNewProduct(connection, storeId, productId) {
  await connection.execute(`INSERT INTO social_publish_jobs
      (store_id, product_id, product_name, image_path, platform, target_chat_id, connection_version)
    SELECT ti.store_id, p.id, p.name,
      (SELECT pi.image_path FROM product_images pi
       JOIN product_variant pv ON pv.id=pi.product_variant_id
       WHERE pv.store_id=ti.store_id AND pv.product_id=p.id
       ORDER BY pv.id, pi.sort_order, pi.id LIMIT 1),
      'telegram', ti.telegram_chat_id, ti.connection_version
    FROM telegram_integrations ti JOIN products p ON p.id=?
    WHERE ti.store_id=? AND ti.is_active=TRUE AND ti.auto_publish=TRUE
      AND ti.telegram_chat_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM product_variant pv WHERE pv.product_id=p.id AND pv.store_id=ti.store_id)
    ON DUPLICATE KEY UPDATE id=social_publish_jobs.id`, [productId, storeId]);
}

async function publishingHistory(pool, storeId, platform = 'telegram') {
  const [rows] = await pool.execute(`SELECT j.id, j.product_id AS productId, j.product_name AS productName,
    j.image_path AS imagePath, j.platform, j.status, j.created_at AS createdAt, j.published_at AS publishedAt,
    j.error_message AS errorMessage, j.retry_count AS retryCount, j.uncertain,
    j.external_post_id AS externalPostId,
    e.status AS editStatus, e.error_message AS editError, e.edited_at AS editedAt,
    COALESCE(e.retry_count,0) AS editRetryCount
    FROM social_publish_jobs j LEFT JOIN social_publish_edits e ON e.publish_job_id=j.id
    WHERE j.store_id=? AND j.platform=?
    ORDER BY j.created_at DESC, j.id DESC LIMIT 100`, [storeId, platform]);
  return { items: rows.map(row => ({ ...row, uncertain: Boolean(Number(row.uncertain)) })) };
}

async function retryFailedJob(pool, storeId, jobId, confirmNotPublished = false) {
  const [[job]] = await pool.execute(`SELECT j.status, j.uncertain, j.product_id,
    j.target_chat_id, ti.telegram_chat_id, ti.is_active, ti.auto_publish, ti.connection_version
    FROM social_publish_jobs j LEFT JOIN telegram_integrations ti ON ti.store_id=j.store_id
    WHERE j.id=? AND j.store_id=? AND j.platform='telegram'`, [jobId, storeId]);
  if (!job) throw failure('Publication not found.', 404);
  if (job.status !== 'failed') throw failure('Only failed publications can be retried.');
  if (job.uncertain && confirmNotPublished !== true) throw failure('Check the channel and confirm the previous message was not published before retrying.');
  if (!job.product_id) throw failure('The product is no longer available.');
  if (!job.is_active || !job.auto_publish || job.telegram_chat_id !== job.target_chat_id)
    throw failure('Reconnect the original channel and enable automatic publishing before retrying.');
  const [result] = await pool.execute(`UPDATE social_publish_jobs SET status='pending', uncertain=FALSE,
    sending=FALSE, automatic_attempts=0, error_message=NULL, next_attempt_at=CURRENT_TIMESTAMP,
    connection_version=? WHERE id=? AND store_id=? AND status='failed'`, [job.connection_version, jobId, storeId]);
  if (!result.affectedRows) throw failure('The publication has already changed.');
}

function createSocialPublisher({ pool, telegram, loadProducts, uploadRoot, botUsername, logger = console }) {
  async function currentConnection(connection, job) {
    const [[row]] = await connection.execute(`SELECT ti.store_id FROM telegram_integrations ti
      JOIN store s ON s.id=ti.store_id AND s.is_active=TRUE
      WHERE ti.store_id=? AND ti.telegram_chat_id=? AND ti.connection_version=?
        AND ti.is_active=TRUE AND ti.auto_publish=TRUE`,
    [job.store_id, job.target_chat_id, job.connection_version]);
    return Boolean(row);
  }

  async function markFailed(connection, jobId, message, uncertain = false) {
    await connection.execute(`UPDATE social_publish_jobs SET status='failed', sending=FALSE,
      uncertain=?, error_message=? WHERE id=? AND status='processing'`, [uncertain, message.slice(0, 500), jobId]);
  }

  async function failAttempt(connection, job, error) {
    const uncertain = error?.uncertain === true;
    // Telegram client errors contain only deliberately sanitized descriptions.
    const message = uncertain ? 'Telegram delivery outcome is unknown. Check the channel before retrying.'
      : error?.name === 'TelegramError' ? String(error.message).slice(0, 500)
      : 'Publishing could not be completed. Please try again.';
    const retry = !uncertain && error?.retryable === true && Number(job.automatic_attempts) < MAX_RETRIES;
    const delay = Math.max(30 * 2 ** Number(job.automatic_attempts), Math.ceil(Number(error?.retryAfterMs || 0) / 1000));
    await connection.execute(`UPDATE social_publish_jobs SET status=?, sending=FALSE, uncertain=?,
      error_message=?, retry_count=retry_count+1, automatic_attempts=automatic_attempts+1,
      next_attempt_at=DATE_ADD(CURRENT_TIMESTAMP, INTERVAL ? SECOND) WHERE id=? AND status='processing'`,
    [retry ? 'pending' : 'failed', uncertain, message, Math.min(delay, 2147483647), job.id]);
    logger.error?.({ event: 'social_publish_failed', platform: 'telegram', storeId: job.store_id, jobId: job.id, retry, uncertain });
  }

  async function processJob(connection, job) {
    let parts = json(job.publish_plan, null);
    let messageIds = json(job.external_message_ids, []);
    if (!parts) {
      const products = await loadProducts(job.product_id, job.store_id);
      if (!products.length) {
        return markFailed(connection, job.id, 'The product is no longer available in this store.');
      }
      parts = buildAnnouncement(products);
      if (!parts.length) return markFailed(connection, job.id, 'There is no product information to publish.');
      await connection.execute('UPDATE social_publish_jobs SET publish_plan=? WHERE id=? AND status=\'processing\'', [JSON.stringify(parts), job.id]);
    }
    let receipts = json(job.message_receipts, null) ?? inferReceipts(parts.slice(0, Number(job.next_part)), messageIds);

    for (let index = Number(job.next_part); index < parts.length; index++) {
      if (!(await currentConnection(connection, job))) {
        await markFailed(connection, job.id, 'The Telegram connection has changed. Reconnect the original channel to retry.');
        return;
      }
      // Persist the uncertainty window *before* initiating a non-idempotent send.
      // If the process dies, the next worker must not blindly repeat it.
      await connection.execute("UPDATE social_publish_jobs SET sending=TRUE WHERE id=? AND status='processing'", [job.id]);
      let result;
      try {
        if (telegram.publishPartReceipt) {
          const replyMarkup = botUsername ? { inline_keyboard: [[{ text: 'Buyurtma berish', url: `https://t.me/${botUsername}?startapp=order_${job.id}` }]] } : null;
          result = await telegram.publishPartReceipt(job.target_chat_id, parts[index], uploadRoot, replyMarkup);
        }
        else {
          const ids = await telegram.publishPart(job.target_chat_id, parts[index], uploadRoot);
          result = { ids, messages: inferReceipts([parts[index]], ids) };
        }
      } catch (error) {
        return failAttempt(connection, job, error);
      }
      messageIds = [...messageIds, ...result.ids.map(String)];
      receipts = [...receipts, ...result.messages];
      await connection.execute(`UPDATE social_publish_jobs SET sending=FALSE, next_part=?,
        external_post_id=?, external_message_ids=?, message_receipts=? WHERE id=? AND status='processing'`,
      [index + 1, messageIds[0] || null, JSON.stringify(messageIds), JSON.stringify(receipts), job.id]);
    }

    if (!messageIds.length) return markFailed(connection, job.id, 'No publishable product content is available.');
    await connection.execute(`UPDATE social_publish_jobs SET status='published', sending=FALSE,
      uncertain=FALSE, error_message=NULL, published_at=CURRENT_TIMESTAMP WHERE id=? AND status='processing'`, [job.id]);
    logger.info?.({ event: 'social_published', platform: 'telegram', storeId: job.store_id, jobId: job.id });
  }

  async function runOnce() {
    const connection = await pool.getConnection();
    let locked = false;
    let reusable = false;
    try {
      const [[lock]] = await connection.query(`SELECT GET_LOCK(${LOCK}, 0) AS acquired`);
      reusable = true;
      if (Number(lock.acquired) !== 1) return false;
      locked = true;
      // Only this lock holder can send. Processing rows here belong to a dead worker.
      await connection.query(`UPDATE social_publish_jobs SET status='failed', sending=FALSE, uncertain=TRUE,
        error_message='Previous delivery outcome is unknown. Check the channel before retrying.'
        WHERE platform='telegram' AND status='processing' AND sending=TRUE`);
      await connection.query(`UPDATE social_publish_jobs SET status='pending', next_attempt_at=CURRENT_TIMESTAMP
        WHERE platform='telegram' AND status='processing' AND sending=FALSE`);
      await connection.query(`UPDATE social_publish_jobs j LEFT JOIN telegram_integrations ti ON ti.store_id=j.store_id
        LEFT JOIN store s ON s.id=j.store_id
        SET j.status='failed', j.error_message='The original Telegram connection or product is no longer available.'
        WHERE j.platform='telegram' AND j.status='pending' AND (j.product_id IS NULL OR s.is_active=FALSE
          OR ti.store_id IS NULL OR ti.is_active=FALSE OR ti.telegram_chat_id IS NULL
          OR ti.telegram_chat_id<>j.target_chat_id OR ti.connection_version<>j.connection_version)`);
      const [[job]] = await connection.query(`SELECT j.* FROM social_publish_jobs j
        JOIN telegram_integrations ti ON ti.store_id=j.store_id
        WHERE j.platform='telegram' AND j.status='pending' AND j.next_attempt_at<=CURRENT_TIMESTAMP
          AND ti.is_active=TRUE AND ti.auto_publish=TRUE AND ti.telegram_chat_id=j.target_chat_id
          AND ti.connection_version=j.connection_version ORDER BY j.next_attempt_at, j.id LIMIT 1`);
      if (!job) return false;
      const [claimed] = await connection.execute("UPDATE social_publish_jobs SET status='processing' WHERE id=? AND status='pending'", [job.id]);
      if (!claimed.affectedRows) return false;
      logger.info?.({ event: 'social_publish_attempt', platform: 'telegram', storeId: job.store_id, jobId: job.id, nextPart: job.next_part });
      try {
        await processJob(connection, job);
      } catch (error) {
        // A DB/worker failure after send must preserve sending=TRUE for recovery.
        logger.error?.({ event: 'social_worker_failed', storeId: job.store_id, jobId: job.id });
        const [[state]] = await connection.execute('SELECT sending FROM social_publish_jobs WHERE id=?', [job.id]);
        if (state?.sending) await markFailed(connection, job.id, 'Telegram delivery outcome is unknown. Check the channel before retrying.', true);
        else await failAttempt(connection, job, Object.assign(new Error('Internal publishing error'), { retryable: true }));
      }
      return true;
    } finally {
      try {
        if (locked) {
          const [[result]] = await connection.query(`SELECT RELEASE_LOCK(${LOCK}) AS released`);
          if (Number(result.released) !== 1) reusable = false;
        }
      } catch { reusable = false; }
      finally { if (reusable) connection.release(); else connection.destroy(); }
    }
  }

  return { runOnce };
}

module.exports = { enqueueNewProduct, publishingHistory, retryFailedJob, createSocialPublisher };
