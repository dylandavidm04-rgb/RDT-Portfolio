"use strict";

const catalog = require("../../assets/js/domain-catalog");
const {
  expandDetailsByLot,
  isEmpacadoraLocation,
  parseAssignedLots,
  splitLocationTokens,
  splitLots
} = require("../../assets/js/domain-lots");

const FARMS = new Set(catalog.FARMS);
const FARM_COMPANIES = new Map(Object.entries(catalog.FARM_COMPANIES));
const UNITS = new Set(catalog.UNITS);
const NOVELTIES = new Set(catalog.NOVELTIES.map((item) => item.value));
const ABSENCE_NOVELTIES = new Set(catalog.ABSENCE_NOVELTIES);
const NOVELTY_LABOR_IDS = new Set(catalog.NOVELTY_LABOR_IDS || []);
const ABSENCE_LABOR_IDS = new Set(Object.keys(catalog.ABSENCE_LABOR_NOVELTY_MAP || {}));
const STATUSES = new Set(catalog.STATUSES);

function isOptionalLotLabor(laborId) {
  const key = String(laborId || "").trim().toLowerCase();
  return Boolean(key && (NOVELTY_LABOR_IDS.has(key) || ABSENCE_LABOR_IDS.has(key)));
}
const STATUS_TRANSITIONS = new Map(Object.entries(catalog.STATUS_TRANSITIONS));
const LABOR_CATALOG = catalog.LABORS;
const LABORS = new Set(LABOR_CATALOG.map((labor) => labor.id));
const LABOR_UNITS = new Map(LABOR_CATALOG.map((labor) => [labor.id, labor.unit]));
const LABOR_COORDINATOR_TYPES = new Map(LABOR_CATALOG.map((labor) => [labor.id, labor.coordinatorType || null]));
const MAX_DAILY_HOURS = catalog.MAX_DAILY_HOURS;
const MAX_WEDNESDAY_HOURS = catalog.MAX_WEDNESDAY_HOURS;
const getMaxDailyHours = catalog.getMaxDailyHours;

function validationError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function parseDecimal(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) {
    return Number.NaN;
  }
  return Number(value);
}

