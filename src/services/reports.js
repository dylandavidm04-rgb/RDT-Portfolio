"use strict";

const { buildRdtWorkbook } = require("../../excel-export");
const {
  assertCanSend,
  assertCanStart,
  assertStatusTransition,
  expandDetailsByLot
} = require("../domain/validations");
const { withTransaction } = require("../db/transaction");
const { httpError } = require("../http/helpers");
const { readLaborCatalog } = require("./labors");

const REPORT_COLUMNS = `id, date, farm, company, section, coordinator_name AS coordinator,
  coordinator_type AS "coordinatorType", user_id AS "coordinatorId", status, updated_at AS "updatedAt",
  period_code AS "periodCode", payroll_status AS "payrollStatus", payroll_reviewed_at AS "payrollReviewedAt"`;
const REPORT_DETAIL_COLUMNS = `id, report_id, worker_code AS "workerCode", worker_name AS "workerName",
  labor_id AS "laborId", location, quantity, unit, hours, novelty, observation,
  attendance, unit_value::double precision AS "unitValue", surcharge_pct::double precision AS "surchargePct",
  external_labor_code AS "externalLaborCode"`;

async function readWorkerRoster(pool, userId, farm) {
  const result = await pool.query(`
    SELECT w.code, w.name
    FROM coordinator_workers cw
    JOIN workers w ON w.id = cw.worker_id
    JOIN coordinator_farms cf ON cf.user_id = cw.user_id AND cf.farm = w.farm
    WHERE cw.user_id = $1 AND w.farm = $2
    ORDER BY w.name, w.code
  `, [userId, farm]);
  return result.rows;
}

async function readReports(pool, user, { limit = 60, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 60, 1), 200);
  const safeOffset = Math.max(Number.parseInt(offset, 10) || 0, 0);

  let activeRows = [];
  if (safeOffset === 0) {
    const activeResult = await pool.query(`
      SELECT ${REPORT_COLUMNS}
      FROM reports
      WHERE user_id = $1 AND status IN ('BORRADOR', 'EN_JORNADA')
      ORDER BY date DESC, updated_at DESC
    `, [user.id]);
    activeRows = activeResult.rows;
  }

  const sentResult = await pool.query(`
    SELECT ${REPORT_COLUMNS}
    FROM reports
    WHERE user_id = $1 AND status = 'ENVIADO'
    ORDER BY date DESC, updated_at DESC
    LIMIT $2 OFFSET $3
  `, [user.id, safeLimit + 1, safeOffset]);

  const hasMore = sentResult.rows.length > safeLimit;
  const sentRows = hasMore ? sentResult.rows.slice(0, safeLimit) : sentResult.rows;

  const reportRows = [...activeRows, ...sentRows].sort((a, b) => {
    const dateOrder = String(b.date || "").localeCompare(String(a.date || ""));
    if (dateOrder !== 0) return dateOrder;
    return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
  });

  const reportIds = reportRows.map((report) => report.id);
  if (reportIds.length === 0) return { reports: [], hasMore };

  const detailsResult = await pool.query(`
    SELECT ${REPORT_DETAIL_COLUMNS}
    FROM report_details WHERE report_id = ANY($1::text[]) ORDER BY position
  `, [reportIds]);
  const detailsByReport = new Map(reportIds.map((id) => [id, []]));
  for (const detail of detailsResult.rows) detailsByReport.get(detail.report_id).push(detail);
  return {
    reports: reportRows.map((report) => ({
      ...report,
      details: detailsByReport.get(report.id)
    })),
    hasMore
  };
}

async function readReportById(pool, user, reportId) {
  const reportResult = await pool.query(`
    SELECT ${REPORT_COLUMNS}
    FROM reports WHERE user_id = $1 AND id = $2
  `, [user.id, reportId]);
  const report = reportResult.rows[0];
  if (!report) return null;
  const detailsResult = await pool.query(`
    SELECT ${REPORT_DETAIL_COLUMNS}
    FROM report_details WHERE report_id = $1 ORDER BY position
  `, [reportId]);
  return {
    ...report,
    details: detailsResult.rows
  };
}

