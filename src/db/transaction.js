"use strict";

/**
 * Ejecuta una operación asíncrona dentro de una transacción PostgreSQL con
 * confirmación o reversión automática y liberación garantizada de la conexión.
 */
async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Conservar el error original si la conexión ya no admite ROLLBACK.
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { withTransaction };
