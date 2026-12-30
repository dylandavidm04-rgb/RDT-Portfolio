"use strict";

const crypto = require("node:crypto");
const {
  ABSENCE_NOVELTIES,
  FARM_CODES,
  FARM_COMPANIES,
  LABORS: STATIC_LABORS,
  NOVELTIES
} = require("../../assets/js/domain-catalog");
const { withTransaction } = require("../db/transaction");
const {
  assertCanSend,
  assertWorkerHoursAndAttendance
} = require("../domain/validations");
const { httpError } = require("../http/helpers");
const { readLaborCatalog, validateLaborPayload } = require("./labors");
const { REPORT_COLUMNS, REPORT_DETAIL_COLUMNS, readExportCatalogs } = require("./reports");

const VALID_NOVELTIES = new Set(NOVELTIES.map((item) => item.value));
const ABSENCE_SET = new Set(ABSENCE_NOVELTIES);
const MAX_UNIT_VALUE = 99999999.9999;
const STATIC_SAP_BY_ID = new Map(
  STATIC_LABORS.filter((item) => item.sapCode).map((item) => [item.id, item.sapCode])
);

function parseOptionalNonNegNumber(value, fieldLabel, { max = Infinity } = {}) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > max) {
    throw httpError(400, `${fieldLabel} debe ser un número válido entre 0 y ${max === Infinity ? "∞" : max}.`);
  }
  return Math.round(num * 10000) / 10000;
}

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

async function readFarmSettings(pool, farm) {
  const result = await pool.query(`
    SELECT farm, external_code AS "externalCode", document_code AS "documentCode", updated_at AS "updatedAt"
      FROM farm_settings
     WHERE farm = $1
  `, [farm]);
  if (result.rows[0]) return result.rows[0];
  return {
    farm,
    externalCode: FARM_CODES[farm] || "",
    documentCode: 19,
    updatedAt: null
  };
}

async function updateFarmSettings(pool, farm, body) {
  const externalCode = typeof body.externalCode === "string" ? body.externalCode.trim() : "";
  if (externalCode.length > 20) {
    throw httpError(400, "El código externo de la finca no puede superar 20 caracteres.");
  }
  const rawDoc = body.documentCode === undefined || body.documentCode === null || body.documentCode === ""
    ? 19
    : Number(body.documentCode);
  if (!Number.isInteger(rawDoc) || rawDoc < 1 || rawDoc > 999999) {
    throw httpError(400, "El código de documento debe ser un entero positivo.");
  }
  const now = new Date().toISOString();
  return withTransaction(pool, async (client) => {
    const result = await client.query(`
      INSERT INTO farm_settings (farm, external_code, document_code, updated_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (farm) DO UPDATE SET
        external_code = EXCLUDED.external_code,
        document_code = EXCLUDED.document_code,
        updated_at = EXCLUDED.updated_at
      RETURNING farm, external_code AS "externalCode", document_code AS "documentCode", updated_at AS "updatedAt"
    `, [farm, externalCode, rawDoc, now]);
    await client.query(
      "UPDATE farms SET external_code = $1, document_code = $2 WHERE name = $3",
      [externalCode, rawDoc, farm]
    );
    return result.rows[0];
  });
}

async function readPayrollCatalog(pool, farm) {
  const [farmSettings, labors, globalCodesRes, usageRes] = await Promise.all([
    readFarmSettings(pool, farm),
    readLaborCatalog(pool, null, farm, { includeScope: true, includePayroll: true }),
    pool.query("SELECT LOWER(code) AS code FROM labors WHERE farm IS NULL"),
    pool.query(`
      SELECT LOWER(d.labor_id) AS code,
             COUNT(DISTINCT r.id)::int AS "reportCount",
             BOOL_OR(r.status = 'EN_JORNADA') AS "inActiveWorkday"
        FROM report_details d
        JOIN reports r ON r.id = d.report_id
       WHERE r.farm = $1
       GROUP BY LOWER(d.labor_id)
    `, [farm])
  ]);
  const globalCodes = new Set(globalCodesRes.rows.map((row) => row.code));
  const usageByCode = new Map(usageRes.rows.map((row) => [row.code, row]));
  const enrichedLabors = labors.map((labor) => {
    const key = String(labor.id || "").toLowerCase();
    const usage = usageByCode.get(key);
    return {
      ...labor,
      hasGlobal: globalCodes.has(key),
      associatedReportsCount: usage ? Number(usage.reportCount) || 0 : 0,
      inActiveWorkday: Boolean(usage?.inActiveWorkday)
    };
  });
  return { farm, farmSettings, labors: enrichedLabors };
}

