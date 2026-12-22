async function up(connection) {
  await connection.query('ALTER TABLE users MODIFY phone_number VARCHAR(15) NULL');
}
module.exports = { up };
