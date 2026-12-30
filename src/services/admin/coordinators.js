"use strict";

const crypto = require("node:crypto");
const { hashPassword } = require("../../auth/passwords");
const { withTransaction } = require("../../db/transaction");
const { httpError } = require("../../http/helpers");
const { getValidFarmNames } = require("../farms");

function normalizeAssignedWorkers(rawWorkers, allowedFarms, lockedFarm) {
  const workersToAssign = [];
  const selectedKeys = new Set();
  for (const worker of rawWorkers) {
    const workerFarm = lockedFarm ? (worker?.farm || lockedFarm) : worker?.farm;
    if (!worker || !allowedFarms.includes(workerFarm) || typeof worker.code !== "string"
      || !worker.code.trim() || worker.code.trim().length > 20) {
      throw httpError(400, "La lista de operativos contiene una asignación no válida.");
    }
    const code = worker.code.trim();
    const key = `${workerFarm}\u0000${code}`;
    if (!selectedKeys.has(key)) {
      selectedKeys.add(key);
      workersToAssign.push({ farm: workerFarm, code });
    }
  }
  return workersToAssign;
}

async function assignCoordinatorWorkers(client, coordinatorId, workersToAssign) {
  if (workersToAssign.length === 0) return;
  const insertedWorkers = await client.query(`
    WITH req AS (
      SELECT farm, code FROM UNNEST($2::text[], $3::text[]) AS t(farm, code)
    ),
    matched AS (
      SELECT w.id, w.farm, w.code
      FROM req JOIN workers w ON w.farm = req.farm AND w.code = req.code
    ),
    ins AS (
      INSERT INTO coordinator_workers (user_id, worker_id)
      SELECT $1, id FROM matched
      RETURNING worker_id
    )
    SELECT farm, code FROM matched
  `, [
    coordinatorId,
    workersToAssign.map((worker) => worker.farm),
    workersToAssign.map((worker) => worker.code)
  ]);
  if (insertedWorkers.rowCount !== workersToAssign.length) {
    const matchedSet = new Set(insertedWorkers.rows.map((row) => `${row.farm}\u0000${row.code}`));
    const missing = workersToAssign.find((worker) => !matchedSet.has(`${worker.farm}\u0000${worker.code}`));
    throw httpError(
      400,
      `El operativo ${missing?.code || ""} ya no está disponible en ${missing?.farm || "la finca"}.`
    );
  }
}

async function readCoordinatorFarms(client, userId, fallbackFarm) {
  const farmsRes = await client.query(
    "SELECT farm FROM coordinator_farms WHERE user_id = $1 ORDER BY farm",
    [userId]
  );
  if (farmsRes.rows.length) return farmsRes.rows.map((row) => row.farm);
  return fallbackFarm ? [fallbackFarm] : [];
}

function assertCoordinatorFarmScope(coordFarms, lockedFarm, action) {
  if (!lockedFarm) return;
  if (!coordFarms.includes(lockedFarm)) {
    throw httpError(403, `No tienes permiso para ${action} coordinadores de otra finca.`);
  }
  if (coordFarms.length > 1) {
    const verb = action === "eliminar" ? "eliminado" : "editado";
    throw httpError(
      409,
      `Este coordinador pertenece a varias fincas y solo puede ser ${verb} por el administrador general.`
    );
  }
}