async function createFarmLaborForPayroll(pool, farm, body) {
  const payload = body && typeof body === "object" ? body : {};
  const requestedFarm = typeof payload.farm === "string" && payload.farm.trim() ? payload.farm.trim() : null;
  if (requestedFarm && requestedFarm !== farm) {
    throw httpError(403, "No tienes permiso para crear labores en otra finca.");
  }
  const parsed = validateLaborPayload(payload, { requireCode: true });
  if (parsed.error) {
    throw httpError(400, parsed.error);
  }
  const { code, name, unit, process, coordinatorType } = parsed;
  const externalCode = typeof payload.externalCode === "string" ? payload.externalCode.trim() : "";
  if (externalCode.length > 30) {
    throw httpError(400, "El código externo de la labor no puede superar 30 caracteres.");
  }
  const unitValue = parseOptionalNonNegNumber(payload.unitValue, "El valor por unidad", { max: MAX_UNIT_VALUE });
  const surchargePct = parseOptionalNonNegNumber(payload.surchargePct, "El porcentaje de recargo", { max: 500 });

  return withTransaction(pool, async (client) => {
    const activeCatalog = await readLaborCatalog(client, null, farm);
    if (activeCatalog.some((item) => item.id.toLowerCase() === code)) {
      throw httpError(409, `El código de labor ${code} ya está registrado en ${farm}.`);
    }
    const result = await client.query(`
      INSERT INTO labors (
        code, name, unit, process, coordinator_type, farm, is_active,
        external_code, unit_value, surcharge_pct
      )
      VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8, $9)
      ON CONFLICT ((COALESCE(farm, '__GLOBAL__')), LOWER(code)) DO UPDATE SET
        name = EXCLUDED.name,
        unit = EXCLUDED.unit,
        process = EXCLUDED.process,
        coordinator_type = EXCLUDED.coordinator_type,
        is_active = TRUE,
        external_code = EXCLUDED.external_code,
        unit_value = EXCLUDED.unit_value,
        surcharge_pct = EXCLUDED.surcharge_pct
      RETURNING code AS id, name, unit, process, coordinator_type AS "coordinatorType",
                farm, (farm IS NOT NULL) AS "isCustom",
                external_code AS "externalCode",
                unit_value::double precision AS "unitValue",
                surcharge_pct::double precision AS "surchargePct"
    `, [
      code,
      name,
      unit,
      process,
      coordinatorType,
      farm,
      externalCode,
      unitValue,
      surchargePct
    ]);
    return result.rows[0];
  });
}

async function deleteFarmLaborForPayroll(pool, farm, code) {
  const cleanCode = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (!cleanCode) {
    throw httpError(400, "Código de labor no válido.");
  }
  return withTransaction(pool, async (client) => {
    const activeCatalog = await readLaborCatalog(client, null, farm, {
      includeScope: true,
      includePayroll: true
    });
    const existing = activeCatalog.find((item) => item.id.toLowerCase() === cleanCode);
    if (!existing) {
      throw httpError(404, "No se encontró la labor en el catálogo de tu finca.");
    }

    const activeWorkdayRes = await client.query(`
      SELECT 1
        FROM report_details d
        JOIN reports r ON r.id = d.report_id
       WHERE r.farm = $1
         AND r.status = 'EN_JORNADA'
         AND LOWER(d.labor_id) = LOWER($2)
       LIMIT 1
    `, [farm, existing.id]);
    if (activeWorkdayRes.rowCount > 0) {
      throw httpError(409, "No se puede eliminar una labor en uso en una jornada activa (En jornada).");
    }

    const [reportsRes, globalRes] = await Promise.all([
      client.query(`
        SELECT COUNT(DISTINCT r.id)::int AS report_count
          FROM report_details d
          JOIN reports r ON r.id = d.report_id
         WHERE r.farm = $1
           AND LOWER(d.labor_id) = LOWER($2)
      `, [farm, existing.id]),
      client.query(
        "SELECT id FROM labors WHERE farm IS NULL AND LOWER(code) = LOWER($1) LIMIT 1",
        [existing.id]
      )
    ]);
    const reportCount = Number(reportsRes.rows[0]?.report_count) || 0;
    const isGlobal = globalRes.rowCount > 0;

    if (isGlobal || reportCount > 0) {
      await client.query(`
        INSERT INTO labors (
          code, name, unit, process, coordinator_type, farm, is_active,
          external_code, unit_value, surcharge_pct
        )
        VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, $8, $9)
        ON CONFLICT ((COALESCE(farm, '__GLOBAL__')), LOWER(code)) DO UPDATE
          SET is_active = FALSE
      `, [
        existing.id,
        existing.name,
        existing.unit,
        existing.process,
        existing.coordinatorType,
        farm,
        existing.externalCode || "",
        existing.unitValue ?? null,
        existing.surchargePct ?? null
      ]);
      const message = reportCount > 0
        ? `La labor "${existing.name}" tiene ${reportCount} ${reportCount === 1 ? "reporte asociado" : "reportes asociados"} y fue desactivada para ${farm} para preservar el historial.`
        : `La labor "${existing.name}" fue desactivada del catálogo de ${farm}.`;
      return {
        ok: true,
        action: "deactivated",
        deleted: false,
        deactivated: true,
        associatedReportsCount: reportCount,
        labor: existing,
        message
      };
    }

    const deleted = await client.query(`
      DELETE FROM labors
       WHERE farm = $1 AND LOWER(code) = LOWER($2)
      RETURNING code AS id, name, unit, process, coordinator_type AS "coordinatorType"
    `, [farm, existing.id]);
    if (deleted.rowCount === 0) {
      throw httpError(404, "No se encontró la labor en el catálogo de tu finca.");
    }
    return {
      ok: true,
      action: "deleted",
      deleted: true,
      deactivated: false,
      associatedReportsCount: 0,
      labor: deleted.rows[0],
      message: `La labor "${existing.name}" fue eliminada definitivamente del catálogo de ${farm}.`
    };
  });
}