function validateReport(input, user, status, workerCodes, options = {}) {
  if (typeof input.id !== "string" || !/^[\w-]{1,80}$/.test(input.id)) {
    throw validationError("El identificador del reporte no es válido.");
  }
  const parsedDate = typeof input.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.date)
    ? new Date(`${input.date}T00:00:00Z`)
    : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== input.date) {
    throw validationError("La fecha del reporte no es válida.");
  }
  const validFarms = options.validFarms instanceof Set
    ? options.validFarms
    : (Array.isArray(options.validFarms) ? new Set(options.validFarms) : FARMS);
  const farmCompanies = options.farmCompanies instanceof Map
    ? options.farmCompanies
    : (options.farmCompanies && typeof options.farmCompanies === "object"
      ? new Map(Object.entries(options.farmCompanies))
      : FARM_COMPANIES);
  const authorizedFarms = Array.isArray(user?.farms) ? user.farms : [user?.farm];
  if (!user || !validFarms.has(input.farm) || !authorizedFarms.includes(input.farm)) {
    throw validationError("No tienes permiso para registrar reportes en esa finca.", 403);
  }
  const company = farmCompanies.get(input.farm);
  if (!company || input.company !== company) {
    throw validationError("La empresa seleccionada no corresponde a la finca del coordinador.");
  }
  if (typeof (input.section || "") !== "string" || (input.section || "").length > 80) {
    throw validationError("La sección supera el máximo de 80 caracteres.");
  }
  if (!Array.isArray(input.details) || input.details.length > 500) {
    throw validationError("El detalle debe ser una lista de hasta 500 líneas.");
  }
  if (!STATUSES.has(status)) {
    throw validationError("El estado solicitado no es válido.");
  }
  if (status !== "BORRADOR" && input.details.length === 0) {
    throw validationError("Agrega al menos un trabajador antes de enviar.");
  }

  const maxDailyHours = getMaxDailyHours(input.date);
  const coordinatorType = user?.coordinatorType === "Empacadora" ? "Empacadora" : "Campo";
  const attendanceByWorker = new Map();
  const hoursByWorker = new Map();
  const details = input.details.map((detail, index) => {
    if (!detail || typeof detail !== "object") {
      throw validationError(`La línea ${index + 1} no es válida.`);
    }
    const text = (field, maxLength, required) => {
      const value = detail[field];
      if (typeof value !== "string" || value.length > maxLength || (required && !value.trim())) {
        throw validationError(`Revisa el campo ${field} en la línea ${index + 1}.`);
      }
      return value.trim();
    };
    const laborId = text("laborId", 80, true);
    const quantity = detail.quantity === "" || detail.quantity === null
      ? 0
      : parseDecimal(detail.quantity);
    const hours = detail.hours === "" || detail.hours === null || detail.hours === undefined
      ? null
      : parseDecimal(detail.hours);
    const attendance = detail.attendance || (detail.novelty === "AUSENCIA" ? "AUSENTE" : "PENDIENTE");
    const laborUnits = options.laborUnits || LABOR_UNITS;
    const laborTypes = options.laborTypes || LABOR_COORDINATOR_TYPES;
    const laborType = laborTypes.get(laborId) || null;
    if (laborType && laborType !== coordinatorType) {
      throw validationError(`La labor "${laborId}" pertenece a ${laborType} y no está disponible para coordinadores de ${coordinatorType}.`);
    }
    const laborExists = options.laborUnits ? laborUnits.has(laborId) : LABORS.has(laborId);
    if (!laborExists || !Number.isFinite(quantity) || quantity < 0
      || !UNITS.has(detail.unit) || laborUnits.get(laborId) !== detail.unit || !NOVELTIES.has(detail.novelty)
      || !["PENDIENTE", "PRESENTE", "AUSENTE"].includes(attendance)
      || (attendance === "AUSENTE" && !ABSENCE_NOVELTIES.has(detail.novelty))
      || (attendance !== "AUSENTE" && ABSENCE_NOVELTIES.has(detail.novelty))
      || (attendance === "AUSENTE"
        && (quantity !== 0 || (hours !== null && hours !== 0)))
      || (hours !== null && (!Number.isFinite(hours) || hours < 0))) {
      throw validationError(`Revisa labor, unidad, cantidad, horas o novedad en la línea ${index + 1}.`);
    }
    if (hours !== null && hours > maxDailyHours) {
      throw validationError(`Las horas trabajadas en la línea ${index + 1} no pueden superar ${maxDailyHours} horas diarias.`);
    }
    const workerCode = text("workerCode", 20, true);
    if (hours !== null && attendance !== "AUSENTE") {
      const totalWorkerHours = Math.round(((hoursByWorker.get(workerCode) || 0) + hours) * 10000) / 10000;
      if (totalWorkerHours > maxDailyHours) {
        throw validationError(`Las horas acumuladas del trabajador ${workerCode} no pueden superar ${maxDailyHours} horas diarias.`);
      }
      hoursByWorker.set(workerCode, totalWorkerHours);
    }
    const previousAttendance = attendanceByWorker.get(workerCode);
    if (previousAttendance && previousAttendance !== attendance) {
      throw validationError(`La asistencia debe coincidir en todas las tareas del trabajador ${workerCode}.`);
    }
    attendanceByWorker.set(workerCode, attendance);
    if (options.enforceWorkerCodes && !workerCodes?.has(workerCode)) {
      throw validationError(`El trabajador ${workerCode} no pertenece al padrón activo de esta finca.`);
    }
    const locationOptional = coordinatorType === "Empacadora" || isOptionalLotLabor(laborId);
    const rawLocation = detail.location;
    let location;
    if (rawLocation === null || rawLocation === undefined) {
      if (!locationOptional) {
        throw validationError(`Revisa el campo location en la línea ${index + 1}.`);
      }
      location = "";
    } else if (typeof rawLocation !== "string" || rawLocation.length > 250 || (!locationOptional && !rawLocation.trim())) {
      throw validationError(`Revisa el campo location en la línea ${index + 1}.`);
    } else {
      location = rawLocation.trim();
    }
    if (status === "EN_JORNADA" || status === "ENVIADO") {
      splitLots(location);
    }
    if (coordinatorType !== "Empacadora" && isEmpacadoraLocation(location)) {
      throw validationError('Solo los coordinadores de Empacadora pueden asignar "Empacadora" como lote.');
    }
    const parsedLots = parseAssignedLots(location);
    const locationParts = parsedLots.length > 1 ? parsedLots : splitLocationTokens(location);
    if (locationParts.length > 1
      && locationParts.some((lot) => isEmpacadoraLocation(lot))
      && locationParts.some((lot) => !isEmpacadoraLocation(lot))) {
      throw validationError('No se puede mezclar "Empacadora" con lotes de campo en una misma tarea.');
    }
    return {
      workerCode,
      workerName: text("workerName", 120, true),
      laborId,
      location,
      quantity,
      unit: detail.unit,
      hours,
      novelty: detail.novelty,
      attendance,
      observation: text("observation", 200, false)
    };
  });
  return {
    id: input.id,
    date: input.date,
    farm: input.farm,
    company,
    section: (input.section || "").trim(),
    status,
    details
  };
}

