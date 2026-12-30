"use strict";

const { decodeRouteParam, json, readJson } = require("../../http/helpers");
const {
  createCoordinator,
  deleteCoordinator,
  listCoordinators,
  updateCoordinator
} = require("../../services/admin/coordinators");

async function handleCoordinatorRoutes(request, response, url, context) {
  const { pool, lockedFarm, targetFarm } = context;

  if (url.pathname === "/api/admin/coordinators" && request.method === "GET") {
    json(response, 200, {
      coordinators: await listCoordinators(pool, { lockedFarm, targetFarm })
    });
    return true;
  }

  if (url.pathname === "/api/admin/coordinators" && request.method === "POST") {
    const coordinator = await createCoordinator(pool, await readJson(request), { lockedFarm });
    json(response, 201, { coordinator });
    return true;
  }

  const updateMatch = request.method === "PUT"
    && url.pathname.match(/^\/api\/admin\/coordinators\/([^/]+)$/);
  if (updateMatch) {
    const id = decodeRouteParam(updateMatch[1]);
    const coordinator = await updateCoordinator(pool, id, await readJson(request), { lockedFarm });
    json(response, 200, { coordinator });
    return true;
  }

  const deleteMatch = request.method === "DELETE"
    && url.pathname.match(/^\/api\/admin\/coordinators\/([^/]+)$/);
  if (deleteMatch) {
    const id = decodeRouteParam(deleteMatch[1]);
    json(response, 200, await deleteCoordinator(pool, id, { lockedFarm }));
    return true;
  }

  return false;
}

module.exports = { handleCoordinatorRoutes };