async function updateFarmLaborForPayroll(pool, farm, code, body) {
  const payload = body && typeof body === "object" ? body : {};
  const requestedFarm = typeof payload.farm === "string" && payload.farm.trim() ? payload.farm.trim() : null;
  if (requestedFarm && requestedFarm !== farm) {
    throw httpError(403, "No tienes permiso para editar labores de otra finca.");
  }
  const cleanCode = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (!cleanCode) {
    throw httpError(400, "Código de labor no válido.");
  }

  const hasMetadataFields = ["name", "unit", "coordinatorType", "section", "process"].some(
    (key) => Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined
  );

  const hasExternalCode = Object.prototype.hasOwnProperty.call(payload, "externalCode")
    && payload.externalCode !== undefined;
  let parsedExternalCode = "";
  if (hasExternalCode) {
    if (payload.externalCode === null) {
      parsedExternalCode = "";
    } else if (typeof payload.externalCode === "string") {
      parsedExternalCode = payload.externalCode.trim();
    } else {
      throw httpError(400, "El código externo de la labor no puede superar 30 caracteres.");
    }
    if (parsedExternalCode.length > 30) {
      throw httpError(400, "El código externo de la labor no puede superar 30 caracteres.");
    }
  }

  const hasUnitValue = Object.prototype.hasOwnProperty.call(payload, "unitValue")
    && payload.unitValue !== undefined;
  const parsedUnitValue = hasUnitValue
    ? parseOptionalNonNegNumber(payload.unitValue, "El valor por unidad", { max: MAX_UNIT_VALUE })
    : null;

  const hasSurchargePct = Object.prototype.hasOwnProperty.call(payload, "surchargePct")
    && payload.surchargePct !== undefined;
  const parsedSurchargePct = hasSurchargePct
    ? parseOptionalNonNegNumber(payload.surchargePct, "El porcentaje de recargo", { max: 500 })
    : null;

  return withTransaction(pool, async (client) => {
    const existingRes = await client.query(`
      SELECT code, name, unit, process, coordinator_type, is_active,
             external_code, unit_value::double precision AS unit_value, surcharge_pct::double precision AS surcharge_pct
        FROM labors
       WHERE LOWER(code) = LOWER($1) AND (farm = $2 OR farm IS NULL)
       ORDER BY (farm IS NULL) ASC
       LIMIT 1
       FOR UPDATE
    `, [cleanCode, farm]);
    const base = existingRes.rows[0];
    if (!base || base.is_active === false) {
      throw httpError(404, "No se encontró la labor en el catálogo.");
    }

    let nextName = base.name;
    let nextUnit = base.unit;
    let nextProcess = base.process;
    let nextCoordinatorType = base.coordinator_type;

    if (hasMetadataFields) {
      const parsed = validateLaborPayload(payload, {
        requireCode: false,
        overrideCode: String(base.code || "").trim().toLowerCase()
      });
      if (parsed.error) {
        throw httpError(400, parsed.error);
      }
      nextName = parsed.name;
      nextUnit = parsed.unit;
      nextProcess = parsed.process;
      nextCoordinatorType = parsed.coordinatorType;

      const currentCoordinatorType = base.coordinator_type || null;
      if (base.unit !== nextUnit || currentCoordinatorType !== nextCoordinatorType) {
        const activeWorkdayRes = await client.query(`
          SELECT 1
            FROM report_details d
            JOIN reports r ON r.id = d.report_id
           WHERE r.farm = $1
             AND r.status = 'EN_JORNADA'
             AND LOWER(d.labor_id) = LOWER($2)
           LIMIT 1
        `, [farm, base.code]);
        if (activeWorkdayRes.rowCount > 0) {
          throw httpError(409, "No se puede cambiar la unidad o sección de una labor en uso en una jornada activa.");
        }
      }
    }

    const nextExternalCode = hasExternalCode ? parsedExternalCode : (base.external_code || "");
    const nextUnitValue = hasUnitValue ? parsedUnitValue : (base.unit_value ?? null);
    const nextSurchargePct = hasSurchargePct ? parsedSurchargePct : (base.surcharge_pct ?? null);

    const result = await client.query(`
      INSERT INTO labors (
        code, name, unit, process, coordinator_type, farm, is_active,
        external_code, unit_value, surcharge_pct
      )
      VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8, $9)
      ON CONFLICT ((COALESCE(farm, '__GLOBAL__')), LOWER(code)) DO UPDATE SET
        name = EXCLUDED.name,
        unit = EXCLUDED.unit,
        process = EXCLUDED.process,
        coordinator_type = EXCLUDED.coordinator_type,
        is_active = TRUE,
        external_code = EXCLUDED.external_code,
        unit_value = EXCLUDED.unit_value,
        surcharge_pct = EXCLUDED.surcharge_pct
      RETURNING code AS id, name, unit, process, coordinator_type AS "coordinatorType",
                farm, (farm IS NOT NULL) AS "isCustom",
                external_code AS "externalCode",
                unit_value::double precision AS "unitValue",
                surcharge_pct::double precision AS "surchargePct"
    `, [
      base.code,
      nextName,
      nextUnit,
      nextProcess,
      nextCoordinatorType,
      farm,
      nextExternalCode,
      nextUnitValue,
      nextSurchargePct
    ]);
    return result.rows[0];
  });
}

const upsertFarmLaborPayrollConfig = updateFarmLaborForPayroll;

function buildEffectiveLaborMap(labors) {
  return new Map((labors || []).map((labor) => [labor.id, labor]));
}

function computeDetailPayroll(detail, laborMap) {
  const labor = laborMap.get(detail.laborId);
  const qty = Number(detail.quantity) || 0;
  const effectiveUnitValue = detail.unitValue !== null && detail.unitValue !== undefined
    ? Number(detail.unitValue)
    : (labor?.unitValue !== null && labor?.unitValue !== undefined ? Number(labor.unitValue) : null);
  const effectiveSurcharge = detail.surchargePct !== null && detail.surchargePct !== undefined
    ? Number(detail.surchargePct)
    : (labor?.surchargePct !== null && labor?.surchargePct !== undefined ? Number(labor.surchargePct) : 0);
  const effectiveExternalCode = detail.externalLaborCode
    || labor?.externalCode
    || STATIC_SAP_BY_ID.get(detail.laborId)
    || "";
  const amount = effectiveUnitValue !== null
    ? Math.round(qty * effectiveUnitValue * (1 + (effectiveSurcharge || 0) / 100) * 100) / 100
    : null;
  return {
    effectiveUnitValue,
    effectiveSurcharge,
    effectiveExternalCode,
    amount
  };
}

