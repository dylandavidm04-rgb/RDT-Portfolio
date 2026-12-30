import { resolveLaborCode } from "./labor-search.js";
import { localDateString } from "./utils.js";

export const data = window.RDT_DATA;
export const baseLaborsCatalog = Array.isArray(data?.labors) ? data.labors.slice() : [];
export const offlineStore = window.RDTOfflineStore || null;
export const MAX_DAILY_HOURS = window.RDT_CATALOG?.MAX_DAILY_HOURS || 9;
export const getMaxDailyHours = (isoDate) => (
  typeof window.RDT_CATALOG?.getMaxDailyHours === "function"
    ? window.RDT_CATALOG.getMaxDailyHours(isoDate)
    : MAX_DAILY_HOURS
);
export const FARMS = Array.isArray(window.RDT_CATALOG?.FARMS)
  ? window.RDT_CATALOG.FARMS.slice()
  : ["Taiwan", "Tábano", "Venecia"];
export const companyByFarm = window.RDT_CATALOG?.FARM_COMPANIES || {
  "Tábano": "Agrotes",
  Taiwan: "Agrogaira",
  Venecia: "Agrotes"
};
export const VOICE_MULTI_VALUE = "__VOICE_MULTI__";
export const PREREPARTO_DRAFT_PREFIX = "rdt-prereparto-draft:";
export const CIERRE_DRAFT_PREFIX = "rdt-cierre-draft:";
export const ABSENCE_LABOR_NOVELTY_MAP = window.RDT_CATALOG?.ABSENCE_LABOR_NOVELTY_MAP || {
  vacaciones: "PERMISO",
  "licencia-no-remunerada": "PERMISO",
  "permiso-no-remunerado": "PERMISO",
  "incap-enfermedad-gral-mayor-2-dias": "INCAPACIDAD",
  "dos-primeros-dias-incap-enfermedad-general": "INCAPACIDAD",
  "incap-accidente-trabajo": "INCAPACIDAD",
  "ausencia-no-justificada-anj": "AUSENCIA"
};
export const NOVELTY_LABOR_IDS = new Set(
  Array.isArray(window.RDT_CATALOG?.NOVELTY_LABOR_IDS)
    ? window.RDT_CATALOG.NOVELTY_LABOR_IDS
    : [
      "comite-de-prima",
      "reunion-comite-obrero",
      "evento-sindical",
      "ausencia-no-justificada-anj",
      "licencia-no-remunerada",
      "permiso-no-remunerado",
      "permiso-sindical-prom-ano",
      "permiso-remunerado",
      "vacaciones",
      "incap-enfermedad-gral-mayor-2-dias",
      "dos-primeros-dias-incap-enfermedad-general",
      "incap-accidente-trabajo"
    ]
);

export function getAbsenceLaborNovelty(laborId) {
  const key = String(laborId || "").trim().toLowerCase();
  return ABSENCE_LABOR_NOVELTY_MAP[key] || null;
}

export function isAbsenceLabor(laborId) {
  return Boolean(getAbsenceLaborNovelty(laborId));
}

export function isOptionalLotLabor(laborId) {
  const key = String(laborId || "").trim().toLowerCase();
  return Boolean(key && (NOVELTY_LABOR_IDS.has(key) || ABSENCE_LABOR_NOVELTY_MAP[key]));
}

