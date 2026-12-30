"use strict";

const crypto = require("node:crypto");
const { hashPassword } = require("../../auth/passwords");
const { withTransaction } = require("../../db/transaction");
const { httpError } = require("../../http/helpers");
const { isValidFarm } = require("../farms");

function parseFarmAdminPayload(body, { requirePassword }) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const farm = typeof body.farm === "string" ? body.farm.trim() : "";
  const passwordInvalid = requirePassword
    ? (password.length < 12 || password.length > 128)
    : (password && (password.length < 12 || password.length > 128));
  if (!name || name.length > 120 || !/^[a-z0-9._-]{3,80}$/.test(username)
    || passwordInvalid || !farm) {
    return null;
  }
  return { name, username, password, farm };
}

function mapFarmAdminUniqueError(error, farm) {
  if (error.code !== "23505") return error;
  if (error.constraint === "users_farm_admin_unique_farm_idx") {
    return httpError(409, `La finca ${farm} ya tiene un administrativo asignado.`);
  }
  return httpError(409, "El nombre de usuario ya está registrado.");
}

async function listFarmAdmins(pool, { targetFarm = null } = {}) {
  const allResult = await pool.query(`
    SELECT id, username, name, farm, created_at AS "createdAt"
    FROM users
    WHERE role = 'FARM_ADMIN'
    ORDER BY farm, name
  `);
  const allFarmAdmins = allResult.rows;
  const farmAdmins = targetFarm
    ? allFarmAdmins.filter((item) => item.farm === targetFarm)
    : allFarmAdmins;
  const occupiedFarms = allFarmAdmins.map((item) => ({
    farm: item.farm, id: item.id, name: item.name, username: item.username
  }));
  return { farmAdmins, occupiedFarms };
}

async function createFarmAdmin(pool, body) {
  const parsed = parseFarmAdminPayload(body, { requirePassword: true });
  if (!parsed || !(await isValidFarm(pool, parsed.farm))) {
    throw httpError(400, "Revisa nombre, usuario, contraseña (mínimo 12 caracteres) y finca asignada.");
  }
  const { name, username, password, farm } = parsed;
  const credentials = await hashPassword(password);
  const id = `farm-admin-${crypto.randomUUID()}`;
  try {
    return await withTransaction(pool, async (client) => {
      const farmOccupied = await client.query(
        "SELECT id, name FROM users WHERE role = 'FARM_ADMIN' AND farm = $1 FOR UPDATE",
        [farm]
      );
      if (farmOccupied.rowCount > 0) {
        throw httpError(409, `La finca ${farm} ya tiene un administrativo asignado (${farmOccupied.rows[0].name}).`);
      }
      const inserted = await client.query(`
        INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
        VALUES ($1, $2, $3, $4, 'FARM_ADMIN', NULL, $5, $6)
        RETURNING id, username, name, farm, created_at AS "createdAt"
      `, [id, username, name, farm, credentials.salt, credentials.hash]);
      return inserted.rows[0];
    });
  } catch (error) {
    throw mapFarmAdminUniqueError(error, farm);
  }
}

async function updateFarmAdmin(pool, id, body) {
  if (!id) {
    throw httpError(400, "Identificador de administrativo no válido.");
  }
  const parsed = parseFarmAdminPayload(body, { requirePassword: false });
  if (!parsed || !(await isValidFarm(pool, parsed.farm))) {
    throw httpError(400, "Revisa nombre, usuario, contraseña (mínimo 12 caracteres si se cambia) y finca asignada.");
  }
  const { name, username, password, farm } = parsed;
  try {
    return await withTransaction(pool, async (client) => {
      const existingRes = await client.query(
        "SELECT id, username, farm FROM users WHERE id = $1 AND role = 'FARM_ADMIN' FOR UPDATE",
        [id]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw httpError(404, "No se encontró el administrativo.");
      }
      const farmOccupied = await client.query(
        "SELECT id, name FROM users WHERE role = 'FARM_ADMIN' AND farm = $1 AND id <> $2 FOR UPDATE",
        [farm, id]
      );
      if (farmOccupied.rowCount > 0) {
        throw httpError(409, `La finca ${farm} ya tiene un administrativo asignado (${farmOccupied.rows[0].name}).`);
      }
      let updatedFarmAdmin;
      if (password) {
        const credentials = await hashPassword(password);
        const updated = await client.query(`
          UPDATE users
             SET username = $1, name = $2, farm = $3,
                 password_salt = $4, password_hash = $5
           WHERE id = $6 AND role = 'FARM_ADMIN'
           RETURNING id, username, name, farm, created_at AS "createdAt"
        `, [username, name, farm, credentials.salt, credentials.hash, id]);
        updatedFarmAdmin = updated.rows[0];
        await client.query("DELETE FROM sessions WHERE user_id = $1", [id]);
      } else {
        const updated = await client.query(`
          UPDATE users
             SET username = $1, name = $2, farm = $3
           WHERE id = $4 AND role = 'FARM_ADMIN'
           RETURNING id, username, name, farm, created_at AS "createdAt"
        `, [username, name, farm, id]);
        updatedFarmAdmin = updated.rows[0];
        if (existing.farm !== farm || existing.username.toLowerCase() !== username) {
          await client.query("DELETE FROM sessions WHERE user_id = $1", [id]);
        }
      }
      return updatedFarmAdmin;
    });
  } catch (error) {
    throw mapFarmAdminUniqueError(error, farm);
  }
}

async function deleteFarmAdmin(pool, id) {
  if (!id) {
    throw httpError(400, "Identificador de administrativo no válido.");
  }
  const result = await pool.query(
    "DELETE FROM users WHERE id = $1 AND role = 'FARM_ADMIN' RETURNING id, farm",
    [id]
  );
  if (result.rowCount === 0) {
    throw httpError(404, "No se encontró el administrativo.");
  }
  return { ok: true, id: result.rows[0].id, farm: result.rows[0].farm };
}

module.exports = {
  createFarmAdmin,
  deleteFarmAdmin,
  listFarmAdmins,
  updateFarmAdmin
};