async function listPayrollReports(pool, farm, { startDate, endDate, coordinatorType, payrollStatus } = {}) {
  const params = [farm];
  const conditions = ["r.farm = $1", "r.status = 'ENVIADO'"];
  if (isIsoDate(startDate)) {
    params.push(startDate);
    conditions.push(`r.date >= $${params.length}`);
  }
  if (isIsoDate(endDate)) {
    params.push(endDate);
    conditions.push(`r.date <= $${params.length}`);
  }
  if (coordinatorType === "Campo" || coordinatorType === "Empacadora") {
    params.push(coordinatorType);
    conditions.push(`r.coordinator_type = $${params.length}`);
  }
  if (["PENDIENTE", "REVISADO", "LIQUIDADO"].includes(payrollStatus)) {
    params.push(payrollStatus);
    conditions.push(`r.payroll_status = $${params.length}`);
  }

  const [reportsRes, labors] = await Promise.all([
    pool.query(`
      SELECT ${REPORT_COLUMNS}
        FROM reports r
       WHERE ${conditions.join(" AND ")}
       ORDER BY r.date DESC, r.coordinator_type ASC, r.updated_at DESC
       LIMIT 200
    `, params),
    readLaborCatalog(pool, null, farm, { includePayroll: true, includeInactive: true })
  ]);
  const reports = reportsRes.rows;
  if (reports.length === 0) return { reports: [], daySections: {} };

  const reportIds = reports.map((r) => r.id);
  const distinctDates = Array.from(new Set(reports.map((r) => r.date)));
  const [detailsRes, daySectionsRes] = await Promise.all([
    pool.query(`
      SELECT ${REPORT_DETAIL_COLUMNS}
        FROM report_details
       WHERE report_id = ANY($1::text[])
       ORDER BY position
    `, [reportIds]),
    pool.query(`
      SELECT date, ARRAY_AGG(DISTINCT coordinator_type ORDER BY coordinator_type) AS sections
        FROM reports
       WHERE farm = $1 AND status = 'ENVIADO' AND date = ANY($2::text[])
       GROUP BY date
    `, [farm, distinctDates])
  ]);
  const daySections = Object.fromEntries(
    daySectionsRes.rows.map((row) => [row.date, Array.isArray(row.sections) ? row.sections : []])
  );

  const laborMap = buildEffectiveLaborMap(labors);
  const statsByReport = new Map(reportIds.map((id) => [id, {
    detailCount: 0,
    workers: new Set(),
    totalHours: 0,
    totalUnits: 0,
    totalAmount: 0,
    missingRatesCount: 0,
    missingCodesCount: 0
  }]));

  for (const d of detailsRes.rows) {
    const st = statsByReport.get(d.report_id);
    if (!st) continue;
    st.detailCount += 1;
    st.workers.add(d.workerCode);
    st.totalHours += Number(d.hours) || 0;
    st.totalUnits += Number(d.quantity) || 0;
    const isAbsent = d.attendance === "AUSENTE" || ABSENCE_SET.has(d.novelty);
    const calc = computeDetailPayroll(d, laborMap);
    if (!isAbsent && calc.amount === null) st.missingRatesCount += 1;
    else if (calc.amount !== null) st.totalAmount += calc.amount;
    if (!calc.effectiveExternalCode) st.missingCodesCount += 1;
  }

  return {
    reports: reports.map((r) => {
      const st = statsByReport.get(r.id);
      return {
        ...r,
        detailCount: st.detailCount,
        workerCount: st.workers.size,
        totalHours: Math.round(st.totalHours * 100) / 100,
        totalUnits: Math.round(st.totalUnits * 100) / 100,
        totalAmount: Math.round(st.totalAmount * 100) / 100,
        missingRatesCount: st.missingRatesCount,
        missingCodesCount: st.missingCodesCount
      };
    }),
    daySections
  };
}

async function readPayrollDayReportsForExport(pool, farm, date) {
  const cleanDate = typeof date === "string" ? date.trim() : "";
  if (!isIsoDate(cleanDate)) {
    throw httpError(400, "Debes indicar una fecha válida en formato YYYY-MM-DD.");
  }

  const reportsRes = await pool.query(`
    SELECT ${REPORT_COLUMNS}
      FROM reports
     WHERE farm = $1 AND date = $2 AND status = 'ENVIADO'
     ORDER BY CASE WHEN coordinator_type = 'Campo' THEN 0
                   WHEN coordinator_type = 'Empacadora' THEN 1
                   ELSE 2 END ASC,
              updated_at ASC,
              id ASC
  `, [farm, cleanDate]);

  const reportRows = reportsRes.rows;
  if (reportRows.length === 0) {
    throw httpError(404, `No existen reportes enviados para ${farm} en la fecha ${cleanDate}.`);
  }

  const hasCampo = reportRows.some((r) => r.coordinatorType === "Campo");
  const hasEmpacadora = reportRows.some((r) => r.coordinatorType === "Empacadora");
  if (!hasCampo || !hasEmpacadora) {
    const missingSection = !hasCampo ? "Campo" : "Empacadora";
    throw httpError(
      409,
      `Falta el cierre de ${missingSection} para el ${cleanDate} en ${farm}. Ambas secciones (Campo y Empacadora) deben estar en estado Enviado para exportar el Excel del día.`
    );
  }

  const reportIds = reportRows.map((r) => r.id);
  const [detailsRes, farmSettings, labors, catalogs] = await Promise.all([
    pool.query(`
      SELECT ${REPORT_DETAIL_COLUMNS}
        FROM report_details
       WHERE report_id = ANY($1::text[])
       ORDER BY position ASC
    `, [reportIds]),
    readFarmSettings(pool, farm),
    readLaborCatalog(pool, null, farm, { includePayroll: true, includeInactive: true }),
    readExportCatalogs(pool, farm)
  ]);

  const detailsByReport = new Map(reportIds.map((id) => [id, []]));
  for (const detail of detailsRes.rows) {
    detailsByReport.get(detail.report_id)?.push(detail);
  }

  return {
    farm,
    date: cleanDate,
    reports: reportRows.map((report) => ({
      ...report,
      details: detailsByReport.get(report.id) || []
    })),
    farmSettings,
    labors,
    ...catalogs
  };
}

