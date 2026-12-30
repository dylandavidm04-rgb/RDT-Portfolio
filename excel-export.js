"use strict";

const { PassThrough } = require("node:stream");
const ExcelJS = require("exceljs");
const { FARM_CODES: CATALOG_FARM_CODES, LABORS: CATALOG_LABORS } = require("./assets/js/domain-catalog");
const { splitLots } = require("./src/domain/validations");

const LOT_COLUMNS = [15, 19, 23, 27, 31, 35, 39, 43, 47];
const ABSENT_SEPARATOR_ROWS = 5;
const EXTRA_MANUAL_ROWS = 50;
const RDT_SHEET_NAMES = [
  "RDT",
  "Lista_Trabaja",
  "Lista_Labores",
  "Fincas",
  "Archivo",
  "Usuarios",
  "BD",
  "Analisis",
  "Control Horas -- Areas",
  "Detalle Labor"
];
const LABORS = new Map(
  CATALOG_LABORS.map((labor) => [
    labor.id,
    { name: labor.name, ...(labor.sapCode ? { code: labor.sapCode } : {}) }
  ])
);
const FARM_CODES = new Map(Object.entries(CATALOG_FARM_CODES));
const STATUS_LABELS = new Map([
  ["BORRADOR", "Programado"],
  ["EN_JORNADA", "En jornada"],
  ["ENVIADO", "Enviado a nómina"]
]);
const ATTENDANCE_LABELS = new Map([
  ["PENDIENTE", "Por confirmar"],
  ["PRESENTE", "Presente"],
  ["AUSENTE", "Ausente"]
]);
const NOVELTY_LABELS = new Map([
  ["NINGUNA", "Ninguna"],
  ["AUSENCIA", "Ausencia"],
  ["INCAPACIDAD", "Incapacidad"],
  ["PERMISO", "Permiso"],
  ["TARDE", "Llegada tarde"]
]);

const DAYS_ES = ["DOMINGO", "LUNES", "MARTES", "MIÉRCOLES", "JUEVES", "VIERNES", "SÁBADO"];
const MONTHS_ES = [
  "ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO",
  "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"
];

const COLORS = {
  CYAN: "FFCCFFFF",
  YELLOW_INPUT: "FFFFFF99",
  SILVER: "FFC0C0C0",
  GRAY: "FF808080",
  BLACK: "FF000000",
  YELLOW_VAL: "FFFFFF00",
  RED_TEXT: "FFFF0000",
  ANALYSIS_GREEN_BG: "FFC6EFCE",
  ANALYSIS_GREEN_TEXT: "FF006100"
};

function isoWeek(date) {
  const weekDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  weekDate.setUTCDate(weekDate.getUTCDate() + 4 - (weekDate.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(weekDate.getUTCFullYear(), 0, 1));
  return Math.ceil(((weekDate - yearStart) / 86400000 + 1) / 7);
}

function parseIsoDateUtc(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return date;
}

function toFiniteNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toOptionalFiniteNumber(value) {
  return toFiniteNumber(value, null);
}

function formatDateHeadline(dateStr) {
  const date = parseIsoDateUtc(dateStr);
  if (!date) return String(dateStr || "").toUpperCase();
  const dayName = DAYS_ES[date.getUTCDay()];
  const dayNum = date.getUTCDate();
  const monthName = MONTHS_ES[date.getUTCMonth()];
  return `${dayName} ${dayNum} ${monthName}`;
}

function sanitizeExcelText(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  return /^[\s\t\r\n]*[=+\-@]/.test(str) ? `'${str}` : str;
}

function buildLaborCatalog(labors) {
  if (!labors) return new Map();
  if (labors instanceof Map) return labors;
  if (Array.isArray(labors)) {
    return new Map(
      labors
        .filter((labor) => labor && typeof labor.id === "string" && labor.id)
        .map((labor) => [labor.id, labor])
    );
  }
  return new Map();
}

function solidFill(argb) {
  return { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function thinSide(color = COLORS.BLACK) {
  return { style: "thin", color: { argb: color } };
}

function thinBoxBorder(color = COLORS.BLACK) {
  return {
    top: thinSide(color),
    bottom: thinSide(color),
    left: thinSide(color),
    right: thinSide(color)
  };
}

function cellFont({ size = 8, bold = false, italic = false, color = COLORS.BLACK } = {}) {
  return {
    name: "Arial",
    size,
    bold,
    italic,
    color: { argb: color }
  };
}

function applyBoxBorder(worksheet, r1, c1, r2, c2, color = COLORS.BLACK) {
  for (let r = r1; r <= r2; r += 1) {
    for (let c = c1; c <= c2; c += 1) {
      const cell = worksheet.getCell(r, c);
      const next = { ...(cell.border || {}) };
      if (r === r1) next.top = thinSide(color);
      if (r === r2) next.bottom = thinSide(color);
      if (c === c1) next.left = thinSide(color);
      if (c === c2) next.right = thinSide(color);
      cell.border = next;
    }
  }
}

function roundQuantity(value) {
  return Math.round(toFiniteNumber(value, 0) * 10000) / 10000;
}

function resolveLabor(detail, laborCatalog) {
  const staticLabor = LABORS.get(detail.laborId);
  const dynamicLabor = laborCatalog.get(detail.laborId);
  const code = detail.externalLaborCode
    || dynamicLabor?.externalCode
    || staticLabor?.code
    || dynamicLabor?.code
    || (dynamicLabor && !staticLabor ? dynamicLabor.id : "")
    || "";
  return {
    code,
    name: (typeof dynamicLabor === "string" ? dynamicLabor : dynamicLabor?.name) || staticLabor?.name || detail.laborId,
    unitValue: detail.unitValue ?? dynamicLabor?.unitValue ?? null,
    surchargePct: detail.surchargePct ?? dynamicLabor?.surchargePct ?? null
  };
}

function layoutRdtDetailRows(details) {
  const list = Array.isArray(details) ? details : [];
  const nonAbsent = [];
  const absent = [];
  for (const detail of list) {
    if (detail?.attendance === "AUSENTE") absent.push(detail);
    else nonAbsent.push(detail);
  }
  const blankGap = nonAbsent.length > 0 && absent.length > 0 ? ABSENT_SEPARATOR_ROWS : 0;
  const rows = [];
  nonAbsent.forEach((detail, idx) => {
    rows.push({ detail, rowNum: 12 + idx, seq: idx + 1 });
  });
  absent.forEach((detail, idx) => {
    rows.push({
      detail,
      rowNum: 12 + nonAbsent.length + blankGap + idx,
      seq: nonAbsent.length + idx + 1
    });
  });
  const orderedDetails = [...nonAbsent, ...absent];
  const lastDataRow = rows.length > 0 ? rows[rows.length - 1].rowNum : 11;
  return { rows, orderedDetails, blankGap, lastDataRow };
}

function collectAggregates(details, laborCatalog) {
  const laborGroups = new Map();
  const workerByCode = new Map();

  for (const detail of details) {
    const labor = resolveLabor(detail, laborCatalog);
    const qty = toFiniteNumber(detail.quantity, 0);
    if (!laborGroups.has(labor.name)) {
      laborGroups.set(labor.name, { name: labor.name, totalQuantity: 0 });
    }
    laborGroups.get(labor.name).totalQuantity += qty;

    const code = String(detail.workerCode || "").trim();
    const name = String(detail.workerName || "").trim();
    const hrs = toFiniteNumber(detail.hours, 0);

    if (!workerByCode.has(code)) {
      workerByCode.set(code, { code, name, totalQuantity: 0, totalHours: 0 });
    }
    workerByCode.get(code).totalQuantity += qty;
    workerByCode.get(code).totalHours += hrs;
  }

  return {
    uniqueLabors: Array.from(laborGroups.values()),
    uniqueWorkersByCode: Array.from(workerByCode.values())
  };
}

function getValidationThreshold(farm) {
  const normalized = String(farm || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  return normalized === "gaira" ? 10 : 20;
}

function escapeFormulaText(value) {
  return String(value ?? "").replaceAll('"', '""');
}

function buildVlookupFormula(keyCell, tableRange, colIndex = 2, fallbackExpr = '""') {
  return `IF(${keyCell}="",${fallbackExpr},IFERROR(VLOOKUP(${keyCell},${tableRange},${colIndex},FALSE),IFERROR(VLOOKUP(TEXT(${keyCell},"@"),${tableRange},${colIndex},FALSE),IFERROR(VLOOKUP(VALUE(${keyCell}),${tableRange},${colIndex},FALSE),${fallbackExpr}))))`;
}

function buildValidationFormula(qtyCell, threshold) {
  return `IF(${qtyCell}="","",IF(${qtyCell}>${threshold},"Revisar Valor",IF(${qtyCell}>0,"OK","Reporte debe ser mayor de 0")))`;
}

function buildAreaSumFormula(rowNum, emptyValue = '""') {
  const refs = `P${rowNum},T${rowNum},X${rowNum},AB${rowNum},AF${rowNum},AJ${rowNum},AN${rowNum},AR${rowNum},AV${rowNum}`;
  return `IF(COUNT(${refs})>0,SUM(${refs}),${emptyValue})`;
}

function prepareWorkerCatalog(report, details, optionsWorkers) {
  const byCode = new Map();
  const farmLabel = String(report.farm || "");
  if (Array.isArray(optionsWorkers)) {
    for (const worker of optionsWorkers) {
      const code = String(worker?.code ?? "").trim();
      if (!code || byCode.has(code)) continue;
      byCode.set(code, {
        code,
        name: String(worker?.name ?? "").trim(),
        farm: String(worker?.farm ?? report.farm ?? "").trim() || farmLabel,
        status: String(worker?.status ?? "Activo").trim() || "Activo"
      });
    }
  }
  for (const detail of details) {
    const code = String(detail?.workerCode ?? "").trim();
    if (!code) continue;
    if (!byCode.has(code)) {
      byCode.set(code, {
        code,
        name: String(detail?.workerName ?? "").trim(),
        farm: farmLabel,
        status: "Activo"
      });
    } else if (!byCode.get(code).name && detail?.workerName) {
      byCode.get(code).name = String(detail.workerName).trim();
    }
  }
  return Array.from(byCode.values());
}

function prepareLaborCatalogRows(details, laborCatalog) {
  const byCode = new Map();
  const sourceList = laborCatalog.size > 0
    ? Array.from(laborCatalog.values())
    : CATALOG_LABORS;

  for (const labor of sourceList) {
    if (!labor || typeof labor !== "object") continue;
    const code = String(labor.externalCode || labor.sapCode || labor.code || "").trim();
    const name = String(labor.name || labor.id || "").trim();
    if (!code || !name || byCode.has(code)) continue;
    byCode.set(code, { code, name });
  }

  for (const detail of details) {
    const resolved = resolveLabor(detail, laborCatalog);
    const code = String(resolved.code || "").trim();
    const name = String(resolved.name || "").trim();
    if (!code || !name) continue;
    byCode.set(code, { code, name });
  }

  return Array.from(byCode.values());
}

function prepareFarmCatalogRows(report, resolvedFarmCode, optionsFarms) {
  const byCode = new Map();
  if (Array.isArray(optionsFarms) && optionsFarms.length > 0) {
    for (const farmItem of optionsFarms) {
      const code = String(farmItem?.externalCode ?? farmItem?.code ?? "").trim();
      const name = String(farmItem?.name ?? "").trim();
      if (!code || !name || byCode.has(code)) continue;
      byCode.set(code, { code, name });
    }
  } else {
    for (const [name, code] of FARM_CODES.entries()) {
      const cleanCode = String(code || "").trim();
      if (cleanCode && !byCode.has(cleanCode)) {
        byCode.set(cleanCode, { code: cleanCode, name });
      }
    }
  }

  const currentCode = String(resolvedFarmCode || "").trim();
  const currentName = String(report.farm || "").trim();
  if (currentCode && currentName) {
    byCode.set(currentCode, { code: currentCode, name: currentName });
  }

  return Array.from(byCode.values());
}

function preparePeopleCatalogRows(optionsList, primaryName) {
  const seen = new Set();
  const rows = [];
  const pushName = (rawName) => {
    const name = String(rawName || "").trim();
    if (!name) return null;
    const key = name.toLowerCase();
    if (seen.has(key)) {
      const existing = rows.find((item) => item.name.toLowerCase() === key);
      return existing ? existing.code : null;
    }
    seen.add(key);
    const code = rows.length + 1;
    rows.push({ code, name });
    return code;
  };

  const primaryCode = pushName(primaryName);
  if (Array.isArray(optionsList)) {
    for (const item of optionsList) {
      const name = typeof item === "string" ? item : item?.name;
      pushName(name);
    }
  }
  return { rows, primaryCode };
}

function buildListaTrabajaSheet(workbook, workerCatalogRows) {
  const sheet = workbook.addWorksheet("Lista_Trabaja");
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ state: "frozen", ySplit: 1, showGridLines: true }];
  sheet.columns = [{ width: 16 }, { width: 38 }, { width: 18 }, { width: 12 }];

  const headers = ["TRABAJADOR", "DESCRIPCION", "EMPRESA", "ESTADO"];
  headers.forEach((label, idx) => {
    const cell = sheet.getCell(1, idx + 1);
    cell.value = label;
    cell.font = cellFont({ size: 8, bold: true });
    cell.fill = solidFill(COLORS.CYAN);
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = thinBoxBorder();
  });

  workerCatalogRows.forEach((worker, idx) => {
    const r = 2 + idx;
    const row = sheet.getRow(r);
    row.getCell(1).value = sanitizeExcelText(worker.code);
    row.getCell(1).numFmt = "@";
    row.getCell(1).alignment = { horizontal: "right", vertical: "middle" };
    row.getCell(2).value = sanitizeExcelText(worker.name);
    row.getCell(2).alignment = { horizontal: "left", vertical: "middle" };
    row.getCell(3).value = sanitizeExcelText(worker.farm);
    row.getCell(3).alignment = { horizontal: "left", vertical: "middle" };
    row.getCell(4).value = sanitizeExcelText(worker.status || "Activo");
    row.getCell(4).alignment = { horizontal: "center", vertical: "middle" };
    for (let c = 1; c <= 4; c += 1) {
      row.getCell(c).font = cellFont({ size: 8 });
      row.getCell(c).border = thinBoxBorder(COLORS.GRAY);
    }
  });
}

function buildListaLaboresSheet(workbook, laborCatalogRows) {
  const sheet = workbook.addWorksheet("Lista_Labores");
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ state: "frozen", ySplit: 1, showGridLines: true }];
  sheet.columns = [{ width: 14 }, { width: 48 }];

  ["CODPAGO", "NOMBRE"].forEach((label, idx) => {
    const cell = sheet.getCell(1, idx + 1);
    cell.value = label;
    cell.font = cellFont({ size: 8, bold: true });
    cell.fill = solidFill(COLORS.CYAN);
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = thinBoxBorder();
  });

  laborCatalogRows.forEach((labor, idx) => {
    const r = 2 + idx;
    const row = sheet.getRow(r);
    row.getCell(1).value = sanitizeExcelText(labor.code);
    row.getCell(1).numFmt = "@";
    row.getCell(1).alignment = { horizontal: "right", vertical: "middle" };
    row.getCell(2).value = sanitizeExcelText(labor.name);
    row.getCell(2).alignment = { horizontal: "left", vertical: "middle" };
    for (let c = 1; c <= 2; c += 1) {
      row.getCell(c).font = cellFont({ size: 8 });
      row.getCell(c).border = thinBoxBorder(COLORS.GRAY);
    }
  });
}