const normalizeLaborKey = (value) => String(value || "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .trim()
  .toLowerCase();

const baseLaborTypeById = new Map(baseLaborsCatalog.map((labor) => [labor.id, labor.coordinatorType || null]));
const baseLaborTypeByName = new Map(baseLaborsCatalog.map((labor) => [normalizeLaborKey(labor.name), labor.coordinatorType || null]));
const baseLaborCodeById = new Map(
  baseLaborsCatalog.map((labor) => [labor.id, String(labor.externalCode ?? labor.sapCode ?? "").trim()])
);
const baseLaborCodeByName = new Map(
  baseLaborsCatalog.map((labor) => [normalizeLaborKey(labor.name), String(labor.externalCode ?? labor.sapCode ?? "").trim()])
);

export function getBaseLaborCode(labor) {
  if (!labor || typeof labor !== "object") return "";
  return String(
    baseLaborCodeById.get(labor.id)
    || baseLaborCodeByName.get(normalizeLaborKey(labor.name))
    || ""
  ).trim();
}

export function getLaborCode(labor) {
  return resolveLaborCode(labor, getBaseLaborCode);
}

export const adminData = {
  dashboard: null,
  farms: [],
  coordinators: [],
  workers: [],
  allWorkers: [],
  labors: [],
  farmAdmins: [],
  occupiedFarms: [],
  almacenistas: [],
  occupiedAlmacenistaFarms: []
};

export const activeReport = {
  id: null,
  date: localDateString(1),
  farm: "",
  company: "",
  section: "",
  status: "BORRADOR",
  updatedAt: null,
  serverUpdatedAt: null,
  details: []
};

export const state = {
  currentUser: null,
  reports: [],
  reportsHasMore: false,
  currentFarmWorkers: [],
  workerDirectory: new Map(),
  workerNameDirectory: new Map(),
  allLaborsCatalog: baseLaborsCatalog.slice(),
  loadedContextFarm: null,
  activeView: "capture",
  previousView: "capture",
  reportReturnView: "history",
  planningScope: "all",
  isSyncingOffline: false,
  cierreSyncTimer: null,
  hasUnsavedPrereparto: false,
  isRestoringPrerepartoDraft: false,
  hasUnsavedCierreChanges: false,
  prerepartoDraft: null,
  manualWorkerMode: false,
  reassignManualMode: false,
  voiceSelectedWorkers: [],
  reassignTargetDetail: null,
  adminEditState: null,
  adminSelectedFarmFilter: "",
  adminCoordFarmFilter: "",
  adminWorkerFarmFilter: "",
  dashStatusFilter: "ALL",
  dashSectionFilter: "ALL",
  dashDaysRange: 14,
  adminCoordSectionFilter: "ALL",
  adminLaborSectionFilter: "ALL",
  adminType: "Campo",
  assignedWorkerKeys: new Set(),
  preAccordionState: new Map(),
  cierreAccordionState: new Map(),
  cierreWorkerBoxes: new WeakMap()
};

export function isAdminUser(user = state.currentUser) {
  return Boolean(user && (user.role === "ADMIN" || user.role === "FARM_ADMIN"));
}

export function isFarmAdmin(user = state.currentUser) {
  return Boolean(user && user.role === "FARM_ADMIN");
}

export function isAlmacenista(user = state.currentUser) {
  return Boolean(user && user.role === "ALMACENISTA");
}

export function setFarmsCatalog(farmsList = []) {
  const list = Array.isArray(farmsList) ? farmsList : [];
  adminData.farms = list;
  const names = list.map((item) => item.name).filter(Boolean);
  if (names.length > 0) {
    FARMS.splice(0, FARMS.length, ...names);
  }
  for (const item of list) {
    if (item && item.name) {
      companyByFarm[item.name] = item.company || "";
    }
  }
}

export function syncFarmSelectElements() {
  const filterSelects = [
    ["admin-farm-filter", "adminSelectedFarmFilter"],
    ["admin-coordinators-farm-filter", "adminCoordFarmFilter"],
    ["admin-workers-farm-filter", "adminWorkerFarmFilter"]
  ];
  for (const [id, stateKey] of filterSelects) {
    const selectEl = document.getElementById(id);
    if (!selectEl) continue;
    const prev = state[stateKey] || selectEl.value;
    const options = [new Option("Todas las fincas", ""), ...FARMS.map((farm) => new Option(farm, farm))];
    selectEl.replaceChildren(...options);
    const nextValue = FARMS.includes(prev) ? prev : "";
    selectEl.value = nextValue;
    state[stateKey] = nextValue;
  }
  const workerFarmSelect = document.querySelector('#admin-worker-form [name="farm"]');
  if (workerFarmSelect) {
    const prev = workerFarmSelect.value;
    const options = [new Option("Selecciona una finca", ""), ...FARMS.map((farm) => new Option(farm, farm))];
    workerFarmSelect.replaceChildren(...options);
    workerFarmSelect.value = FARMS.includes(prev) ? prev : "";
  }
}

export function activeFarm() {
  return activeReport.farm || state.currentUser?.farm || "";
}

export function companyForCurrentUser() {
  return companyByFarm[activeReport.farm || state.currentUser?.farm] || "";
}

export function canManuallyEnterWorker() {
  return state.workerDirectory.size === 0 || Boolean(state.manualWorkerMode);
}

export function isEmpacadoraCoordinator() {
  return state.currentUser?.coordinatorType === "Empacadora";
}

export function isEmpacadoraLocation(location) {
  if (window.RDT_LOTS && typeof window.RDT_LOTS.isEmpacadoraLocation === "function") {
    return window.RDT_LOTS.isEmpacadoraLocation(location);
  }
  if (typeof location !== "string") return false;
  const normalized = location
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return /\bempacadora\b/.test(normalized);
}

export function normalizeAssignedLocation(location) {
  const trimmed = String(location || "").trim();
  if (!trimmed) return "";
  if (isEmpacadoraCoordinator() && /^(?:(?:en\s+(?:el\s+|la\s+)?)?(?:lotes?\s+)?)?empacadora$/i.test(
    trimmed.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  )) {
    return "Empacadora";
  }
  return trimmed;
}

export function isPrerepartoStage() {
  return activeReport.status === "BORRADOR" && !(state.reportReturnView === "planning" && Boolean(activeReport.id));
}

export function isRepartoStage() {
  return activeReport.status === "BORRADOR" && state.reportReturnView === "planning" && Boolean(activeReport.id);
}

export function isCierreStage() {
  return activeReport.status === "EN_JORNADA" || activeReport.status === "ENVIADO";
}

export function normalizeDetailForState(detail = {}, status = activeReport.status) {
  const hasRecordedHours = detail.hours !== null && detail.hours !== undefined && String(detail.hours).trim() !== "";
  const isAbsent = detail.attendance === "AUSENTE";
  let quantity = detail.quantity ?? "";
  let hours = detail.hours ?? "";
  if (status === "EN_JORNADA" && !isAbsent) {
    quantity = (detail.quantity === "" || detail.quantity === null || detail.quantity === undefined
      || (Number(detail.quantity) === 0 && !hasRecordedHours))
      ? ""
      : String(detail.quantity).trim();
    hours = hasRecordedHours ? String(detail.hours).trim() : "";
  } else {
    quantity = quantity === null || quantity === undefined ? "" : String(quantity);
    hours = hours === null || hours === undefined ? "" : String(hours);
  }
  return {
    workerCode: String(detail.workerCode || "").trim(),
    workerName: String(detail.workerName || "").trim(),
    laborId: String(detail.laborId || "").trim(),
    location: String(detail.location || "").trim(),
    quantity,
    unit: String(detail.unit || "").trim(),
    hours,
    novelty: String(detail.novelty || "NINGUNA").trim(),
    attendance: String(detail.attendance || "PENDIENTE").trim(),
    observation: String(detail.observation || "").trim()
  };
}

export function enrichLaborCatalog(catalog) {
  if (!Array.isArray(catalog)) return [];
  return catalog.map((labor) => ({
    ...labor,
    externalCode: resolveLaborCode(labor, getBaseLaborCode),
    coordinatorType: labor.coordinatorType !== undefined
      ? (labor.coordinatorType || null)
      : (baseLaborTypeById.get(labor.id)
        || baseLaborTypeByName.get(normalizeLaborKey(labor.name))
        || null)
  }));
}

export function buildAllLaborsCatalog(catalog) {
  const merged = new Map();
  const coordType = state.currentUser?.role === "COORDINATOR"
    ? (state.currentUser.coordinatorType === "Empacadora" ? "Empacadora" : "Campo")
    : null;
  for (const labor of baseLaborsCatalog) {
    // Para coordinadores, solo incluir del catálogo base las labores de la sección opuesta
    // (para informar rechazo por sección en voz), evitando resucitar labores desactivadas de su propia finca.
    if (!coordType || (labor.coordinatorType && labor.coordinatorType !== coordType)) {
      merged.set(labor.id, labor);
    }
  }
  for (const labor of enrichLaborCatalog(catalog)) {
    merged.set(labor.id, labor);
  }
  return [...merged.values()];
}

export function filterLaborsForCurrentUser(catalog) {
  const enriched = enrichLaborCatalog(catalog);
  if (!state.currentUser || state.currentUser.role !== "COORDINATOR") return enriched;
  const type = state.currentUser.coordinatorType === "Empacadora" ? "Empacadora" : "Campo";
  return enriched.filter((labor) => !labor.coordinatorType || labor.coordinatorType === type);
}

export function resetSessionState() {
  state.prerepartoDraft = null;
  state.hasUnsavedPrereparto = false;
  state.hasUnsavedCierreChanges = false;
  state.currentUser = null;
  state.reports = [];
  state.reportsHasMore = false;
  state.currentFarmWorkers = [];
  state.workerDirectory.clear();
  state.workerNameDirectory.clear();
  state.voiceSelectedWorkers = [];
  state.preAccordionState.clear();
  state.cierreAccordionState.clear();
  state.cierreWorkerBoxes = new WeakMap();
  state.reassignTargetDetail = null;
  state.loadedContextFarm = null;
  state.activeView = "capture";
  state.previousView = "capture";
  state.reportReturnView = "history";
  state.allLaborsCatalog = baseLaborsCatalog.slice();
  if (data) data.labors = baseLaborsCatalog.slice();

  activeReport.id = null;
  activeReport.date = localDateString(1);
  activeReport.farm = "";
  activeReport.company = "";
  activeReport.section = "";
  activeReport.status = "BORRADOR";
  activeReport.updatedAt = null;
  activeReport.serverUpdatedAt = null;
  activeReport.details = [];

  adminData.dashboard = null;
  adminData.farms = [];
  adminData.coordinators = [];
  adminData.workers = [];
  adminData.allWorkers = [];
  adminData.labors = [];
  adminData.farmAdmins = [];
  adminData.occupiedFarms = [];
  adminData.almacenistas = [];
  adminData.occupiedAlmacenistaFarms = [];
  state.adminEditState = null;
  state.adminSelectedFarmFilter = "";
  state.adminCoordFarmFilter = "";
  state.adminWorkerFarmFilter = "";
  state.assignedWorkerKeys.clear();
}