async function listCoordinators(pool, { lockedFarm = null, targetFarm = null } = {}) {
  const params = targetFarm ? [targetFarm] : [];
  const result = await pool.query(`
    SELECT u.id, u.username, u.name, u.coordinator_type AS type,
      COALESCE(array_agg(DISTINCT cf.farm) FILTER (WHERE cf.farm IS NOT NULL), '{}'::text[]) AS farms
    FROM users u
    LEFT JOIN coordinator_farms cf ON cf.user_id = u.id
    WHERE u.role = 'COORDINATOR'
    ${targetFarm ? "AND EXISTS (SELECT 1 FROM coordinator_farms cf2 WHERE cf2.user_id = u.id AND cf2.farm = $1)" : ""}
    GROUP BY u.id
    ORDER BY u.name
  `, params);
  const ids = result.rows.map((coordinator) => coordinator.id);
  const assignments = ids.length ? await pool.query(
    lockedFarm
      ? `SELECT cw.user_id, w.farm, w.code, w.name
         FROM coordinator_workers cw JOIN workers w ON w.id = cw.worker_id
         WHERE cw.user_id = ANY($1::text[]) AND w.farm = $2
         ORDER BY w.name, w.code`
      : `SELECT cw.user_id, w.farm, w.code, w.name
         FROM coordinator_workers cw JOIN workers w ON w.id = cw.worker_id
         WHERE cw.user_id = ANY($1::text[])
         ORDER BY w.name, w.code`,
    lockedFarm ? [ids, lockedFarm] : [ids]
  ) : { rows: [] };
  const byCoordinator = new Map(ids.map((id) => [id, []]));
  for (const worker of assignments.rows) {
    byCoordinator.get(worker.user_id).push({
      farm: worker.farm, code: worker.code, name: worker.name
    });
  }
  const reportStatsRes = ids.length ? await pool.query(
    lockedFarm
      ? `SELECT user_id,
           COUNT(*) FILTER (WHERE status = 'EN_JORNADA')::int AS "activeReportsCount",
           COUNT(*) FILTER (WHERE status = 'ENVIADO')::int AS "sentReportsCount",
           COUNT(*) FILTER (WHERE status = 'BORRADOR')::int AS "draftReportsCount"
         FROM reports
         WHERE user_id = ANY($1::text[]) AND farm = $2
         GROUP BY user_id`
      : `SELECT user_id,
           COUNT(*) FILTER (WHERE status = 'EN_JORNADA')::int AS "activeReportsCount",
           COUNT(*) FILTER (WHERE status = 'ENVIADO')::int AS "sentReportsCount",
           COUNT(*) FILTER (WHERE status = 'BORRADOR')::int AS "draftReportsCount"
         FROM reports
         WHERE user_id = ANY($1::text[])
         GROUP BY user_id`,
    lockedFarm ? [ids, lockedFarm] : [ids]
  ) : { rows: [] };
  const statsByCoordinator = new Map(reportStatsRes.rows.map((row) => [row.user_id, row]));
  return result.rows.map((coordinator) => {
    const realFarms = coordinator.farms || [];
    const stats = statsByCoordinator.get(coordinator.id) || {
      activeReportsCount: 0,
      sentReportsCount: 0,
      draftReportsCount: 0
    };
    return {
      ...coordinator,
      farms: lockedFarm ? [lockedFarm] : realFarms,
      isMultiFarm: realFarms.length > 1,
      activeReportsCount: stats.activeReportsCount,
      sentReportsCount: stats.sentReportsCount,
      draftReportsCount: stats.draftReportsCount,
      workers: byCoordinator.get(coordinator.id)
    };
  });
}

