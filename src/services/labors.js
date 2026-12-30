"use strict";

const { UNITS } = require("../domain/validations");

async function readLaborCatalog(
  pool,
  coordinatorType = null,
  farm = null,
  { includeScope = false, includeFarmCustom = false, includePayroll = false, includeInactive = false } = {}
) {
  const payrollSelect = includePayroll
    ? ', unit_value::double precision AS "unitValue", surcharge_pct::double precision AS "surchargePct"'
    : "";
  const payrollOuterSelect = includePayroll
    ? ', "unitValue", "surchargePct"'
    : "";
  const activeFilter = includeInactive ? "TRUE" : "is_active = TRUE";
  if (!farm && includeFarmCustom) {
    const result = await pool.query(`
      SELECT code AS id, name, unit, process, coordinator_type AS "coordinatorType",
             external_code AS "externalCode",
             farm, (farm IS NOT NULL) AS "isCustom"${payrollSelect}
        FROM labors
       WHERE ${activeFilter}
       ORDER BY process, name, (farm IS NOT NULL) ASC, farm ASC
    `);
    return result.rows;
  }
  const scopeSelect = includeScope ? ', farm, "isCustom"' : "";
  const params = [];
  let cteWhere = "farm IS NULL";
  if (typeof farm === "string" && farm.trim()) {
    params.push(farm.trim());
    cteWhere = `farm = $${params.length} OR farm IS NULL`;
  }
  const typeFilter = (coordinatorType === "Campo" || coordinatorType === "Empacadora")
    ? (() => {
      params.push(coordinatorType);
      const p = `$${params.length}`;
      return `AND ("coordinatorType" IS NULL OR "coordinatorType" = ${p})
              AND (${p} <> 'Empacadora' OR (LOWER(id) <> 'embolse' AND LOWER(TRIM(name)) <> 'embolse'))`;
    })()
    : "";
  const result = await pool.query(`
    SELECT id, name, unit, process, "coordinatorType", "externalCode"${payrollOuterSelect}${scopeSelect}
    FROM (
      SELECT DISTINCT ON (LOWER(code))
        code AS id, name, unit, process, coordinator_type AS "coordinatorType",
        external_code AS "externalCode", unit_value::double precision AS "unitValue", surcharge_pct::double precision AS "surchargePct",
        farm, (farm IS NOT NULL) AS "isCustom", is_active
      FROM labors
      WHERE ${cteWhere}
      ORDER BY LOWER(code), (farm IS NULL) ASC
    ) effective
    WHERE ${activeFilter}
    ${typeFilter}
    ORDER BY process, name
  `, params);
  return result.rows;
}

function validateLaborPayload(body, { requireCode = true, overrideCode = "" } = {}) {
  const code = requireCode
    ? (typeof body.code === "string" ? body.code.trim().toLowerCase() : "")
    : overrideCode;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const unit = body.unit;
  const process = typeof body.process === "string" && body.process.trim()
    ? body.process.trim()
    : "Personalizadas";
  const hasCoordinatorType = Object.prototype.hasOwnProperty.call(body, "coordinatorType")
    && body.coordinatorType !== undefined;
  const hasSection = Object.prototype.hasOwnProperty.call(body, "section")
    && body.section !== undefined;
  const rawType = hasCoordinatorType ? body.coordinatorType : (hasSection ? body.section : undefined);
  let coordinatorType = null;
  let validCoordinatorType = false;
  if (rawType === null) {
    coordinatorType = null;
    validCoordinatorType = true;
  } else if (typeof rawType === "string") {
    const trimmedType = rawType.trim();
    if (trimmedType === "Campo" || trimmedType === "Empacadora") {
      coordinatorType = trimmedType;
      validCoordinatorType = true;
    } else if (trimmedType.toUpperCase() === "AMBAS") {
      coordinatorType = null;
      validCoordinatorType = true;
    }
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(code)
    || !name || name.length > 120 || !UNITS.has(unit) || process.length > 80
    || !validCoordinatorType) {
    return { error: "Revisa código, nombre, unidad y sección (Campo, Empacadora o Ambas) de la labor." };
  }
  const normalizedName = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if ((code === "embolse" || normalizedName === "embolse") && coordinatorType !== "Campo") {
    return { error: 'La labor "Embolse" pertenece exclusivamente a la sección Campo.' };
  }
  const hasExternalCode = Object.prototype.hasOwnProperty.call(body, "externalCode")
    && body.externalCode !== undefined;
  const externalCode = !hasExternalCode || body.externalCode === null
    ? ""
    : (typeof body.externalCode === "string" ? body.externalCode.trim() : null);
  if (externalCode === null || externalCode.length > 30) {
    return { error: "El código externo de la labor no puede superar 30 caracteres." };
  }
  return { code, name, unit, process, coordinatorType, externalCode, hasExternalCode };
}

module.exports = {
  readLaborCatalog,
  validateLaborPayload
};