async function readReportByIdUnscoped(pool, reportId) {
  const reportResult = await pool.query(
    `SELECT ${REPORT_COLUMNS} FROM reports WHERE id = $1`,
    [reportId]
  );
  const report = reportResult.rows[0];
  if (!report) return null;
  const detailsResult = await pool.query(
    `SELECT ${REPORT_DETAIL_COLUMNS} FROM report_details WHERE report_id = $1 ORDER BY position`,
    [reportId]
  );
  return {
    ...report,
    details: detailsResult.rows
  };
}

async function saveReport(pool, user, report, { expectedUpdatedAt = null } = {}) {
  try {
    await withTransaction(pool, async (client) => {
      const existingResult = await client.query(
        "SELECT user_id, status, farm, date, company, updated_at FROM reports WHERE id = $1 FOR UPDATE",
        [report.id]
      );
      const existing = existingResult.rows[0];
      if (existing && existing.user_id !== user.id) {
        throw httpError(404, "No se encontró el reporte.");
      }
      if (existing && existing.status === "ENVIADO") {
        throw httpError(409, "Los reportes enviados no se pueden modificar.");
      }
      if ((!existing && report.status !== "BORRADOR")
        || (existing && existing.status !== report.status)) {
        throw httpError(409, "Usa las acciones de pase de lista y envío para cambiar el estado.");
      }
      if (existing?.status === "EN_JORNADA") {
        if (existing.farm !== report.farm || existing.date !== report.date || existing.company !== report.company) {
          throw httpError(409, "No se puede cambiar la finca o la fecha de una jornada ya iniciada.");
        }
        if (expectedUpdatedAt && existing.updated_at !== expectedUpdatedAt) {
          throw httpError(
            409,
            "Este reporte fue modificado en otro dispositivo o pestaña. Recarga antes de guardar para no sobrescribir horas."
          );
        }
        if (report.details.some((detail) => detail.attendance === "PENDIENTE")) {
          throw httpError(409, "No se pueden dejar tareas con asistencia pendiente en una jornada activa.");
        }
        const attendanceResult = await client.query(
          "SELECT worker_code, attendance FROM report_details WHERE report_id = $1",
          [report.id]
        );
        const attendanceByWorker = new Map(
          attendanceResult.rows.map((detail) => [detail.worker_code, detail.attendance])
        );
        const changedAttendance = report.details.some((detail) => (
          attendanceByWorker.has(detail.workerCode)
            && attendanceByWorker.get(detail.workerCode) !== detail.attendance
        ));
        if (changedAttendance) {
          throw httpError(409, "La asistencia confirmada al iniciar la jornada no se puede modificar.");
        }
      }
      const coordinatorType = user.coordinatorType === "Empacadora" ? "Empacadora" : "Campo";
      const section = report.section || (coordinatorType === "Empacadora" ? "Empacadora" : "");
      await client.query(`
        INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, company, section, status, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (id) DO UPDATE SET
          coordinator_name = EXCLUDED.coordinator_name, coordinator_type = EXCLUDED.coordinator_type,
          date = EXCLUDED.date, farm = EXCLUDED.farm, company = EXCLUDED.company,
          section = EXCLUDED.section, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at
      `, [report.id, user.id, user.name, coordinatorType, report.date, report.farm, report.company,
        section, report.status, new Date().toISOString()]);
      await client.query("DELETE FROM report_details WHERE report_id = $1", [report.id]);
      if (report.details.length > 0) {
        await client.query(`
          INSERT INTO report_details (
            report_id, position, worker_code, worker_name, labor_id, location,
            quantity, unit, hours, novelty, observation, attendance
          )
          SELECT $1, pos, worker_code, worker_name, labor_id, location,
                 quantity, unit, hours, novelty, observation, attendance
            FROM UNNEST(
              $2::int[], $3::text[], $4::text[], $5::text[], $6::text[],
              $7::double precision[], $8::text[], $9::double precision[],
              $10::text[], $11::text[], $12::text[]
            ) AS t(pos, worker_code, worker_name, labor_id, location, quantity, unit, hours, novelty, observation, attendance)
        `, [
          report.id,
          report.details.map((_, position) => position),
          report.details.map((detail) => detail.workerCode),
          report.details.map((detail) => detail.workerName),
          report.details.map((detail) => detail.laborId),
          report.details.map((detail) => detail.location),
          report.details.map((detail) => detail.quantity),
          report.details.map((detail) => detail.unit),
          report.details.map((detail) => detail.hours),
          report.details.map((detail) => detail.novelty),
          report.details.map((detail) => detail.observation),
          report.details.map((detail) => detail.attendance)
        ]);
      }
    });
  } catch (error) {
    if (error.code === "23505" && (error.constraint === "reports_farm_date_type_key" || error.constraint === "reports_farm_date_key")) {
      throw httpError(409, "Ya existe un RDT para esa finca, tipo y fecha. Ábrelo desde el historial.");
    }
    throw error;
  }
}