function buildFincasSheet(workbook, farmCatalogRows) {
  const sheet = workbook.addWorksheet("Fincas");
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ showGridLines: true }];
  sheet.columns = [{ width: 12 }, { width: 24 }];

  ["cod", "nombre"].forEach((label, idx) => {
    const cell = sheet.getCell(2, idx + 1);
    cell.value = label;
    cell.font = cellFont({ size: 8, bold: true });
    cell.fill = solidFill(COLORS.CYAN);
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = thinBoxBorder();
  });

  farmCatalogRows.forEach((farmItem, idx) => {
    const r = 3 + idx;
    const row = sheet.getRow(r);
    row.getCell(1).value = sanitizeExcelText(farmItem.code);
    row.getCell(1).numFmt = "@";
    row.getCell(1).alignment = { horizontal: "left", vertical: "middle" };
    row.getCell(2).value = sanitizeExcelText(farmItem.name);
    row.getCell(2).alignment = { horizontal: "left", vertical: "middle" };
    for (let c = 1; c <= 2; c += 1) {
      row.getCell(c).font = cellFont({ size: 8 });
      row.getCell(c).border = thinBoxBorder(COLORS.GRAY);
    }
  });
}

function buildSimpleCatalogSheet(workbook, name, codeHeader, rows) {
  const sheet = workbook.addWorksheet(name);
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ showGridLines: true }];
  sheet.columns = [{ width: 10 }, { width: 32 }];

  [codeHeader, "Nombre"].forEach((label, idx) => {
    const cell = sheet.getCell(2, idx + 1);
    cell.value = label;
    cell.font = cellFont({ size: 8, bold: true });
    cell.fill = solidFill(COLORS.CYAN);
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = thinBoxBorder();
  });

  rows.forEach((item, idx) => {
    const r = 3 + idx;
    const row = sheet.getRow(r);
    row.getCell(1).value = item.code;
    row.getCell(1).alignment = { horizontal: "right", vertical: "middle" };
    row.getCell(2).value = sanitizeExcelText(item.name);
    row.getCell(2).alignment = { horizontal: "left", vertical: "middle" };
    for (let c = 1; c <= 2; c += 1) {
      row.getCell(c).font = cellFont({ size: 8 });
      row.getCell(c).border = thinBoxBorder(COLORS.GRAY);
    }
  });
}

const BD_SOURCE_COLS = [
  "A", "B", "C", "D", "G", "H", "I", "J", "K", "L", "M", "N",
  "O", "P", "Q", "R",
  "S", "T", "U", "V",
  "W", "X", "Y", "Z",
  "AA", "AB", "AC", "AD",
  "AE", "AF", "AG", "AH",
  "AI", "AJ", "AK", "AL",
  "AM", "AN", "AO", "AP",
  "AQ", "AR", "AS", "AT",
  "AU", "AV", "AW", "AX"
];

function buildBdSheet(workbook, lastTemplateRow, rdtCachedByRow) {
  const sheet = workbook.addWorksheet("BD");
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ state: "frozen", ySplit: 1, showGridLines: true }];

  const headers = [
    "N°", "Fecha", "Código Trabajador", "Nombre del Trabajador",
    "Horas Jornada", "Horas Labor", "Cod.  Finca Laboro", "Código Labor",
    "Nombre Labor", "Unidades  a pagar", "Valor Unidad", "Porcentaje Recargo"
  ];
  for (let slot = 0; slot < LOT_COLUMNS.length; slot += 1) {
    headers.push("Lote Nro", "Area Lote", "Semanas Nomales", "Semanas Atrazo");
  }

  sheet.columns = [
    { width: 6 }, { width: 11 }, { width: 14 }, { width: 28 },
    { width: 12 }, { width: 11 }, { width: 14 }, { width: 12 },
    { width: 28 }, { width: 14 }, { width: 13 }, { width: 14 },
    ...Array.from({ length: LOT_COLUMNS.length * 4 }, () => ({ width: 11 }))
  ];

  headers.forEach((label, idx) => {
    const cell = sheet.getCell(1, idx + 1);
    cell.value = label;
    cell.font = cellFont({ size: 8, bold: true });
    cell.fill = solidFill(COLORS.CYAN);
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = thinBoxBorder();
  });

  for (let rdtRow = 12; rdtRow <= lastTemplateRow; rdtRow += 1) {
    const bdRow = rdtRow - 10;
    const row = sheet.getRow(bdRow);
    const cached = rdtCachedByRow.get(rdtRow) || null;
    for (let colIdx = 0; colIdx < BD_SOURCE_COLS.length; colIdx += 1) {
      const srcCol = BD_SOURCE_COLS[colIdx];
      const cell = row.getCell(colIdx + 1);
      const cachedVal = cached ? cached[colIdx] : "";
      cell.value = {
        formula: `IF(RDT!${srcCol}${rdtRow}="","",RDT!${srcCol}${rdtRow})`,
        result: cachedVal === null || cachedVal === undefined ? "" : cachedVal
      };
      cell.font = cellFont({ size: 8 });
      if (colIdx === 1) cell.numFmt = "dd/mm/yyyy";
    }
  }
}

