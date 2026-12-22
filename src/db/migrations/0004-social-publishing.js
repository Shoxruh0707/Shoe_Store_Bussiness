async function up(connection) {
  await connection.query(`CREATE TABLE IF NOT EXISTS telegram_integrations (
    store_id INT UNSIGNED NOT NULL PRIMARY KEY,
    telegram_chat_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    telegram_channel_username VARCHAR(100) NULL,
    title VARCHAR(255) NULL,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    auto_publish BOOLEAN NOT NULL DEFAULT FALSE,
    connection_version INT UNSIGNED NOT NULL DEFAULT 0,
    connected_at DATETIME NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_telegram_chat (telegram_chat_id),
    CONSTRAINT fk_telegram_store FOREIGN KEY (store_id) REFERENCES store(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await connection.query(`CREATE TABLE IF NOT EXISTS telegram_connection_requests (
    store_id INT UNSIGNED NOT NULL PRIMARY KEY,
    owner_user_id INT UNSIGNED NOT NULL,
    token_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    telegram_chat_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    telegram_channel_username VARCHAR(100) NULL,
    title VARCHAR(255) NOT NULL,
    expires_at DATETIME NOT NULL,
    status ENUM('pending','failed') NOT NULL DEFAULT 'pending',
    error_message VARCHAR(500) NULL,
    UNIQUE KEY uq_telegram_connection_token (token_digest),
    CONSTRAINT fk_telegram_request_store FOREIGN KEY (store_id) REFERENCES store(id) ON DELETE CASCADE,
    CONSTRAINT fk_telegram_request_owner FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await connection.query(`CREATE TABLE IF NOT EXISTS social_publish_jobs (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    store_id INT UNSIGNED NOT NULL,
    product_id INT UNSIGNED NULL,
    product_name VARCHAR(255) NOT NULL,
    image_path VARCHAR(500) NULL,
    platform VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    target_chat_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    connection_version INT UNSIGNED NOT NULL,
    status ENUM('pending','processing','published','failed') NOT NULL DEFAULT 'pending',
    external_post_id VARCHAR(32) NULL,
    external_message_ids JSON NULL,
    publish_plan JSON NULL,
    next_part INT UNSIGNED NOT NULL DEFAULT 0,
    sending BOOLEAN NOT NULL DEFAULT FALSE,
    uncertain BOOLEAN NOT NULL DEFAULT FALSE,
    retry_count INT UNSIGNED NOT NULL DEFAULT 0,
    automatic_attempts INT UNSIGNED NOT NULL DEFAULT 0,
    error_message VARCHAR(500) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_at DATETIME NULL,
    UNIQUE KEY uq_social_product (store_id, product_id, platform),
    KEY idx_social_pending (platform, status, next_attempt_at, id),
    KEY idx_social_history (store_id, platform, created_at, id),
    CONSTRAINT fk_social_store FOREIGN KEY (store_id) REFERENCES store(id) ON DELETE CASCADE,
    CONSTRAINT fk_social_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

module.exports = { up };
