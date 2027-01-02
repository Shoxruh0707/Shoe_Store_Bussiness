async function addColumn(connection, table, column, definition) {
  const [rows] = await connection.execute('SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?', [table, column]);
  if (!rows.length) await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
}

async function up(connection) {
  await addColumn(connection, 'telegram_order_drafts', 'checkout_mode', "ENUM('bot','miniapp') NOT NULL DEFAULT 'bot' AFTER active_job_id");
  await addColumn(connection, 'telegram_order_drafts', 'delivery_method', "ENUM('yandex','uzpost') NULL AFTER location_lon");
  await addColumn(connection, 'telegram_order_drafts', 'delivery_address', 'TEXT NULL AFTER delivery_method');
  await addColumn(connection, 'telegram_order_drafts', 'uzpost_branch_index', 'VARCHAR(20) NULL AFTER delivery_address');
  await addColumn(connection, 'telegram_order_drafts', 'uzpost_branch_name', 'VARCHAR(160) NULL AFTER uzpost_branch_index');
  await addColumn(connection, 'telegram_order_drafts', 'uzpost_branch_address', 'VARCHAR(500) NULL AFTER uzpost_branch_name');

  await addColumn(connection, 'telegram_orders', 'delivery_method', "ENUM('yandex','uzpost') NULL AFTER location_lon");
  await addColumn(connection, 'telegram_orders', 'delivery_address', 'TEXT NULL AFTER delivery_method');
  await addColumn(connection, 'telegram_orders', 'uzpost_branch_index', 'VARCHAR(20) NULL AFTER delivery_address');
  await addColumn(connection, 'telegram_orders', 'uzpost_branch_name', 'VARCHAR(160) NULL AFTER uzpost_branch_index');
  await addColumn(connection, 'telegram_orders', 'uzpost_branch_address', 'VARCHAR(500) NULL AFTER uzpost_branch_name');
}

module.exports = { up };
