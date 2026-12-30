"use strict";

const { Pool } = require("pg");
const { initializeDatabase } = require("../src/db/schema");
const { loadLaborRates, syncLaborsCatalog } = require("../src/db/seed");

async function main() {
  const connectionString = process.env.RDT_DATABASE_URL;
  if (!connectionString) {
    console.error("Error: RDT_DATABASE_URL no está configurado.");
    process.exit(1);
  }
  const forceResync = process.argv.includes("--force");
  const laborRatesMap = loadLaborRates();
  const pool = new Pool({ connectionString });
  try {
    await initializeDatabase(pool, { laborRatesMap });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { synced } = await syncLaborsCatalog(client, { forceResync, laborRatesMap });
      await client.query("COMMIT");
      const summary = await client.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE external_code <> '')::int AS with_code,
          COUNT(*) FILTER (WHERE unit_value IS NOT NULL)::int AS with_unit_value,
          COUNT(*) FILTER (WHERE coordinator_type = 'Campo')::int AS campo,
          COUNT(*) FILTER (WHERE coordinator_type = 'Empacadora')::int AS empacadora
        FROM labors
        WHERE farm IS NULL AND is_active = TRUE
      `);
      console.log(`Catálogo de labores sincronizado (${synced} definiciones). Estado global en BD:`, summary.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Error al sincronizar el catálogo de labores:", error);
  process.exit(1);
});
