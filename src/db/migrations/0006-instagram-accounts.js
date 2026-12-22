async function up(connection) {
  await connection.query(`CREATE TABLE IF NOT EXISTS social_accounts (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    store_id INT UNSIGNED NOT NULL,
    seller_id INT UNSIGNED NOT NULL,
    platform VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    instagram_user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    instagram_username VARCHAR(255) NOT NULL,
    account_type VARCHAR(32) NULL,
    access_token_encrypted TEXT NULL,
    token_expires_at DATETIME NULL,
    token_refreshed_at DATETIME NULL,
    refresh_after DATETIME NULL,
    connection_status ENUM('connected','expired','disconnected') NOT NULL,
    auto_publish BOOLEAN NOT NULL DEFAULT FALSE,
    connected_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_social_account (platform, instagram_user_id),
    UNIQUE KEY uq_social_account_store (id, store_id),
    KEY idx_social_account_store (store_id,platform,connection_status),
    CONSTRAINT fk_social_account_store FOREIGN KEY (store_id) REFERENCES store(id) ON DELETE CASCADE,
    CONSTRAINT fk_social_account_seller FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await connection.query(`CREATE TABLE IF NOT EXISTS instagram_oauth_requests (
    store_id INT UNSIGNED PRIMARY KEY,
    seller_id INT UNSIGNED NOT NULL,
    session_version INT UNSIGNED NOT NULL,
    state_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    reconnect_account_id INT UNSIGNED NULL,
    expires_at DATETIME NOT NULL,
    status ENUM('pending','processing','connected','failed') NOT NULL DEFAULT 'pending',
    error_message VARCHAR(500) NULL,
    UNIQUE KEY uq_instagram_state (state_digest),
    CONSTRAINT fk_instagram_oauth_store FOREIGN KEY (store_id) REFERENCES store(id) ON DELETE CASCADE,
    CONSTRAINT fk_instagram_oauth_seller FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Unlike the original one-post-per-article outbox, this queue also supports
  // multiple deliberate posts, scheduled posts and multiple connected accounts.
  await connection.query(`CREATE TABLE IF NOT EXISTS instagram_posts (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    store_id INT UNSIGNED NOT NULL,
    account_id INT UNSIGNED NOT NULL,
    product_id INT UNSIGNED NULL,
    product_name VARCHAR(255) NOT NULL,
    image_path VARCHAR(500) NULL,
    request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    caption TEXT NOT NULL,
    image_paths JSON NOT NULL,
    publish_plan JSON NULL,
    scheduled_at DATETIME NOT NULL,
    next_attempt_at DATETIME NOT NULL,
    status ENUM('pending','processing','published','failed','cancelled') NOT NULL DEFAULT 'pending',
    sending BOOLEAN NOT NULL DEFAULT FALSE,
    uncertain BOOLEAN NOT NULL DEFAULT FALSE,
    retry_count INT UNSIGNED NOT NULL DEFAULT 0,
    automatic_attempts INT UNSIGNED NOT NULL DEFAULT 0,
    external_post_id VARCHAR(64) NULL,
    permalink VARCHAR(500) NULL,
    error_message VARCHAR(500) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_at DATETIME NULL,
    UNIQUE KEY uq_instagram_request (store_id, request_key),
    KEY idx_instagram_pending (status,next_attempt_at,id),
    KEY idx_instagram_history (store_id,created_at,id),
    CONSTRAINT fk_instagram_post_account FOREIGN KEY (account_id,store_id) REFERENCES social_accounts(id,store_id) ON DELETE CASCADE,
    CONSTRAINT fk_instagram_post_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

module.exports = { up };