async function readPayrollReportDetail(pool, farm, reportId) {
  const reportRes = await pool.query(
    `SELECT ${REPORT_COLUMNS} FROM reports WHERE id = $1`,
    [reportId]
  );
  const report = reportRes.rows[0];
  if (!report || report.farm !== farm || report.status !== "ENVIADO") {
    throw httpError(404, "No se encontró el reporte enviado para tu finca.");
  }
  const [detailsRes, farmSettings, labors] = await Promise.all([
    pool.query(`SELECT ${REPORT_DETAIL_COLUMNS} FROM report_details WHERE report_id = $1 ORDER BY position`, [reportId]),
    readFarmSettings(pool, farm),
    readLaborCatalog(pool, null, farm, { includePayroll: true, includeInactive: true })
  ]);
  return {
    report: { ...report, details: detailsRes.rows },
    farmSettings,
    labors
  };
}

async function updatePayrollReport(pool, user, reportId, body) {
  const periodCode = typeof body.periodCode === "string" ? body.periodCode.trim() : "";
  if (periodCode.length > 30) {
    throw httpError(400, "El código de período no puede superar 30 caracteres.");
  }
  const payrollStatus = typeof body.payrollStatus === "string" ? body.payrollStatus.trim() : "REVISADO";
  if (!["PENDIENTE", "REVISADO", "LIQUIDADO"].includes(payrollStatus)) {
    throw httpError(400, "Estado de nómina no válido.");
  }
  const detailsInput = Array.isArray(body.details) ? body.details : [];

  await withTransaction(pool, async (client) => {
    const metaRes = await client.query(
      "SELECT farm FROM reports WHERE id = $1",
      [reportId]
    );
    const meta = metaRes.rows[0];
    if (!meta || meta.farm !== user.farm) {
      throw httpError(404, "No se encontró el reporte para tu finca.");
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [user.farm]);
    const reportRes = await client.query(
      "SELECT id, farm, date, status, payroll_status FROM reports WHERE id = $1 FOR UPDATE",
      [reportId]
    );
    const existing = reportRes.rows[0];
    if (!existing || existing.farm !== user.farm) {
      throw httpError(404, "No se encontró el reporte para tu finca.");
    }
    if (existing.status !== "ENVIADO") {
      throw httpError(409, "Solo se pueden revisar en nómina reportes en estado Enviado.");
    }

    const existingDetailsRes = await client.query(
      `SELECT id, worker_code AS "workerCode", location, quantity, hours, novelty, attendance
         FROM report_details
        WHERE report_id = $1
        ORDER BY position`,
      [reportId]
    );
    const mergedDetailsById = new Map(
      existingDetailsRes.rows.map((row) => [String(row.id), { ...row }])
    );
    const seenDetailIds = new Set();

    const sanitizedDetails = [];
    for (const item of detailsInput) {
      if (!item || typeof item !== "object") {
        throw httpError(400, "Uno de los detalles enviados no es válido.");
      }
      const detailId = String(item.id ?? "");
      if (!mergedDetailsById.has(detailId)) {
        throw httpError(400, "Uno de los detalles enviados no pertenece a este reporte.");
      }
      if (seenDetailIds.has(detailId)) {
        throw httpError(400, "No se permiten líneas de detalle duplicadas en la actualización del reporte.");
      }
      seenDetailIds.add(detailId);
      const quantity = Number(item.quantity);
      if (!Number.isFinite(quantity) || quantity < 0) {
        throw httpError(400, "La cantidad debe ser un número mayor o igual a 0.");
      }
      const hours = parseOptionalNonNegNumber(item.hours, "Las horas", { max: 24 });
      if (item.novelty !== undefined && item.novelty !== null && item.novelty !== ""
        && (typeof item.novelty !== "string" || !VALID_NOVELTIES.has(item.novelty))) {
        throw httpError(400, "La novedad indicada no es válida.");
      }
      const novelty = typeof item.novelty === "string" && VALID_NOVELTIES.has(item.novelty)
        ? item.novelty
        : "NINGUNA";
      const attendance = ABSENCE_SET.has(novelty) ? "AUSENTE" : "PRESENTE";
      if (attendance === "AUSENTE" && (quantity !== 0 || (hours !== null && hours !== 0))) {
        throw httpError(400, "Un trabajador ausente debe tener cantidad 0 y horas en 0.");
      }
      const observation = item.observation === undefined || item.observation === null
        ? null
        : (typeof item.observation === "string" ? item.observation.trim().slice(0, 250) : "");
      const unitValue = parseOptionalNonNegNumber(item.unitValue, "El valor por unidad", { max: MAX_UNIT_VALUE });
      const surchargePct = parseOptionalNonNegNumber(item.surchargePct, "El porcentaje de recargo", { max: 500 });
      const externalLaborCode = typeof item.externalLaborCode === "string"
        ? item.externalLaborCode.trim().slice(0, 30)
        : "";
      const existingDetail = mergedDetailsById.get(detailId);
      mergedDetailsById.set(detailId, {
        ...existingDetail,
        quantity,
        hours,
        novelty,
        attendance
      });
      sanitizedDetails.push([quantity, hours, novelty, attendance, observation, unitValue, surchargePct, externalLaborCode, detailId, reportId]);
    }

    if (detailsInput.length > 0) {
      const mergedDetails = Array.from(mergedDetailsById.values());
      assertWorkerHoursAndAttendance(mergedDetails, existing.date, { allowPending: false });
      assertCanSend(mergedDetails);
    }

    if (existing.payroll_status === "LIQUIDADO") {
      throw httpError(409, "Este reporte ya está liquidado. Reabre el período correspondiente antes de modificarlo.");
    }
    const closedPeriodRes = await client.query(`
      SELECT period_code
        FROM payroll_periods
       WHERE farm = $1
         AND status = 'CERRADO'
         AND start_date <= $2
         AND end_date >= $2
       LIMIT 1
    `, [user.farm, existing.date]);
    if (closedPeriodRes.rowCount > 0) {
      throw httpError(409, `La fecha del reporte pertenece al período cerrado ${closedPeriodRes.rows[0].period_code}. Reábrelo antes de editar.`);
    }

    for (const params of sanitizedDetails) {
      await client.query(`
        UPDATE report_details
           SET quantity = $1,
               hours = $2,
               novelty = $3,
               attendance = $4,
               observation = COALESCE($5, observation),
               unit_value = $6,
               surcharge_pct = $7,
               external_labor_code = $8
         WHERE id = $9 AND report_id = $10
      `, params);
    }

    const now = new Date().toISOString();
    await client.query(`
      UPDATE reports
         SET period_code = $1,
             payroll_status = $2,
             payroll_reviewed_by = $3,
             payroll_reviewed_at = $4,
             updated_at = $4
       WHERE id = $5
    `, [periodCode, payrollStatus, user.id, now, reportId]);
  });

  return readPayrollReportDetail(pool, user.farm, reportId);
}

