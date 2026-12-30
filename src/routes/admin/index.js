"use strict";

const { json } = require("../../http/helpers");
const { isValidFarm } = require("../../services/farms");
const { handleAlmacenistaRoutes } = require("./almacenistas");
const { handleCoordinatorRoutes } = require("./coordinators");
const { handleDashboardRoutes } = require("./dashboard");
const { handleFarmAdminRoutes } = require("./farm-admins");
const { handleFarmRoutes } = require("./farms");
const { handleLaborRoutes } = require("./labors");
const { handleWorkerRoutes } = require("./workers");

async function handleAdminRoutes(request, response, url, user, pool) {
  if (!["ADMIN", "FARM_ADMIN"].includes(user.role)) {
    return json(response, 403, { error: "Se requiere una cuenta Administrador." });
  }
  const isFarmAdmin = user.role === "FARM_ADMIN";
  if (isFarmAdmin && !(await isValidFarm(pool, user.farm))) {
    return json(response, 403, { error: "El usuario administrativo no tiene una finca válida asignada." });
  }

  const lockedFarm = isFarmAdmin ? user.farm : null;
  const rawQueryFarm = url.searchParams.get("farm");
  if (rawQueryFarm && !(await isValidFarm(pool, rawQueryFarm))) {
    return json(response, 400, { error: "La finca consultada no es válida." });
  }
  if (lockedFarm && rawQueryFarm && rawQueryFarm !== lockedFarm) {
    return json(response, 403, { error: "No tienes permiso para consultar datos de otra finca." });
  }

  const context = {
    pool,
    user,
    isFarmAdmin,
    lockedFarm,
    rawQueryFarm,
    targetFarm: lockedFarm || rawQueryFarm || null
  };

  const handlers = [
    handleDashboardRoutes,
    handleFarmRoutes,
    handleFarmAdminRoutes,
    handleAlmacenistaRoutes,
    handleCoordinatorRoutes,
    handleWorkerRoutes,
    handleLaborRoutes
  ];
  for (const handler of handlers) {
    if (await handler(request, response, url, context)) {
      return undefined;
    }
  }
  return json(response, 404, { error: "Ruta de administración no encontrada." });
}

module.exports = { handleAdminRoutes };
