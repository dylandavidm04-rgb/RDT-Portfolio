"use strict";

const { withTransaction } = require("../../db/transaction");
const { httpError } = require("../../http/helpers");
const { isValidFarm } = require("../farms");

async function listWorkers(pool, { targetFarm = null } = {}) {
  const result = await pool.query(
    targetFarm
      ? "SELECT farm, code, name FROM workers WHERE farm = $1 ORDER BY farm, name, code"
      : "SELECT farm, code, name FROM workers ORDER BY farm, name, code",
    targetFarm ? [targetFarm] : []
  );
  return result.rows;
}

async function createWorker(pool, body, { lockedFarm = null } = {}) {
  if (lockedFarm && body.farm && body.farm !== lockedFarm) {
    throw httpError(403, "No tienes permiso para crear operativos en otra finca.");
  }
  const farm = lockedFarm || body.farm;
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!(await isValidFarm(pool, farm)) || !code || code.length > 20 || !name || name.length > 120) {
    throw httpError(400, "Finca, código y nombre del operativo son obligatorios.");
  }
  try {
    return await withTransaction(pool, async (client) => {
      const result = await client.query(`
        INSERT INTO workers (farm, code, name) VALUES ($1, $2, $3)
        RETURNING farm, code, name
      `, [farm, code, name]);
      await client.query(`
        INSERT INTO coordinator_workers (user_id, worker_id)
        SELECT cf.user_id, w.id
        FROM coordinator_farms cf
        JOIN users u ON u.id = cf.user_id AND u.role = 'COORDINATOR'
        JOIN workers w ON w.farm = cf.farm AND w.code = $2
        WHERE cf.farm = $1
        ON CONFLICT DO NOTHING
      `, [farm, code]);
      return result.rows[0];
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, `El código ${code} ya existe en ${farm}.`);
    }
    throw error;
  }
}

async function updateWorker(pool, farm, currentCode, body, { lockedFarm = null } = {}) {
  if (!(await isValidFarm(pool, farm)) || !currentCode) {
    throw httpError(400, "Finca y código del operativo no válidos.");
  }
  if (lockedFarm && farm !== lockedFarm) {
    throw httpError(403, "No tienes permiso para editar operativos de otra finca.");
  }
  if (body.farm && body.farm !== farm) {
    throw httpError(400, "No se puede cambiar la finca de un operativo existente.");
  }
  const newCode = typeof body.code === "string" && body.code.trim() ? body.code.trim() : currentCode;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!newCode || newCode.length > 20 || !name || name.length > 120) {
    throw httpError(400, "Código y nombre del operativo son obligatorios.");
  }
  try {
    return await withTransaction(pool, async (client) => {
      const result = await client.query(
        "UPDATE workers SET code = $1, name = $2 WHERE farm = $3 AND code = $4 RETURNING farm, code, name",
        [newCode, name, farm, currentCode]
      );
      if (result.rowCount === 0) {
        throw httpError(404, "No se encontró el operativo.");
      }
      await client.query(`
        UPDATE report_details AS d
           SET worker_code = $1, worker_name = $2
          FROM reports AS r
         WHERE d.report_id = r.id
           AND r.farm = $3
           AND r.status IN ('BORRADOR', 'EN_JORNADA')
           AND d.worker_code = $4
      `, [newCode, name, farm, currentCode]);
      return result.rows[0];
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, `El código ${newCode} ya existe en ${farm}.`);
    }
    throw error;
  }
}

async function deleteWorker(pool, farm, code, { lockedFarm = null } = {}) {
  if (!(await isValidFarm(pool, farm)) || !code) {
    throw httpError(400, "Finca y código del operativo no válidos.");
  }
  if (lockedFarm && farm !== lockedFarm) {
    throw httpError(403, "No tienes permiso para eliminar operativos de otra finca.");
  }
  return withTransaction(pool, async (client) => {
    const inPendingReport = await client.query(`
      SELECT r.status
        FROM report_details d
        JOIN reports r ON r.id = d.report_id
       WHERE r.farm = $1
         AND r.status IN ('BORRADOR', 'EN_JORNADA')
         AND d.worker_code = $2
       LIMIT 1
    `, [farm, code]);
    if (inPendingReport.rowCount > 0) {
      const msg = inPendingReport.rows[0].status === "BORRADOR"
        ? "No se puede eliminar el operativo porque está programado en un prereparto pendiente."
        : "No se puede eliminar el operativo porque tiene tareas en una jornada activa. Cierra la jornada primero.";
      throw httpError(409, msg);
    }
    const result = await client.query(
      "DELETE FROM workers WHERE farm = $1 AND code = $2 RETURNING farm, code, name",
      [farm, code]
    );
    if (result.rowCount === 0) {
      throw httpError(404, "No se encontró el operativo.");
    }
    return { ok: true, worker: result.rows[0] };
  });
}

module.exports = {
  createWorker,
  deleteWorker,
  listWorkers,
  updateWorker
};