async function listPayrollPeriods(pool, farm) {
  const result = await pool.query(`
    SELECT id, farm, period_code AS "periodCode", start_date AS "startDate",
           end_date AS "endDate", status, created_at AS "createdAt", closed_at AS "closedAt"
      FROM payroll_periods
     WHERE farm = $1
     ORDER BY start_date DESC, created_at DESC
  `, [farm]);
  return { periods: result.rows };
}

async function createPayrollPeriod(pool, user, body) {
  const periodCode = typeof body.periodCode === "string" ? body.periodCode.trim() : "";
  const startDate = typeof body.startDate === "string" ? body.startDate.trim() : "";
  const endDate = typeof body.endDate === "string" ? body.endDate.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,30}$/.test(periodCode)) {
    throw httpError(400, "El código de período debe tener entre 1 y 30 caracteres alfanuméricos.");
  }
  if (!isIsoDate(startDate) || !isIsoDate(endDate) || startDate > endDate) {
    throw httpError(400, "El rango de fechas del período no es válido.");
  }
  const id = `period-${crypto.randomUUID()}`;
  try {
    return await withTransaction(pool, async (client) => {
      const overlapRes = await client.query(`
        SELECT period_code, start_date, end_date
          FROM payroll_periods
         WHERE farm = $1
           AND start_date <= $3
           AND end_date >= $2
         LIMIT 1
      `, [user.farm, startDate, endDate]);
      if (overlapRes.rowCount > 0) {
        const conflict = overlapRes.rows[0];
        throw httpError(
          409,
          `El rango se solapa con el período existente ${conflict.period_code} (${conflict.start_date} al ${conflict.end_date}).`
        );
      }
      const result = await client.query(`
        INSERT INTO payroll_periods (id, farm, period_code, start_date, end_date, status, created_by)
        VALUES ($1, $2, $3, $4, $5, 'ABIERTO', $6)
        RETURNING id, farm, period_code AS "periodCode", start_date AS "startDate",
                  end_date AS "endDate", status, created_at AS "createdAt", closed_at AS "closedAt"
      `, [id, user.farm, periodCode, startDate, endDate, user.id]);
      return result.rows[0];
    });
  } catch (error) {
    if (error.code === "23505") {
      throw httpError(409, `Ya existe un período con el código ${periodCode} en ${user.farm}.`);
    }
    if (error.code === "23P01") {
      throw httpError(409, `El rango se solapa con otro período existente en ${user.farm}.`);
    }
    throw error;
  }
}

