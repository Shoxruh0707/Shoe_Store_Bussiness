async function up(connection) {
  const [[column]] = await connection.execute(`SELECT COUNT(*) AS n FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='social_publish_jobs' AND COLUMN_NAME='message_receipts'`);
  if (!Number(column.n)) await connection.query('ALTER TABLE social_publish_jobs ADD COLUMN message_receipts JSON NULL');

  await connection.query(`CREATE TABLE IF NOT EXISTS social_publish_edits (
    publish_job_id INT UNSIGNED NOT NULL PRIMARY KEY,
    requested_revision INT UNSIGNED NOT NULL DEFAULT 1,
    applied_revision INT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM('pending','processing','synced','warning','failed') NOT NULL DEFAULT 'pending',
    retry_count INT UNSIGNED NOT NULL DEFAULT 0,
    automatic_attempts INT UNSIGNED NOT NULL DEFAULT 0,
    error_message VARCHAR(1000) NULL,
    next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    edited_at DATETIME NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_social_edits_pending (status, next_attempt_at, publish_job_id),
    CONSTRAINT fk_social_edit_publication FOREIGN KEY (publish_job_id) REFERENCES social_publish_jobs(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

module.exports = { up };