async function transitionReportWorkflow(pool, user, reportId, action) {
  const expectedStatus = action === "pass-list" ? "BORRADOR" : "EN_JORNADA";
  const nextStatus = action === "pass-list" ? "EN_JORNADA" : "ENVIADO";
  await withTransaction(pool, async (client) => {
    if (action === "send") {
      const metaResult = await client.query(
        "SELECT farm FROM reports WHERE id = $1 AND user_id = $2",
        [reportId, user.id]
      );
      const meta = metaResult.rows[0];
      if (!meta) {
        throw httpError(404, "No se encontró el reporte.");
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [meta.farm]);
    }
    const reportResult = await client.query(
      "SELECT status, farm, date FROM reports WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [reportId, user.id]
    );
    const report = reportResult.rows[0];
    if (!report) {
      throw httpError(404, "No se encontró el reporte.");
    }
    assertStatusTransition(report.status, nextStatus);
    if (action === "send") {
      const closedPeriodRes = await client.query(`
        SELECT period_code
          FROM payroll_periods
         WHERE farm = $1
           AND status = 'CERRADO'
           AND start_date <= $2
           AND end_date >= $2
         LIMIT 1
      `, [report.farm, report.date]);
      if (closedPeriodRes.rowCount > 0) {
        throw httpError(
          409,
          `La fecha del reporte pertenece al período cerrado ${closedPeriodRes.rows[0].period_code}. Reábrelo antes de enviar el reporte.`
        );
      }
    }
    const detailsResult = await client.query(`
      SELECT worker_code, worker_name, labor_id, location, quantity, unit, hours,
             novelty, observation, attendance
        FROM report_details
       WHERE report_id = $1
       ORDER BY position
    `, [reportId]);
    if (action === "pass-list") assertCanStart(detailsResult.rows);
    else assertCanSend(detailsResult.rows);
    await client.query(`
      UPDATE reports SET status = $1, updated_at = $2
       WHERE id = $3 AND user_id = $4 AND status = $5
    `, [nextStatus, new Date().toISOString(), reportId, user.id, expectedStatus]);
    if (action === "pass-list") {
      const expandedRows = expandDetailsByLot(detailsResult.rows, { resetPerformance: true });
      if (expandedRows.length > 500) {
        throw httpError(
          400,
          "Al dividir los lotes asignados se supera el máximo de 500 tareas por reporte. Divide la programación antes de iniciar la jornada."
        );
      }
      if (expandedRows.length !== detailsResult.rows.length) {
        await client.query("DELETE FROM report_details WHERE report_id = $1", [reportId]);
        await client.query(`
          INSERT INTO report_details (
            report_id, position, worker_code, worker_name, labor_id, location,
            quantity, unit, hours, novelty, observation, attendance
          )
          SELECT $1, pos, worker_code, worker_name, labor_id, location,
                 0, unit, hours, novelty, observation, attendance
            FROM UNNEST(
              $2::int[], $3::text[], $4::text[], $5::text[], $6::text[],
              $7::text[], $8::double precision[], $9::text[], $10::text[], $11::text[]
            ) AS t(pos, worker_code, worker_name, labor_id, location, unit, hours, novelty, observation, attendance)
        `, [
          reportId,
          expandedRows.map((_, position) => position),
          expandedRows.map((detail) => detail.worker_code),
          expandedRows.map((detail) => detail.worker_name),
          expandedRows.map((detail) => detail.labor_id),
          expandedRows.map((detail) => detail.location),
          expandedRows.map((detail) => detail.unit),
          expandedRows.map((detail) => (detail.attendance === "AUSENTE" ? detail.hours : null)),
          expandedRows.map((detail) => detail.novelty),
          expandedRows.map((detail) => detail.observation),
          expandedRows.map((detail) => detail.attendance)
        ]);
      } else {
        await client.query(`
          UPDATE report_details
             SET quantity = 0,
                 hours = CASE WHEN attendance = 'AUSENTE' THEN hours ELSE NULL END
           WHERE report_id = $1
        `, [reportId]);
      }
    }
  });
  return readReportById(pool, user, reportId);
}

