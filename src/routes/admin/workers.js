"use strict";

const { decodeRouteParam, json, readJson } = require("../../http/helpers");
const {
  createWorker,
  deleteWorker,
  listWorkers,
  updateWorker
} = require("../../services/admin/workers");

async function handleWorkerRoutes(request, response, url, context) {
  const { pool, lockedFarm, targetFarm } = context;

  if (url.pathname === "/api/admin/workers" && request.method === "GET") {
    json(response, 200, { workers: await listWorkers(pool, { targetFarm }) });
    return true;
  }

  if (url.pathname === "/api/admin/workers" && request.method === "POST") {
    const worker = await createWorker(pool, await readJson(request), { lockedFarm });
    json(response, 201, { worker });
    return true;
  }

  const updateMatch = request.method === "PUT"
    && url.pathname.match(/^\/api\/admin\/workers\/([^/]+)\/([^/]+)$/);
  if (updateMatch) {
    const farm = decodeRouteParam(updateMatch[1]);
    const currentCode = decodeRouteParam(updateMatch[2]);
    const worker = await updateWorker(pool, farm, currentCode, await readJson(request), { lockedFarm });
    json(response, 200, { worker });
    return true;
  }

  const deleteMatch = request.method === "DELETE"
    && url.pathname.match(/^\/api\/admin\/workers\/([^/]+)\/([^/]+)$/);
  if (deleteMatch) {
    const farm = decodeRouteParam(deleteMatch[1]);
    const code = decodeRouteParam(deleteMatch[2]);
    json(response, 200, await deleteWorker(pool, farm, code, { lockedFarm }));
    return true;
  }

  return false;
}

module.exports = { handleWorkerRoutes };
