"use strict";

const crypto = require("node:crypto");
const { hashPassword } = require("../../auth/passwords");
const { withTransaction } = require("../../db/transaction");
const { httpError } = require("../../http/helpers");
const { isValidFarm } = require("../farms");

function parseAlmacenistaPayload(body, { requirePassword }) {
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

function mapAlmacenistaUniqueError(error, farm) {
  if (error.code !== "23505") return error;
  if (error.constraint === "users_almacenista_unique_farm_idx") {
    return httpError(409, `La finca ${farm} ya tiene un almacenista asignado.`);
  }
  return httpError(409, "El nombre de usuario ya está registrado.");
}

async function listAlmacenistas(pool, { targetFarm = null } = {}) {
  const allResult = await pool.query(`
    SELECT id, username, name, farm, created_at AS "createdAt"
    FROM users
    WHERE role = 'ALMACENISTA'
    ORDER BY farm, name
  `);
  const allAlmacenistas = allResult.rows;
  const almacenistas = targetFarm
    ? allAlmacenistas.filter((item) => item.farm === targetFarm)
    : allAlmacenistas;
  const occupiedFarms = almacenistas.map((item) => ({
    farm: item.farm, id: item.id, name: item.name, username: item.username
  }));
  return { almacenistas, occupiedFarms };
}

async function createAlmacenista(pool, body, { lockedFarm = null } = {}) {
  const effectiveBody = lockedFarm && !body.farm ? { ...body, farm: lockedFarm } : body;
  const parsed = parseAlmacenistaPayload(effectiveBody, { requirePassword: true });
  if (!parsed || !(await isValidFarm(pool, parsed.farm))) {
    throw httpError(400, "Revisa nombre, usuario, contraseña (mínimo 12 caracteres) y finca asignada.");
  }
  if (lockedFarm && parsed.farm !== lockedFarm) {
    throw httpError(403, "No tienes permiso para crear un almacenista en otra finca.");
  }
  const { name, username, password, farm } = parsed;
  const credentials = await hashPassword(password);
  const id = `almacenista-${crypto.randomUUID()}`;
  try {
    return await withTransaction(pool, async (client) => {
      const farmOccupied = await client.query(
        "SELECT id, name FROM users WHERE role = 'ALMACENISTA' AND farm = $1 FOR UPDATE",
        [farm]
      );
      if (farmOccupied.rowCount > 0) {
        throw httpError(409, `La finca ${farm} ya tiene un almacenista asignado (${farmOccupied.rows[0].name}).`);
      }
      const inserted = await client.query(`
        INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
        VALUES ($1, $2, $3, $4, 'ALMACENISTA', NULL, $5, $6)
        RETURNING id, username, name, farm, created_at AS "createdAt"
      `, [id, username, name, farm, credentials.salt, credentials.hash]);
      return inserted.rows[0];
    });
  } catch (error) {
    throw mapAlmacenistaUniqueError(error, farm);
  }
}

async function updateAlmacenista(pool, id, body, { lockedFarm = null } = {}) {
  if (!id) {
    throw httpError(400, "Identificador de almacenista no válido.");
  }
  const effectiveBody = lockedFarm && !body.farm ? { ...body, farm: lockedFarm } : body;
  const parsed = parseAlmacenistaPayload(effectiveBody, { requirePassword: false });
  if (!parsed || !(await isValidFarm(pool, parsed.farm))) {
    throw httpError(400, "Revisa nombre, usuario, contraseña (mínimo 12 caracteres si se cambia) y finca asignada.");
  }
  if (lockedFarm && parsed.farm !== lockedFarm) {
    throw httpError(403, "No tienes permiso para mover un almacenista a otra finca.");
  }
  const { name, username, password, farm } = parsed;
  try {
    return await withTransaction(pool, async (client) => {
      const existingRes = await client.query(
        "SELECT id, username, farm FROM users WHERE id = $1 AND role = 'ALMACENISTA' FOR UPDATE",
        [id]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw httpError(404, "No se encontró el almacenista.");
      }
      if (lockedFarm && existing.farm !== lockedFarm) {
        throw httpError(403, "No tienes permiso para editar un almacenista de otra finca.");
      }
      const farmOccupied = await client.query(
        "SELECT id, name FROM users WHERE role = 'ALMACENISTA' AND farm = $1 AND id <> $2 FOR UPDATE",
        [farm, id]
      );
      if (farmOccupied.rowCount > 0) {
        throw httpError(409, `La finca ${farm} ya tiene un almacenista asignado (${farmOccupied.rows[0].name}).`);
      }
      let updatedAlmacenista;
      if (password) {
        const credentials = await hashPassword(password);
        const updated = await client.query(`
          UPDATE users
             SET username = $1, name = $2, farm = $3,
                 password_salt = $4, password_hash = $5
           WHERE id = $6 AND role = 'ALMACENISTA'
           RETURNING id, username, name, farm, created_at AS "createdAt"
        `, [username, name, farm, credentials.salt, credentials.hash, id]);
        updatedAlmacenista = updated.rows[0];
        await client.query("DELETE FROM sessions WHERE user_id = $1", [id]);
      } else {
        const updated = await client.query(`
          UPDATE users
             SET username = $1, name = $2, farm = $3
           WHERE id = $4 AND role = 'ALMACENISTA'
           RETURNING id, username, name, farm, created_at AS "createdAt"
        `, [username, name, farm, id]);
        updatedAlmacenista = updated.rows[0];
        if (existing.farm !== farm || existing.username.toLowerCase() !== username) {
          await client.query("DELETE FROM sessions WHERE user_id = $1", [id]);
        }
      }
      return updatedAlmacenista;
    });
  } catch (error) {
    throw mapAlmacenistaUniqueError(error, farm);
  }
}

async function deleteAlmacenista(pool, id, { lockedFarm = null } = {}) {
  if (!id) {
    throw httpError(400, "Identificador de almacenista no válido.");
  }
  return withTransaction(pool, async (client) => {
    const existingRes = await client.query(
      "SELECT id, farm FROM users WHERE id = $1 AND role = 'ALMACENISTA' FOR UPDATE",
      [id]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw httpError(404, "No se encontró el almacenista.");
    }
    if (lockedFarm && existing.farm !== lockedFarm) {
      throw httpError(403, "No tienes permiso para eliminar un almacenista de otra finca.");
    }
    const deletedRes = lockedFarm
      ? await client.query(
        "DELETE FROM users WHERE id = $1 AND role = 'ALMACENISTA' AND farm = $2",
        [id, lockedFarm]
      )
      : await client.query(
        "DELETE FROM users WHERE id = $1 AND role = 'ALMACENISTA'",
        [id]
      );
    if (deletedRes.rowCount === 0) {
      throw httpError(404, "No se encontró el almacenista.");
    }
    return { ok: true, id: existing.id, farm: existing.farm };
  });
}

module.exports = {
  createAlmacenista,
  deleteAlmacenista,
  listAlmacenistas,
  updateAlmacenista
};
