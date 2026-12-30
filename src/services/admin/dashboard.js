"use strict";

const { withTransaction } = require("../../db/transaction");
const { httpError } = require("../../http/helpers");
const { getFarmCompanyMap, getValidFarmNames } = require("../farms");
const { readLaborCatalog } = require("../labors");
const { readReportByIdUnscoped } = require("../reports");

const ALLOWED_CHART_DAYS = new Set([7, 14, 30]);

function parseChartDays(rawDays) {
  if (rawDays === null || rawDays === undefined || rawDays === "") return 14;
  const parsed = Number(rawDays);
  if (!Number.isInteger(parsed) || !ALLOWED_CHART_DAYS.has(parsed)) {
    throw httpError(400, "El rango de días consultado no es válido (usa 7, 14 o 30).");
  }
  return parsed;
}

function buildDateWindow(days) {
  const result = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // Incluye hasta mañana (+1 día) para reflejar prerepartos programados
  for (let offset = -(days - 2); offset <= 1; offset += 1) {
    const d = new Date(today);
    d.setDate(today.getDate() + offset);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    result.push(`${yyyy}-${mm}-${dd}`);
  }
  return result;
}

async function getAdminDashboard(pool, { targetFarm = null, isFarmAdmin = false, status = null, section = null, days = null, limit = 50 } = {}) {
  if (status && !["BORRADOR", "EN_JORNADA", "ENVIADO"].includes(status)) {
    throw httpError(400, "El estado consultado no es válido.");
  }
  if (section && !["Campo", "Empacadora"].includes(section)) {
    throw httpError(400, "La sección consultada no es válida.");
  }
  const parsedLimit = limit === null || limit === undefined || limit === "" ? 50 : Number.parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 200) : 50;
  const chartDays = parseChartDays(days);
  const farmParams = targetFarm ? [targetFarm] : [];
  const workersRes = await pool.query(
    `SELECT COUNT(*)::int AS total FROM workers${targetFarm ? " WHERE farm = $1" : ""}`,
    farmParams
  );
  const coordinatorsRes = await pool.query(
    targetFarm
      ? `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE COALESCE(u.coordinator_type, 'Campo') = 'Campo')::int AS campo,
           COUNT(*) FILTER (WHERE u.coordinator_type = 'Empacadora')::int AS empacadora
         FROM users u
         WHERE u.role = 'COORDINATOR'
           AND EXISTS (SELECT 1 FROM coordinator_farms cf WHERE cf.user_id = u.id AND cf.farm = $1)`
      : `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE COALESCE(u.coordinator_type, 'Campo') = 'Campo')::int AS campo,
           COUNT(*) FILTER (WHERE u.coordinator_type = 'Empacadora')::int AS empacadora
         FROM users u
         WHERE u.role = 'COORDINATOR'`,
    farmParams
  );
  const laborsList = await readLaborCatalog(pool, null, targetFarm, {
    includeScope: true,
    includeFarmCustom: !targetFarm
  });
  const laborsSummary = {
    total: laborsList.length,
    campo: laborsList.filter((item) => item.coordinatorType === "Campo").length,
    empacadora: laborsList.filter((item) => item.coordinatorType === "Empacadora").length,
    custom: laborsList.filter((item) => item.isCustom).length
  };
  const reportsSummaryRes = await pool.query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE status = 'BORRADOR')::int AS prereparto,
       COUNT(*) FILTER (WHERE status = 'EN_JORNADA')::int AS "enJornada",
       COUNT(*) FILTER (WHERE status = 'ENVIADO')::int AS enviado
     FROM reports${targetFarm ? " WHERE farm = $1" : ""}`,
    farmParams
  );
  const recentConditions = [];
  const recentParams = [];
  if (targetFarm) {
    recentParams.push(targetFarm);
    recentConditions.push(`r.farm = $${recentParams.length}`);
  }
  if (status) {
    recentParams.push(status);
    recentConditions.push(`r.status = $${recentParams.length}`);
  }
  if (section) {
    recentParams.push(section);
    recentConditions.push(`COALESCE(r.coordinator_type, 'Campo') = $${recentParams.length}`);
  }
  const recentWhere = recentConditions.length ? `WHERE ${recentConditions.join(" AND ")}` : "";
  recentParams.push(safeLimit);
  const recentLimitParam = `$${recentParams.length}`;
  const recentReportsRes = await pool.query(
    `SELECT
       r.id, r.date, r.farm, r.company, r.section,
       r.coordinator_name AS "coordinatorName",
       r.coordinator_type AS "coordinatorType",
       r.status,
       r.updated_at AS "updatedAt",
       COUNT(DISTINCT d.worker_code)::int AS "workerCount",
       COUNT(d.id)::int AS "taskCount",
       COUNT(d.id) FILTER (WHERE d.attendance = 'PRESENTE')::int AS "presentCount",
       COUNT(d.id) FILTER (WHERE d.attendance = 'AUSENTE')::int AS "absentCount",
       COUNT(d.id) FILTER (WHERE d.attendance = 'PENDIENTE')::int AS "pendingCount",
       COUNT(d.id) FILTER (
         WHERE r.status = 'ENVIADO'
            OR d.attendance = 'AUSENTE'
            OR (d.quantity >= 0 AND d.hours IS NOT NULL)
       )::int AS "completedTasksCount"
     FROM reports r
     LEFT JOIN report_details d ON d.report_id = r.id
     ${recentWhere}
     GROUP BY r.id
     ORDER BY r.date DESC, r.updated_at DESC
     LIMIT ${recentLimitParam}`,
    recentParams
  );

  // Datos agregados para los gráficos del Dashboard (respetan finca y sección)
  const chartConditions = [];
  const chartParams = [];
  if (targetFarm) {
    chartParams.push(targetFarm);
    chartConditions.push(`r.farm = $${chartParams.length}`);
  }
  if (section) {
    chartParams.push(section);
    chartConditions.push(`COALESCE(r.coordinator_type, 'Campo') = $${chartParams.length}`);
  }
  const chartWhere = chartConditions.length ? `WHERE ${chartConditions.join(" AND ")}` : "";

  const dateWindow = buildDateWindow(chartDays);
  const minDate = dateWindow[0];
  const maxDate = dateWindow[dateWindow.length - 1];

  const dailyParams = [...chartParams, minDate, maxDate];
  const dailyRangeCond = `r.date >= $${chartParams.length + 1} AND r.date <= $${chartParams.length + 2}`;
  const dailyWhere = chartConditions.length
    ? `WHERE ${chartConditions.join(" AND ")} AND ${dailyRangeCond}`
    : `WHERE ${dailyRangeCond}`;

  const [dailyRes, statusTotalsRes, topLaborsRes, comparisonRes] = await Promise.all([
    pool.query(
      `SELECT
         r.date,
         COUNT(DISTINCT r.id) FILTER (WHERE r.status = 'ENVIADO')::int AS closed,
         COUNT(DISTINCT r.id) FILTER (WHERE r.status = 'EN_JORNADA')::int AS active,
         COUNT(DISTINCT r.id) FILTER (WHERE r.status = 'BORRADOR')::int AS draft,
         COUNT(d.id) FILTER (WHERE d.attendance = 'PRESENTE')::int AS "presentCount",
         COUNT(d.id) FILTER (WHERE d.attendance = 'AUSENTE')::int AS "absentCount"
       FROM reports r
       LEFT JOIN report_details d ON d.report_id = r.id
       ${dailyWhere}
       GROUP BY r.date
       ORDER BY r.date ASC`,
      dailyParams
    ),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE r.status = 'ENVIADO')::int AS closed,
         COUNT(*) FILTER (WHERE r.status = 'EN_JORNADA')::int AS active,
         COUNT(*) FILTER (WHERE r.status = 'BORRADOR')::int AS draft,
         COUNT(*)::int AS total
       FROM reports r
       ${chartWhere}`,
      chartParams
    ),
    pool.query(
      `SELECT
         d.labor_id AS "laborId",
         COALESCE(r.coordinator_type, 'Campo') AS section,
         MAX(d.unit) AS unit,
         COUNT(d.id)::int AS tasks,
         COALESCE(SUM(COALESCE(d.hours, 0)), 0)::double precision AS hours
       FROM report_details d
       JOIN reports r ON r.id = d.report_id
       ${chartWhere}
       GROUP BY d.labor_id, COALESCE(r.coordinator_type, 'Campo')
       ORDER BY tasks DESC, hours DESC, d.labor_id ASC`,
      chartParams
    ),
    targetFarm
      ? pool.query(
          `SELECT
             u.id,
             u.name,
             COALESCE(u.coordinator_type, 'Campo') AS section,
             (
               SELECT COUNT(DISTINCT cw.worker_id)::int
               FROM coordinator_workers cw
               JOIN workers w ON w.id = cw.worker_id
               WHERE cw.user_id = u.id AND w.farm = $1
             ) AS "assignedWorkers",
             (
               SELECT COUNT(*)::int
               FROM reports r
               WHERE r.user_id = u.id AND r.farm = $1 AND r.status = 'ENVIADO'
             ) AS "closedReports",
             (
               SELECT COUNT(*)::int
               FROM reports r
               WHERE r.user_id = u.id AND r.farm = $1
             ) AS "totalReports"
           FROM users u
           WHERE u.role = 'COORDINATOR'
             AND EXISTS (SELECT 1 FROM coordinator_farms cf WHERE cf.user_id = u.id AND cf.farm = $1)
             ${section ? "AND COALESCE(u.coordinator_type, 'Campo') = $2" : ""}
           ORDER BY "assignedWorkers" DESC, u.name ASC`,
          section ? [targetFarm, section] : [targetFarm]
        )
      : pool.query(
          `SELECT
             w.farm,
             COUNT(DISTINCT w.id)::int AS "totalWorkers",
             COUNT(DISTINCT CASE WHEN COALESCE(u.coordinator_type, 'Campo') = 'Campo' THEN cw.worker_id END)::int AS campo,
             COUNT(DISTINCT CASE WHEN u.coordinator_type = 'Empacadora' THEN cw.worker_id END)::int AS empacadora
           FROM workers w
           LEFT JOIN coordinator_workers cw ON cw.worker_id = w.id
           LEFT JOIN users u ON u.id = cw.user_id AND u.role = 'COORDINATOR'
           GROUP BY w.farm`
        )
  ]);

  const dailyByDate = new Map((dailyRes.rows || []).map((row) => [row.date, row]));
  let totalPresent = 0;
  let totalAbsent = 0;
  const dailySeries = dateWindow.map((dateStr) => {
    const row = dailyByDate.get(dateStr);
    const closed = row ? row.closed : 0;
    const active = row ? row.active : 0;
    const draft = row ? row.draft : 0;
    const presentCount = row ? row.presentCount : 0;
    const absentCount = row ? row.absentCount : 0;
    totalPresent += presentCount;
    totalAbsent += absentCount;
    const confirmed = presentCount + absentCount;
    const attendanceRate = confirmed > 0 ? Math.round((presentCount / confirmed) * 100) : null;
    return {
      date: dateStr,
      closed,
      active,
      draft,
      total: closed + active + draft,
      presentCount,
      absentCount,
      attendanceRate
    };
  });

  const attendanceConfirmed = totalPresent + totalAbsent;
  const attendanceAvg = attendanceConfirmed > 0
    ? Math.round((totalPresent / attendanceConfirmed) * 100)
    : null;

  const laborNameById = new Map(laborsList.map((labor) => [labor.id, labor.name]));
  const topLabors = (topLaborsRes.rows || []).map((row) => ({
    laborId: row.laborId,
    name: laborNameById.get(row.laborId) || row.laborId,
    section: row.section,
    unit: row.unit || "",
    tasks: row.tasks || 0,
    hours: Number(Number(row.hours || 0).toFixed(1))
  }));

  const [validFarms, farmCompanyMap] = await Promise.all([
    getValidFarmNames(pool),
    getFarmCompanyMap(pool)
  ]);

  let comparison;
  if (targetFarm) {
    comparison = {
      mode: "coordinators",
      items: (comparisonRes.rows || []).map((row) => ({
        id: row.id,
        label: String(row.name || "Coordinador").split(" ")[0],
        fullName: row.name || "Coordinador",
        section: row.section,
        assignedWorkers: row.assignedWorkers || 0,
        closedReports: row.closedReports || 0,
        totalReports: row.totalReports || 0
      }))
    };
  } else {
    const farmRowMap = new Map((comparisonRes.rows || []).map((row) => [row.farm, row]));
    const farmNames = new Set([...validFarms, ...farmRowMap.keys()]);
    comparison = {
      mode: "farms",
      items: Array.from(farmNames).map((farmName) => {
        const row = farmRowMap.get(farmName);
        const campo = section === "Empacadora" ? 0 : (row?.campo || 0);
        const empacadora = section === "Campo" ? 0 : (row?.empacadora || 0);
        return {
          label: farmName,
          totalWorkers: row?.totalWorkers || 0,
          campo,
          empacadora
        };
      })
    };
  }

  return {
    farm: targetFarm,
    company: targetFarm ? (farmCompanyMap.get(targetFarm) || null) : null,
    isFarmAdmin,
    metrics: {
      activeWorkers: workersRes.rows[0]?.total || 0,
      coordinators: coordinatorsRes.rows[0] || { total: 0, campo: 0, empacadora: 0 },
      labors: laborsSummary,
      reportsSummary: reportsSummaryRes.rows[0] || { total: 0, prereparto: 0, enJornada: 0, enviado: 0 }
    },
    charts: {
      days: chartDays,
      attendanceAvg,
      daily: dailySeries,
      statusTotals: statusTotalsRes.rows[0] || { closed: 0, active: 0, draft: 0, total: 0 },
      topLabors,
      comparison
    },
    recentReports: recentReportsRes.rows
  };
}

