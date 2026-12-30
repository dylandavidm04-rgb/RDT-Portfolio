"use strict";

const { buildDailyRdtWorkbook, streamConsolidatedPayrollWorkbook } = require("../../excel-export");
const { decodeRouteParam, json, readJson } = require("../http/helpers");

const MAX_CONSOLIDATED_EXPORT_DAYS = 93;

function parseIsoDateUtcMs(dateStr) {
  if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const ms = Date.parse(`${dateStr}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === dateStr ? ms : null;
}

function validateConsolidatedExportRange(startDate, endDate) {
  const startMs = parseIsoDateUtcMs(startDate);
  const endMs = parseIsoDateUtcMs(endDate);
  if (startMs === null || endMs === null || startMs > endMs) {
    return "Debes indicar un período o un rango de fechas válido.";
  }
  const days = Math.floor((endMs - startMs) / 86400000) + 1;
  if (days > MAX_CONSOLIDATED_EXPORT_DAYS) {
    return `El rango máximo para exportar el consolidado es de ${MAX_CONSOLIDATED_EXPORT_DAYS} días (solicitaste ${days} días).`;
  }
  return null;
}
const { isValidFarm } = require("../services/farms");
const {
  buildConsolidatedPayrollData,
  createFarmLaborForPayroll,
  createPayrollPeriod,
  deleteFarmLaborForPayroll,
  deletePayrollPeriod,
  listPayrollPeriods,
  listPayrollReports,
  readPayrollCatalog,
  readPayrollDayReportsForExport,
  readPayrollReportDetail,
  updateFarmLaborForPayroll,
  updateFarmSettings,
  updatePayrollPeriod,
  updatePayrollReport
} = require("../services/payroll");
const { sendWorkbookResponse } = require("../services/reports");

async function handlePayrollRoutes(request, response, url, user, pool) {
  if (user.role !== "ALMACENISTA") {
    return json(response, 403, { error: "Se requiere una cuenta de Almacenista." });
  }
  if (!(await isValidFarm(pool, user.farm))) {
    return json(response, 403, { error: "El almacenista no tiene una finca válida asignada." });
  }

  if (url.pathname === "/api/payroll/reports" && request.method === "GET") {
    const payload = await listPayrollReports(pool, user.farm, {
      startDate: url.searchParams.get("startDate"),
      endDate: url.searchParams.get("endDate"),
      coordinatorType: url.searchParams.get("coordinatorType"),
      payrollStatus: url.searchParams.get("payrollStatus")
    });
    return json(response, 200, payload);
  }

  if (url.pathname === "/api/payroll/reports/export-day" && request.method === "GET") {
    const date = (url.searchParams.get("date") || "").trim();
    const {
      farm,
      reports,
      farmSettings,
      labors,
      workers,
      farms,
      admins,
      coordinators
    } = await readPayrollDayReportsForExport(pool, user.farm, date);
    const buffer = await buildDailyRdtWorkbook(reports, {
      labors,
      farmSettings,
      workers,
      farms,
      admins,
      coordinators
    });
    const farmSlug = farm.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_-]/g, "_");
    const fileName = `RDT_${farmSlug}_${date}.xlsx`;
    response.writeHead(200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    return response.end(buffer);
  }

  const reportExportMatch = request.method === "GET"
    && url.pathname.match(/^\/api\/payroll\/reports\/([\w-]{1,80})\/export$/);
  if (reportExportMatch) {
    const { report } = await readPayrollReportDetail(pool, user.farm, reportExportMatch[1]);
    return sendWorkbookResponse(pool, response, report);
  }

  const reportMatch = url.pathname.match(/^\/api\/payroll\/reports\/([\w-]{1,80})$/);
  if (reportMatch && request.method === "GET") {
    return json(response, 200, await readPayrollReportDetail(pool, user.farm, reportMatch[1]));
  }
  if (reportMatch && request.method === "PUT") {
    const body = await readJson(request);
    return json(response, 200, await updatePayrollReport(pool, user, reportMatch[1], body));
  }

  if (url.pathname === "/api/payroll/catalog" && request.method === "GET") {
    return json(response, 200, await readPayrollCatalog(pool, user.farm));
  }

  if (url.pathname === "/api/payroll/farm-settings" && request.method === "PUT") {
    const farmSettings = await updateFarmSettings(pool, user.farm, await readJson(request));
    return json(response, 200, { farmSettings });
  }

  if (url.pathname === "/api/payroll/labors" && request.method === "POST") {
    const labor = await createFarmLaborForPayroll(pool, user.farm, await readJson(request));
    return json(response, 201, { labor });
  }

  const laborMatch = url.pathname.match(/^\/api\/payroll\/labors\/([^/]+)$/);
  if (laborMatch && request.method === "PUT") {
    const rawQueryFarm = url.searchParams.get("farm");
    if (rawQueryFarm && rawQueryFarm !== user.farm) {
      return json(response, 403, { error: "No tienes permiso para editar labores de otra finca." });
    }
    const code = decodeRouteParam(laborMatch[1]);
    const labor = await updateFarmLaborForPayroll(pool, user.farm, code, await readJson(request));
    return json(response, 200, { labor });
  }
  if (laborMatch && request.method === "DELETE") {
    const rawQueryFarm = url.searchParams.get("farm");
    if (rawQueryFarm && rawQueryFarm !== user.farm) {
      return json(response, 403, { error: "No tienes permiso para eliminar labores de otra finca." });
    }
    const code = decodeRouteParam(laborMatch[1]);
    return json(response, 200, await deleteFarmLaborForPayroll(pool, user.farm, code));
  }

  if (url.pathname === "/api/payroll/periods" && request.method === "GET") {
    return json(response, 200, await listPayrollPeriods(pool, user.farm));
  }

  if (url.pathname === "/api/payroll/periods" && request.method === "POST") {
    const period = await createPayrollPeriod(pool, user, await readJson(request));
    return json(response, 201, { period });
  }

  const periodMatch = url.pathname.match(/^\/api\/payroll\/periods\/([^/]+)$/);
  if (periodMatch && request.method === "PATCH") {
    const id = decodeRouteParam(periodMatch[1]);
    const period = await updatePayrollPeriod(pool, user, id, await readJson(request));
    return json(response, 200, { period });
  }
  if (periodMatch && request.method === "DELETE") {
    const id = decodeRouteParam(periodMatch[1]);
    return json(response, 200, await deletePayrollPeriod(pool, user.farm, id));
  }

  if (url.pathname === "/api/payroll/consolidated" && request.method === "GET") {
    const data = await buildConsolidatedPayrollData(pool, user.farm, {
      periodId: url.searchParams.get("periodId"),
      startDate: url.searchParams.get("startDate"),
      endDate: url.searchParams.get("endDate"),
      coordinatorType: url.searchParams.get("coordinatorType")
    });
    return json(response, 200, data);
  }

  if (url.pathname === "/api/payroll/consolidated/export" && request.method === "GET") {
    const periodId = url.searchParams.get("periodId");
    const startDate = url.searchParams.get("startDate");
    const endDate = url.searchParams.get("endDate");
    if (!periodId && startDate && endDate) {
      const rangeError = validateConsolidatedExportRange(startDate, endDate);
      if (rangeError) {
        return json(response, 400, { error: rangeError });
      }
    }

    const data = await buildConsolidatedPayrollData(pool, user.farm, {
      periodId,
      startDate,
      endDate,
      coordinatorType: url.searchParams.get("coordinatorType")
    });
    const resolvedRangeError = validateConsolidatedExportRange(data.startDate, data.endDate);
    if (resolvedRangeError) {
      return json(response, 400, { error: resolvedRangeError });
    }

    const farmSlug = data.farm.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_-]/g, "_");
    const periodSlug = (data.periodCode || `${data.startDate}_${data.endDate}`).replace(/[^A-Za-z0-9_-]/g, "_");
    const fileName = `Nomina_${farmSlug}_${periodSlug}.xlsx`;
    response.writeHead(200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    try {
      await streamConsolidatedPayrollWorkbook({
        farm: data.farm,
        company: data.company,
        periodCode: data.periodCode,
        startDate: data.startDate,
        endDate: data.endDate,
        reports: data.reports,
        labors: data.catalogLabors,
        farmSettings: data.farmSettings
      }, response);
    } catch (err) {
      if (!response.writableEnded) {
        response.destroy(err);
      }
    }
    return undefined;
  }

  return json(response, 404, { error: "Ruta de nómina no encontrada." });
}

module.exports = { handlePayrollRoutes };