async function createCoordinator(pool, body, { lockedFarm = null } = {}) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  let farms = Array.isArray(body.farms) ? [...new Set(body.farms)] : [];
  if (lockedFarm) {
    if (farms.some((farm) => farm !== lockedFarm)) {
      throw httpError(403, "No tienes permiso para asignar coordinadores a otra finca.");
    }
    farms = [lockedFarm];
  }
  const type = body.type;
  const rawWorkers = Array.isArray(body.workers) ? body.workers : [];
  if (lockedFarm && rawWorkers.some((worker) => worker && worker.farm && worker.farm !== lockedFarm)) {
    throw httpError(403, "No tienes permiso para asignar operativos de otra finca.");
  }
  const validFarms = await getValidFarmNames(pool);
  if (!name || name.length > 120 || !/^[a-z0-9._-]{3,80}$/.test(username)
    || password.length < 12 || password.length > 128
    || !["Campo", "Empacadora"].includes(type)
    || farms.length === 0 || farms.some((farm) => !validFarms.includes(farm))
    || !Array.isArray(body.workers) || rawWorkers.length > 1000) {
    throw httpError(400, "Revisa nombre, usuario, contraseña, tipo, fincas y operativos asignados.");
  }
  const workersToAssign = normalizeAssignedWorkers(rawWorkers, farms, lockedFarm);
  const id = `coordinator-${crypto.randomUUID()}`;
  const credentials = await hashPassword(password);
  try {
    await withTransaction(pool, async (client) => {
      await client.query(`
        INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
        VALUES ($1, $2, $3, $4, 'COORDINATOR', $5, $6, $7)
      `, [id, username, name, farms[0], type, credentials.salt, credentials.hash]);
      await client.query(
        "INSERT INTO coordinator_farms (user_id, farm) SELECT $1, UNNEST($2::text[])",
        [id, farms]
      );
      await assignCoordinatorWorkers(client, id, workersToAssign);
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, "El nombre de usuario ya está registrado.");
    }
    throw error;
  }
  return { id, username, name, type, farms, workers: workersToAssign };
}

