"use strict";

const { json, readJson } = require("../../http/helpers");
const { getAdminDashboard, getAdminExportReport, getAdminReportDetail, reassignReportCoordinator } = require("../../services/admin/dashboard");
const { sendWorkbookResponse } = require("../../services/reports");

async function handleDashboardRoutes(request, response, url, context) {
  const { pool, isFarmAdmin, lockedFarm, targetFarm } = context;

  if (url.pathname === "/api/admin/dashboard" && request.method === "GET") {
    const payload = await getAdminDashboard(pool, {
      targetFarm,
      isFarmAdmin,
      status: url.searchParams.get("status"),
      section: url.searchParams.get("section"),
      days: url.searchParams.get("days"),
      limit: url.searchParams.get("limit")
    });
    json(response, 200, payload);
    return true;
  }

  const adminReportMatch = request.method === "GET"
    && url.pathname.match(/^\/api\/admin\/reports\/([\w-]{1,80})$/);
  if (adminReportMatch) {
    const report = await getAdminReportDetail(pool, adminReportMatch[1], { lockedFarm });
    json(response, 200, { report });
    return true;
  }

  const adminExportMatch = request.method === "GET"
    && url.pathname.match(/^\/api\/admin\/reports\/([\w-]{1,80})\/export$/);
  if (adminExportMatch) {
    const report = await getAdminExportReport(pool, adminExportMatch[1], { lockedFarm });
    await sendWorkbookResponse(pool, response, report);
    return true;
  }

  const reassignMatch = request.method === "POST"
    && url.pathname.match(/^\/api\/admin\/reports\/([\w-]{1,80})\/reassign-coordinator$/);
  if (reassignMatch) {
    const body = await readJson(request);
    const report = await reassignReportCoordinator(pool, reassignMatch[1], body.coordinatorId, { lockedFarm });
    json(response, 200, { report });
    return true;
  }

  return false;
}

module.exports = { handleDashboardRoutes };