async function updatePayrollPeriod(pool, user, periodId, body) {
  const status = typeof body.status === "string" ? body.status.trim() : "";
  if (!["ABIERTO", "CERRADO"].includes(status)) {
    throw httpError(400, "Estado de período no válido.");
  }
  return withTransaction(pool, async (client) => {
    const metaRes = await client.query(
      "SELECT farm FROM payroll_periods WHERE id = $1",
      [periodId]
    );
    const meta = metaRes.rows[0];
    if (!meta || meta.farm !== user.farm) {
      throw httpError(404, "No se encontró el período de nómina.");
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [user.farm]);
    const existingRes = await client.query(
      "SELECT id, farm, period_code, start_date, end_date FROM payroll_periods WHERE id = $1 FOR UPDATE",
      [periodId]
    );
    const existing = existingRes.rows[0];
    if (!existing || existing.farm !== user.farm) {
      throw httpError(404, "No se encontró el período de nómina.");
    }
    const closedAt = status === "CERRADO" ? new Date().toISOString() : null;
    const updatedRes = await client.query(`
      UPDATE payroll_periods
         SET status = $1, closed_at = $2
       WHERE id = $3
       RETURNING id, farm, period_code AS "periodCode", start_date AS "startDate",
                 end_date AS "endDate", status, created_at AS "createdAt", closed_at AS "closedAt"
    `, [status, closedAt, periodId]);

    if (status === "CERRADO") {
      const lockedReportsRes = await client.query(`
        SELECT id
          FROM reports
         WHERE farm = $1
           AND status = 'ENVIADO'
           AND date >= $2
           AND date <= $3
         ORDER BY id
         FOR UPDATE
      `, [user.farm, existing.start_date, existing.end_date]);
      const lockedReportIds = lockedReportsRes.rows.map((row) => row.id);
      if (lockedReportIds.length > 0) {
        const labors = await readLaborCatalog(client, null, user.farm, { includePayroll: true, includeInactive: true });
        const detailsToFreezeRes = await client.query(`
          SELECT d.id, d.labor_id AS "laborId", d.quantity, d.attendance, d.novelty,
                 d.unit_value AS "unitValue", d.surcharge_pct AS "surchargePct",
                 d.external_labor_code AS "externalLaborCode"
            FROM report_details d
           WHERE d.report_id = ANY($1::text[])
        `, [lockedReportIds]);
        const laborMap = buildEffectiveLaborMap(labors);
        const detailIds = [];
        const unitValues = [];
        const surchargePcts = [];
        const externalCodes = [];
        let missingRates = 0;
        for (const detail of detailsToFreezeRes.rows) {
          const isAbsent = detail.attendance === "AUSENTE" || ABSENCE_SET.has(detail.novelty);
          const calc = computeDetailPayroll(detail, laborMap);
          if (!isAbsent && calc.effectiveUnitValue === null) {
            missingRates += 1;
          }
          detailIds.push(detail.id);
          unitValues.push(calc.effectiveUnitValue);
          surchargePcts.push(calc.effectiveSurcharge);
          externalCodes.push(calc.effectiveExternalCode);
        }
        if (missingRates > 0) {
          throw httpError(
            409,
            `No se puede cerrar el período: hay ${missingRates} ${missingRates === 1 ? "tarea presente sin tarifa asignada" : "tareas presentes sin tarifa asignada"}.`
          );
        }
        if (detailIds.length > 0) {
          await client.query(`
            UPDATE report_details AS d
               SET unit_value = t.unit_value,
                   surcharge_pct = t.surcharge_pct,
                   external_labor_code = t.external_labor_code
              FROM UNNEST(
                $1::bigint[],
                $2::numeric(12, 4)[],
                $3::numeric(12, 4)[],
                $4::text[]
              ) AS t(id, unit_value, surcharge_pct, external_labor_code)
             WHERE d.id = t.id
          `, [detailIds, unitValues, surchargePcts, externalCodes]);
        }
        await client.query(`
          UPDATE reports
             SET period_code = CASE WHEN period_code = '' THEN $1 ELSE period_code END,
                 payroll_status = 'LIQUIDADO',
                 payroll_reviewed_by = COALESCE(payroll_reviewed_by, $2),
                 payroll_reviewed_at = COALESCE(payroll_reviewed_at, $3)
           WHERE id = ANY($4::text[])
        `, [existing.period_code, user.id, closedAt, lockedReportIds]);
      }
    } else {
      await client.query(`
        UPDATE reports
           SET payroll_status = 'REVISADO'
         WHERE farm = $1
           AND status = 'ENVIADO'
           AND payroll_status = 'LIQUIDADO'
           AND date >= $2
           AND date <= $3
      `, [user.farm, existing.start_date, existing.end_date]);
    }
    return updatedRes.rows[0];
  });
}

async function deletePayrollPeriod(pool, farm, periodId) {
  return withTransaction(pool, async (client) => {
    const existingRes = await client.query(
      "SELECT id, status FROM payroll_periods WHERE id = $1 AND farm = $2 FOR UPDATE",
      [periodId, farm]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw httpError(404, "No se encontró el período de nómina.");
    }
    if (existing.status === "CERRADO") {
      throw httpError(409, "No se puede eliminar un período cerrado. Reábrelo primero si necesitas eliminarlo.");
    }
    await client.query("DELETE FROM payroll_periods WHERE id = $1 AND farm = $2", [periodId, farm]);
    return { ok: true, id: periodId };
  });
}