async function updateCoordinator(pool, id, body, { lockedFarm = null } = {}) {
  if (!id) {
    throw httpError(400, "Identificador de coordinador no válido.");
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const type = body.type;
  const requestedFarms = Array.isArray(body.farms) ? [...new Set(body.farms)] : null;
  if (lockedFarm && requestedFarms && requestedFarms.some((farm) => farm !== lockedFarm)) {
    throw httpError(403, "No tienes permiso para asignar coordinadores a otra finca.");
  }
  const rawWorkers = Array.isArray(body.workers) ? body.workers : null;
  if (lockedFarm && rawWorkers && rawWorkers.some((worker) => worker && worker.farm && worker.farm !== lockedFarm)) {
    throw httpError(403, "No tienes permiso para asignar operativos de otra finca.");
  }
  const validFarms = await getValidFarmNames(pool);
  if (!name || name.length > 120 || !/^[a-z0-9._-]{3,80}$/.test(username)
    || (password && (password.length < 12 || password.length > 128))
    || !["Campo", "Empacadora"].includes(type)
    || (!lockedFarm && (!requestedFarms || requestedFarms.length === 0 || requestedFarms.some((farm) => !validFarms.includes(farm))))
    || (rawWorkers && rawWorkers.length > 1000)) {
    throw httpError(400, "Revisa nombre, usuario, contraseña, tipo, fincas y operativos asignados.");
  }

  try {
    return await withTransaction(pool, async (client) => {
      const existingRes = await client.query(
        "SELECT id, username, name, farm, coordinator_type FROM users WHERE id = $1 AND role = 'COORDINATOR' FOR UPDATE",
        [id]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw httpError(404, "No se encontró el coordinador.");
      }
      const currentFarms = await readCoordinatorFarms(client, id, existing.farm);
      assertCoordinatorFarmScope(currentFarms, lockedFarm, "editar");

      if ((existing.coordinator_type || "Campo") !== type) {
        const hasReports = await client.query(
          "SELECT 1 FROM reports WHERE user_id = $1 LIMIT 1",
          [id]
        );
        if (hasReports.rowCount > 0) {
          throw httpError(409, "No se puede cambiar la sección de un coordinador que ya tiene reportes registrados.");
        }
      }

      const effectiveFarms = lockedFarm ? [lockedFarm] : requestedFarms;
      const workersToAssign = rawWorkers
        ? normalizeAssignedWorkers(rawWorkers, effectiveFarms, lockedFarm)
        : [];

      const farmsChanged = !lockedFarm
        && currentFarms.slice().sort().join("\u0000") !== effectiveFarms.slice().sort().join("\u0000");
      const shouldRevokeSessions = Boolean(password)
        || existing.username.toLowerCase() !== username
        || (existing.coordinator_type || "Campo") !== type
        || farmsChanged;

      if (password) {
        const credentials = await hashPassword(password);
        await client.query(`
          UPDATE users
             SET username = $1, name = $2, coordinator_type = $3,
                 farm = COALESCE($4, farm), password_salt = $5, password_hash = $6
           WHERE id = $7
        `, [username, name, type, lockedFarm ? null : effectiveFarms[0], credentials.salt, credentials.hash, id]);
      } else {
        await client.query(`
          UPDATE users
             SET username = $1, name = $2, coordinator_type = $3,
                 farm = COALESCE($4, farm)
           WHERE id = $5
        `, [username, name, type, lockedFarm ? null : effectiveFarms[0], id]);
      }
      if (shouldRevokeSessions) {
        await client.query("DELETE FROM sessions WHERE user_id = $1", [id]);
      }

      if (!lockedFarm) {
        await client.query("DELETE FROM coordinator_farms WHERE user_id = $1", [id]);
        await client.query(
          "INSERT INTO coordinator_farms (user_id, farm) SELECT $1, UNNEST($2::text[])",
          [id, effectiveFarms]
        );
      }

      if (rawWorkers) {
        if (lockedFarm) {
          await client.query(`
            DELETE FROM coordinator_workers cw
            USING workers w
            WHERE cw.worker_id = w.id AND cw.user_id = $1 AND w.farm = $2
          `, [id, lockedFarm]);
        } else {
          await client.query("DELETE FROM coordinator_workers WHERE user_id = $1", [id]);
        }
        await assignCoordinatorWorkers(client, id, workersToAssign);
      }

      const assignedRes = await client.query(
        lockedFarm
          ? `SELECT w.farm, w.code, w.name
             FROM coordinator_workers cw JOIN workers w ON w.id = cw.worker_id
             WHERE cw.user_id = $1 AND w.farm = $2 ORDER BY w.name, w.code`
          : `SELECT w.farm, w.code, w.name
             FROM coordinator_workers cw JOIN workers w ON w.id = cw.worker_id
             WHERE cw.user_id = $1 ORDER BY w.name, w.code`,
        lockedFarm ? [id, lockedFarm] : [id]
      );
      return {
        id,
        username,
        name,
        type,
        farms: effectiveFarms,
        isMultiFarm: effectiveFarms.length > 1,
        workers: assignedRes.rows
      };
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, "El nombre de usuario ya está registrado.");
    }
    throw error;
  }
}

async function deleteCoordinator(pool, id, { lockedFarm = null } = {}) {
  if (!id) {
    throw httpError(400, "Identificador de coordinador no válido.");
  }
  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      "SELECT id, farm FROM users WHERE id = $1 AND role = 'COORDINATOR' FOR UPDATE",
      [id]
    );
    if (existing.rowCount === 0) {
      throw httpError(404, "No se encontró el coordinador.");
    }
    const coordFarms = await readCoordinatorFarms(client, id, existing.rows[0].farm);
    assertCoordinatorFarmScope(coordFarms, lockedFarm, "eliminar");

    const countsRes = await client.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'EN_JORNADA')::int AS "activeReports",
        COUNT(*) FILTER (WHERE status = 'ENVIADO')::int AS "sentReports",
        COUNT(*) FILTER (WHERE status = 'BORRADOR')::int AS "draftReports"
      FROM reports
      WHERE user_id = $1
    `, [id]);
    const preservedActiveReports = countsRes.rows[0]?.activeReports || 0;
    const preservedSentReports = countsRes.rows[0]?.sentReports || 0;
    const deletedDraftReports = countsRes.rows[0]?.draftReports || 0;
    await client.query("DELETE FROM reports WHERE user_id = $1 AND status = 'BORRADOR'", [id]);
    await client.query("DELETE FROM users WHERE id = $1 AND role = 'COORDINATOR'", [id]);
    return {
      ok: true,
      id,
      preservedActiveReports,
      preservedSentReports,
      deletedDraftReports
    };
  });
}

module.exports = {
  createCoordinator,
  deleteCoordinator,
  listCoordinators,
  updateCoordinator
};