function assertStatusTransition(currentStatus, nextStatus) {
  if (!STATUSES.has(currentStatus) || STATUS_TRANSITIONS.get(currentStatus) !== nextStatus) {
    throw validationError("La jornada ya no está en el estado esperado.", 409);
  }
}

function assertCanStart(details) {
  if (details.length === 0) {
    throw validationError("Agrega al menos una tarea antes de continuar.");
  }
  if (details.some((detail) => detail.attendance === "PENDIENTE")) {
    throw validationError("Confirma la asistencia de todos los trabajadores antes de iniciar la jornada.");
  }
}

function assertCanSend(details) {
  if (details.length === 0) {
    throw validationError("Agrega al menos una tarea antes de continuar.");
  }
  if (details.some((detail) => detail.attendance === "PENDIENTE")) {
    throw validationError("Confirma la asistencia de todos los trabajadores antes de enviar a nómina.");
  }
  const presentHoursByWorker = new Map();
  for (const detail of details) {
    if (detail.attendance !== "AUSENTE") {
      const rawHours = detail.hours;
      const numericHours = rawHours === null || rawHours === undefined || rawHours === ""
        ? Number.NaN
        : parseDecimal(rawHours);
      const workerCode = String(detail.workerCode ?? detail.worker_code ?? "").trim();
      if (!Number.isFinite(numericHours) || numericHours < 0 || (!workerCode && numericHours <= 0)) {
        throw validationError("Registra las horas trabajadas de cada tarea antes de cerrar la jornada.");
      }
      if (workerCode) {
        presentHoursByWorker.set(
          workerCode,
          Math.round(((presentHoursByWorker.get(workerCode) || 0) + numericHours) * 10000) / 10000
        );
      }
    }
  }
  for (const totalHours of presentHoursByWorker.values()) {
    if (totalHours <= 0) {
      throw validationError("Cada trabajador presente debe registrar horas mayores a 0 en al menos una tarea antes de cerrar la jornada.");
    }
  }
  for (const detail of details) {
    if (typeof detail.location === "string") {
      splitLots(detail.location);
    }
  }
}

function assertWorkerHoursAndAttendance(details, date, { allowPending = true } = {}) {
  const maxDailyHours = getMaxDailyHours(date);
  const attendanceByWorker = new Map();
  const hoursByWorker = new Map();
  for (let index = 0; index < details.length; index += 1) {
    const detail = details[index];
    const workerCode = String(detail?.workerCode ?? detail?.worker_code ?? "").trim();
    const attendance = detail?.attendance;
    const rawHours = detail?.hours;
    const hours = rawHours === "" || rawHours === null || rawHours === undefined
      ? null
      : parseDecimal(rawHours);
    if (hours !== null && (!Number.isFinite(hours) || hours < 0)) {
      throw validationError(`Revisa las horas en la línea ${index + 1}.`);
    }
    if (hours !== null && hours > maxDailyHours) {
      throw validationError(`Las horas trabajadas en la línea ${index + 1} no pueden superar ${maxDailyHours} horas diarias.`);
    }
    if (hours !== null && attendance !== "AUSENTE") {
      const totalWorkerHours = Math.round(((hoursByWorker.get(workerCode) || 0) + hours) * 10000) / 10000;
      if (totalWorkerHours > maxDailyHours) {
        throw validationError(`Las horas acumuladas del trabajador ${workerCode} no pueden superar ${maxDailyHours} horas diarias.`);
      }
      hoursByWorker.set(workerCode, totalWorkerHours);
    }
    if (!allowPending && attendance === "PENDIENTE") {
      throw validationError("Confirma la asistencia de todos los trabajadores antes de continuar.");
    }
    const previousAttendance = attendanceByWorker.get(workerCode);
    if (previousAttendance && previousAttendance !== attendance) {
      throw validationError(`La asistencia debe coincidir en todas las tareas del trabajador ${workerCode}.`);
    }
    attendanceByWorker.set(workerCode, attendance);
  }
}

module.exports = {
  MAX_DAILY_HOURS,
  MAX_WEDNESDAY_HOURS,
  getMaxDailyHours,
  UNITS,
  assertCanSend,
  assertCanStart,
  assertStatusTransition,
  assertWorkerHoursAndAttendance,
  expandDetailsByLot,
  isEmpacadoraLocation,
  isOptionalLotLabor,
  parseAssignedLots,
  splitLots,
  validateReport
};