async function buildConsolidatedPayrollData(pool, farm, { periodId, startDate, endDate, coordinatorType } = {}) {
  let period = null;
  let effectiveStart = isIsoDate(startDate) ? startDate : "";
  let effectiveEnd = isIsoDate(endDate) ? endDate : "";

  if (periodId) {
    const periodRes = await pool.query(`
      SELECT id, farm, period_code AS "periodCode", start_date AS "startDate",
             end_date AS "endDate", status, closed_at AS "closedAt"
        FROM payroll_periods
       WHERE id = $1 AND farm = $2
    `, [periodId, farm]);
    period = periodRes.rows[0];
    if (!period) {
      throw httpError(404, "No se encontró el período seleccionado.");
    }
    effectiveStart = period.startDate;
    effectiveEnd = period.endDate;
  }

  if (!effectiveStart || !effectiveEnd || effectiveStart > effectiveEnd) {
    throw httpError(400, "Debes indicar un período o un rango de fechas válido.");
  }

  const params = [farm, effectiveStart, effectiveEnd];
  let typeClause = "";
  if (coordinatorType === "Campo" || coordinatorType === "Empacadora") {
    params.push(coordinatorType);
    typeClause = `AND coordinator_type = $${params.length}`;
  }

  const [reportsRes, farmSettings, labors] = await Promise.all([
    pool.query(`
      SELECT ${REPORT_COLUMNS}
        FROM reports
       WHERE farm = $1 AND status = 'ENVIADO' AND date >= $2 AND date <= $3 ${typeClause}
       ORDER BY date ASC, coordinator_type ASC
    `, params),
    readFarmSettings(pool, farm),
    readLaborCatalog(pool, null, farm, { includePayroll: true, includeInactive: true })
  ]);

  const reportRows = reportsRes.rows;
  const reportIds = reportRows.map((r) => r.id);
  const detailsByReport = new Map(reportIds.map((id) => [id, []]));

  if (reportIds.length > 0) {
    const detailsRes = await pool.query(`
      SELECT ${REPORT_DETAIL_COLUMNS}
        FROM report_details
       WHERE report_id = ANY($1::text[])
       ORDER BY position
    `, [reportIds]);
    for (const d of detailsRes.rows) {
      detailsByReport.get(d.report_id)?.push(d);
    }
  }

  const laborMap = buildEffectiveLaborMap(labors);
  const workersMap = new Map();
  const laborsMap = new Map();
  let totalHours = 0;
  let totalUnits = 0;
  let totalAmount = 0;
  let missingRatesCount = 0;

  const reports = reportRows.map((r) => {
    const details = detailsByReport.get(r.id) || [];
    for (const d of details) {
      const qty = Number(d.quantity) || 0;
      const hrs = Number(d.hours) || 0;
      const isAbsent = d.attendance === "AUSENTE" || ABSENCE_SET.has(d.novelty);
      const calc = computeDetailPayroll(d, laborMap);
      totalHours += hrs;
      totalUnits += qty;
      if (!isAbsent && calc.amount === null) missingRatesCount += 1;
      else if (calc.amount !== null) totalAmount += calc.amount;

      if (!workersMap.has(d.workerCode)) {
        workersMap.set(d.workerCode, {
          workerCode: d.workerCode,
          workerName: d.workerName,
          dates: new Set(),
          absentDates: new Set(),
          totalHours: 0,
          totalUnits: 0,
          totalAmount: 0
        });
      }
      const w = workersMap.get(d.workerCode);
      if (isAbsent) w.absentDates.add(r.date);
      else w.dates.add(r.date);
      w.totalHours += hrs;
      w.totalUnits += qty;
      if (calc.amount !== null) w.totalAmount += calc.amount;

      const laborInfo = laborMap.get(d.laborId);
      const laborKey = `${d.laborId}::${r.coordinatorType}`;
      if (!laborsMap.has(laborKey)) {
        laborsMap.set(laborKey, {
          laborId: d.laborId,
          externalCode: calc.effectiveExternalCode,
          laborName: laborInfo?.name || d.laborId,
          section: r.coordinatorType,
          unit: d.unit || laborInfo?.unit || "",
          totalUnits: 0,
          totalHours: 0,
          totalAmount: 0
        });
      }
      const l = laborsMap.get(laborKey);
      l.totalUnits += qty;
      l.totalHours += hrs;
      if (calc.amount !== null) l.totalAmount += calc.amount;
    }
    return { ...r, details };
  });

  const workers = Array.from(workersMap.values())
    .map((w) => ({
      workerCode: w.workerCode,
      workerName: w.workerName,
      daysWorked: w.dates.size,
      totalHours: Math.round(w.totalHours * 100) / 100,
      totalUnits: Math.round(w.totalUnits * 100) / 100,
      absences: w.absentDates.size,
      totalAmount: Math.round(w.totalAmount * 100) / 100
    }))
    .sort((a, b) => a.workerName.localeCompare(b.workerName));

  const laborSummary = Array.from(laborsMap.values())
    .map((l) => ({
      ...l,
      totalUnits: Math.round(l.totalUnits * 100) / 100,
      totalHours: Math.round(l.totalHours * 100) / 100,
      totalAmount: Math.round(l.totalAmount * 100) / 100
    }))
    .sort((a, b) => a.laborName.localeCompare(b.laborName));

  const farmRowRes = await pool.query("SELECT company FROM farms WHERE name = $1", [farm]);
  const resolvedCompany = farmRowRes.rows[0]?.company || FARM_COMPANIES[farm] || "";

  return {
    farm,
    company: resolvedCompany,
    period,
    periodCode: period?.periodCode || "",
    startDate: effectiveStart,
    endDate: effectiveEnd,
    farmSettings,
    summary: {
      reportsCount: reports.length,
      workersCount: workers.length,
      totalHours: Math.round(totalHours * 100) / 100,
      totalUnits: Math.round(totalUnits * 100) / 100,
      totalAmount: Math.round(totalAmount * 100) / 100,
      missingRatesCount
    },
    workers,
    labors: laborSummary,
    reports,
    catalogLabors: labors
  };
}

module.exports = {
  buildConsolidatedPayrollData,
  createFarmLaborForPayroll,
  createPayrollPeriod,
  deleteFarmLaborForPayroll,
  deletePayrollPeriod,
  listPayrollPeriods,
  listPayrollReports,
  readFarmSettings,
  readPayrollCatalog,
  readPayrollDayReportsForExport,
  readPayrollReportDetail,
  updateFarmLaborForPayroll,
  updateFarmSettings,
  updatePayrollPeriod,
  updatePayrollReport,
  upsertFarmLaborPayrollConfig
};