function buildAnalisisSheet(
  workbook,
  report,
  details,
  uniqueWorkersByCode,
  workerCatalogRows,
  workersEndRow,
  bdLastRow
) {
  const sheet = workbook.addWorksheet("Analisis");
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ showGridLines: true }];
  sheet.columns = [
    { width: 5 }, { width: 18 }, { width: 36 },
    { width: 4 }, { width: 4 }, { width: 4 }, { width: 4 }, { width: 4 }, { width: 4 },
    { width: 5 }, { width: 18 }, { width: 36 },
    { width: 4 }, { width: 4 }, { width: 4 }, { width: 4 }, { width: 4 }, { width: 4 }, { width: 4 },
    { width: 36 }
  ];

  sheet.mergeCells("B1:C1");
  const title = sheet.getCell("B1");
  title.value = "CONTEO TRABAJADORES RDT";
  title.font = cellFont({ size: 9, bold: true, color: COLORS.ANALYSIS_GREEN_TEXT });
  title.fill = solidFill(COLORS.ANALYSIS_GREEN_BG);
  title.alignment = { horizontal: "center", vertical: "middle" };
  sheet.getRow(1).height = 18;

  sheet.mergeCells("K1:L1");
  const rightTitle = sheet.getCell("K1");
  rightTitle.value = "BASE DE DATOS TRABAJADORES";
  rightTitle.font = cellFont({ size: 9, bold: true, color: COLORS.ANALYSIS_GREEN_TEXT });
  rightTitle.fill = solidFill(COLORS.ANALYSIS_GREEN_BG);
  rightTitle.alignment = { horizontal: "center", vertical: "middle" };

  const verifyTitle = sheet.getCell("T1");
  verifyTitle.value = "VERIFICACIÓN";
  verifyTitle.font = cellFont({ size: 9, bold: true, color: COLORS.ANALYSIS_GREEN_TEXT });
  verifyTitle.fill = solidFill(COLORS.ANALYSIS_GREEN_BG);
  verifyTitle.alignment = { horizontal: "center", vertical: "middle" };

  const empresaLbl = sheet.getCell("K3");
  empresaLbl.value = "EMPRESA";
  empresaLbl.font = cellFont({ size: 8, bold: true });
  empresaLbl.border = thinBoxBorder(COLORS.GRAY);

  const empresaVal = sheet.getCell("L3");
  empresaVal.value = sanitizeExcelText(report.farm || "");
  empresaVal.font = cellFont({ size: 8 });
  empresaVal.border = thinBoxBorder(COLORS.GRAY);

  const verifyNote = sheet.getCell("T3");
  verifyNote.value = "Las celdas con este formato, indican que el trabajador no ha sido reportado en nomina aún.";
  verifyNote.font = cellFont({ size: 8, italic: true, color: COLORS.RED_TEXT });
  verifyNote.alignment = { horizontal: "left", vertical: "middle", wrapText: true };

  // Row 5 spacer box
  sheet.mergeCells("B5:C5");
  for (let c = 2; c <= 3; c += 1) {
    const spacer = sheet.getCell(5, c);
    const b = { top: thinSide(COLORS.GRAY) };
    if (c === 2) b.left = thinSide(COLORS.GRAY);
    if (c === 3) b.right = thinSide(COLORS.GRAY);
    spacer.border = b;
  }

  const headCode = sheet.getCell("B6");
  headCode.value = "Código Trabajador";
  headCode.font = cellFont({ size: 8 });
  headCode.alignment = { horizontal: "left", vertical: "middle" };
  headCode.border = thinBoxBorder(COLORS.GRAY);

  const headName = sheet.getCell("C6");
  headName.value = "Nombre del Trabajador";
  headName.font = cellFont({ size: 8 });
  headName.alignment = { horizontal: "left", vertical: "middle" };
  headName.border = thinBoxBorder(COLORS.GRAY);

  const rightHeadCode = sheet.getCell("K6");
  rightHeadCode.value = "TRABAJADOR";
  rightHeadCode.font = cellFont({ size: 8 });
  rightHeadCode.alignment = { horizontal: "left", vertical: "middle" };
  rightHeadCode.border = thinBoxBorder(COLORS.GRAY);

  const rightHeadName = sheet.getCell("L6");
  rightHeadName.value = "DESCRIPCION";
  rightHeadName.font = cellFont({ size: 8 });
  rightHeadName.alignment = { horizontal: "left", vertical: "middle" };
  rightHeadName.border = thinBoxBorder(COLORS.GRAY);

  const reportedCodes = new Set(uniqueWorkersByCode.map((w) => String(w.code || "").trim()));
  const workerTableRange = `Lista_Trabaja!$A$2:$B$${workersEndRow}`;

  uniqueWorkersByCode.forEach((worker, idx) => {
    const r = 7 + idx;
    const idxCell = sheet.getCell(r, 1);
    idxCell.value = {
      formula: idx === 0 ? `IF(B${r}="","",1)` : `IF(B${r}="","",1+A${r - 1})`,
      result: idx + 1
    };
    idxCell.font = cellFont({ size: 8 });
    idxCell.alignment = { horizontal: "right", vertical: "middle" };

    const codeCell = sheet.getCell(r, 2);
    codeCell.value = sanitizeExcelText(worker.code);
    codeCell.numFmt = "@";
    codeCell.font = cellFont({ size: 8 });
    codeCell.alignment = { horizontal: "right", vertical: "middle" };
    codeCell.border = thinBoxBorder(COLORS.GRAY);

    const nameCell = sheet.getCell(r, 3);
    nameCell.value = {
      formula: buildVlookupFormula(`B${r}`, workerTableRange, 2, '""'),
      result: sanitizeExcelText(worker.name)
    };
    nameCell.font = cellFont({ size: 8 });
    nameCell.alignment = { horizontal: "left", vertical: "middle" };
    nameCell.border = thinBoxBorder(COLORS.GRAY);
  });

  const totalRow = 7 + uniqueWorkersByCode.length;
  const totalLabel = sheet.getCell(totalRow, 2);
  totalLabel.value = "Total trabajadores";
  totalLabel.font = cellFont({ size: 8, bold: true });
  totalLabel.alignment = { horizontal: "left", vertical: "middle" };
  totalLabel.border = thinBoxBorder(COLORS.GRAY);

  const totalVal = sheet.getCell(totalRow, 3);
  totalVal.value = details.length > 0 && uniqueWorkersByCode.length > 0
    ? { formula: `COUNTA(B7:B${totalRow - 1})`, result: uniqueWorkersByCode.length }
    : 0;
  totalVal.font = cellFont({ size: 8, bold: true });
  totalVal.alignment = { horizontal: "right", vertical: "middle" };
  totalVal.border = thinBoxBorder(COLORS.GRAY);

  // Right table: Base de datos de trabajadores + Verificación contra BD (incluye filas manuales)
  const bdWorkerRange = `BD!$C$2:$D$${bdLastRow}`;
  workerCatalogRows.forEach((worker, idx) => {
    const r = 7 + idx;
    const srcRow = 2 + idx;
    const isReported = reportedCodes.has(String(worker.code || "").trim());

    const rIdxCell = sheet.getCell(r, 10);
    rIdxCell.value = {
      formula: idx === 0 ? `IF(K${r}="","",1)` : `IF(K${r}="","",1+J${r - 1})`,
      result: idx + 1
    };
    rIdxCell.font = cellFont({ size: 8 });
    rIdxCell.alignment = { horizontal: "right", vertical: "middle" };

    const rCodeCell = sheet.getCell(r, 11);
    rCodeCell.value = {
      formula: `IF(Lista_Trabaja!A${srcRow}="","",Lista_Trabaja!A${srcRow})`,
      result: sanitizeExcelText(worker.code)
    };
    rCodeCell.numFmt = "@";
    rCodeCell.font = cellFont({ size: 8 });
    rCodeCell.alignment = { horizontal: "right", vertical: "middle" };
    rCodeCell.border = thinBoxBorder(COLORS.GRAY);

    const rNameCell = sheet.getCell(r, 12);
    rNameCell.value = {
      formula: `IF(Lista_Trabaja!B${srcRow}="","",Lista_Trabaja!B${srcRow})`,
      result: sanitizeExcelText(worker.name)
    };
    rNameCell.font = cellFont({ size: 8 });
    rNameCell.alignment = { horizontal: "left", vertical: "middle" };
    rNameCell.border = thinBoxBorder(COLORS.GRAY);

    const verCell = sheet.getCell(r, 20);
    verCell.value = {
      formula: buildVlookupFormula(`K${r}`, bdWorkerRange, 2, '"Trabajador no Reportado en Nomina"'),
      result: isReported ? sanitizeExcelText(worker.name) : "Trabajador no Reportado en Nomina"
    };
    verCell.font = cellFont({ size: 8, color: isReported ? COLORS.BLACK : COLORS.RED_TEXT });
    verCell.alignment = { horizontal: "left", vertical: "middle" };
    verCell.border = thinBoxBorder(COLORS.GRAY);
  });
}

