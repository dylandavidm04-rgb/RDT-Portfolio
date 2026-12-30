"use strict";

const { withTransaction } = require("../db/transaction");
const { httpError } = require("../http/helpers");

async function listFarms(pool) {
  const result = await pool.query(`
    SELECT name, company, external_code AS "externalCode",
           document_code AS "documentCode", created_at AS "createdAt"
      FROM farms
     WHERE is_active = TRUE
     ORDER BY name ASC
  `);
  return { farms: result.rows };
}

async function getValidFarmNames(pool) {
  const result = await pool.query(
    "SELECT name FROM farms WHERE is_active = TRUE ORDER BY name ASC"
  );
  return result.rows.map((row) => row.name);
}

async function getFarmCompanyMap(pool) {
  const result = await pool.query(
    "SELECT name, company FROM farms WHERE is_active = TRUE"
  );
  return new Map(result.rows.map((row) => [row.name, row.company || ""]));
}

async function isValidFarm(pool, farm) {
  if (typeof farm !== "string" || !farm.trim()) return false;
  const result = await pool.query(
    "SELECT 1 FROM farms WHERE name = $1 AND is_active = TRUE LIMIT 1",
    [farm.trim()]
  );
  return result.rowCount > 0;
}

function parseFarmPayload(body, { requireName = true } = {}) {
  const name = requireName && typeof body.name === "string" ? body.name.trim() : "";
  const company = typeof body.company === "string" ? body.company.trim() : "";
  const externalCode = typeof body.externalCode === "string" ? body.externalCode.trim() : "";
  const rawDoc = body.documentCode === undefined || body.documentCode === null || body.documentCode === ""
    ? 19
    : Number(body.documentCode);
  if (requireName && (!name || name.length < 2 || name.length > 60 || /[\r\n\t]/.test(name))) {
    throw httpError(400, "El nombre de la finca debe tener entre 2 y 60 caracteres.");
  }
  if (!company || company.length > 80) {
    throw httpError(400, "La sociedad o empresa de la finca es obligatoria (máximo 80 caracteres).");
  }
  if (externalCode.length > 20) {
    throw httpError(400, "El código externo de la finca no puede superar 20 caracteres.");
  }
  if (!Number.isInteger(rawDoc) || rawDoc < 1 || rawDoc > 999999) {
    throw httpError(400, "El código de documento debe ser un entero positivo.");
  }
  return { name, company, externalCode, documentCode: rawDoc };
}

async function createFarm(pool, body) {
  const { name, company, externalCode, documentCode } = parseFarmPayload(body, { requireName: true });
  try {
    return await withTransaction(pool, async (client) => {
      const inserted = await client.query(`
        INSERT INTO farms (name, company, external_code, document_code)
        VALUES ($1, $2, $3, $4)
        RETURNING name, company, external_code AS "externalCode",
                  document_code AS "documentCode", created_at AS "createdAt"
      `, [name, company, externalCode, documentCode]);
      await client.query(`
        INSERT INTO farm_settings (farm, external_code, document_code, updated_at)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (farm) DO UPDATE SET
          external_code = EXCLUDED.external_code,
          document_code = EXCLUDED.document_code,
          updated_at = EXCLUDED.updated_at
      `, [name, externalCode, documentCode, new Date().toISOString()]);
      return inserted.rows[0];
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, `Ya existe una finca registrada con el nombre "${name}".`);
    }
    throw error;
  }
}

async function updateFarm(pool, currentName, body) {
  const name = typeof currentName === "string" ? currentName.trim() : "";
  if (!name) throw httpError(400, "Nombre de finca no válido.");
  const { company, externalCode, documentCode } = parseFarmPayload(body, { requireName: false });
  return withTransaction(pool, async (client) => {
    const updated = await client.query(`
      UPDATE farms
         SET company = $1,
             external_code = $2,
             document_code = $3
       WHERE name = $4 AND is_active = TRUE
       RETURNING name, company, external_code AS "externalCode",
                 document_code AS "documentCode", created_at AS "createdAt"
    `, [company, externalCode, documentCode, name]);
    if (updated.rowCount === 0) {
      throw httpError(404, "No se encontró la finca.");
    }
    await client.query(`
      INSERT INTO farm_settings (farm, external_code, document_code, updated_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (farm) DO UPDATE SET
        external_code = EXCLUDED.external_code,
        document_code = EXCLUDED.document_code,
        updated_at = EXCLUDED.updated_at
    `, [name, externalCode, documentCode, new Date().toISOString()]);
    return updated.rows[0];
  });
}

async function deleteFarm(pool, name) {
  const cleanName = typeof name === "string" ? name.trim() : "";
  if (!cleanName) throw httpError(400, "Nombre de finca no válido.");
  try {
    return await withTransaction(pool, async (client) => {
      const existing = await client.query("SELECT 1 FROM farms WHERE name = $1 FOR UPDATE", [cleanName]);
      if (existing.rowCount === 0) {
        throw httpError(404, "No se encontró la finca.");
      }
      const usageRes = await client.query(`
        SELECT (
          EXISTS (SELECT 1 FROM users WHERE farm = $1)
          OR EXISTS (SELECT 1 FROM coordinator_farms WHERE farm = $1)
          OR EXISTS (SELECT 1 FROM workers WHERE farm = $1)
          OR EXISTS (SELECT 1 FROM labors WHERE farm = $1)
          OR EXISTS (SELECT 1 FROM reports WHERE farm = $1)
          OR EXISTS (SELECT 1 FROM payroll_periods WHERE farm = $1)
        ) AS in_use
      `, [cleanName]);
      if (usageRes.rows[0]?.in_use) {
        throw httpError(409, "No se puede eliminar la finca porque tiene usuarios, operativos, labores o reportes asociados.");
      }
      await client.query("DELETE FROM farm_settings WHERE farm = $1", [cleanName]);
      await client.query("DELETE FROM farms WHERE name = $1", [cleanName]);
      return { ok: true, name: cleanName };
    });
  } catch (error) {
    if (error.code === "23503") {
      throw httpError(409, "No se puede eliminar la finca porque tiene usuarios, operativos, labores o reportes asociados.");
    }
    throw error;
  }
}

module.exports = {
  createFarm,
  deleteFarm,
  getFarmCompanyMap,
  getValidFarmNames,
  isValidFarm,
  listFarms,
  updateFarm
};
