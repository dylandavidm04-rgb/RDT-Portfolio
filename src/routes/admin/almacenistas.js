"use strict";

const { decodeRouteParam, json, readJson } = require("../../http/helpers");
const {
  createAlmacenista,
  deleteAlmacenista,
  listAlmacenistas,
  updateAlmacenista
} = require("../../services/admin/almacenistas");

async function handleAlmacenistaRoutes(request, response, url, context) {
  const { pool, lockedFarm, targetFarm } = context;

  if (url.pathname === "/api/admin/almacenistas" && request.method === "GET") {
    json(response, 200, await listAlmacenistas(pool, { targetFarm }));
    return true;
  }

  if (url.pathname === "/api/admin/almacenistas" && request.method === "POST") {
    const almacenista = await createAlmacenista(pool, await readJson(request), { lockedFarm });
    json(response, 201, { almacenista });
    return true;
  }

  const updateMatch = request.method === "PUT"
    && url.pathname.match(/^\/api\/admin\/almacenistas\/([^/]+)$/);
  if (updateMatch) {
    const id = decodeRouteParam(updateMatch[1]);
    const almacenista = await updateAlmacenista(pool, id, await readJson(request), { lockedFarm });
    json(response, 200, { almacenista });
    return true;
  }

  const deleteMatch = request.method === "DELETE"
    && url.pathname.match(/^\/api\/admin\/almacenistas\/([^/]+)$/);
  if (deleteMatch) {
    const id = decodeRouteParam(deleteMatch[1]);
    json(response, 200, await deleteAlmacenista(pool, id, { lockedFarm }));
    return true;
  }

  return false;
}

module.exports = { handleAlmacenistaRoutes };