function buildControlHorasSheet(workbook, details, uniqueLabors, uniqueWorkersByCode, workersEndRow, bdLastRow) {
  const sheet = workbook.addWorksheet("Control Horas -- Areas");
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ showGridLines: true }];
  sheet.columns = [
    { width: 4 }, { width: 36 }, { width: 12 },
    { width: 5 }, { width: 16 }, { width: 34 }, { width: 13 }, { width: 14 }
  ];

  sheet.mergeCells("B1:C1");
  const leftTitle = sheet.getCell("B1");
  leftTitle.value = "RESUMEN LABORES";
  leftTitle.font = cellFont({ size: 8, bold: true });
  leftTitle.alignment = { horizontal: "center", vertical: "middle" };

  sheet.mergeCells("E1:H1");
  const rightTitle = sheet.getCell("E1");
  rightTitle.value = "CONTEO DE HORAS";
  rightTitle.font = cellFont({ size: 8, bold: true });
  rightTitle.alignment = { horizontal: "center", vertical: "middle" };

  // Row 3 filter box
  const filterLabel = sheet.getCell("B3");
  filterLabel.value = "Código Labor";
  filterLabel.font = cellFont({ size: 8 });
  filterLabel.alignment = { horizontal: "left", vertical: "middle" };
  filterLabel.border = thinBoxBorder(COLORS.GRAY);

  const filterVal = sheet.getCell("C3");
  filterVal.value = "(Todas)";
  filterVal.font = cellFont({ size: 8 });
  filterVal.alignment = { horizontal: "left", vertical: "middle" };
  filterVal.border = thinBoxBorder(COLORS.GRAY);

  // Row 5 Pivot-style subheaders
  sheet.mergeCells("B5:C5");
  const leftSub = sheet.getCell("B5");
  leftSub.value = "Suma de Unidades a pagar";
  leftSub.font = cellFont({ size: 8 });
  leftSub.alignment = { horizontal: "left", vertical: "middle" };
  applyBoxBorder(sheet, 5, 2, 5, 3, COLORS.GRAY);

  sheet.mergeCells("E5:F5");
  applyBoxBorder(sheet, 5, 5, 5, 6, COLORS.GRAY);

  sheet.mergeCells("G5:H5");
  const rightSub = sheet.getCell("G5");
  rightSub.value = "Datos";
  rightSub.font = cellFont({ size: 8 });
  rightSub.alignment = { horizontal: "left", vertical: "middle" };
  applyBoxBorder(sheet, 5, 7, 5, 8, COLORS.GRAY);

  // Row 6 Column headers
  const headers = [
    [2, "Nombre Labor"],
    [3, "Total"],
    [5, "Código Trabajador"],
    [6, "Nombre del Trabajador"],
    [7, "Horas Labor"],
    [8, "Horas Jornada"]
  ];
  for (const [col, label] of headers) {
    const cell = sheet.getCell(6, col);
    cell.value = label;
    cell.font = cellFont({ size: 8 });
    cell.alignment = { horizontal: "left", vertical: "middle" };
    cell.border = thinBoxBorder(COLORS.GRAY);
  }

  // Left table rows (B, C) referencing BD (which mirrors RDT + 50 manual rows)
  let grandQuantity = 0;
  uniqueLabors.forEach((item, idx) => {
    const r = 7 + idx;
    const totalQty = roundQuantity(item.totalQuantity);
    grandQuantity += totalQty;

    const nameCell = sheet.getCell(r, 2);
    nameCell.value = sanitizeExcelText(item.name);
    nameCell.font = cellFont({ size: 8 });
    nameCell.alignment = { horizontal: "left", vertical: "middle" };
    nameCell.border = { left: thinSide(COLORS.GRAY), right: thinSide(COLORS.GRAY) };

    const valCell = sheet.getCell(r, 3);
    valCell.value = details.length > 0
      ? { formula: `SUMIF(BD!$I$2:$I$${bdLastRow},B${r},BD!$J$2:$J$${bdLastRow})`, result: totalQty }
      : 0;
    valCell.font = cellFont({ size: 8 });
    valCell.alignment = { horizontal: "right", vertical: "middle" };
    valCell.border = { left: thinSide(COLORS.GRAY), right: thinSide(COLORS.GRAY) };
  });

  const laborTotalRow = 7 + uniqueLabors.length;
  const laborTotalLabel = sheet.getCell(laborTotalRow, 2);
  laborTotalLabel.value = "Total general";
  laborTotalLabel.font = cellFont({ size: 8, bold: true });
  laborTotalLabel.alignment = { horizontal: "left", vertical: "middle" };
  laborTotalLabel.border = thinBoxBorder(COLORS.GRAY);

  const laborTotalVal = sheet.getCell(laborTotalRow, 3);
  laborTotalVal.value = uniqueLabors.length > 0
    ? { formula: `SUM(C7:C${laborTotalRow - 1})`, result: roundQuantity(grandQuantity) }
    : 0;
  laborTotalVal.font = cellFont({ size: 8, bold: true });
  laborTotalVal.alignment = { horizontal: "right", vertical: "middle" };
  laborTotalVal.border = thinBoxBorder(COLORS.GRAY);

  // Right table rows (D, E, F, G, H) grouped and summed by worker code to avoid homonym collisions
  const workerTableRange = `Lista_Trabaja!$A$2:$B$${workersEndRow}`;
  let grandHours = 0;
  uniqueWorkersByCode.forEach((worker, idx) => {
    const r = 7 + idx;
    const totalHrs = roundQuantity(worker.totalHours);
    grandHours += totalHrs;

    const idxCell = sheet.getCell(r, 4);
    idxCell.value = {
      formula: idx === 0 ? `IF(E${r}="","",1)` : `IF(E${r}="","",1+D${r - 1})`,
      result: idx + 1
    };
    idxCell.font = cellFont({ size: 8 });
    idxCell.alignment = { horizontal: "right", vertical: "middle" };

    const codeCell = sheet.getCell(r, 5);
    codeCell.value = sanitizeExcelText(worker.code);
    codeCell.numFmt = "@";
    codeCell.font = cellFont({ size: 8 });
    codeCell.alignment = { horizontal: "right", vertical: "middle" };
    codeCell.border = { left: thinSide(COLORS.GRAY), right: thinSide(COLORS.GRAY) };

    const nameCell = sheet.getCell(r, 6);
    nameCell.value = {
      formula: buildVlookupFormula(`E${r}`, workerTableRange, 2, '""'),
      result: sanitizeExcelText(worker.name)
    };
    nameCell.font = cellFont({ size: 8 });
    nameCell.alignment = { horizontal: "left", vertical: "middle" };
    nameCell.border = { left: thinSide(COLORS.GRAY), right: thinSide(COLORS.GRAY) };

    const laborHrsCell = sheet.getCell(r, 7);
    laborHrsCell.value = details.length > 0
      ? { formula: `SUMIF(BD!$C$2:$C$${bdLastRow},E${r},BD!$F$2:$F$${bdLastRow})`, result: totalHrs }
      : 0;
    laborHrsCell.font = cellFont({ size: 8 });
    laborHrsCell.alignment = { horizontal: "right", vertical: "middle" };
    laborHrsCell.border = { left: thinSide(COLORS.GRAY), right: thinSide(COLORS.GRAY) };

    const shiftHrsCell = sheet.getCell(r, 8);
    shiftHrsCell.value = details.length > 0
      ? { formula: `SUMIF(BD!$C$2:$C$${bdLastRow},E${r},BD!$E$2:$E$${bdLastRow})`, result: totalHrs }
      : 0;
    shiftHrsCell.font = cellFont({ size: 8 });
    shiftHrsCell.alignment = { horizontal: "right", vertical: "middle" };
    shiftHrsCell.border = { left: thinSide(COLORS.GRAY), right: thinSide(COLORS.GRAY) };
  });

  const workerTotalRow = 7 + uniqueWorkersByCode.length;
  sheet.mergeCells(workerTotalRow, 5, workerTotalRow, 6);
  const workerTotalLabel = sheet.getCell(workerTotalRow, 5);
  workerTotalLabel.value = "Total general";
  workerTotalLabel.font = cellFont({ size: 8, bold: true });
  workerTotalLabel.alignment = { horizontal: "left", vertical: "middle" };
  applyBoxBorder(sheet, workerTotalRow, 5, workerTotalRow, 6, COLORS.GRAY);

  const workerTotalLabor = sheet.getCell(workerTotalRow, 7);
  workerTotalLabor.value = uniqueWorkersByCode.length > 0
    ? { formula: `SUM(G7:G${workerTotalRow - 1})`, result: roundQuantity(grandHours) }
    : 0;
  workerTotalLabor.font = cellFont({ size: 8, bold: true });
  workerTotalLabor.alignment = { horizontal: "right", vertical: "middle" };
  workerTotalLabor.border = thinBoxBorder(COLORS.GRAY);

  const workerTotalShift = sheet.getCell(workerTotalRow, 8);
  workerTotalShift.value = uniqueWorkersByCode.length > 0
    ? { formula: `SUM(H7:H${workerTotalRow - 1})`, result: roundQuantity(grandHours) }
    : 0;
  workerTotalShift.font = cellFont({ size: 8, bold: true });
  workerTotalShift.alignment = { horizontal: "right", vertical: "middle" };
  workerTotalShift.border = thinBoxBorder(COLORS.GRAY);
}

function buildDetalleLaborSheet(workbook, details, uniqueWorkersByCode, workersEndRow, bdLastRow) {
  const sheet = workbook.addWorksheet("Detalle Labor");
  sheet.properties.defaultRowHeight = 14;
  sheet.views = [{ showGridLines: true }];
  sheet.columns = [{ width: 4 }, { width: 18 }, { width: 36 }, { width: 14 }];

  const title = sheet.getCell("B1");
  title.value = "RESUMEN LABORES";
  title.font = cellFont({ size: 8, bold: true });
  title.alignment = { horizontal: "left", vertical: "middle" };

  const filters = [
    [2, "Código Labor", "(Todas)"],
    [3, "Nombre Labor", "(Varios elementos)"]
  ];
  for (const [r, label, val] of filters) {
    const lblCell = sheet.getCell(r, 2);
    lblCell.value = label;
    lblCell.font = cellFont({ size: 8 });
    lblCell.alignment = { horizontal: "left", vertical: "middle" };
    lblCell.border = thinBoxBorder(COLORS.GRAY);

    const valCell = sheet.getCell(r, 3);
    valCell.value = val;
    valCell.font = cellFont({ size: 8 });
    valCell.alignment = { horizontal: "left", vertical: "middle" };
    valCell.border = thinBoxBorder(COLORS.GRAY);
  }

  sheet.mergeCells("B5:D5");
  const sub = sheet.getCell("B5");
  sub.value = "Suma de Unidades a pagar";
  sub.font = cellFont({ size: 8 });
  sub.alignment = { horizontal: "left", vertical: "middle" };
  applyBoxBorder(sheet, 5, 2, 5, 4, COLORS.GRAY);

  const headers = [
    [2, "Código Trabajador"],
    [3, "Nombre del Trabajador"],
    [4, "Total"]
  ];
  for (const [col, label] of headers) {
    const cell = sheet.getCell(6, col);
    cell.value = label;
    cell.font = cellFont({ size: 8 });
    cell.alignment = { horizontal: "left", vertical: "middle" };
    cell.border = thinBoxBorder(COLORS.GRAY);
  }

  const workerTableRange = `Lista_Trabaja!$A$2:$B$${workersEndRow}`;
  let grandTotal = 0;
  uniqueWorkersByCode.forEach((worker, idx) => {
    const r = 7 + idx;
    const totalQty = roundQuantity(worker.totalQuantity);
    grandTotal += totalQty;

    const codeCell = sheet.getCell(r, 2);
    codeCell.value = sanitizeExcelText(worker.code);
    codeCell.numFmt = "@";
    codeCell.font = cellFont({ size: 8 });
    codeCell.alignment = { horizontal: "right", vertical: "middle" };
    codeCell.border = thinBoxBorder(COLORS.GRAY);

    const nameCell = sheet.getCell(r, 3);
    nameCell.value = {
      formula: buildVlookupFormula(`B${r}`, workerTableRange, 2, '""'),
      result: sanitizeExcelText(worker.name)
    };
    nameCell.font = cellFont({ size: 8 });
    nameCell.alignment = { horizontal: "left", vertical: "middle" };
    nameCell.border = thinBoxBorder(COLORS.GRAY);

    const totalCell = sheet.getCell(r, 4);
    totalCell.value = details.length > 0
      ? {
        formula: `IF(AND($C$2="(Todas)",$C$3="(Varios elementos)"),SUMIF(BD!$C$2:$C$${bdLastRow},B${r},BD!$J$2:$J$${bdLastRow}),SUMIFS(BD!$J$2:$J$${bdLastRow},BD!$C$2:$C$${bdLastRow},B${r},BD!$H$2:$H$${bdLastRow},IF($C$2="(Todas)","*",$C$2),BD!$I$2:$I$${bdLastRow},IF($C$3="(Varios elementos)","*",$C$3)))`,
        result: totalQty
      }
      : 0;
    totalCell.font = cellFont({ size: 8 });
    totalCell.alignment = { horizontal: "right", vertical: "middle" };
    totalCell.border = thinBoxBorder(COLORS.GRAY);
  });

  const totalRow = 7 + uniqueWorkersByCode.length;
  sheet.mergeCells(totalRow, 2, totalRow, 3);
  const totalLabel = sheet.getCell(totalRow, 2);
  totalLabel.value = "Total general";
  totalLabel.font = cellFont({ size: 8, bold: true });
  totalLabel.alignment = { horizontal: "left", vertical: "middle" };
  applyBoxBorder(sheet, totalRow, 2, totalRow, 3, COLORS.GRAY);

  const totalVal = sheet.getCell(totalRow, 4);
  totalVal.value = uniqueWorkersByCode.length > 0
    ? { formula: `SUM(D7:D${totalRow - 1})`, result: roundQuantity(grandTotal) }
    : 0;
  totalVal.font = cellFont({ size: 8, bold: true });
  totalVal.alignment = { horizontal: "right", vertical: "middle" };
  totalVal.border = thinBoxBorder(COLORS.GRAY);
}

