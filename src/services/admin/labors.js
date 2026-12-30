"use strict";

const { withTransaction } = require("../../db/transaction");
const { httpError } = require("../../http/helpers");
const { isValidFarm } = require("../farms");
const { readLaborCatalog, validateLaborPayload } = require("../labors");

async function resolveRequestedLaborFarm(db, body, lockedFarm, forbiddenMessage) {
  const requestedFarm = typeof body.farm === "string" && body.farm.trim() ? body.farm.trim() : null;
  if (lockedFarm && requestedFarm && requestedFarm !== lockedFarm) {
    throw httpError(403, forbiddenMessage);
  }
  if (requestedFarm && !(await isValidFarm(db, requestedFarm))) {
    throw httpError(400, "La finca indicada no es válida.");
  }
  return lockedFarm || requestedFarm || null;
}

async function fetchGlobalLaborDefaults(db, code) {
  const globalRes = await db.query(
    "SELECT external_code, unit_value, surcharge_pct FROM labors WHERE farm IS NULL AND LOWER(code) = LOWER($1) LIMIT 1",
    [code]
  );
  return globalRes.rows[0] || { external_code: "", unit_value: null, surcharge_pct: null };
}

async function insertFarmLaborNoOverwrite(db, {
  code, name, unit, process, coordinatorType, farm, externalCode = "", hasExternalCode = false
}) {
  const globalDefaults = await fetchGlobalLaborDefaults(db, code);
  const resolvedExternalCode = hasExternalCode ? externalCode : (globalDefaults.external_code || "");
  const result = await db.query(`
    INSERT INTO labors (code, name, unit, process, coordinator_type, farm, is_active, external_code, unit_value, surcharge_pct)
    VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8, $9)
    ON CONFLICT ((COALESCE(farm, '__GLOBAL__')), LOWER(code)) DO UPDATE
      SET name = EXCLUDED.name, unit = EXCLUDED.unit, process = EXCLUDED.process,
          coordinator_type = EXCLUDED.coordinator_type,
          external_code = CASE WHEN $10 THEN EXCLUDED.external_code ELSE labors.external_code END,
          is_active = TRUE
      WHERE labors.is_active = FALSE
    RETURNING code AS id, name, unit, process, coordinator_type AS "coordinatorType",
      external_code AS "externalCode", farm, (farm IS NOT NULL) AS "isCustom"
  `, [
    code, name, unit, process, coordinatorType, farm,
    resolvedExternalCode, globalDefaults.unit_value ?? null, globalDefaults.surcharge_pct ?? null,
    Boolean(hasExternalCode)
  ]);
  if (result.rowCount === 0) {
    throw httpError(409, `El código de labor ${code} ya está registrado en ${farm}.`);
  }
  return result.rows[0];
}

async function upsertFarmLabor(db, {
  code, name, unit, process, coordinatorType, farm, externalCode = "", hasExternalCode = false
}) {
  const globalDefaults = await fetchGlobalLaborDefaults(db, code);
  const resolvedExternalCode = hasExternalCode ? externalCode : (globalDefaults.external_code || "");
  const result = await db.query(`
    INSERT INTO labors (code, name, unit, process, coordinator_type, farm, is_active, external_code, unit_value, surcharge_pct)
    VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8, $9)
    ON CONFLICT ((COALESCE(farm, '__GLOBAL__')), LOWER(code)) DO UPDATE
      SET name = EXCLUDED.name, unit = EXCLUDED.unit, process = EXCLUDED.process,
          coordinator_type = EXCLUDED.coordinator_type,
          external_code = CASE WHEN $10 THEN EXCLUDED.external_code ELSE labors.external_code END,
          is_active = TRUE
    RETURNING code AS id, name, unit, process, coordinator_type AS "coordinatorType",
      external_code AS "externalCode", farm, (farm IS NOT NULL) AS "isCustom"
  `, [
    code, name, unit, process, coordinatorType, farm,
    resolvedExternalCode, globalDefaults.unit_value ?? null, globalDefaults.surcharge_pct ?? null,
    Boolean(hasExternalCode)
  ]);
  return result.rows[0];
}