async function deleteDraftReport(pool, user, reportId) {
  const result = await pool.query(`
    DELETE FROM reports
    WHERE id = $1 AND user_id = $2 AND status = 'BORRADOR'
  `, [reportId, user.id]);
  if (result.rowCount > 0) return { ok: true };

  const existsResult = await pool.query(
    "SELECT status FROM reports WHERE id = $1 AND user_id = $2",
    [reportId, user.id]
  );
  const exists = existsResult.rows[0];
  if (exists?.status === "ENVIADO") {
    throw httpError(409, "Los reportes enviados no se pueden eliminar.");
  }
  throw httpError(404, "No se encontró el borrador.");
}

async function readExportCatalogs(pool, farm) {
  const [workersRes, farmsRes, adminsRes, coordinatorsRes] = await Promise.all([
    pool.query(
      "SELECT code, name, farm FROM workers WHERE farm = $1 ORDER BY code ASC",
      [farm]
    ),
    pool.query(
      'SELECT name, external_code AS "externalCode" FROM farms WHERE is_active = TRUE ORDER BY name ASC'
    ),
    pool.query(
      "SELECT name FROM users WHERE role IN ('FARM_ADMIN', 'ADMIN') AND (farm = $1 OR farm IS NULL) ORDER BY name ASC",
      [farm]
    ),
    pool.query(`
      SELECT DISTINCT u.name
        FROM users u
        LEFT JOIN coordinator_farms cf ON cf.user_id = u.id
       WHERE u.role = 'COORDINATOR' AND (u.farm = $1 OR cf.farm = $1)
       ORDER BY u.name ASC
    `, [farm])
  ]);
  return {
    workers: workersRes.rows,
    farms: farmsRes.rows,
    admins: adminsRes.rows,
    coordinators: coordinatorsRes.rows
  };
}

async function sendWorkbookResponse(pool, response, report) {
  const [labors, settingsRes, catalogs] = await Promise.all([
    readLaborCatalog(pool, null, report.farm, { includePayroll: true, includeInactive: true }),
    pool.query(
      'SELECT farm, external_code AS "externalCode", document_code AS "documentCode" FROM farm_settings WHERE farm = $1',
      [report.farm]
    ),
    readExportCatalogs(pool, report.farm)
  ]);
  const farmSettings = settingsRes.rows[0] || null;
  const workbook = await buildRdtWorkbook(report, { labors, farmSettings, ...catalogs });
  const farmName = report.farm.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_-]/g, "_");
  const fileName = `RDT_${farmName}_${report.date.replaceAll("-", "")}.xlsx`;
  response.writeHead(200, {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="${fileName}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  return response.end(workbook);
}

module.exports = {
  REPORT_COLUMNS,
  REPORT_DETAIL_COLUMNS,
  deleteDraftReport,
  readExportCatalogs,
  readReportById,
  readReportByIdUnscoped,
  readReports,
  readWorkerRoster,
  saveReport,
  sendWorkbookResponse,
  transitionReportWorkflow
};