function buildRdtWorkbook(report, options = {}) {
  if (!report || typeof report !== "object") {
    throw new Error("Se requiere un reporte válido para generar el archivo Excel.");
  }
  const reportDate = parseIsoDateUtc(report.date);
  if (!reportDate) {
    throw new Error(`Fecha de reporte inválida: "${String(report.date ?? "")}". Se esperaba formato YYYY-MM-DD.`);
  }

  const laborCatalog = buildLaborCatalog(options?.labors);
  const farmSettings = options?.farmSettings || null;
  const resolvedFarmCode = farmSettings?.externalCode || FARM_CODES.get(report.farm) || "";
  const rawDocCode = toOptionalFiniteNumber(farmSettings?.documentCode);
  const resolvedDocCode = rawDocCode !== null && rawDocCode > 0 ? rawDocCode : 19;
  const validationThreshold = getValidationThreshold(report.farm);
  const rawDetails = Array.isArray(report.details) ? report.details : [];
  const { rows: laidOutRows, orderedDetails: details, lastDataRow } = layoutRdtDetailRows(rawDetails);
  const lastTemplateRow = Math.max(11, lastDataRow) + EXTRA_MANUAL_ROWS;
  const bdLastRow = lastTemplateRow - 10;

  // Prepare catalog tables referenced by formulas in RDT and analytical sheets
  const workerCatalogRows = prepareWorkerCatalog(report, details, options?.workers);
  const laborCatalogRows = prepareLaborCatalogRows(details, laborCatalog);
  const farmCatalogRows = prepareFarmCatalogRows(report, resolvedFarmCode, options?.farms);
  const { rows: adminCatalogRows } = preparePeopleCatalogRows(options?.admins, report.company || "Administrador");
  const { rows: coordinatorCatalogRows, primaryCode: coordinatorCode } = preparePeopleCatalogRows(
    options?.coordinators,
    report.coordinator || ""
  );

  const workersEndRow = Math.max(2, workerCatalogRows.length + 1);
  const laborsEndRow = Math.max(2, laborCatalogRows.length + 1);
  const fincasEndRow = Math.max(3, farmCatalogRows.length + 2);
  const archivoEndRow = Math.max(3, adminCatalogRows.length + 2);
  const usuariosEndRow = Math.max(3, coordinatorCatalogRows.length + 2);

  const workerTableRange = `Lista_Trabaja!$A$2:$B$${workersEndRow}`;
  const laborTableRange = `Lista_Labores!$A$2:$B$${laborsEndRow}`;
  const fincasTableRange = `Fincas!$A$3:$B$${fincasEndRow}`;
  const archivoTableRange = `Archivo!$A$3:$B$${archivoEndRow}`;
  const usuariosTableRange = `Usuarios!$A$3:$B$${usuariosEndRow}`;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "RDT Digital";
  workbook.subject = `Reporte diario de trabajo ${report.date}`;
  workbook.title = `RDT ${report.farm} ${report.date}`;
  workbook.company = report.company || "";
  workbook.created = new Date();

  // Sheet 1: RDT
  const worksheet = workbook.addWorksheet("RDT", {
    views: [{ state: "frozen", ySplit: 11, xSplit: 1, topLeftCell: "B12", activeCell: "C12", showGridLines: true }]
  });

  const headers = [
    "", "Fecha", "Código Trabajador", "Nombre del Trabajador", "", "",
    "Horas Jornada", "Horas Labor", "Cod. Finca Laboro", "Código Labor",
    "Nombre Labor", "Unidades a pagar", "Valor Unidad", "Porcentaje Recargo"
  ];
  for (let slot = 0; slot < LOT_COLUMNS.length; slot += 1) {
    headers.push("Lote Nro", "Área Lote", "Semanas Normales", "Semanas Atraso");
  }
  headers.push("Observaciones", "Validación de Reportes", "Unidad", "Asistencia", "Novedad");

  const widths = [
    5.6, 10, 8.7, 21.3, 10.6, 3.2, 10.4, 5.2, 8.7, 6.2, 22, 8, 12.7, 8.7,
    7.5, 13.1, 7.6, 7.6,
    ...Array.from({ length: 8 }, () => [5, 5, 7.6, 7]).flat(),
    19, 29.1, 10, 12, 12
  ];
  worksheet.columns = widths.map((width) => ({ width }));
  worksheet.properties.defaultRowHeight = 13.5;
  worksheet.properties.pageSetUpPr = { fitToPage: true, autoPageBreaks: false };
  worksheet.pageSetup = {
    orientation: "landscape",
    paperSize: 9,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: "1:11",
    margins: { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 }
  };
  worksheet.headerFooter.oddFooter =
    '&L__________________________\n             &"Arial,Bold"&8Elaboro' +
    '&C_________________________\n&"Arial,Bold"&8Administrador' +
    '&R__________________________\n&"Arial,Bold"&8Sistemas';

  const rowHeights = [13.5, 17, 14, 13.5, 16, 13.5, 13.5, 13.5, 13.5, 13.5, 32.5];
  rowHeights.forEach((height, idx) => {
    worksheet.getRow(idx + 1).height = height;
  });

  // Top headline & brand block (B2:D2 and F2:H3)
  worksheet.mergeCells("B2:D2");
  const dateHeadline = worksheet.getCell("B2");
  dateHeadline.value = sanitizeExcelText(formatDateHeadline(report.date));
  dateHeadline.font = cellFont({ size: 12, bold: true });
  dateHeadline.alignment = { horizontal: "center", vertical: "middle" };
  applyBoxBorder(worksheet, 2, 2, 2, 4);

  worksheet.mergeCells("F2:H3");
  const brandBox = worksheet.getCell("F2");
  brandBox.value = "RDT DIGITAL\nREPORTE DIARIO DE TRABAJO";
  brandBox.font = cellFont({ size: 7.5, bold: true, italic: true });
  brandBox.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  applyBoxBorder(worksheet, 2, 6, 3, 8);

  // Left metadata block (B4:I9)
  const leftLabels = [
    [4, "Cód. Finca SMSolucion"],
    [5, "Nombre Finca"],
    [6, "Periodo  Pago"],
    [7, "Fecha RDTs AAAAMMDD"],
    [8, "Año"],
    [9, "semana"]
  ];
  for (const [rowNum, text] of leftLabels) {
    worksheet.mergeCells(rowNum, 2, rowNum, 3);
    const labelCell = worksheet.getCell(rowNum, 2);
    labelCell.value = text;
    labelCell.font = cellFont({ size: 8 });
    labelCell.alignment = { horizontal: "left", vertical: "middle" };
  }

  const farmCodeCell = worksheet.getCell("D4");
  farmCodeCell.value = sanitizeExcelText(resolvedFarmCode);
  farmCodeCell.font = cellFont({ size: 10 });
  farmCodeCell.fill = solidFill(COLORS.CYAN);
  farmCodeCell.numFmt = "@";
  farmCodeCell.alignment = { horizontal: "left", vertical: "middle" };
  farmCodeCell.border = thinBoxBorder();
  farmCodeCell.note = "Codigo de la finca ";

  worksheet.mergeCells("D5:F5");
  const safeFarmName = sanitizeExcelText(report.farm || "");
  const farmNameCell = worksheet.getCell("D5");
  farmNameCell.value = {
    formula: buildVlookupFormula(
      "D4",
      fincasTableRange,
      2,
      resolvedFarmCode ? '""' : `"${escapeFormulaText(safeFarmName)}"`
    ),
    result: safeFarmName
  };
  farmNameCell.font = cellFont({ size: 12 });
  farmNameCell.alignment = { horizontal: "left", vertical: "middle" };
  applyBoxBorder(worksheet, 5, 4, 5, 6);
  farmNameCell.note = "Nombre de la Finca automatico no Tocar. ";

  const periodCell = worksheet.getCell("D6");
  periodCell.value = sanitizeExcelText(report.periodCode || "");
  periodCell.font = cellFont({ size: 10 });
  periodCell.fill = solidFill(COLORS.YELLOW_INPUT);
  periodCell.alignment = { horizontal: "right", vertical: "middle" };
  periodCell.border = thinBoxBorder();
  periodCell.note = "Periodo de pago  ejm 2010011";

  const numericDateCell = worksheet.getCell("D7");
  numericDateCell.value = toFiniteNumber(report.date.replaceAll("-", ""), 0);
  numericDateCell.font = cellFont({ size: 10 });
  numericDateCell.fill = solidFill(COLORS.YELLOW_INPUT);
  numericDateCell.numFmt = "0";
  numericDateCell.alignment = { horizontal: "right", vertical: "middle" };
  numericDateCell.border = thinBoxBorder();

  const docLabelCell = worksheet.getCell("E7");
  docLabelCell.value = "Documento";
  docLabelCell.font = cellFont({ size: 10, bold: true });
  docLabelCell.alignment = { horizontal: "left", vertical: "middle" };
  docLabelCell.border = { left: thinSide(), right: thinSide() };

  const docValueCell = worksheet.getCell("F7");
  docValueCell.value = resolvedDocCode;
  docValueCell.font = cellFont({ size: 10 });
  docValueCell.fill = solidFill(COLORS.SILVER);
  docValueCell.alignment = { horizontal: "center", vertical: "middle" };
  docValueCell.border = thinBoxBorder();

  const yearCell = worksheet.getCell("D8");
  yearCell.value = reportDate.getUTCFullYear();
  yearCell.font = cellFont({ size: 10 });
  yearCell.fill = solidFill(COLORS.YELLOW_INPUT);
  yearCell.alignment = { horizontal: "right", vertical: "middle" };
  yearCell.border = thinBoxBorder();

  const weekCell = worksheet.getCell("D9");
  weekCell.value = isoWeek(reportDate);
  weekCell.font = cellFont({ size: 10 });
  weekCell.fill = solidFill(COLORS.YELLOW_INPUT);
  weekCell.alignment = { horizontal: "right", vertical: "middle" };
  weekCell.border = thinBoxBorder();
  weekCell.note = "Semana que esta reportando. ";

  const legendTop = worksheet.getCell("G8");
  legendTop.value = "Campos ";
  legendTop.font = cellFont({ size: 10, italic: true });
  legendTop.alignment = { horizontal: "left", vertical: "middle" };

  const legendBottom = worksheet.getCell("G9");
  legendBottom.value = "obligatorios";
  legendBottom.font = cellFont({ size: 10, italic: true });
  legendBottom.alignment = { horizontal: "left", vertical: "middle" };

  const legendBox = worksheet.getCell("I9");
  legendBox.value = "";
  legendBox.fill = solidFill(COLORS.CYAN);
  legendBox.border = thinBoxBorder();

  // Right metadata block (K2:O8) with VLOOKUP connected to Archivo / Usuarios
  const safeCompany = sanitizeExcelText(report.company || "");
  const safeCoordinator = sanitizeExcelText(report.coordinator || "");
  const safeSection = sanitizeExcelText(report.section || "");
  const safeStatus = sanitizeExcelText(STATUS_LABELS.get(report.status) || report.status || "");

  const rightMeta = [
    {
      row: 2,
      label: "Sociedad:",
      codeVal: "",
      value: safeCompany,
      formula: buildVlookupFormula("L2", archivoTableRange, 2, `"${escapeFormulaText(safeCompany)}"`),
      fontSize: 10,
      hasBoxL: false
    },
    {
      row: 4,
      label: "Coordinador:",
      codeVal: coordinatorCode || "",
      value: safeCoordinator,
      formula: buildVlookupFormula("L4", usuariosTableRange, 2, '""'),
      fontSize: 8,
      hasBoxL: true
    },
    {
      row: 6,
      label: "Sección:",
      codeVal: "",
      value: safeSection,
      formula: buildVlookupFormula("L6", usuariosTableRange, 2, `"${escapeFormulaText(safeSection)}"`),
      fontSize: 8,
      hasBoxL: true
    },
    {
      row: 8,
      label: "Estado:",
      codeVal: "",
      value: safeStatus,
      formula: buildVlookupFormula("L8", usuariosTableRange, 2, `"${escapeFormulaText(safeStatus)}"`),
      fontSize: 8,
      hasBoxL: true
    }
  ];
  for (const item of rightMeta) {
    const labelCell = worksheet.getCell(item.row, 11);
    labelCell.value = item.label;
    labelCell.font = cellFont({ size: 10, bold: true });
    labelCell.alignment = { horizontal: "right", vertical: "middle" };

    if (item.hasBoxL) {
      const boxL = worksheet.getCell(item.row, 12);
      boxL.value = item.codeVal;
      boxL.font = cellFont({ size: 8 });
      boxL.alignment = { horizontal: "center", vertical: "middle" };
      boxL.border = thinBoxBorder();
    }

    worksheet.mergeCells(item.row, 13, item.row, 15);
    const valCell = worksheet.getCell(item.row, 13);
    valCell.value = { formula: item.formula, result: item.value };
    valCell.font = cellFont({ size: item.fontSize, bold: true });
    valCell.alignment = { horizontal: "left", vertical: "middle", wrapText: true };
    applyBoxBorder(worksheet, item.row, 13, item.row, 15);
  }

  // Row 10: UDP 1..9 merged 4-column blocks
  LOT_COLUMNS.forEach((startCol, index) => {
    const endCol = startCol + 3;
    worksheet.mergeCells(10, startCol, 10, endCol);
    const fillColor = index < 3
      ? COLORS.CYAN
      : (index % 2 === 1 ? COLORS.GRAY : COLORS.BLACK);
    const textColor = index < 3 ? COLORS.BLACK : "#FFFFFF";
    const cell = worksheet.getCell(10, startCol);
    cell.value = `UDP ${index + 1}`;
    cell.font = cellFont({ size: 10, bold: true, color: textColor === "#FFFFFF" ? "FFFFFFFF" : textColor });
    cell.alignment = { horizontal: "center", vertical: "middle" };
    for (let col = startCol; col <= endCol; col += 1) {
      worksheet.getCell(10, col).fill = solidFill(fillColor);
    }
    applyBoxBorder(worksheet, 10, startCol, 10, endCol);
  });

  // Row 11: Table headers
  const countCell = worksheet.getCell("A11");
  countCell.value = { formula: `COUNT(A12:A${lastTemplateRow})`, result: details.length };
  countCell.font = cellFont({ size: 10 });
  countCell.alignment = { horizontal: "right", vertical: "middle" };
  countCell.border = { right: thinSide() };

  worksheet.mergeCells("D11:F11");
  for (let col = 2; col <= 55; col += 1) {
    const cell = worksheet.getCell(11, col);
    if (col !== 5 && col !== 6) {
      cell.value = headers[col - 1];
    }

    let bgColor = COLORS.CYAN;
    let fgColor = COLORS.BLACK;
    if (col >= 27 && col <= 50) {
      const slotIndex = Math.floor((col - 15) / 4);
      bgColor = slotIndex % 2 === 1 ? COLORS.BLACK : COLORS.GRAY;
      fgColor = "FFFFFFFF";
    } else if (col === 51) {
      bgColor = COLORS.BLACK;
      fgColor = "FFFFFFFF";
    } else if (col === 52) {
      bgColor = COLORS.YELLOW_VAL;
      fgColor = COLORS.BLACK;
    }

    cell.fill = solidFill(bgColor);
    cell.font = cellFont({ size: 8, bold: true, color: fgColor });
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    if (col >= 4 && col <= 6) {
      const mergedBorder = { top: thinSide(), bottom: thinSide() };
      if (col === 4) mergedBorder.left = thinSide();
      if (col === 6) mergedBorder.right = thinSide();
      cell.border = mergedBorder;
    } else {
      cell.border = thinBoxBorder();
    }
  }

  // Style helper for RDT data & manual rows
  const mandatoryCols = new Set([3, 7, 10, 12]);
  const centerCols = new Set([2, 4, 5, 6, 53, 54, 55]);
  const leftCols = new Set([11, 51, 52]);
  const styleDataRow = (row) => {
    for (let col = 2; col <= 55; col += 1) {
      const cell = row.getCell(col);
      if (mandatoryCols.has(col)) {
        cell.fill = solidFill(COLORS.CYAN);
      }

      if (col === 52) {
        cell.font = cellFont({ size: 10, bold: true, color: COLORS.RED_TEXT });
      } else {
        cell.font = cellFont({ size: 8 });
      }

      const horizontal = leftCols.has(col)
        ? "left"
        : (centerCols.has(col) ? "center" : "right");
      cell.alignment = { horizontal, vertical: "middle", wrapText: true };

      if (col >= 4 && col <= 6) {
        const mergedBorder = { top: thinSide(), bottom: thinSide() };
        if (col === 4) mergedBorder.left = thinSide();
        if (col === 6) mergedBorder.right = thinSide();
        cell.border = mergedBorder;
      } else {
        cell.border = thinBoxBorder();
      }
    }
  };

  // Cached values per RDT row to feed BD cached results accurately
  const rdtCachedByRow = new Map();

  // Populated detail rows (row 12..lastDataRow, preserving 5-row blank separator before absent rows)
  laidOutRows.forEach(({ detail, rowNum, seq }) => {
    const row = worksheet.getRow(rowNum);
    row.height = 13.5;

    const labor = resolveLabor(detail, laborCatalog);
    const lots = splitLots(detail.location ?? "");
    const numericHours = detail.attendance === "AUSENTE"
      ? toFiniteNumber(detail.hours, 0)
      : toOptionalFiniteNumber(detail.hours);
    const numericQty = toFiniteNumber(detail.quantity, 0);
    const validationResult = numericQty > validationThreshold
      ? "Revisar Valor"
      : (numericQty > 0 ? "OK" : "Reporte debe ser mayor de 0");

    worksheet.mergeCells(rowNum, 4, rowNum, 6);

    const numCell = row.getCell(1);
    numCell.value = seq;
    numCell.font = cellFont({ size: 10 });
    numCell.alignment = { horizontal: "right", vertical: "middle" };
    numCell.border = { right: thinSide() };

    const safeWorkerCode = sanitizeExcelText(detail.workerCode);
    const safeWorkerName = sanitizeExcelText(detail.workerName);
    const safeLaborCode = sanitizeExcelText(labor.code);
    const safeLaborName = sanitizeExcelText(labor.name);
    const safeFarmCode = sanitizeExcelText(resolvedFarmCode);

    row.getCell(2).value = reportDate;
    row.getCell(2).numFmt = "dd/mm/yyyy";
    row.getCell(3).value = safeWorkerCode;
    row.getCell(3).numFmt = "@";
    row.getCell(4).value = {
      formula: buildVlookupFormula(`C${rowNum}`, workerTableRange, 2, '""'),
      result: safeWorkerName
    };
    row.getCell(7).value = numericHours;
    row.getCell(8).value = {
      formula: `IF(G${rowNum}="","",G${rowNum})`,
      result: numericHours === null ? "" : numericHours
    };
    row.getCell(9).value = {
      formula: `IF(C${rowNum}="","",$D$4)`,
      result: safeFarmCode
    };
    row.getCell(9).numFmt = "@";
    row.getCell(10).value = safeLaborCode;
    row.getCell(10).numFmt = "@";
    row.getCell(11).value = {
      formula: buildVlookupFormula(
        `J${rowNum}`,
        laborTableRange,
        2,
        safeLaborCode ? '""' : `"${escapeFormulaText(safeLaborName)}"`
      ),
      result: safeLaborName
    };

    const usesSingleLotArea = lots.length === 1 && numericQty > 0;
    if (usesSingleLotArea) {
      row.getCell(12).value = {
        formula: buildAreaSumFormula(rowNum, "0"),
        result: numericQty
      };
    } else {
      row.getCell(12).value = numericQty;
    }

    const unitVal = toOptionalFiniteNumber(labor.unitValue);
    const surchargeVal = toOptionalFiniteNumber(labor.surchargePct);
    row.getCell(13).value = unitVal;
    if (unitVal !== null) row.getCell(13).numFmt = "#,##0.##";
    row.getCell(14).value = surchargeVal;

    const udpCached = Array(LOT_COLUMNS.length * 4).fill("");
    lots.forEach((lot, lotIndex) => {
      if (lotIndex >= LOT_COLUMNS.length) return;
      const safeLot = sanitizeExcelText(lot);
      row.getCell(LOT_COLUMNS[lotIndex]).value = safeLot;
      udpCached[lotIndex * 4] = safeLot;
    });
    if (usesSingleLotArea) {
      row.getCell(16).value = numericQty;
      udpCached[1] = numericQty;
    }

    row.getCell(51).value = sanitizeExcelText(detail.observation || "");
    row.getCell(52).value = {
      formula: buildValidationFormula(`L${rowNum}`, validationThreshold),
      result: validationResult
    };
    row.getCell(53).value = sanitizeExcelText(detail.unit || "");
    row.getCell(54).value = sanitizeExcelText(ATTENDANCE_LABELS.get(detail.attendance) || detail.attendance || "");
    row.getCell(55).value = sanitizeExcelText(NOVELTY_LABELS.get(detail.novelty) || detail.novelty || "");

    styleDataRow(row);

    rdtCachedByRow.set(rowNum, [
      seq,
      reportDate,
      safeWorkerCode,
      safeWorkerName,
      numericHours === null ? "" : numericHours,
      numericHours === null ? "" : numericHours,
      safeFarmCode,
      safeLaborCode,
      safeLaborName,
      numericQty,
      unitVal === null ? "" : unitVal,
      surchargeVal === null ? "" : surchargeVal,
      ...udpCached
    ]);
  });

  // Pre-formatted blank template rows: both the 5-row absent separator (when present) and the 50 extra manual rows
  const populatedRowNums = new Set(laidOutRows.map((entry) => entry.rowNum));
  const populateBlankTemplateRow = (rowNum) => {
    const row = worksheet.getRow(rowNum);
    row.height = 13.5;
    worksheet.mergeCells(rowNum, 4, rowNum, 6);

    const numCell = row.getCell(1);
    numCell.value = {
      formula: `IF(C${rowNum}="","",COUNTA($C$12:C${rowNum}))`,
      result: ""
    };
    numCell.font = cellFont({ size: 10 });
    numCell.alignment = { horizontal: "right", vertical: "middle" };
    numCell.border = { right: thinSide() };

    row.getCell(2).numFmt = "dd/mm/yyyy";
    row.getCell(3).numFmt = "@";
    row.getCell(4).value = {
      formula: buildVlookupFormula(`C${rowNum}`, workerTableRange, 2, '""'),
      result: ""
    };
    row.getCell(8).value = {
      formula: `IF(G${rowNum}="","",G${rowNum})`,
      result: ""
    };
    row.getCell(9).value = {
      formula: `IF(C${rowNum}="","",$D$4)`,
      result: ""
    };
    row.getCell(9).numFmt = "@";
    row.getCell(10).numFmt = "@";
    row.getCell(11).value = {
      formula: buildVlookupFormula(`J${rowNum}`, laborTableRange, 2, '""'),
      result: ""
    };
    row.getCell(12).value = {
      formula: buildAreaSumFormula(rowNum, '""'),
      result: ""
    };
    row.getCell(52).value = {
      formula: buildValidationFormula(`L${rowNum}`, validationThreshold),
      result: ""
    };

    styleDataRow(row);
  };

  for (let rowNum = 12; rowNum <= lastTemplateRow; rowNum += 1) {
    if (!populatedRowNums.has(rowNum)) {
      populateBlankTemplateRow(rowNum);
    }
  }

  worksheet.pageSetup.printArea = `A1:BC${Math.max(11, lastDataRow)}`;

  // Sheets 2..6: Catalogs
  buildListaTrabajaSheet(workbook, workerCatalogRows);
  buildListaLaboresSheet(workbook, laborCatalogRows);
  buildFincasSheet(workbook, farmCatalogRows);
  buildSimpleCatalogSheet(workbook, "Archivo", "cod", adminCatalogRows);
  buildSimpleCatalogSheet(workbook, "Usuarios", "Cod", coordinatorCatalogRows);

  // Sheet 7: BD (formula-linked mirror of RDT including all 50 manual rows)
  buildBdSheet(workbook, lastTemplateRow, rdtCachedByRow);

  // Sheets 8..10: Analytical summary sheets
  const { uniqueLabors, uniqueWorkersByCode } = collectAggregates(details, laborCatalog);
  buildAnalisisSheet(workbook, report, details, uniqueWorkersByCode, workerCatalogRows, workersEndRow, bdLastRow);
  buildControlHorasSheet(workbook, details, uniqueLabors, uniqueWorkersByCode, workersEndRow, bdLastRow);
  buildDetalleLaborSheet(workbook, details, uniqueWorkersByCode, workersEndRow, bdLastRow);

  return workbook.xlsx.writeBuffer();
}