async function assertLaborNotInActiveWorkday(db, laborCode, farm = null) {
  const params = farm ? [laborCode, farm] : [laborCode];
  const farmCondition = farm ? "AND r.farm = $2" : "";
  const inActiveWorkday = await db.query(`
    SELECT 1
      FROM report_details d
      JOIN reports r ON r.id = d.report_id
     WHERE r.status = 'EN_JORNADA'
       AND LOWER(d.labor_id) = LOWER($1)
       ${farmCondition}
     LIMIT 1
  `, params);
  if (inActiveWorkday.rowCount > 0) {
    throw httpError(409, "No se puede cambiar la unidad o sección de una labor en uso en una jornada activa.");
  }
}

async function listAdminLabors(pool, { targetFarm = null } = {}) {
  return readLaborCatalog(pool, null, targetFarm, {
    includeScope: true,
    includeFarmCustom: !targetFarm
  });
}

async function createAdminLabor(pool, body, { lockedFarm = null } = {}) {
  const parsed = validateLaborPayload(body, { requireCode: true });
  if (parsed.error) {
    throw httpError(400, parsed.error);
  }
  const { code, name, unit, process, coordinatorType, externalCode, hasExternalCode } = parsed;

  try {
    return await withTransaction(pool, async (client) => {
      const laborFarm = await resolveRequestedLaborFarm(
        client,
        body,
        lockedFarm,
        "No tienes permiso para crear labores en otra finca."
      );
      if (laborFarm) {
        const activeCatalog = await readLaborCatalog(client, null, laborFarm);
        if (activeCatalog.some((item) => item.id.toLowerCase() === code)) {
          throw httpError(409, `El código de labor ${code} ya está registrado en ${laborFarm}.`);
        }
        return insertFarmLaborNoOverwrite(client, {
          code,
          name,
          unit,
          process,
          coordinatorType,
          farm: laborFarm,
          externalCode,
          hasExternalCode
        });
      }
      const result = await client.query(`
        INSERT INTO labors (code, name, unit, process, coordinator_type, farm, is_active, external_code)
        VALUES ($1, $2, $3, $4, $5, NULL, TRUE, $6)
        RETURNING code AS id, name, unit, process, coordinator_type AS "coordinatorType",
          external_code AS "externalCode", farm, (farm IS NOT NULL) AS "isCustom"
      `, [code, name, unit, process, coordinatorType, externalCode]);
      return result.rows[0];
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, `El código de labor ${code} ya está registrado.`);
    }
    throw error;
  }
}

async function updateAdminLabor(pool, rawCode, body, { lockedFarm = null } = {}) {
  const code = typeof rawCode === "string" ? rawCode.trim().toLowerCase() : "";
  if (!code) {
    throw httpError(400, "Código de labor no válido.");
  }
  const parsed = validateLaborPayload(body, { requireCode: false, overrideCode: code });
  if (parsed.error) {
    throw httpError(400, parsed.error);
  }
  const { name, unit, process, coordinatorType, externalCode, hasExternalCode } = parsed;

  return withTransaction(pool, async (client) => {
    const laborFarm = await resolveRequestedLaborFarm(
      client,
      body,
      lockedFarm,
      "No tienes permiso para editar labores de otra finca."
    );
    if (laborFarm) {
      const activeCatalog = await readLaborCatalog(client, null, laborFarm);
      const existing = activeCatalog.find((item) => item.id.toLowerCase() === code);
      if (!existing) {
        throw httpError(404, "No se encontró la labor.");
      }
      if (existing.unit !== unit || (existing.coordinatorType || null) !== coordinatorType) {
        await assertLaborNotInActiveWorkday(client, existing.id, laborFarm);
      }
      return upsertFarmLabor(client, {
        code: existing.id,
        name,
        unit,
        process,
        coordinatorType,
        farm: laborFarm,
        externalCode,
        hasExternalCode
      });
    }

    const currentGlobalRes = await client.query(
      "SELECT code, unit, coordinator_type FROM labors WHERE farm IS NULL AND LOWER(code) = LOWER($1) AND is_active = TRUE FOR UPDATE",
      [code]
    );
    const currentGlobal = currentGlobalRes.rows[0];
    if (!currentGlobal) {
      throw httpError(404, "No se encontró la labor.");
    }
    if (currentGlobal.unit !== unit || (currentGlobal.coordinator_type || null) !== coordinatorType) {
      await assertLaborNotInActiveWorkday(client, currentGlobal.code);
    }
    const result = await client.query(`
      UPDATE labors
         SET name = $1, unit = $2, process = $3, coordinator_type = $4,
             external_code = CASE WHEN $5 THEN $6 ELSE external_code END
       WHERE farm IS NULL AND LOWER(code) = LOWER($7) AND is_active = TRUE
       RETURNING code AS id, name, unit, process, coordinator_type AS "coordinatorType",
         external_code AS "externalCode", farm, (farm IS NOT NULL) AS "isCustom"
    `, [name, unit, process, coordinatorType, Boolean(hasExternalCode), externalCode, code]);
    if (result.rowCount === 0) {
      throw httpError(404, "No se encontró la labor.");
    }
    return result.rows[0];
  });
}