async function readAuthorizedAdminReport(pool, reportId, { lockedFarm = null, action = "consultar" } = {}) {
  const report = await readReportByIdUnscoped(pool, reportId);
  if (!report) {
    throw httpError(404, "No se encontró el reporte.");
  }
  if (lockedFarm && report.farm !== lockedFarm) {
    throw httpError(403, `No tienes permiso para ${action} reportes de otra finca.`);
  }
  return report;
}

async function getAdminReportDetail(pool, reportId, { lockedFarm = null } = {}) {
  const report = await readAuthorizedAdminReport(pool, reportId, { lockedFarm, action: "consultar" });
  const labors = await readLaborCatalog(pool, null, report.farm, { includeScope: true });
  const laborById = new Map(labors.map((labor) => [labor.id, labor]));
  return {
    ...report,
    details: (report.details || []).map((detail) => {
      const labor = laborById.get(detail.laborId);
      return {
        ...detail,
        laborName: labor ? labor.name : detail.laborId
      };
    })
  };
}

async function getAdminExportReport(pool, reportId, { lockedFarm = null } = {}) {
  return readAuthorizedAdminReport(pool, reportId, { lockedFarm, action: "exportar" });
}

async function reassignReportCoordinator(pool, reportId, coordinatorId, { lockedFarm = null } = {}) {
  if (!coordinatorId || typeof coordinatorId !== "string" || !coordinatorId.trim()) {
    throw httpError(400, "Debes indicar el coordinador destino.");
  }
  const targetCoordId = coordinatorId.trim();
  try {
    await withTransaction(pool, async (client) => {
      const reportRes = await client.query(`
        SELECT id, farm, coordinator_type AS "coordinatorType", status
          FROM reports
         WHERE id = $1
         FOR UPDATE
      `, [reportId]);
      const report = reportRes.rows[0];
      if (!report) {
        throw httpError(404, "No se encontró el reporte.");
      }
      if (lockedFarm && report.farm !== lockedFarm) {
        throw httpError(403, "No tienes permiso para reasignar reportes de otra finca.");
      }
      if (report.status === "ENVIADO") {
        throw httpError(409, "No se puede reasignar un reporte ya enviado a nómina.");
      }
      const coordRes = await client.query(`
        SELECT u.id, u.name, COALESCE(u.coordinator_type, 'Campo') AS type
          FROM users u
          JOIN coordinator_farms cf ON cf.user_id = u.id
         WHERE u.id = $1 AND u.role = 'COORDINATOR' AND cf.farm = $2
         LIMIT 1
      `, [targetCoordId, report.farm]);
      const coord = coordRes.rows[0];
      if (!coord) {
        throw httpError(404, "El coordinador destino no existe o no pertenece a la finca del reporte.");
      }
      if (coord.type !== (report.coordinatorType || "Campo")) {
        throw httpError(409, `El coordinador destino es de ${coord.type} y el reporte es de ${report.coordinatorType}.`);
      }
      const updateRes = await client.query(`
        UPDATE reports
           SET user_id = $1,
               coordinator_name = $2,
               updated_at = $3
         WHERE id = $4
           AND status <> 'ENVIADO'
      `, [coord.id, coord.name, new Date().toISOString(), reportId]);
      if (updateRes.rowCount === 0) {
        throw httpError(409, "No se puede reasignar un reporte ya enviado a nómina.");
      }
      await client.query(`
        INSERT INTO coordinator_workers (user_id, worker_id)
        SELECT DISTINCT $1, w.id
          FROM report_details d
          JOIN workers w ON w.farm = $2 AND w.code = d.worker_code
         WHERE d.report_id = $3
        ON CONFLICT DO NOTHING
      `, [coord.id, report.farm, reportId]);
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, "El coordinador destino ya tiene un reporte para esa misma finca, fecha y sección.");
    }
    throw error;
  }
  return getAdminReportDetail(pool, reportId, { lockedFarm });
}

module.exports = {
  getAdminDashboard,
  getAdminExportReport,
  getAdminReportDetail,
  reassignReportCoordinator
};