async function streamConsolidatedPayrollWorkbook({
  farm,
  company = "",
  periodCode = "",
  startDate = "",
  endDate = "",
  reports = [],
  labors = [],
  farmSettings = null
} = {}, outputStream) {
  if (!outputStream || typeof outputStream.write !== "function") {
    throw new Error("Se requiere un stream de salida válido para generar el consolidado.");
  }

  const laborCatalog = buildLaborCatalog(labors);
  const resolvedFarmCode = farmSettings?.externalCode || FARM_CODES.get(farm) || "";
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: outputStream,
    useStyles: true,
    useSharedStrings: false
  });
  workbook.creator = "RDT Digital";
  workbook.subject = `Consolidado Nómina ${farm} ${periodCode || `${startDate} a ${endDate}`}`;
  workbook.title = `Consolidado ${farm} ${periodCode || ""}`.trim();
  workbook.company = company || "";
  workbook.created = new Date();

  const detailRows = [];
  for (const report of reports) {
    const rawDetails = Array.isArray(report?.details) ? report.details : [];
    const { orderedDetails: details } = layoutRdtDetailRows(rawDetails);
    for (const detail of details) {
      const labor = resolveLabor(detail, laborCatalog);
      const qty = toFiniteNumber(detail.quantity, 0);
      const hrs = toOptionalFiniteNumber(detail.hours);
      const unitVal = toOptionalFiniteNumber(labor.unitValue);
      const surcharge = toFiniteNumber(labor.surchargePct, 0);
      const rawTotalPay = unitVal !== null
        ? Math.round(qty * unitVal * (1 + surcharge / 100) * 100) / 100
        : null;
      const totalPay = rawTotalPay !== null && Number.isFinite(rawTotalPay) ? rawTotalPay : null;
      detailRows.push({
        date: String(report.date ?? ""),
        section: report.coordinatorType || report.section || "",
        workerCode: String(detail.workerCode || ""),
        workerName: String(detail.workerName || ""),
        hours: hrs,
        farmCode: resolvedFarmCode,
        laborCode: labor.code,
        laborName: labor.name,
        laborId: detail.laborId,
        unit: detail.unit || "",
        quantity: qty,
        unitValue: unitVal,
        surchargePct: unitVal !== null ? surcharge : toOptionalFiniteNumber(labor.surchargePct),
        totalPay,
        location: detail.location || "",
        attendance: ATTENDANCE_LABELS.get(detail.attendance) || detail.attendance || "",
        isAbsent: detail.attendance === "AUSENTE" || ["AUSENCIA", "INCAPACIDAD", "PERMISO"].includes(detail.novelty),
        novelty: NOVELTY_LABELS.get(detail.novelty) || detail.novelty || "",
        observation: detail.observation || ""
      });
    }
  }
  detailRows.sort((a, b) => (
    String(a.date).localeCompare(String(b.date))
    || a.workerCode.localeCompare(b.workerCode, undefined, { numeric: true })
  ));

  // Sheet 1: RDT Consolidado
  const s1 = workbook.addWorksheet("RDT Consolidado", {
    views: [{ state: "frozen", ySplit: 6, showGridLines: true }]
  });
  s1.columns = [
    { width: 6 }, { width: 12 }, { width: 12 }, { width: 14 }, { width: 30 },
    { width: 11 }, { width: 11 }, { width: 12 }, { width: 26 }, { width: 11 },
    { width: 13 }, { width: 14 }, { width: 12 }, { width: 15 }, { width: 22 },
    { width: 13 }, { width: 14 }, { width: 24 }
  ];
  const s1TitleRow = s1.getRow(1);
  s1TitleRow.height = 20;
  s1TitleRow.getCell(1).value = sanitizeExcelText(
    `CONSOLIDADO RDT NÓMINA · ${String(farm || "").toUpperCase()}${company ? ` (${company})` : ""}`
  );
  s1TitleRow.getCell(1).font = cellFont({ size: 11, bold: true });
  s1TitleRow.getCell(1).fill = solidFill(COLORS.CYAN);
  s1TitleRow.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
  s1.mergeCells("A1:R1");
  s1TitleRow.commit();

  const s1MetaRow = s1.getRow(2);
  s1MetaRow.getCell(1).value = "Cód. Finca:";
  s1MetaRow.getCell(2).value = sanitizeExcelText(resolvedFarmCode);
  s1MetaRow.getCell(4).value = "Período:";
  s1MetaRow.getCell(5).value = sanitizeExcelText(periodCode || "Rango libre");
  s1MetaRow.getCell(7).value = "Desde:";
  s1MetaRow.getCell(8).value = sanitizeExcelText(startDate);
  s1MetaRow.getCell(10).value = "Hasta:";
  s1MetaRow.getCell(11).value = sanitizeExcelText(endDate);
  for (const colIdx of [1, 4, 7, 10]) {
    s1MetaRow.getCell(colIdx).font = cellFont({ size: 8, bold: true });
  }
  for (const colIdx of [2, 5, 8, 11]) {
    s1MetaRow.getCell(colIdx).font = cellFont({ size: 9 });
  }
  s1MetaRow.commit();

  for (let emptyR = 3; emptyR <= 5; emptyR += 1) {
    s1.getRow(emptyR).commit();
  }

  const s1Headers = [
    "#", "Fecha", "Sección", "Código Trab.", "Nombre del Trabajador",
    "Horas", "Cód. Finca", "Cód. Labor", "Nombre Labor", "Unidad",
    "Unidades", "Valor Unidad", "% Recargo", "Total a Pagar",
    "Lotes", "Asistencia", "Novedad", "Observaciones"
  ];
  const s1HeaderRow = s1.getRow(6);
  s1HeaderRow.height = 22;
  s1Headers.forEach((label, idx) => {
    const cell = s1HeaderRow.getCell(idx + 1);
    cell.value = label;
    cell.font = cellFont({ size: 8, bold: true });
    cell.fill = solidFill(COLORS.CYAN);
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = thinBoxBorder();
  });
  s1HeaderRow.commit();

  const workersMap = new Map();
  const laborsMap = new Map();

  detailRows.forEach((item, idx) => {
    const r = 7 + idx;
    const row = s1.getRow(r);
    row.getCell(1).value = idx + 1;
    row.getCell(2).value = sanitizeExcelText(item.date);
    row.getCell(3).value = sanitizeExcelText(item.section);
    row.getCell(4).value = sanitizeExcelText(item.workerCode);
    row.getCell(5).value = sanitizeExcelText(item.workerName);
    row.getCell(6).value = item.hours;
    row.getCell(7).value = sanitizeExcelText(item.farmCode);
    row.getCell(8).value = sanitizeExcelText(item.laborCode);
    row.getCell(9).value = sanitizeExcelText(item.laborName);
    row.getCell(10).value = sanitizeExcelText(item.unit);
    row.getCell(11).value = item.quantity;
    row.getCell(12).value = item.unitValue;
    if (item.unitValue !== null) row.getCell(12).numFmt = "#,##0.##";
    row.getCell(13).value = item.surchargePct;
    row.getCell(14).value = item.totalPay !== null
      ? { formula: `IF(L${r}="","",ROUND(K${r}*L${r}*(1+IF(M${r}="",0,M${r})/100),2))`, result: item.totalPay }
      : null;
    if (item.totalPay !== null) row.getCell(14).numFmt = "#,##0.00";
    row.getCell(15).value = sanitizeExcelText(item.location);
    row.getCell(16).value = sanitizeExcelText(item.attendance);
    row.getCell(17).value = sanitizeExcelText(item.novelty);
    row.getCell(18).value = sanitizeExcelText(item.observation);
    for (let c = 1; c <= 18; c += 1) {
      const cell = row.getCell(c);
      cell.font = cellFont({ size: 8 });
      cell.border = thinBoxBorder();
    }
    row.commit();

    if (!workersMap.has(item.workerCode)) {
      workersMap.set(item.workerCode, {
        workerCode: item.workerCode,
        workerName: item.workerName,
        dates: new Set(),
        absentDates: new Set(),
        hours: 0,
        units: 0,
        totalPay: 0
      });
    }
    const w = workersMap.get(item.workerCode);
    if (item.isAbsent) w.absentDates.add(item.date);
    else w.dates.add(item.date);
    w.hours += toFiniteNumber(item.hours, 0);
    w.units += toFiniteNumber(item.quantity, 0);
    if (item.totalPay !== null) w.totalPay += toFiniteNumber(item.totalPay, 0);

    const lKey = `${item.laborId}::${item.section}`;
    if (!laborsMap.has(lKey)) {
      laborsMap.set(lKey, {
        laborCode: item.laborCode,
        laborName: item.laborName,
        section: item.section,
        unit: item.unit,
        units: 0,
        hours: 0,
        totalPay: 0
      });
    }
    const l = laborsMap.get(lKey);
    l.units += toFiniteNumber(item.quantity, 0);
    l.hours += toFiniteNumber(item.hours, 0);
    if (item.totalPay !== null) l.totalPay += toFiniteNumber(item.totalPay, 0);
  });
  s1.commit();

  // Sheet 2: Nómina Trabajadores
  const s2 = workbook.addWorksheet("Nómina Trabajadores", { views: [{ showGridLines: true }] });
  s2.columns = [
    { width: 15 }, { width: 32 }, { width: 14 }, { width: 13 },
    { width: 14 }, { width: 12 }, { width: 16 }
  ];
  const s2TitleRow = s2.getRow(1);
  s2TitleRow.getCell(1).value = sanitizeExcelText(
    `NÓMINA POR TRABAJADOR · ${farm} ${periodCode ? `(${periodCode})` : ""}`.trim()
  );
  s2TitleRow.getCell(1).font = cellFont({ size: 10, bold: true });
  s2TitleRow.getCell(1).fill = solidFill(COLORS.ANALYSIS_GREEN_BG);
  s2TitleRow.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
  s2.mergeCells("A1:G1");
  s2TitleRow.commit();

  s2.getRow(2).commit();

  const s2HeaderRow = s2.getRow(3);
  ["Código Trabajador", "Nombre del Trabajador", "Días Trabajados", "Total Horas", "Total Unidades", "Ausencias", "Total a Pagar"]
    .forEach((label, idx) => {
      const cell = s2HeaderRow.getCell(idx + 1);
      cell.value = label;
      cell.font = cellFont({ size: 8, bold: true });
      cell.fill = solidFill(COLORS.CYAN);
      cell.border = thinBoxBorder();
    });
  s2HeaderRow.commit();

  const workerList = Array.from(workersMap.values()).sort((a, b) => a.workerName.localeCompare(b.workerName));
  let grandWorkerPay = 0;
  workerList.forEach((w) => {
    const pay = roundQuantity(w.totalPay);
    grandWorkerPay += pay;
    const row = s2.addRow([]);
    row.getCell(1).value = sanitizeExcelText(w.workerCode);
    row.getCell(2).value = sanitizeExcelText(w.workerName);
    row.getCell(3).value = w.dates.size;
    row.getCell(4).value = roundQuantity(w.hours);
    row.getCell(5).value = roundQuantity(w.units);
    row.getCell(6).value = w.absentDates.size;
    row.getCell(7).value = pay;
    row.getCell(7).numFmt = "#,##0.00";
    for (let c = 1; c <= 7; c += 1) {
      row.getCell(c).font = cellFont({ size: 8 });
      row.getCell(c).border = thinBoxBorder();
    }
    row.commit();
  });
  const s2TotalRowNum = 4 + workerList.length;
  const s2TotalRow = s2.getRow(s2TotalRowNum);
  s2TotalRow.getCell(1).value = "Total general";
  s2TotalRow.getCell(1).font = cellFont({ size: 8, bold: true });
  for (let c = 1; c <= 6; c += 1) {
    s2TotalRow.getCell(c).border = {
      top: thinSide(),
      bottom: thinSide(),
      ...(c === 1 ? { left: thinSide() } : {}),
      ...(c === 6 ? { right: thinSide() } : {})
    };
  }
  s2TotalRow.getCell(7).value = workerList.length > 0
    ? { formula: `SUM(G4:G${s2TotalRowNum - 1})`, result: roundQuantity(grandWorkerPay) }
    : 0;
  s2TotalRow.getCell(7).font = cellFont({ size: 8, bold: true });
  s2TotalRow.getCell(7).numFmt = "#,##0.00";
  s2TotalRow.getCell(7).border = thinBoxBorder();
  s2.mergeCells(s2TotalRowNum, 1, s2TotalRowNum, 6);
  s2TotalRow.commit();
  s2.commit();

  // Sheet 3: Resumen Labores
  const s3 = workbook.addWorksheet("Resumen Labores", { views: [{ showGridLines: true }] });
  s3.columns = [
    { width: 14 }, { width: 30 }, { width: 14 }, { width: 12 },
    { width: 15 }, { width: 13 }, { width: 16 }
  ];
  const s3TitleRow = s3.getRow(1);
  s3TitleRow.getCell(1).value = sanitizeExcelText(
    `RESUMEN POR LABOR · ${farm} ${periodCode ? `(${periodCode})` : ""}`.trim()
  );
  s3TitleRow.getCell(1).font = cellFont({ size: 10, bold: true });
  s3TitleRow.getCell(1).fill = solidFill(COLORS.ANALYSIS_GREEN_BG);
  s3TitleRow.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
  s3.mergeCells("A1:G1");
  s3TitleRow.commit();

  s3.getRow(2).commit();

  const s3HeaderRow = s3.getRow(3);
  ["Código Labor", "Nombre Labor", "Sección", "Unidad", "Total Unidades", "Total Horas", "Total a Pagar"]
    .forEach((label, idx) => {
      const cell = s3HeaderRow.getCell(idx + 1);
      cell.value = label;
      cell.font = cellFont({ size: 8, bold: true });
      cell.fill = solidFill(COLORS.CYAN);
      cell.border = thinBoxBorder();
    });
  s3HeaderRow.commit();

  const laborList = Array.from(laborsMap.values()).sort((a, b) => a.laborName.localeCompare(b.laborName));
  let grandLaborPay = 0;
  laborList.forEach((l) => {
    const pay = roundQuantity(l.totalPay);
    grandLaborPay += pay;
    const row = s3.addRow([]);
    row.getCell(1).value = sanitizeExcelText(l.laborCode);
    row.getCell(2).value = sanitizeExcelText(l.laborName);
    row.getCell(3).value = sanitizeExcelText(l.section);
    row.getCell(4).value = sanitizeExcelText(l.unit);
    row.getCell(5).value = roundQuantity(l.units);
    row.getCell(6).value = roundQuantity(l.hours);
    row.getCell(7).value = pay;
    row.getCell(7).numFmt = "#,##0.00";
    for (let c = 1; c <= 7; c += 1) {
      row.getCell(c).font = cellFont({ size: 8 });
      row.getCell(c).border = thinBoxBorder();
    }
    row.commit();
  });
  const s3TotalRowNum = 4 + laborList.length;
  const s3TotalRow = s3.getRow(s3TotalRowNum);
  s3TotalRow.getCell(1).value = "Total general";
  s3TotalRow.getCell(1).font = cellFont({ size: 8, bold: true });
  for (let c = 1; c <= 6; c += 1) {
    s3TotalRow.getCell(c).border = {
      top: thinSide(),
      bottom: thinSide(),
      ...(c === 1 ? { left: thinSide() } : {}),
      ...(c === 6 ? { right: thinSide() } : {})
    };
  }
  s3TotalRow.getCell(7).value = laborList.length > 0
    ? { formula: `SUM(G4:G${s3TotalRowNum - 1})`, result: roundQuantity(grandLaborPay) }
    : 0;
  s3TotalRow.getCell(7).font = cellFont({ size: 8, bold: true });
  s3TotalRow.getCell(7).numFmt = "#,##0.00";
  s3TotalRow.getCell(7).border = thinBoxBorder();
  s3.mergeCells(s3TotalRowNum, 1, s3TotalRowNum, 6);
  s3TotalRow.commit();
  s3.commit();

  await workbook.commit();
}

