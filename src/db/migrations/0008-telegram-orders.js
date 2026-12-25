async function up(connection) {
  await connection.query(`CREATE TABLE IF NOT EXISTS telegram_order_drafts (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    token CHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    store_id INT UNSIGNED NOT NULL,
    telegram_user_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    telegram_chat_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    active_job_id INT UNSIGNED NULL,
    customer_name VARCHAR(120) NULL,
    phone_number VARCHAR(20) NULL,
    location_lat DECIMAL(10,7) NULL,
    location_lon DECIMAL(10,7) NULL,
    status ENUM('shopping','awaiting_contact','awaiting_location','submitted','expired') NOT NULL DEFAULT 'shopping',
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_telegram_order_draft_token (token),
    KEY idx_telegram_order_draft_user (store_id, telegram_user_id, status, updated_at),
    CONSTRAINT fk_telegram_order_draft_store FOREIGN KEY (store_id) REFERENCES store(id) ON DELETE CASCADE,
    CONSTRAINT fk_telegram_order_draft_job FOREIGN KEY (active_job_id) REFERENCES social_publish_jobs(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await connection.query(`CREATE TABLE IF NOT EXISTS telegram_order_draft_items (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    draft_id INT UNSIGNED NOT NULL,
    source_job_id INT UNSIGNED NOT NULL,
    product_id INT UNSIGNED NOT NULL,
    product_variant_id INT UNSIGNED NOT NULL,
    art_no VARCHAR(50) NOT NULL,
    product_name VARCHAR(50) NOT NULL,
    colour VARCHAR(50) NOT NULL,
    material VARCHAR(50) NOT NULL,
    size ENUM('33','34','35','36','37','38','39','40','41','42','43','44') NOT NULL,
    quantity INT UNSIGNED NOT NULL,
    unit_price DECIMAL(10,2) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_telegram_order_draft_item (draft_id, product_variant_id, size),
    CONSTRAINT fk_telegram_order_draft_item_draft FOREIGN KEY (draft_id) REFERENCES telegram_order_drafts(id) ON DELETE CASCADE,
    CONSTRAINT fk_telegram_order_draft_item_job FOREIGN KEY (source_job_id) REFERENCES social_publish_jobs(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await connection.query(`CREATE TABLE IF NOT EXISTS telegram_orders (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    store_id INT UNSIGNED NOT NULL,
    draft_id INT UNSIGNED NOT NULL,
    customer_telegram_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    customer_name VARCHAR(120) NOT NULL,
    phone_number VARCHAR(20) NOT NULL,
    location_lat DECIMAL(10,7) NOT NULL,
    location_lon DECIMAL(10,7) NOT NULL,
    status ENUM('pending','confirmed','rejected') NOT NULL DEFAULT 'pending',
    total DECIMAL(12,2) NOT NULL,
    handled_by INT UNSIGNED NULL,
    handled_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_telegram_order_draft (draft_id),
    KEY idx_telegram_orders_store (store_id, status, created_at, id),
    CONSTRAINT fk_telegram_order_store FOREIGN KEY (store_id) REFERENCES store(id) ON DELETE CASCADE,
    CONSTRAINT fk_telegram_order_draft FOREIGN KEY (draft_id) REFERENCES telegram_order_drafts(id) ON DELETE RESTRICT,
    CONSTRAINT fk_telegram_order_handler FOREIGN KEY (handled_by) REFERENCES users(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await connection.query(`CREATE TABLE IF NOT EXISTS telegram_order_items (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    order_id INT UNSIGNED NOT NULL,
    product_id INT UNSIGNED NOT NULL,
    product_variant_id INT UNSIGNED NOT NULL,
    art_no VARCHAR(50) NOT NULL,
    product_name VARCHAR(50) NOT NULL,
    colour VARCHAR(50) NOT NULL,
    material VARCHAR(50) NOT NULL,
    size ENUM('33','34','35','36','37','38','39','40','41','42','43','44') NOT NULL,
    quantity INT UNSIGNED NOT NULL,
    unit_price DECIMAL(10,2) NOT NULL,
    line_total DECIMAL(12,2) NOT NULL,
    CONSTRAINT fk_telegram_order_item_order FOREIGN KEY (order_id) REFERENCES telegram_orders(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await connection.query(`CREATE TABLE IF NOT EXISTS telegram_order_updates (
    update_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    processed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

module.exports = { up };
