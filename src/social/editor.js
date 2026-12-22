const { buildAnnouncement } = require('./announcement');
const { inferReceipts, planMessageEdits } = require('./message-layout');

const LOCK = "CONCAT('ombor:tg:', LEFT(SHA2(DATABASE(),256),40))";
const MAX_RETRIES = 5;
const json = (value, fallback) => value == null ? fallback : typeof value === 'string' ? JSON.parse(value) : value;
const failure = (message, statusCode = 409) => Object.assign(new Error(message), { expose: true, statusCode });

// Called inside the inventory mutation transaction. Revisions coalesce rapid
// edits without losing an update that arrives while the worker is processing.
async function enqueueProductEdit(connection, storeId, productId) {
  await connection.execute(`INSERT INTO social_publish_edits (publish_job_id, next_attempt_at)
    SELECT j.id, DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 2 SECOND)
    FROM social_publish_jobs j JOIN telegram_integrations ti ON ti.store_id=j.store_id
    WHERE j.store_id=? AND j.product_id=? AND j.platform='telegram'
      AND ti.is_active=TRUE AND ti.auto_publish=TRUE AND ti.telegram_chat_id=j.target_chat_id
    ON DUPLICATE KEY UPDATE requested_revision=social_publish_edits.requested_revision+1,
      status=IF(social_publish_edits.status='processing','processing','pending'),
      automatic_attempts=0, retry_count=0, error_message=NULL,
      next_attempt_at=DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 2 SECOND)`, [storeId, productId]);
}

async function retryFailedEdit(pool, storeId, jobId) {
  const [[row]] = await pool.execute(`SELECT e.status, j.status AS publication_status, j.product_id,
    j.target_chat_id, ti.telegram_chat_id, ti.auto_publish, ti.is_active
    FROM social_publish_edits e JOIN social_publish_jobs j ON j.id=e.publish_job_id
    LEFT JOIN telegram_integrations ti ON ti.store_id=j.store_id
    WHERE j.id=? AND j.store_id=? AND j.platform='telegram'`, [jobId, storeId]);
  if (!row) throw failure('Publication edit not found.', 404);
  if (row.status !== 'failed' || row.publication_status !== 'published') throw failure('Only failed edits can be retried.');
  if (!row.product_id || !row.is_active || !row.auto_publish || row.target_chat_id !== row.telegram_chat_id)
    throw failure('Reconnect the original channel and enable automatic publishing before retrying.');
  const [result] = await pool.execute(`UPDATE social_publish_edits SET status='pending', automatic_attempts=0,
    error_message=NULL, next_attempt_at=CURRENT_TIMESTAMP WHERE publish_job_id=? AND status='failed'`, [jobId]);
  if (!result.affectedRows) throw failure('The edit has already changed.');
}