async function buildConsolidatedPayrollWorkbook(payload = {}) {
  const passThrough = new PassThrough();
  const chunks = [];
  const collected = new Promise((resolve, reject) => {
    passThrough.on("data", (chunk) => chunks.push(chunk));
    passThrough.on("end", () => resolve(Buffer.concat(chunks)));
    passThrough.on("error", reject);
  });
  try {
    await streamConsolidatedPayrollWorkbook(payload, passThrough);
  } catch (err) {
    passThrough.destroy(err);
    await collected.catch(() => {});
    throw err;
  }
  return collected;
}

function sectionOrderRank(report) {
  const type = report?.coordinatorType || report?.section || "";
  if (type === "Campo") return 0;
  if (type === "Empacadora") return 1;
  return 2;
}

function mergeDailyRdtReports(reports) {
  const list = Array.isArray(reports) ? reports.filter(Boolean) : [];
  if (list.length === 0) {
    throw new Error("Se requiere al menos un reporte para generar el Excel diario.");
  }
  const ordered = [...list].sort((a, b) => (
    sectionOrderRank(a) - sectionOrderRank(b)
    || String(a.updatedAt || "").localeCompare(String(b.updatedAt || ""))
    || String(a.id || "").localeCompare(String(b.id || ""))
  ));

  const first = ordered[0];
  const uniqueSections = [];
  const uniqueCoordinators = [];
  const uniquePeriodCodes = [];
  const details = [];

  for (const report of ordered) {
    const sec = String(report.coordinatorType || report.section || "").trim();
    if (sec && !uniqueSections.includes(sec)) uniqueSections.push(sec);

    const coord = String(report.coordinator || "").trim();
    if (coord && !uniqueCoordinators.includes(coord)) uniqueCoordinators.push(coord);

    const period = String(report.periodCode || "").trim();
    if (period && !uniquePeriodCodes.includes(period)) uniquePeriodCodes.push(period);

    if (Array.isArray(report.details)) {
      details.push(...report.details);
    }
  }

  return {
    id: ordered.map((r) => r.id).filter(Boolean).join("+"),
    date: first.date,
    farm: first.farm,
    company: ordered.find((r) => r.company)?.company || "",
    section: uniqueSections.join(" + ") || first.section || "",
    coordinator: uniqueCoordinators.join(" / "),
    periodCode: uniquePeriodCodes.join(" / "),
    status: first.status || "ENVIADO",
    details
  };
}

function buildDailyRdtWorkbook(reports, options = {}) {
  return buildRdtWorkbook(mergeDailyRdtReports(reports), options);
}

module.exports = {
  buildRdtWorkbook,
  buildDailyRdtWorkbook,
  mergeDailyRdtReports,
  buildConsolidatedPayrollWorkbook,
  streamConsolidatedPayrollWorkbook,
  sanitizeExcelText,
  BD_SOURCE_COLS,
  RDT_SHEET_NAMES,
  EXTRA_MANUAL_ROWS,
  getValidationThreshold
};
