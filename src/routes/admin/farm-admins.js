"use strict";

const { decodeRouteParam, httpError, json, readJson } = require("../../http/helpers");
const {
  createFarmAdmin,
  deleteFarmAdmin,
  listFarmAdmins,
  updateFarmAdmin
} = require("../../services/admin/farm-admins");

function requireGlobalAdmin(isFarmAdmin) {
  if (isFarmAdmin) {
    throw httpError(403, "Se requiere una cuenta Administrador general.");
  }
}

async function handleFarmAdminRoutes(request, response, url, context) {
  const { pool, isFarmAdmin, targetFarm } = context;

  if (url.pathname === "/api/admin/farm-admins" && request.method === "GET") {
    requireGlobalAdmin(isFarmAdmin);
    json(response, 200, await listFarmAdmins(pool, { targetFarm }));
    return true;
  }

  if (url.pathname === "/api/admin/farm-admins" && request.method === "POST") {
    requireGlobalAdmin(isFarmAdmin);
    const farmAdmin = await createFarmAdmin(pool, await readJson(request));
    json(response, 201, { farmAdmin });
    return true;
  }

  const updateMatch = request.method === "PUT"
    && url.pathname.match(/^\/api\/admin\/farm-admins\/([^/]+)$/);
  if (updateMatch) {
    requireGlobalAdmin(isFarmAdmin);
    const id = decodeRouteParam(updateMatch[1]);
    const farmAdmin = await updateFarmAdmin(pool, id, await readJson(request));
    json(response, 200, { farmAdmin });
    return true;
  }

  const deleteMatch = request.method === "DELETE"
    && url.pathname.match(/^\/api\/admin\/farm-admins\/([^/]+)$/);
  if (deleteMatch) {
    requireGlobalAdmin(isFarmAdmin);
    const id = decodeRouteParam(deleteMatch[1]);
    json(response, 200, await deleteFarmAdmin(pool, id));
    return true;
  }

  return false;
}

module.exports = { handleFarmAdminRoutes };
