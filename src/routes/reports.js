"use strict";

const { validateReport } = require("../domain/validations");
const { json, readJson } = require("../http/helpers");
const { getFarmCompanyMap, getValidFarmNames, listFarms } = require("../services/farms");
const { readLaborCatalog } = require("../services/labors");
const {
  deleteDraftReport,
  readReportById,
  readReports,
  readWorkerRoster,
  saveReport,
  sendWorkbookResponse,
  transitionReportWorkflow
} = require("../services/reports");

async function handleReportRoutes(request, response, url, user, pool) {
  if (url.pathname === "/api/farms" && request.method === "GET") {
    return json(response, 200, await listFarms(pool));
  }

  if (url.pathname === "/api/labors" && request.method === "GET") {
    const coordinatorType = user.role === "COORDINATOR" ? (user.coordinatorType || "Campo") : null;
    const requestedFarm = url.searchParams.get("farm");
    const effectiveFarm = user.role === "COORDINATOR"
      ? (requestedFarm && user.farms.includes(requestedFarm) ? requestedFarm : user.farm)
      : (["FARM_ADMIN", "ALMACENISTA"].includes(user.role) ? user.farm : null);
    return json(response, 200, { labors: await readLaborCatalog(pool, coordinatorType, effectiveFarm) });
  }

  if (user.role !== "COORDINATOR") {
    return json(response, 403, { error: "No tienes permiso para acceder a las funciones de coordinador." });
  }

  if (url.pathname === "/api/workers" && request.method === "GET") {
    const farm = url.searchParams.get("farm") || user.farm;
    if (!user.farms.includes(farm)) {
      return json(response, 403, { error: "No tienes permiso para consultar operativos de esa finca." });
    }
    return json(response, 200, { workers: await readWorkerRoster(pool, user.id, farm) });
  }

  if (url.pathname === "/api/reports" && request.method === "GET") {
    const limit = url.searchParams.get("limit") ?? undefined;
    const offset = url.searchParams.get("offset") ?? undefined;
    return json(response, 200, await readReports(pool, user, { limit, offset }));
  }

  const exportMatch = url.pathname.match(/^\/api\/reports\/([\w-]{1,80})\/export$/);
  if (exportMatch && request.method === "GET") {
    const report = await readReportById(pool, user, exportMatch[1]);
    if (!report) return json(response, 404, { error: "No se encontró el reporte." });
    return sendWorkbookResponse(pool, response, report);
  }

  if (url.pathname === "/api/reports" && request.method === "POST") {
    const body = await readJson(request);
    const coordinatorType = user.coordinatorType === "Empacadora" ? "Empacadora" : "Campo";
    const validFarms = await getValidFarmNames(pool);
    const farmCompanies = await getFarmCompanyMap(pool);
    const laborFarm = validFarms.includes(body.farm) ? body.farm : user.farm;
    const allLabors = await readLaborCatalog(pool, null, laborFarm);
    const laborCatalog = new Map(
      allLabors
        .filter((labor) => !labor.coordinatorType || labor.coordinatorType === coordinatorType)
        .map((labor) => [labor.id, labor.unit])
    );
    const laborTypes = new Map(allLabors.map((labor) => [labor.id, labor.coordinatorType || null]));
    const roster = user.farms.includes(laborFarm)
      ? await readWorkerRoster(pool, user.id, laborFarm)
      : [];
    const workerNamesByCode = new Map(roster.map((worker) => [worker.code, worker.name]));
    const workerCodes = new Set(workerNamesByCode.keys());
    const normalizedDetails = Array.isArray(body.details)
      ? body.details.map((detail) => {
        if (!detail || typeof detail !== "object") return detail;
        const code = typeof detail.workerCode === "string" ? detail.workerCode.trim() : "";
        if (workerNamesByCode.has(code)) {
          return { ...detail, workerCode: code, workerName: workerNamesByCode.get(code) };
        }
        return detail;
      })
      : body.details;
    const reportPayload = {
      ...(!body.company && farmCompanies.has(body.farm)
        ? { ...body, company: farmCompanies.get(body.farm) }
        : body),
      details: normalizedDetails
    };
    const report = validateReport(reportPayload, user, body.status, workerCodes, {
      enforceWorkerCodes: true,
      laborUnits: laborCatalog,
      laborTypes,
      validFarms,
      farmCompanies
    });
    const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" && body.expectedUpdatedAt.trim()
      ? body.expectedUpdatedAt.trim()
      : null;
    await saveReport(pool, user, report, { expectedUpdatedAt });
    return json(response, 200, { report: await readReportById(pool, user, report.id) });
  }

  const workflowMatch = url.pathname.match(/^\/api\/reports\/([\w-]{1,80})\/(pass-list|send)$/);
  if (workflowMatch && request.method === "POST") {
    const [, reportId, action] = workflowMatch;
    const updatedReport = await transitionReportWorkflow(pool, user, reportId, action);
    return json(response, 200, { report: updatedReport });
  }

  const reportMatch = url.pathname.match(/^\/api\/reports\/([\w-]{1,80})$/);
  if (reportMatch && request.method === "DELETE") {
    const result = await deleteDraftReport(pool, user, reportMatch[1]);
    return json(response, 200, result);
  }

  return json(response, 404, { error: "Ruta de API no encontrada." });
}

module.exports = { handleReportRoutes };