async function deleteAdminLabor(pool, rawCode, { lockedFarm = null, rawQueryFarm = null } = {}) {
  const code = typeof rawCode === "string" ? rawCode.trim().toLowerCase() : "";
  if (!code) {
    throw httpError(400, "Código de labor no válido.");
  }
  const laborFarm = lockedFarm || rawQueryFarm || null;
  return withTransaction(pool, async (client) => {
    if (laborFarm) {
      const activeCatalog = await readLaborCatalog(client, null, laborFarm);
      const existing = activeCatalog.find((item) => item.id.toLowerCase() === code);
      if (!existing) {
        throw httpError(404, "No se encontró la labor.");
      }
      await assertLaborNotInActiveWorkday(client, existing.id, laborFarm);
      const globalRow = await client.query(
        "SELECT id FROM labors WHERE farm IS NULL AND LOWER(code) = LOWER($1)",
        [existing.id]
      );
      const referencedRes = await client.query(`
        SELECT 1
          FROM report_details d
          JOIN reports r ON r.id = d.report_id
         WHERE r.farm = $1
           AND LOWER(d.labor_id) = LOWER($2)
         LIMIT 1
      `, [laborFarm, existing.id]);
      if (globalRow.rowCount > 0 || referencedRes.rowCount > 0) {
        const globalDefaults = await fetchGlobalLaborDefaults(client, existing.id);
        await client.query(`
          INSERT INTO labors (code, name, unit, process, coordinator_type, farm, is_active, external_code, unit_value, surcharge_pct)
          VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, $8, $9)
          ON CONFLICT ((COALESCE(farm, '__GLOBAL__')), LOWER(code)) DO UPDATE
            SET is_active = FALSE
        `, [
          existing.id, existing.name, existing.unit, existing.process, existing.coordinatorType, laborFarm,
          globalDefaults.external_code || "", globalDefaults.unit_value ?? null, globalDefaults.surcharge_pct ?? null
        ]);
        return { ok: true, labor: existing };
      }
      const deleted = await client.query(
        "DELETE FROM labors WHERE farm = $1 AND LOWER(code) = LOWER($2) RETURNING code AS id, name, unit, process",
        [laborFarm, code]
      );
      if (deleted.rowCount === 0) {
        throw httpError(404, "No se encontró la labor.");
      }
      return { ok: true, labor: deleted.rows[0] };
    }

    const currentGlobalRes = await client.query(
      "SELECT code AS id, name, unit, process FROM labors WHERE farm IS NULL AND LOWER(code) = LOWER($1) AND is_active = TRUE FOR UPDATE",
      [code]
    );
    const currentGlobal = currentGlobalRes.rows[0];
    if (!currentGlobal) {
      throw httpError(404, "No se encontró la labor.");
    }
    await assertLaborNotInActiveWorkday(client, currentGlobal.id);
    const referencedRes = await client.query(
      "SELECT 1 FROM report_details WHERE LOWER(labor_id) = LOWER($1) LIMIT 1",
      [currentGlobal.id]
    );
    if (referencedRes.rowCount > 0) {
      await client.query(
        "UPDATE labors SET is_active = FALSE WHERE farm IS NULL AND LOWER(code) = LOWER($1)",
        [currentGlobal.id]
      );
      return { ok: true, labor: currentGlobal };
    }
    const result = await client.query(
      "DELETE FROM labors WHERE farm IS NULL AND LOWER(code) = LOWER($1) RETURNING code AS id, name, unit, process",
      [currentGlobal.id]
    );
    if (result.rowCount === 0) {
      throw httpError(404, "No se encontró la labor.");
    }
    return { ok: true, labor: result.rows[0] };
  });
}

module.exports = {
  createAdminLabor,
  deleteAdminLabor,
  listAdminLabors,
  updateAdminLabor
};