function createSocialEditor({ pool, telegram, loadProducts, uploadRoot, logger = console }) {
  async function editMessage(job, current, target, warnings) {
    const chat = job.target_chat_id;
    const id = current.id;
    if (target.kind === 'photo' && target.path && (current.kind !== 'photo' || target.path !== current.path)) {
      try {
        await telegram.editPhoto(chat, id, target.path, target.text, uploadRoot);
        return { id, kind: 'photo', path: target.path, text: target.text };
      } catch (error) {
        if (!error?.mediaUnavailable) throw error;
        warnings.push('A replacement photo is unavailable. The existing photo or text was retained.');
      }
    }
    if (current.text === target.text && current.kind !== 'unknown') return current;
    if (current.kind === 'text') {
      await telegram.editText(chat, id, target.text || 'See the updated product details in the original message.');
      return { id, kind: 'text', path: null, text: target.text || 'See the updated product details in the original message.' };
    }
    try {
      await telegram.editCaption(chat, id, target.text);
      return { id, kind: 'photo', path: current.path, text: target.text };
    } catch (error) {
      if (!error?.wrongMessageType || !(current.legacy || current.kind === 'unknown')) throw error;
      // Legacy publishers could fall back to text when a photo was missing.
      const text = target.text || 'See the updated product details in the original message.';
      await telegram.editText(chat, id, text);
      warnings.push('A legacy photo slot was actually a text message; the text was updated.');
      return { id, kind: 'text', path: null, text };
    }
  }

  async function syncJob(connection, job) {
    const products = await loadProducts(job.product_id, job.store_id);
    if (!products.length) throw failure('The product is no longer available in this store.');
    const parts = buildAnnouncement(products);
    let receipts = json(job.message_receipts, null) ?? inferReceipts(json(job.publish_plan, []), json(job.external_message_ids, []));
    const { targets, warnings } = planMessageEdits(receipts, parts);
    if (!targets.length) throw failure('The original Telegram message IDs are missing.');
    for (const target of targets) {
      const index = receipts.findIndex(message => message.id === target.id);
      const updated = await editMessage(job, receipts[index], target, warnings);
      if (JSON.stringify(updated) !== JSON.stringify(receipts[index])) {
        receipts[index] = updated;
        // Persist each idempotent edit so partial failures resume safely.
        await connection.execute('UPDATE social_publish_jobs SET message_receipts=? WHERE id=?', [JSON.stringify(receipts), job.id]);
      }
    }
    const imagePath = parts.flatMap(part => part.photos)[0] || null;
    await connection.execute('UPDATE social_publish_jobs SET message_receipts=?, product_name=?, image_path=? WHERE id=?',
      [JSON.stringify(receipts), products[0].name || products[0].artNo || job.product_name, imagePath, job.id]);
    return [...new Set(warnings)].join(' ').slice(0, 1000);
  }

  async function runOnce() {
    const connection = await pool.getConnection();
    let locked = false, reusable = false;
    try {
      const [[lock]] = await connection.query(`SELECT GET_LOCK(${LOCK}, 0) AS acquired`);
      reusable = true;
      if (Number(lock.acquired) !== 1) return false;
      locked = true;
      // Editing a known message ID is idempotent, even after an uncertain
      // network response or worker crash. Telegram's not-modified response is success.
      await connection.query("UPDATE social_publish_edits SET status='pending', next_attempt_at=CURRENT_TIMESTAMP WHERE status='processing'");
      await connection.query(`UPDATE social_publish_edits e JOIN social_publish_jobs j ON j.id=e.publish_job_id
        LEFT JOIN telegram_integrations ti ON ti.store_id=j.store_id LEFT JOIN store s ON s.id=j.store_id
        SET e.status='failed', e.error_message='The original Telegram connection or product is no longer available.'
        WHERE e.status='pending' AND (j.product_id IS NULL OR s.is_active=FALSE OR ti.store_id IS NULL
          OR ti.is_active=FALSE OR ti.telegram_chat_id IS NULL OR ti.telegram_chat_id<>j.target_chat_id)`);
      const [[job]] = await connection.query(`SELECT j.id, j.store_id, j.product_id, j.product_name, j.target_chat_id,
        j.message_receipts, j.publish_plan, j.external_message_ids, e.requested_revision, e.automatic_attempts
        FROM social_publish_edits e JOIN social_publish_jobs j ON j.id=e.publish_job_id
        JOIN telegram_integrations ti ON ti.store_id=j.store_id
        WHERE j.status='published' AND j.platform='telegram' AND e.status='pending'
          AND e.next_attempt_at<=CURRENT_TIMESTAMP AND ti.is_active=TRUE AND ti.auto_publish=TRUE
          AND ti.telegram_chat_id=j.target_chat_id ORDER BY e.next_attempt_at, j.id LIMIT 1`);
      if (!job) return false;
      const revision = job.requested_revision;
      const [claimed] = await connection.execute("UPDATE social_publish_edits SET status='processing' WHERE publish_job_id=? AND status='pending' AND requested_revision=?", [job.id, revision]);
      if (!claimed.affectedRows) return false;
      logger.info?.({ event: 'social_edit_attempt', storeId: job.store_id, jobId: job.id });
      try {
        const warning = await syncJob(connection, job);
        await connection.execute(`UPDATE social_publish_edits SET applied_revision=?, edited_at=CURRENT_TIMESTAMP,
          status=IF(requested_revision=?,?,'pending'), error_message=IF(requested_revision=?, ?, NULL), automatic_attempts=0
          WHERE publish_job_id=? AND status='processing'`, [revision, revision, warning ? 'warning' : 'synced', revision, warning || null, job.id]);
      } catch (error) {
        const retryable = error?.name === 'TelegramError' ? error.retryable : !error?.expose;
        const retry = retryable && Number(job.automatic_attempts) < MAX_RETRIES;
        const delay = Math.max(30 * 2 ** Number(job.automatic_attempts), Math.ceil(Number(error?.retryAfterMs || 0) / 1000));
        const message = (error?.name === 'TelegramError' || error?.expose) ? String(error.message).slice(0, 1000) : 'Telegram edit could not be completed. Try again.';
        await connection.execute(`UPDATE social_publish_edits SET status=IF(requested_revision=?,?,'pending'),
          error_message=IF(requested_revision=?, ?, NULL), retry_count=IF(requested_revision=?,retry_count+1,0),
          automatic_attempts=IF(requested_revision=?,automatic_attempts+1,0),
          next_attempt_at=IF(requested_revision=?,DATE_ADD(CURRENT_TIMESTAMP, INTERVAL ? SECOND),next_attempt_at)
          WHERE publish_job_id=? AND status='processing'`,
        [revision, retry ? 'pending' : 'failed', revision, message, revision, revision, revision, Math.min(delay, 2147483647), job.id]);
        logger.error?.({ event: 'social_edit_failed', storeId: job.store_id, jobId: job.id, retry });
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

module.exports = { enqueueProductEdit, retryFailedEdit, createSocialEditor };
