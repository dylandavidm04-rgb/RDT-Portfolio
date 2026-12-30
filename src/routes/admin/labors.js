"use strict";

const { decodeRouteParam, json, readJson } = require("../../http/helpers");
const {
  createAdminLabor,
  deleteAdminLabor,
  listAdminLabors,
  updateAdminLabor
} = require("../../services/admin/labors");

async function handleLaborRoutes(request, response, url, context) {
  const { pool, lockedFarm, rawQueryFarm, targetFarm } = context;

  if (url.pathname === "/api/admin/labors" && request.method === "GET") {
    json(response, 200, { labors: await listAdminLabors(pool, { targetFarm }) });
    return true;
  }

  if (url.pathname === "/api/admin/labors" && request.method === "POST") {
    const labor = await createAdminLabor(pool, await readJson(request), { lockedFarm });
    json(response, 201, { labor });
    return true;
  }

  const updateMatch = request.method === "PUT"
    && url.pathname.match(/^\/api\/admin\/labors\/([^/]+)$/);
  if (updateMatch) {
    const code = decodeRouteParam(updateMatch[1]).toLowerCase();
    const labor = await updateAdminLabor(pool, code, await readJson(request), { lockedFarm });
    json(response, 200, { labor });
    return true;
  }

  const deleteMatch = request.method === "DELETE"
    && url.pathname.match(/^\/api\/admin\/labors\/([^/]+)$/);
  if (deleteMatch) {
    const code = decodeRouteParam(deleteMatch[1]).toLowerCase();
    json(response, 200, await deleteAdminLabor(pool, code, { lockedFarm, rawQueryFarm }));
    return true;
  }

  return false;
}

module.exports = { handleLaborRoutes };
