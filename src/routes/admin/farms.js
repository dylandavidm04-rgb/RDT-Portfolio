"use strict";

const { decodeRouteParam, httpError, json, readJson } = require("../../http/helpers");
const {
  createFarm,
  deleteFarm,
  listFarms,
  updateFarm
} = require("../../services/farms");

function requireGlobalAdmin(isFarmAdmin) {
  if (isFarmAdmin) {
    throw httpError(403, "Se requiere una cuenta Administrador general.");
  }
}

async function handleFarmRoutes(request, response, url, context) {
  const { pool, isFarmAdmin } = context;

  if (url.pathname === "/api/admin/farms" && request.method === "GET") {
    json(response, 200, await listFarms(pool));
    return true;
  }

  if (url.pathname === "/api/admin/farms" && request.method === "POST") {
    requireGlobalAdmin(isFarmAdmin);
    const farm = await createFarm(pool, await readJson(request));
    json(response, 201, { farm });
    return true;
  }

  const updateMatch = request.method === "PUT"
    && url.pathname.match(/^\/api\/admin\/farms\/([^/]+)$/);
  if (updateMatch) {
    requireGlobalAdmin(isFarmAdmin);
    const name = decodeRouteParam(updateMatch[1]);
    const farm = await updateFarm(pool, name, await readJson(request));
    json(response, 200, { farm });
    return true;
  }

  const deleteMatch = request.method === "DELETE"
    && url.pathname.match(/^\/api\/admin\/farms\/([^/]+)$/);
  if (deleteMatch) {
    requireGlobalAdmin(isFarmAdmin);
    const name = decodeRouteParam(deleteMatch[1]);
    json(response, 200, await deleteFarm(pool, name));
    return true;
  }

  return false;
}

module.exports = { handleFarmRoutes };
