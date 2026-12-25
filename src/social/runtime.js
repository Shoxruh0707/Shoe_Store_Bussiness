// The existing backend owns both loops; no extra bot service or dependency is needed.
const UPDATE_LOCK = "CONCAT('ombor:tg:updates:', LEFT(SHA2(DATABASE(),256),36))";

function startSocialRuntime({ pool, telegram, botUsername, connections, orders, publisher, editor, logger = console }) {
  let stopped = false;
  let publishTimer, updateTimer;
  let publishTask, updateTask;
  let offset;
  let identityVerified = false;
  let identityCheck;

  async function verifyIdentity() {
    if (identityVerified) return;
    if (!identityCheck) {
      identityCheck = telegram.getMe().then(bot => {
        if (bot?.is_bot !== true || String(bot.username).toLowerCase() !== botUsername.toLowerCase())
          throw new Error('Telegram bot identity mismatch');
        identityVerified = true;
      }).finally(() => { identityCheck = null; });
    }
    await identityCheck;
  }

  async function pollUpdates() {
    await verifyIdentity();
    const connection = await pool.getConnection();
    let locked = false;
    let reusable = false;
    try {
      const [[lock]] = await connection.query(`SELECT GET_LOCK(${UPDATE_LOCK}, 0) AS acquired`);
      reusable = true;
      if (Number(lock.acquired) !== 1) return;
      locked = true;
      const updates = await telegram.getUpdates(offset, 20);
      for (const update of updates) {
        if (stopped) break;
        // Advance only after the one-time challenge has been processed or ignored.
        await connections.handleUpdate(update);
        if (orders) await orders.handleUpdate(update);
        offset = update.update_id + 1;
      }
    } finally {
      try {
        if (locked) {
          const [[result]] = await connection.query(`SELECT RELEASE_LOCK(${UPDATE_LOCK}) AS released`);
          if (Number(result.released) !== 1) reusable = false;
        }
      } catch { reusable = false; }
      finally { if (reusable) connection.release(); else connection.destroy(); }
    }
  }

  function publishLoop() {
    if (stopped) return;
    publishTask = verifyIdentity().then(async () => {
      await publisher.runOnce();
      if (!stopped && editor) await editor.runOnce();
    }).catch(() => {
      logger.error?.({ event: 'social_queue_poll_failed' });
    }).finally(() => {
      if (!stopped) {
        publishTimer = setTimeout(publishLoop, 2000);
        publishTimer.unref();
      }
    });
  }

  function updateLoop() {
    if (stopped) return;
    let delay = 1000;
    updateTask = pollUpdates().catch(error => {
      delay = Math.max(5000, Number(error?.retryAfterMs) || 0);
      logger.error?.({ event: 'telegram_verification_poll_failed' });
    }).finally(() => {
      if (!stopped) {
        updateTimer = setTimeout(updateLoop, delay);
        updateTimer.unref();
      }
    });
  }

  publishLoop();
  updateLoop();
  return async () => {
    stopped = true;
    clearTimeout(publishTimer);
    clearTimeout(updateTimer);
    await Promise.allSettled([publishTask, updateTask]);
  };
}

module.exports = { startSocialRuntime };
