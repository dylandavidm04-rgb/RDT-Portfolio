"use strict";

/**
 * Script de automatización en Playwright (Node.js) para diligenciar de forma
 * secuencial las etapas de Prereparto, Reparto y Cierre en RDT Digital.
 *
 * Uso:
 *   node --env-file-if-exists=.env scripts/automate-rdt-flow.js
 *   # o mediante npm:
 *   npm run automate:flow
 *
 * Requisitos:
 *   - El servidor RDT Digital debe estar ejecutándose en `config.baseUrl`
 *     (por defecto http://127.0.0.1:3000 -> `npm start`).
 *   - Playwright y Chromium instalados (`@playwright/test` ya está en devDependencies).
 */

const readline = require("node:readline");
const { chromium, request } = require("@playwright/test");
const {
  ABSENCE_NOVELTIES,
  MAX_DAILY_HOURS,
  MAX_LOTS,
  getMaxDailyHours
} = require("../assets/js/domain-catalog");
const {
  isEmpacadoraLocation,
  parseAssignedLots
} = require("../assets/js/domain-lots");

const MAX_REPORT_DETAILS = 500;
const VALID_ABSENCE_NOVELTIES = new Set(ABSENCE_NOVELTIES);

// ============================================================================
// CONFIGURACIÓN PRINCIPAL
// ============================================================================

const config = {
  // URL donde corre la aplicación (iníciala con `npm start`)
  baseUrl: process.env.RDT_BASE_URL || "http://127.0.0.1:3000",

  // Finca objetivo: "Gaira" | "Tábano" | "Taiwan" | "Venecia" 
  finca: process.env.RDT_AUTO_FARM || "Venecia",

  // Tipo de coordinador: elige uno -> "Campo" o "Empacadora"
  tipoCoordinador: process.env.RDT_AUTO_COORDINATOR_TYPE || "Campo",

  // Credenciales opcionales. Si se dejan vacías, se resuelven automáticamente
  // desde las variables de entorno del `.env` según `finca` y `tipoCoordinador`.
  credenciales: {
    username: process.env.RDT_AUTO_USERNAME || "",
    password: process.env.RDT_AUTO_PASSWORD || ""
  },

  // Fechas:
  // - `fechaBase`: Día 1 (por defecto hoy en formato YYYY-MM-DD).
  // - `fechaJornada`: opcional. Si es null/vacío, se calcula como `fechaBase + 1 día`.
  //   Prereparto, Reparto y Cierre operan sobre ese mismo reporte y `fechaJornada`.
  fechaBase: process.env.RDT_AUTO_FECHA_BASE || todayIsoDate(),
  fechaJornada: process.env.RDT_AUTO_FECHA_JORNADA || null,

  // Etapas a ejecutar en secuencia (Prerreparto, Reparto, Cierre): 
  
  etapas: {
    prerreparto: true,
    reparto: true,
    cierre: false
  },
  
  // Para pruebas rápidas, puedes ejecutar solo la etapa de Cierre:
  /*
  etapas: {
    prerreparto: false,
    reparto: false,
    cierre: true
  },
  */

  // true  -> guarda/confirma/envía todas las etapas automáticamente.
  // false -> si solo se ejecuta una etapa, deja el formulario lleno sin guardar;
  //          si se ejecutan varias etapas encadenadas, guarda las etapas intermedias
  //          para avanzar el estado en el servidor y deja la ÚLTIMA etapa llena en
  //          pantalla para revisión manual.
  autoGuardar: process.env.RDT_AUTO_GUARDAR
    ? process.env.RDT_AUTO_GUARDAR === "true"
    : true,

  // Distribución de lotes por finca y tipo de coordinador
  lotesDisponibles: {
    Campo: {
      "Tábano": ["Lote 01", "Lote 02", "Lote 03", "Lote 04", "Lote 05", "Lote 06", "Lote 07", "Lote 08"],
      "Venecia": ["Lote 10", "Lote 11", "Lote 12", "Lote 13", "Lote 14", "Lote 15"],
      "Taiwan": ["Lote A1", "Lote A2", "Lote A3", "Lote A4", "Lote A5"]
    },
    Empacadora: {
      "Tábano": ["Empacadora", "Empacadora Línea 1", "Empacadora Línea 2"],
      "Venecia": ["Empacadora", "Empacadora Línea 1", "Empacadora Línea 2"],
      "Taiwan": ["Empacadora", "Empacadora Línea 1"]
    }
  },

  // Distribución de lotes por operario en Prereparto:
  // - `mezclarMultiLote: true` combina operarios con 1 lote y operarios con 2..3 lotes.
  // - Siempre respeta el tope de 9 lotes por tarea y 500 tareas expandidas por reporte.
  distribucionLotes: {
    mezclarMultiLote: true,
    proporcionMultiLote: 0.35,
    minMultiLote: 2,
    maxMultiLote: 3
  },

  // Regla de exclusividad y distribución dinámica entre Campo y Empacadora:
  // - Un mismo operativo no puede ser asignado a Campo y Empacadora el mismo día.
  // - Por defecto ~1/3 del padrón va a Empacadora y los ~2/3 restantes a Campo,
  //   con una ligera variación determinista por fecha (`variacionProporcion`).
  // - Si el otro coordinador ya tiene reporte en el servidor para esa finca y fecha
  //   (BORRADOR, EN_JORNADA o ENVIADO), se excluyen obligatoriamente sus operativos
  //   y se asignan los libres restantes.
  asignacionPersonal: {
    respetarExclusividad: process.env.RDT_AUTO_RESPETAR_EXCLUSIVIDAD
      ? process.env.RDT_AUTO_RESPETAR_EXCLUSIVIDAD === "true"
      : true,
    proporcionEmpacadora: process.env.RDT_AUTO_PROPORCION_EMPACADORA !== undefined
      && process.env.RDT_AUTO_PROPORCION_EMPACADORA !== ""
      ? Number(process.env.RDT_AUTO_PROPORCION_EMPACADORA)
      : (1 / 3),
    variacionProporcion: process.env.RDT_AUTO_VARIACION_PROPORCION !== undefined
      && process.env.RDT_AUTO_VARIACION_PROPORCION !== ""
      ? Number(process.env.RDT_AUTO_VARIACION_PROPORCION)
      : 0.05,
    rotarPersonalPorFecha: process.env.RDT_AUTO_ROTAR_PERSONAL
      ? process.env.RDT_AUTO_ROTAR_PERSONAL === "true"
      : true,
    credencialesOtroCoordinador: {
      username: process.env.RDT_AUTO_OTHER_USERNAME || "",
      password: process.env.RDT_AUTO_OTHER_PASSWORD || ""
    }
  },

  // Simulación automática de ausencias y reasignación en Reparto:
  // - `habilitar: true` marca una fracción de operarios como AUSENTE rotando motivos
  //   ("AUSENCIA", "INCAPACIDAD", "PERMISO") y dejando al menos 1 operario presente.
  // - `reasignar: true` reasigna tareas de ausentes a operarios presentes disponibles.
  // - Los overrides en `camposPersonalizados.porTrabajador` siempre tienen prioridad
  //   (también puedes indicar `reasignarA: "<codigoOperario>"` por trabajador).
  ausencias: {
    habilitar: true,
    proporcion: 0.15,
    cantidadExacta: null,
    motivos: ["AUSENCIA", "INCAPACIDAD", "PERMISO"],
    reasignar: true,
    proporcionReasignar: 0.5
  },

  // Proporción mínima del catálogo de labores a utilizar (0.1 a 1.0).
  // Con 1.0 rota sobre todas las labores disponibles para el coordinador.
  proporcionLabores: 1.0,

  // Sobreescritura flexible de campos
  camposPersonalizados: {
    // Valores por defecto que sobreescriben la generación automática (opcional)
    global: {
      // asistencia: "PRESENTE", // "PRESENTE" | "AUSENTE" (si se define, fuerza a todos)
      // horas: 8,               // máximo 9 (MAX_DAILY_HOURS)
      // cantidad: null,         // si es null, se calcula según la unidad de la labor
      // novedad: "AUSENCIA",    // solo aplica si asistencia === "AUSENTE" ("AUSENCIA" | "INCAPACIDAD" | "PERMISO")
      // observacion: ""         // detalle opcional de ausencia
    },

    // Overrides por código de trabajador (clave = worker.code exacto)
    // Ejemplo:
    // "1045": {
    //   laborId: "desmache",
    //   lote: "Lote 04",
    //   asistencia: "AUSENTE",
    //   novedad: "PERMISO",
    //   observacion: "Cita médica programada"
    // },
    // "1046": {
    //   laborId: "fertilizante",
    //   lote: "Lote 01, Lote 02",
    //   asistencia: "PRESENTE",
    //   cantidad: 14,
    //   horas: 8
    // }
    porTrabajador: {},

    // Overrides por ID de labor (clave = labor.id del catálogo)
    // Ejemplo:
    // "desmache": { cantidad: 3.5, horas: 8 }
    porLabor: {},

    // Solo necesario para Taiwan si la finca aún no tiene padrón en BD (modo manual)
    trabajadoresManuales: []
  },

  // Opciones del navegador Playwright
  navegador: {
    headless: process.env.RDT_AUTO_HEADLESS === "true",
    slowMo: Number(process.env.RDT_AUTO_SLOWMO || 0),
    mantenerAbiertoSiNoGuarda: true
  }
};

// ============================================================================
// UTILIDADES DE FECHA, CREDENCIALES Y DATOS COHERENTES
// ============================================================================

function todayIsoDate() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftIsoDate(isoDate, deltaDays) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ""))) {
    throw new Error(`Fecha inválida "${isoDate}". Usa formato YYYY-MM-DD.`);
  }
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const year = dt.getUTCFullYear();
  const month = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const day = String(dt.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatColombianDate(isoDate) {
  return new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(new Date(`${isoDate}T00:00:00`));
}

function resolveDates(cfg) {
  const fechaJornada = cfg.fechaJornada
    ? String(cfg.fechaJornada).trim()
    : shiftIsoDate(cfg.fechaBase, 1);
  // Prereparto calcula `localDateString(1)` según el reloj del navegador,
  // por lo que fijamos el reloj en `fechaJornada - 1 día` (09:00 hora local).
  const fechaRelojNavegador = shiftIsoDate(fechaJornada, -1);
  return {
    fechaBase: cfg.fechaBase,
    fechaJornada,
    fechaRelojNavegador,
    fechaFormateada: formatColombianDate(fechaJornada)
  };
}

function getOtherCoordinatorType(tipoCoordinador) {
  return tipoCoordinador === "Empacadora" ? "Campo" : "Empacadora";
}

function resolveCredentialsForType(cfg, tipoCoordinador, explicitCredentials = {}) {
  const explicitUser = explicitCredentials?.username || "";
  const explicitPass = explicitCredentials?.password || "";
  if (explicitUser && explicitPass) {
    return {
      username: explicitUser,
      password: explicitPass
    };
  }
  const isEmpacadora = tipoCoordinador === "Empacadora";
  const farmKey = cfg.finca.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
  const suffix = isEmpacadora ? "_EMPACADORA" : "";
  const defaultUsername = `${farmKey.toLowerCase()}${isEmpacadora ? "_empacadora" : ""}`;
  const usernameEnv = `RDT_${farmKey}${suffix}_USERNAME`;
  const passwordEnv = `RDT_${farmKey}${suffix}_PASSWORD`;
  const username = explicitUser
    || process.env[usernameEnv]
    || defaultUsername;
  const password = explicitPass || process.env[passwordEnv];
  if (!password || !String(password).trim()) {
    throw new Error(
      `Falta la contraseña para ${cfg.finca} (${tipoCoordinador}). Configura la variable de entorno ${passwordEnv}.`
    );
  }
  return { username, password };
}

function resolveCredentials(cfg) {
  return resolveCredentialsForType(cfg, cfg.tipoCoordinador, cfg.credenciales);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function hashStringToUint32(input) {
  let hash = 2166136261;
  const str = String(input || "");
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createSeededRng(seedStr) {
  let state = hashStringToUint32(seedStr) || 1;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeFarmSeed(farm) {
  return String(farm || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

function computeEffectiveProportions(cfg, fechaJornada) {
  const assignCfg = cfg.asignacionPersonal || {};
  const rawBase = Number(assignCfg.proporcionEmpacadora);
  const baseEmpacadoraRatio = clamp(
    Number.isFinite(rawBase) && rawBase > 0 ? rawBase : (1 / 3),
    0.05,
    0.95
  );
  const rawVar = Number(assignCfg.variacionProporcion);
  const variacion = Number.isFinite(rawVar) ? clamp(Math.abs(rawVar), 0, 0.45) : 0.05;

  let empacadoraRatio = baseEmpacadoraRatio;
  if (variacion > 0) {
    const rng = createSeededRng(`ratio|${normalizeFarmSeed(cfg.finca)}|${String(fechaJornada || "").trim()}`);
    const delta = (rng() * 2 - 1) * variacion;
    empacadoraRatio = clamp(baseEmpacadoraRatio + delta, 0.05, 0.95);
  }

  return {
    baseEmpacadoraRatio,
    variacion,
    empacadoraRatio,
    campoRatio: 1 - empacadoraRatio
  };
}

function partitionWorkersForCoordinator(workers, cfg, fechaJornada, occupiedByOther = new Set()) {
  const inputWorkers = Array.isArray(workers) ? workers : [];
  const assignCfg = cfg.asignacionPersonal || {};
  const ratios = computeEffectiveProportions(cfg, fechaJornada);
  const isEmpacadora = cfg.tipoCoordinador === "Empacadora";
  const targetRatio = isEmpacadora ? ratios.empacadoraRatio : ratios.campoRatio;

  // Deduplicar por código manteniendo orden visual original
  const uniqueVisual = [];
  const seenVisual = new Set();
  for (const w of inputWorkers) {
    if (!w || !w.code || seenVisual.has(w.code)) continue;
    seenVisual.add(w.code);
    uniqueVisual.push(w);
  }

  if (assignCfg.respetarExclusividad === false) {
    return {
      selectedWorkers: uniqueVisual,
      totalWorkers: uniqueVisual.length,
      occupiedCount: 0,
      occupiedTotalReported: 0,
      occupiedCodes: [],
      selectedCount: uniqueVisual.length,
      targetRatio: 1,
      appliedRatio: uniqueVisual.length > 0 ? 1 : 0,
      empacadoraRatio: ratios.empacadoraRatio,
      campoRatio: ratios.campoRatio,
      modo: "sin_exclusividad"
    };
  }

  const occupiedSet = occupiedByOther instanceof Set
    ? occupiedByOther
    : new Set(Array.isArray(occupiedByOther) ? occupiedByOther : []);

  const occupiedInRoster = uniqueVisual.filter((w) => occupiedSet.has(w.code));

  // Caso 1: El otro coordinador ya registró tareas para esta finca y fecha en el servidor.
  // Excluimos obligatoriamente sus operativos y asignamos los libres restantes.
  if (occupiedSet.size > 0) {
    const selectedWorkers = uniqueVisual.filter((w) => !occupiedSet.has(w.code));
    return {
      selectedWorkers,
      totalWorkers: uniqueVisual.length,
      occupiedCount: occupiedInRoster.length,
      occupiedTotalReported: occupiedSet.size,
      occupiedCodes: occupiedInRoster.map((w) => w.code),
      selectedCount: selectedWorkers.length,
      targetRatio,
      appliedRatio: uniqueVisual.length > 0 ? selectedWorkers.length / uniqueVisual.length : 0,
      empacadoraRatio: ratios.empacadoraRatio,
      campoRatio: ratios.campoRatio,
      modo: "complemento_servidor"
    };
  }

  // Caso 2: Aún no existe reporte del otro coordinador -> partición determinista disjunta.
  const canonicalPool = [...uniqueVisual].sort((a, b) => (
    String(a.code).localeCompare(String(b.code), "es", { numeric: true })
  ));

  if (assignCfg.rotarPersonalPorFecha !== false && canonicalPool.length > 1) {
    const rng = createSeededRng(`roster|${normalizeFarmSeed(cfg.finca)}|${String(fechaJornada || "").trim()}`);
    for (let i = canonicalPool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = canonicalPool[i];
      canonicalPool[i] = canonicalPool[j];
      canonicalPool[j] = tmp;
    }
  }

  let empacadoraCount = 0;
  if (canonicalPool.length >= 2) {
    empacadoraCount = clamp(Math.round(canonicalPool.length * ratios.empacadoraRatio), 1, canonicalPool.length - 1);
  } else if (canonicalPool.length === 1) {
    empacadoraCount = ratios.empacadoraRatio >= 0.5 ? 1 : 0;
  }

  const chosenSlice = isEmpacadora
    ? canonicalPool.slice(0, empacadoraCount)
    : canonicalPool.slice(empacadoraCount);
  const chosenCodes = new Set(chosenSlice.map((w) => w.code));
  const selectedWorkers = uniqueVisual.filter((w) => chosenCodes.has(w.code));

  return {
    selectedWorkers,
    totalWorkers: uniqueVisual.length,
    occupiedCount: 0,
    occupiedTotalReported: 0,
    occupiedCodes: [],
    selectedCount: selectedWorkers.length,
    targetRatio,
    appliedRatio: uniqueVisual.length > 0 ? selectedWorkers.length / uniqueVisual.length : 0,
    empacadoraRatio: ratios.empacadoraRatio,
    campoRatio: ratios.campoRatio,
    modo: "particion_determinista"
  };
}

async function fetchOtherCoordinatorAssignedWorkers(cfg, fechaJornada) {
  const otherType = getOtherCoordinatorType(cfg.tipoCoordinador);
  const assignCfg = cfg.asignacionPersonal || {};
  if (assignCfg.respetarExclusividad === false) {
    return {
      ok: true,
      skipped: true,
      otherType,
      username: "",
      workerCodes: new Set(),
      reportCount: 0,
      statuses: [],
      warning: null
    };
  }

  const otherCreds = resolveCredentialsForType(
    cfg,
    otherType,
    assignCfg.credencialesOtroCoordinador
  );
  let apiContext = null;

  try {
    apiContext = await request.newContext({
      baseURL: cfg.baseUrl,
      extraHTTPHeaders: { Origin: new URL(cfg.baseUrl).origin }
    });
    const loginRes = await apiContext.post("/api/auth/login", {
      data: {
        username: otherCreds.username,
        password: otherCreds.password
      }
    });

    if (!loginRes.ok()) {
      const body = await loginRes.json().catch(() => ({}));
      return {
        ok: false,
        skipped: false,
        otherType,
        username: otherCreds.username,
        workerCodes: new Set(),
        reportCount: 0,
        statuses: [],
        warning: `No se pudo autenticar al otro coordinador (${otherType}: ${otherCreds.username}, HTTP ${loginRes.status()}${body.error ? ` - ${body.error}` : ""}). Se usará la partición determinista.`
      };
    }

    const workerCodes = new Set();
    const statuses = new Set();
    let reportCount = 0;
    const limit = 200;
    let offset = 0;
    const maxPages = 5;

    for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
      const reportsRes = await apiContext.get(`/api/reports?limit=${limit}&offset=${offset}`);
      if (!reportsRes.ok()) {
        return {
          ok: false,
          skipped: false,
          otherType,
          username: otherCreds.username,
          workerCodes,
          reportCount,
          statuses: Array.from(statuses),
          warning: `No se pudieron consultar los reportes de ${otherType} (HTTP ${reportsRes.status()}). Se usará la partición determinista.`
        };
      }

      const payload = await reportsRes.json().catch(() => ({}));
      const reports = Array.isArray(payload.reports) ? payload.reports : [];
      let oldestSentDate = null;

      for (const report of reports) {
        const reportDate = String(report?.date || "").slice(0, 10);
        if (report?.status === "ENVIADO" && reportDate) {
          if (!oldestSentDate || reportDate < oldestSentDate) {
            oldestSentDate = reportDate;
          }
        }
        if (report?.farm !== cfg.finca || reportDate !== fechaJornada) continue;
        reportCount += 1;
        if (report.status) statuses.add(report.status);
        const details = Array.isArray(report.details) ? report.details : [];
        for (const detail of details) {
          const code = String(detail?.workerCode || "").trim();
          if (code) workerCodes.add(code);
        }
      }

      if (!payload.hasMore || (oldestSentDate && oldestSentDate < fechaJornada)) {
        break;
      }
      offset += limit;
    }

    return {
      ok: true,
      skipped: false,
      otherType,
      username: otherCreds.username,
      workerCodes,
      reportCount,
      statuses: Array.from(statuses),
      warning: null
    };
  } catch (error) {
    return {
      ok: false,
      skipped: false,
      otherType,
      username: otherCreds.username,
      workerCodes: new Set(),
      reportCount: 0,
      statuses: [],
      warning: `Error consultando reportes de ${otherType} (${otherCreds.username}): ${error.message}. Se usará la partición determinista.`
    };
  } finally {
    if (apiContext) {
      await apiContext.dispose().catch(() => {});
    }
  }
}

function getDefaultLots(cfg) {
  const byType = cfg.lotesDisponibles?.[cfg.tipoCoordinador] || cfg.lotesDisponibles?.Campo || {};
  const lots = byType[cfg.finca];
  if (Array.isArray(lots)) {
    if (lots.length > 0) return lots;
    if (cfg.tipoCoordinador === "Empacadora") return [""];
  }
  if (typeof lots === "string" && cfg.tipoCoordinador === "Empacadora") {
    return [lots.trim()];
  }
  return cfg.tipoCoordinador === "Empacadora"
    ? ["Empacadora"]
    : ["Lote 01", "Lote 02", "Lote 03", "Lote 04"];
}

function computeDefaultQuantity(unit, index) {
  const offset = index % 5;
  switch (unit) {
    case "Hectárea":
      return Number((1.5 + offset * 0.5).toFixed(2));
    case "Hora":
      return Number((6.5 + offset * 0.5).toFixed(2));
    case "Bulto":
      return 10 + offset * 2;
    case "Metro":
      return 80 + offset * 25;
    case "Mata":
      return 120 + offset * 30;
    case "Caja":
      return 45 + offset * 10;
    case "Racimo":
      return 35 + offset * 8;
    case "Jornal":
      return 1;
    default:
      return 5 + offset;
  }
}

function computeDefaultHours(index, lotCountForWorker = 1, maxDailyHours = MAX_DAILY_HOURS) {
  const basePool = maxDailyHours <= 7 ? [6, 6.5, 7, 6.5, 6] : [7.5, 8, 8, 8.5, 7];
  const baseHours = Math.min(maxDailyHours, basePool[index % 5]);
  const perLot = lotCountForWorker > 1 ? Number((baseHours / lotCountForWorker).toFixed(2)) : baseHours;
  return Math.min(maxDailyHours, Math.max(0.5, perLot));
}

function resolveWorkerOverrides(cfg, workerCode, laborId) {
  const globalCfg = cfg.camposPersonalizados?.global || {};
  const laborCfg = (laborId && cfg.camposPersonalizados?.porLabor?.[laborId]) || {};
  const workerCfg = (workerCode && cfg.camposPersonalizados?.porTrabajador?.[workerCode]) || {};
  return {
    ...globalCfg,
    ...laborCfg,
    ...workerCfg
  };
}

function buildAssignmentsPlan(workers, labors, cfg) {
  const lotsPool = getDefaultLots(cfg);
  const ratio = Math.min(1, Math.max(0.1, Number(cfg.proporcionLabores) || 1));
  const laborPoolCount = Math.max(1, Math.ceil(labors.length * ratio));
  const laborPool = labors.slice(0, laborPoolCount);
  const laborById = new Map(labors.map((l) => [l.id, l]));

  const dist = cfg.distribucionLotes || {};
  const hasEmpacadoraLots = cfg.tipoCoordinador === "Empacadora"
    || lotsPool.some((lot) => isEmpacadoraLocation(lot));
  const mixMultiLot = dist.mezclarMultiLote !== false
    && lotsPool.length > 1
    && !hasEmpacadoraLots;
  const multiRatio = Math.min(0.9, Math.max(0, Number(dist.proporcionMultiLote ?? 0.35)));
  const minMulti = Math.min(MAX_LOTS, lotsPool.length, Math.max(2, Number(dist.minMultiLote || 2)));
  const maxMulti = Math.min(MAX_LOTS, lotsPool.length, Math.max(minMulti, Number(dist.maxMultiLote || 3)));

  // Selecciona qué índices recibirán múltiples lotes, garantizando mezcla (1 lote y >1 lote)
  // cuando hay al menos 2 trabajadores y `mezclarMultiLote` está activo.
  const multiLotIndices = new Set();
  if (mixMultiLot && workers.length >= 2) {
    const targetMultiCount = Math.min(
      workers.length - 1,
      Math.max(1, Math.round(workers.length * multiRatio))
    );
    const step = workers.length / targetMultiCount;
    for (let m = 0; m < targetMultiCount; m += 1) {
      const idx = Math.min(workers.length - 1, Math.floor((m + 0.5) * step));
      multiLotIndices.add(idx);
    }
    if (multiLotIndices.size >= workers.length) {
      multiLotIndices.delete(0);
    }
  }

  let projectedRows = 0;
  const assignments = [];
  let multiCursor = 0;

  for (let i = 0; i < workers.length; i += 1) {
    const worker = workers[i];
    const workerOverride = cfg.camposPersonalizados?.porTrabajador?.[worker.code] || {};
    const selectedLabor = (workerOverride.laborId && laborById.get(workerOverride.laborId))
      || laborPool[i % laborPool.length];

    const globalLote = cfg.camposPersonalizados?.global?.lote;
    const hasExplicitEmptyWorkerLote = cfg.tipoCoordinador === "Empacadora"
      && typeof workerOverride.lote === "string"
      && !workerOverride.lote.trim();
    const hasExplicitEmptyGlobalLote = cfg.tipoCoordinador === "Empacadora"
      && workerOverride.lote === undefined
      && typeof globalLote === "string"
      && !globalLote.trim();

    let location;
    if (typeof workerOverride.lote === "string" && workerOverride.lote.trim()) {
      location = workerOverride.lote.trim();
    } else if (hasExplicitEmptyWorkerLote || hasExplicitEmptyGlobalLote) {
      location = "";
    } else if (workerOverride.lote === undefined && typeof globalLote === "string" && globalLote.trim()) {
      location = globalLote.trim();
    } else if (multiLotIndices.has(i)) {
      const span = maxMulti - minMulti + 1;
      const lotCount = minMulti + (multiCursor % span);
      multiCursor += 1;
      const assignedLots = [];
      for (let k = 0; k < lotCount; k += 1) {
        assignedLots.push(lotsPool[(i + k) % lotsPool.length]);
      }
      location = assignedLots.join(", ");
    } else {
      location = String(lotsPool[i % lotsPool.length] ?? "").trim();
    }

    const remainingWorkers = workers.length - i - 1;
    const expandedCount = Math.max(1, parseAssignedLots(location).length);
    if (projectedRows + expandedCount + remainingWorkers > MAX_REPORT_DETAILS) {
      // Reserva al menos 1 fila para cada trabajador restante sin exceder 500 filas.
      location = String(lotsPool[i % lotsPool.length] ?? "").trim();
    }
    const finalLotCount = Math.max(1, parseAssignedLots(location).length);
    projectedRows += finalLotCount;
    if (projectedRows > MAX_REPORT_DETAILS) {
      throw new Error(
        `La finca tiene ${workers.length} operarios y supera el máximo de ${MAX_REPORT_DETAILS} tareas por reporte.`
      );
    }

    assignments.push({
      workerCode: worker.code,
      workerName: worker.name,
      laborId: selectedLabor.id,
      laborName: selectedLabor.name,
      unit: selectedLabor.unit,
      location,
      lotCount: finalLotCount
    });
  }

  return assignments;
}

function defaultObservationForNovelty(novelty) {
  if (novelty === "INCAPACIDAD") return "Incapacidad médica reportada";
  if (novelty === "PERMISO") return "Permiso autorizado por coordinación";
  return "Ausencia registrada en pase de lista";
}

function buildAutoAbsencePlan(workerCodes, cfg) {
  const plan = new Map();
  const absCfg = cfg.ausencias || {};
  if (!absCfg.habilitar || workerCodes.length < 2) return plan;

  const motivos = Array.isArray(absCfg.motivos) && absCfg.motivos.length > 0
    ? absCfg.motivos.filter((m) => VALID_ABSENCE_NOVELTIES.has(m))
    : ["AUSENCIA", "INCAPACIDAD", "PERMISO"];
  const effectiveMotivos = motivos.length > 0 ? motivos : ["AUSENCIA"];

  const candidates = workerCodes.filter((code) => {
    const ov = resolveWorkerOverrides(cfg, code, null);
    return ov.asistencia !== "PRESENTE" && ov.asistencia !== "AUSENTE";
  });
  if (candidates.length === 0) return plan;

  const explicitPresentCount = workerCodes.filter((code) => (
    resolveWorkerOverrides(cfg, code, null).asistencia === "PRESENTE"
  )).length;
  const maxAllowedAbsent = Math.max(0, workerCodes.length - Math.max(1, explicitPresentCount));

  const desiredCount = absCfg.cantidadExacta !== null && absCfg.cantidadExacta !== undefined
    ? Number(absCfg.cantidadExacta)
    : Math.max(1, Math.round(workerCodes.length * Math.min(0.5, Math.max(0, Number(absCfg.proporcion ?? 0.1)))));
  const targetAbsent = Math.min(candidates.length, maxAllowedAbsent, Math.max(0, desiredCount));

  if (targetAbsent === 0) return plan;

  const step = candidates.length / targetAbsent;
  for (let i = 0; i < targetAbsent; i += 1) {
    const idx = Math.min(candidates.length - 1, Math.floor((i + 1) * step) - 1);
    const code = candidates[Math.max(0, idx)];
    if (plan.has(code)) continue;
    const novelty = effectiveMotivos[i % effectiveMotivos.length];
    plan.set(code, {
      asistencia: "AUSENTE",
      novedad: novelty,
      observacion: defaultObservationForNovelty(novelty)
    });
  }

  return plan;
}

function getSelectedStages(cfg) {
  const ordered = ["prerreparto", "reparto", "cierre"];
  return ordered.filter((stage) => Boolean(cfg.etapas?.[stage]));
}

function shouldPersistStage(stage, selectedStages, autoGuardar) {
  if (autoGuardar) return true;
  const lastStage = selectedStages[selectedStages.length - 1];
  return stage !== lastStage;
}

function waitForEnter(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, () => {
      rl.close();
      resolve();
    });
  });
}

// ============================================================================
// INTERACCIONES CON PLAYWRIGHT
// ============================================================================

async function login(page, credentials) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const loginForm = page.locator("#login-form");
  await loginForm.waitFor({ state: "visible", timeout: 15_000 });
  await loginForm.getByLabel("Usuario").fill(credentials.username);
  await loginForm.getByLabel("Contraseña", { exact: true }).fill(credentials.password);

  const [loginResponse] = await Promise.all([
    page.waitForResponse((res) => res.url().includes("/api/auth/login") && res.request().method() === "POST"),
    loginForm.getByRole("button", { name: /Iniciar sesión/ }).click()
  ]);

  if (!loginResponse.ok()) {
    const body = await loginResponse.json().catch(() => ({}));
    throw new Error(`Fallo de autenticación (${loginResponse.status()}): ${body.error || "Credenciales inválidas"}`);
  }

  await page.locator("#app-shell").waitFor({ state: "visible", timeout: 15_000 });
  await page.locator("#home-view").waitFor({ state: "visible", timeout: 15_000 });
}

async function runPrereparto(page, cfg, dates, persist, summary) {
  console.log(`\n[1/3] Ejecutando PREREPARTO para ${cfg.finca} (${dates.fechaJornada})...`);
  await page.locator("#home-prereparto").click();
  await page.locator("#prereparto-panel").waitFor({ state: "visible", timeout: 10_000 });

  // Si el coordinador tiene varias fincas, seleccionar la configurada
  const farmChip = page.locator("#pre-farm-chip");
  if (await farmChip.isVisible()) {
    const farmSelect = page.locator("#pre-farm-select");
    const currentFarm = await farmSelect.inputValue();
    if (currentFarm !== cfg.finca) {
      await Promise.all([
        page.waitForResponse((res) => res.url().includes("/api/workers") && res.status() === 200),
        farmSelect.selectOption(cfg.finca)
      ]);
    }
  }

  // Obtener labores activas desde el <select id="pre-labor">
  const labors = await page.locator("#pre-labor option").evaluateAll((options) => (
    options
      .filter((opt) => opt.value)
      .map((opt) => {
        const text = opt.textContent.trim();
        const match = text.match(/^(.*)\s+\(([^)]+)\)$/);
        return {
          id: opt.value,
          name: match ? match[1].trim() : text,
          unit: match ? match[2].trim() : "Hora"
        };
      })
  ));

  if (labors.length === 0) {
    throw new Error("No se encontraron labores disponibles en #pre-labor.");
  }

  const isManualMode = await page.locator("#pre-worker-manual-field").isVisible();
  let workers = [];
  if (isManualMode) {
    workers = Array.isArray(cfg.camposPersonalizados?.trabajadoresManuales)
      ? cfg.camposPersonalizados.trabajadoresManuales
      : [];
    if (workers.length === 0) {
      throw new Error(
        `La finca ${cfg.finca} está en modo de captura manual (sin padrón cargado). `
        + "Define trabajadores en `config.camposPersonalizados.trabajadoresManuales`."
      );
    }
  } else {
    workers = await page.locator("#pre-worker option").evaluateAll((options) => (
      options
        .filter((opt) => opt.value && opt.value !== "__VOICE_MULTI__")
        .map((opt) => {
          const text = opt.textContent.trim();
          const parts = text.split(/\s+—\s+/);
          return {
            code: opt.value,
            name: parts.length > 1 ? parts.slice(1).join(" — ").trim() : text
          };
        })
    ));
  }

  if (workers.length === 0) {
    throw new Error(`No se encontraron trabajadores activos disponibles en ${cfg.finca}.`);
  }

  const otherLookup = await fetchOtherCoordinatorAssignedWorkers(cfg, dates.fechaJornada);
  if (otherLookup.warning) {
    console.warn(`   [AVISO exclusividad] ${otherLookup.warning}`);
  }

  const partition = partitionWorkersForCoordinator(
    workers,
    cfg,
    dates.fechaJornada,
    otherLookup.workerCodes
  );

  const appliedPct = (partition.appliedRatio * 100).toFixed(1);
  const targetPct = (partition.targetRatio * 100).toFixed(1);
  const otherStatusSuffix = otherLookup.statuses.length > 0
    ? ` [estados: ${otherLookup.statuses.join(", ")}]`
    : "";

  console.log("   -> Distribución de personal (exclusividad Campo vs Empacadora):");
  console.log(`      · Padrón total de ${cfg.finca}: ${partition.totalWorkers} operativos`);
  if (cfg.asignacionPersonal?.respetarExclusividad === false) {
    console.log("      · Exclusividad desactivada (`respetarExclusividad: false`).");
  } else {
    console.log(
      `      · Ocupados por ${otherLookup.otherType} (${dates.fechaJornada}): `
      + `${partition.occupiedCount}`
      + (otherLookup.reportCount > 0 ? ` (${otherLookup.reportCount} reporte(s)${otherStatusSuffix})` : " (sin reporte previo)")
    );
  }
  console.log(
    `      · Seleccionados para ${cfg.tipoCoordinador}: ${partition.selectedCount}/${partition.totalWorkers} `
    + `(${appliedPct}% aplicada | objetivo ${targetPct}% | modo: ${partition.modo})`
  );

  if (partition.selectedWorkers.length === 0) {
    throw new Error(
      `No quedan operativos libres en ${cfg.finca} para ${cfg.tipoCoordinador} el ${dates.fechaJornada} `
      + `(${partition.occupiedCount}/${partition.totalWorkers} ya asignados a ${otherLookup.otherType}).`
    );
  }

  summary.asignacionPersonal = {
    totalPadron: partition.totalWorkers,
    ocupadosOtroCoordinador: partition.occupiedCount,
    otroCoordinador: otherLookup.otherType,
    reportesOtroCoordinador: otherLookup.reportCount,
    estadosOtroCoordinador: otherLookup.statuses,
    seleccionados: partition.selectedCount,
    proporcionAplicada: partition.appliedRatio,
    proporcionObjetivo: partition.targetRatio,
    modo: partition.modo,
    consultaServidorOk: otherLookup.ok
  };

  const assignments = buildAssignmentsPlan(partition.selectedWorkers, labors, cfg);
  console.log(`   -> ${assignments.length} trabajadores asignados, ${labors.length} labores en catálogo.`);

  for (const item of assignments) {
    await page.locator("#pre-labor").selectOption(item.laborId);
    if (isManualMode) {
      await page.locator("#pre-worker-code").fill(item.workerCode);
      await page.locator("#pre-worker-name").fill(item.workerName);
    } else {
      await page.locator("#pre-worker").selectOption(item.workerCode);
    }
    await page.locator("#pre-lote").fill(item.location);
    await page.locator("#pre-next-btn").click();

    summary.trabajadoresProcesados.add(item.workerCode);
    summary.laboresUtilizadas.add(`${item.laborName} (${item.laborId})`);
    for (const lot of parseAssignedLots(item.location)) {
      summary.lotesUtilizados.add(lot);
    }
  }

  const singleLotWorkers = assignments.filter((a) => a.lotCount === 1).length;
  const multiLotWorkers = assignments.filter((a) => a.lotCount > 1).length;

  summary.etapas.prerreparto = {
    fecha: dates.fechaJornada,
    trabajadores: assignments.length,
    conUnLote: singleLotWorkers,
    conMultiLote: multiLotWorkers,
    guardado: persist
  };

  if (!persist) {
    console.log("   -> Formulario de Prereparto diligenciado en pantalla sin guardar (autoGuardar: false).");
    return;
  }

  const [saveResponse] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/api/reports") && res.request().method() === "POST"),
    page.locator("#save-plan").click()
  ]);

  if (!saveResponse.ok()) {
    const payload = await saveResponse.json().catch(() => ({}));
    throw new Error(`Error al guardar Prereparto (${saveResponse.status()}): ${payload.error || "Error desconocido"}`);
  }

  await page.locator("#home-view").waitFor({ state: "visible", timeout: 15_000 });
  console.log(`   -> Prereparto guardado correctamente (${assignments.length} asignaciones).`);
}

async function openJobFromPlanning(page, scopeButtonId, formattedDate, actionButtonName) {
  await page.locator(scopeButtonId).click();
  await page.locator("#planning-view").waitFor({ state: "visible", timeout: 10_000 });

  const jobCard = page.locator("#planning-rows .job-card").filter({ hasText: formattedDate }).first();
  try {
    await jobCard.waitFor({ state: "visible", timeout: 8_000 });
  } catch {
    throw new Error(
      `No se encontró una jornada para la fecha ${formattedDate} en el módulo de ${scopeButtonId === "#home-reparto" ? "Reparto" : "Cierre"}.`
    );
  }
  await jobCard.getByRole("button", { name: actionButtonName }).click();
}

function selectReassignmentTarget(availableOptions, presentWorkerCodes, forcedReplacement, reassignedCount = 0) {
  const optionsSet = new Set(Array.isArray(availableOptions) ? availableOptions : []);
  const eligiblePresent = (Array.isArray(presentWorkerCodes) ? presentWorkerCodes : [])
    .filter((code) => optionsSet.has(code));

  if (forcedReplacement) {
    if (eligiblePresent.includes(forcedReplacement)) {
      return { target: forcedReplacement, forcedRejected: false };
    }
    return {
      target: eligiblePresent.length > 0
        ? eligiblePresent[reassignedCount % eligiblePresent.length]
        : null,
      forcedRejected: true
    };
  }

  if (eligiblePresent.length === 0) {
    return { target: null, forcedRejected: false };
  }
  return {
    target: eligiblePresent[reassignedCount % eligiblePresent.length],
    forcedRejected: false
  };
}

async function runReparto(page, cfg, dates, persist, summary) {
  console.log(`\n[2/3] Ejecutando REPARTO para ${cfg.finca} (${dates.fechaJornada})...`);
  await openJobFromPlanning(page, "#home-reparto", dates.fechaFormateada, "Iniciar jornada");
  await page.locator("#reparto-panel").waitFor({ state: "visible", timeout: 10_000 });

  const cardLocator = page.locator("#reparto-list .reparto-card");
  const totalCards = await cardLocator.count();
  if (totalCards === 0) {
    throw new Error("No se encontraron tarjetas de asistencia en Reparto.");
  }

  const allWorkerCodes = [];
  const seenCodes = new Set();
  for (let i = 0; i < totalCards; i += 1) {
    const rawCode = (await cardLocator.nth(i).locator(".worker-code").textContent()) || "";
    const code = rawCode.replace(/^[\s·]+/, "").trim();
    if (code && !seenCodes.has(code)) {
      seenCodes.add(code);
      allWorkerCodes.push(code);
    }
  }
  const autoAbsencePlan = buildAutoAbsencePlan(allWorkerCodes, cfg);

  const processedWorkers = new Set();
  const presentWorkerCodes = [];
  const absentCardsInfo = [];
  let presentCount = 0;
  let absentCount = 0;
  const absenceReasons = {};

  for (let i = 0; i < totalCards; i += 1) {
    const card = cardLocator.nth(i);
    const rawCode = (await card.locator(".worker-code").textContent()) || "";
    const workerCode = rawCode.replace(/^[\s·]+/, "").trim();
    if (workerCode) summary.trabajadoresProcesados.add(workerCode);

    // Si el mismo trabajador tiene varias tarjetas, setWorkerAttendance ya actualiza todas al marcar la primera
    if (workerCode && processedWorkers.has(workerCode)) continue;
    if (workerCode) processedWorkers.add(workerCode);

    const overrides = {
      ...(autoAbsencePlan.get(workerCode) || {}),
      ...resolveWorkerOverrides(cfg, workerCode, null)
    };
    const attendance = overrides.asistencia === "AUSENTE" ? "AUSENTE" : "PRESENTE";

    await card.locator(`[data-rep-attendance="${attendance}"]`).click();

    if (attendance === "AUSENTE") {
      absentCount += 1;
      const novelty = VALID_ABSENCE_NOVELTIES.has(overrides.novedad) ? overrides.novedad : "AUSENCIA";
      absenceReasons[novelty] = (absenceReasons[novelty] || 0) + 1;
      const updatedCard = cardLocator.nth(i);
      const noveltySelect = updatedCard.locator(".rep-novelty-select");
      if (await noveltySelect.isVisible()) {
        await noveltySelect.selectOption(novelty);
      }
      if (typeof overrides.observacion === "string" && overrides.observacion.trim()) {
        await updatedCard.locator(".rep-absent-note").fill(overrides.observacion.trim());
      }
      absentCardsInfo.push({
        cardIndex: i,
        workerCode,
        forcedReplacement: typeof overrides.reasignarA === "string" ? overrides.reasignarA.trim() : ""
      });
    } else {
      presentCount += 1;
      if (workerCode) presentWorkerCodes.push(workerCode);
    }
  }

  // Segunda pasada: reasignar tareas de ausentes a operarios presentes
  let reassignedCount = 0;
  const absCfg = cfg.ausencias || {};
  const shouldAutoReassign = Boolean(absCfg.reasignar) && presentWorkerCodes.length > 0;
  const reassignRatio = Math.min(1, Math.max(0, Number(absCfg.proporcionReasignar ?? 0.5)));
  const autoTargetReassign = shouldAutoReassign && absentCardsInfo.length > 0
    ? Math.max(1, Math.round(absentCardsInfo.length * reassignRatio))
    : 0;

  let autoReassignCursor = 0;
  for (let idx = 0; idx < absentCardsInfo.length; idx += 1) {
    const info = absentCardsInfo[idx];
    const shouldReassignThis = Boolean(info.forcedReplacement)
      || (shouldAutoReassign && autoReassignCursor < autoTargetReassign);
    if (!shouldReassignThis) continue;

    const card = cardLocator.nth(info.cardIndex);
    const reassignBtn = card.locator(".btn-reassign-full");
    if (!(await reassignBtn.isVisible())) continue;

    await reassignBtn.click();
    const dialog = page.locator("#reassign-dialog");
    await dialog.waitFor({ state: "visible", timeout: 5_000 });

    const selectEl = page.locator("#reassign-worker-select");
    if (await selectEl.isVisible()) {
      const availableOptions = await selectEl.locator("option").evaluateAll((opts) => (
        opts.map((opt) => opt.value).filter(Boolean)
      ));
      const { target: preferred, forcedRejected } = selectReassignmentTarget(
        availableOptions,
        presentWorkerCodes,
        info.forcedReplacement,
        reassignedCount
      );

      if (forcedRejected) {
        console.warn(
          `   [AVISO reasignación] El reemplazo forzado "${info.forcedReplacement}" no pertenece a los presentes `
          + `de ${cfg.tipoCoordinador} en esta jornada; se omite para preservar la exclusividad.`
        );
      }

      if (!preferred) {
        await dialog.getByRole("button", { name: /Cancelar/i }).click();
        continue;
      }
      await selectEl.selectOption(preferred);
      await dialog.getByRole("button", { name: "Reasignar", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 5_000 });
      reassignedCount += 1;
      if (!info.forcedReplacement) autoReassignCursor += 1;
    } else {
      await dialog.getByRole("button", { name: /Cancelar/i }).click();
    }
  }

  summary.etapas.reparto = {
    fecha: dates.fechaJornada,
    tarjetas: await cardLocator.count(),
    presentes: presentCount,
    ausentes: absentCount,
    reasignadas: reassignedCount,
    motivosAusencia: absenceReasons,
    guardado: persist
  };

  if (!persist) {
    console.log(
      `   -> Asistencia diligenciada en pantalla sin confirmar (${presentCount} presentes, ${absentCount} ausentes, ${reassignedCount} reasignadas; autoGuardar: false).`
    );
    return;
  }

  const [passListResponse] = await Promise.all([
    page.waitForResponse((res) => /\/api\/reports\/[\w-]+\/pass-list$/.test(res.url()) && res.request().method() === "POST"),
    page.locator("#pass-list").click()
  ]);

  if (!passListResponse.ok()) {
    const payload = await passListResponse.json().catch(() => ({}));
    throw new Error(`Error al confirmar asistencia (${passListResponse.status()}): ${payload.error || "Error desconocido"}`);
  }

  await page.locator("#home-view").waitFor({ state: "visible", timeout: 15_000 });
  console.log(`   -> Reparto confirmado (${presentCount} presentes, ${absentCount} ausentes, ${reassignedCount} reasignadas).`);
}

async function runCierre(page, cfg, dates, persist, summary) {
  console.log(`\n[3/3] Ejecutando CIERRE para ${cfg.finca} (${dates.fechaJornada})...`);
  await openJobFromPlanning(page, "#home-cierre", dates.fechaFormateada, "Continuar jornada");
  await page.locator("#cierre-panel").waitFor({ state: "visible", timeout: 10_000 });

  const accordions = page.locator("#cierre-list .accordion-card");
  const accordionCount = await accordions.count();
  if (accordionCount === 0) {
    throw new Error("No se encontraron acordeones de labores en Cierre.");
  }

  // Contar el total de tareas activas (lotes) por trabajador en todo el Cierre
  // para repartir sus horas diarias sin superar MAX_DAILY_HOURS cuando tiene
  // múltiples lotes o tareas reasignadas desde Reparto.
  const workerTaskCounts = new Map(
    Object.entries(
      await page.locator("#cierre-list .cierre-worker-box:not(.is-absent)").evaluateAll((boxes) => {
        const counts = {};
        for (const box of boxes) {
          const rawCode = box.querySelector(".worker-code")?.textContent || "";
          const code = rawCode.replace(/^[\s·]+/, "").trim();
          if (!code) continue;
          const lotEntries = box.classList.contains("has-multiple-lots")
            ? Math.max(1, box.querySelectorAll(".cierre-lot-entry").length)
            : 1;
          counts[code] = (counts[code] || 0) + lotEntries;
        }
        return counts;
      })
    )
  );
  const maxDailyHours = getMaxDailyHours(dates.fechaJornada);
  const hoursUsedByWorker = new Map();

  let tasksFilled = 0;
  let tasksAbsentSkipped = 0;
  let rowIndex = 0;

  function allocateWorkerHours(workerCode, desiredHours) {
    if (!workerCode) return Math.min(maxDailyHours, Math.max(0, desiredHours));
    const used = hoursUsedByWorker.get(workerCode) || 0;
    const remaining = Math.max(0, Math.floor((maxDailyHours - used) * 100) / 100);
    const allocated = Math.min(Math.max(0, desiredHours), remaining);
    hoursUsedByWorker.set(workerCode, Math.round((used + allocated) * 10000) / 10000);
    return allocated;
  }

  for (let a = 0; a < accordionCount; a += 1) {
    const accordion = accordions.nth(a);
    const laborId = (await accordion.getAttribute("data-labor-id")) || "";
    const laborTitle = ((await accordion.locator(".accordion-title h3").textContent()) || laborId).trim();
    const unitText = ((await accordion.locator(".accordion-title p strong").textContent()) || "Hora").trim();
    summary.laboresUtilizadas.add(`${laborTitle} (${laborId})`);

    // Asegurar que el acordeón esté expandido antes de llenar inputs
    const body = accordion.locator(".accordion-body");
    const isOpen = await body.evaluate((el) => el.classList.contains("open"));
    if (!isOpen) {
      await accordion.locator(".accordion-head").click();
      await body.waitFor({ state: "visible", timeout: 5_000 });
    }

    const boxes = accordion.locator(".cierre-worker-box");
    const boxCount = await boxes.count();

    for (let b = 0; b < boxCount; b += 1) {
      const box = boxes.nth(b);
      const isAbsent = await box.evaluate((el) => el.classList.contains("is-absent"));
      const rawCode = (await box.locator(".worker-code").textContent()) || "";
      const workerCode = rawCode.replace(/^[\s·]+/, "").trim();
      if (workerCode) summary.trabajadoresProcesados.add(workerCode);

      if (isAbsent) {
        tasksAbsentSkipped += 1;
        continue;
      }

      const overrides = resolveWorkerOverrides(cfg, workerCode, laborId);
      const totalTasksForWorker = workerTaskCounts.get(workerCode) || 1;
      const hasMultipleLots = await box.evaluate((el) => el.classList.contains("has-multiple-lots"));

      if (hasMultipleLots) {
        const lotEntries = box.locator(".cierre-lot-entry");
        const lotCount = await lotEntries.count();
        for (let l = 0; l < lotCount; l += 1) {
          const entry = lotEntries.nth(l);
          const lotName = (await entry.getAttribute("data-lot")) || "";
          if (lotName) summary.lotesUtilizados.add(lotName);

          const qty = overrides.cantidad !== undefined && overrides.cantidad !== null
            ? Number(overrides.cantidad)
            : computeDefaultQuantity(unitText, rowIndex);
          const desiredHrs = overrides.horas !== undefined && overrides.horas !== null
            ? Math.min(maxDailyHours, Number(overrides.horas))
            : computeDefaultHours(rowIndex, totalTasksForWorker, maxDailyHours);
          const hrs = allocateWorkerHours(workerCode, desiredHrs);

          await entry.locator('[data-cie-field="quantity"]').fill(String(qty));
          await entry.locator('[data-cie-field="hours"]').fill(String(hrs));
          tasksFilled += 1;
          rowIndex += 1;
        }
      } else {
        const locText = ((await box.locator(".cierre-worker-location").textContent()) || "").trim();
        if (locText && locText !== "Sin lote") summary.lotesUtilizados.add(locText);

        const qty = overrides.cantidad !== undefined && overrides.cantidad !== null
          ? Number(overrides.cantidad)
          : computeDefaultQuantity(unitText, rowIndex);
        const desiredHrs = overrides.horas !== undefined && overrides.horas !== null
          ? Math.min(maxDailyHours, Number(overrides.horas))
          : computeDefaultHours(rowIndex, totalTasksForWorker, maxDailyHours);
        const hrs = allocateWorkerHours(workerCode, desiredHrs);

        await box.locator('[data-cie-field="quantity"]').fill(String(qty));
        await box.locator('[data-cie-field="hours"]').fill(String(hrs));
        tasksFilled += 1;
        rowIndex += 1;
      }
    }
  }

  summary.etapas.cierre = {
    fecha: dates.fechaJornada,
    tareasDiligenciadas: tasksFilled,
    ausentesOmitidos: tasksAbsentSkipped,
    guardado: persist
  };

  if (!persist) {
    console.log(
      `   -> Cierre diligenciado en pantalla sin enviar (${tasksFilled} tareas llenas; autoGuardar: false).`
    );
    return;
  }

  await page.locator("#send-report").click();
  await page.locator("#send-dialog").waitFor({ state: "visible", timeout: 10_000 });

  const saveBeforeSendPromise = page.waitForResponse(
    (res) => res.url().endsWith("/api/reports") && res.request().method() === "POST"
  );
  const sendPromise = page.waitForResponse(
    (res) => /\/api\/reports\/[\w-]+\/send$/.test(res.url()) && res.request().method() === "POST"
  );
  await page.locator("#confirm-send").click();

  const saveBeforeSendResponse = await saveBeforeSendPromise;
  if (!saveBeforeSendResponse.ok()) {
    sendPromise.catch(() => {});
    const payload = await saveBeforeSendResponse.json().catch(() => ({}));
    throw new Error(
      `Error al guardar Cierre antes de enviar (${saveBeforeSendResponse.status()}): ${payload.error || "Error desconocido"}`
    );
  }

  const sendResponse = await sendPromise;

  if (!sendResponse.ok()) {
    const payload = await sendResponse.json().catch(() => ({}));
    throw new Error(`Error al enviar Cierre a nómina (${sendResponse.status()}): ${payload.error || "Error desconocido"}`);
  }

  await page.locator("#cie-status-pill").waitFor({ state: "visible", timeout: 10_000 });
  console.log(`   -> Cierre enviado a nómina correctamente (${tasksFilled} tareas registradas).`);
}

function printSummary(cfg, dates, selectedStages, summary) {
  const lots = Array.from(summary.lotesUtilizados);
  const labors = Array.from(summary.laboresUtilizadas);

  console.log("\n============================================================");
  console.log("  RESUMEN DE AUTOMATIZACIÓN (RDT)");
  console.log("============================================================");
  console.log(`  Finca:                  ${cfg.finca} (${cfg.tipoCoordinador})`);
  console.log(`  Fecha base (Día 1):     ${dates.fechaBase}`);
  console.log(`  Fecha jornada (RDT):    ${dates.fechaJornada}`);
  console.log(`  autoGuardar:            ${cfg.autoGuardar}`);
  console.log(`  Etapas ejecutadas:      ${selectedStages.join(" -> ")}`);
  console.log(`  Trabajadores totales:   ${summary.trabajadoresProcesados.size}`);
  if (summary.asignacionPersonal) {
    const a = summary.asignacionPersonal;
    console.log(
      `  Distribución personal:  ${a.seleccionados}/${a.totalPadron} (${(a.proporcionAplicada * 100).toFixed(1)}% aplicada, `
      + `objetivo ${(a.proporcionObjetivo * 100).toFixed(1)}% | ocupados ${a.otroCoordinador}: ${a.ocupadosOtroCoordinador} | ${a.modo})`
    );
  }
  console.log(`  Lotes utilizados (${lots.length}):   ${lots.join(", ") || "—"}`);
  console.log(`  Labores utilizadas (${labors.length}): ${labors.join(", ") || "—"}`);

  if (summary.etapas.prerreparto) {
    const p = summary.etapas.prerreparto;
    console.log(
      `  - Prereparto [${p.fecha}]: ${p.trabajadores} asignaciones (${p.conUnLote} con 1 lote, ${p.conMultiLote} con >1 lote) | ${p.guardado ? "Guardado (BORRADOR)" : "Pendiente en pantalla"}`
    );
  }
  if (summary.etapas.reparto) {
    const r = summary.etapas.reparto;
    const reasonsText = Object.entries(r.motivosAusencia || {})
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");
    const reasonsSuffix = reasonsText ? ` [${reasonsText}]` : "";
    console.log(
      `  - Reparto    [${r.fecha}]: ${r.presentes} presentes, ${r.ausentes} ausentes${reasonsSuffix}, ${r.reasignadas || 0} reasignadas | ${r.guardado ? "Confirmado (EN_JORNADA)" : "Pendiente en pantalla"}`
    );
  }
  if (summary.etapas.cierre) {
    const c = summary.etapas.cierre;
    console.log(`  - Cierre     [${c.fecha}]: ${c.tareasDiligenciadas} tareas diligenciadas (${c.ausentesOmitidos} ausentes) | ${c.guardado ? "Enviado (ENVIADO)" : "Pendiente en pantalla"}`);
  }
  console.log("============================================================\n");
}

// ============================================================================
// PUNTO DE ENTRADA
// ============================================================================

async function main() {
  const selectedStages = getSelectedStages(config);
  if (selectedStages.length === 0) {
    throw new Error("Activa al menos una etapa en `config.etapas` (prerreparto, reparto o cierre).");
  }

  const dates = resolveDates(config);
  const credentials = resolveCredentials(config);

  const summary = {
    trabajadoresProcesados: new Set(),
    lotesUtilizados: new Set(),
    laboresUtilizadas: new Set(),
    etapas: {}
  };

  console.log(`Iniciando automatización contra ${config.baseUrl}`);
  console.log(`Usuario: ${credentials.username} | Finca: ${config.finca} (${config.tipoCoordinador}) | Jornada: ${dates.fechaJornada}`);
  if (config.asignacionPersonal?.respetarExclusividad !== false) {
    const previewRatios = computeEffectiveProportions(config, dates.fechaJornada);
    const previewTarget = config.tipoCoordinador === "Empacadora"
      ? previewRatios.empacadoraRatio
      : previewRatios.campoRatio;
    console.log(
      `Exclusividad activa | Proporción objetivo ${config.tipoCoordinador}: ${(previewTarget * 100).toFixed(1)}% `
      + `(Empacadora ${(previewRatios.empacadoraRatio * 100).toFixed(1)}% / Campo ${(previewRatios.campoRatio * 100).toFixed(1)}%, `
      + `rotación por fecha: ${config.asignacionPersonal?.rotarPersonalPorFecha !== false ? "sí" : "no"})`
    );
  }

  const browser = await chromium.launch({
    headless: config.navegador.headless,
    slowMo: config.navegador.slowMo
  });

  try {
    const context = await browser.newContext({ baseURL: config.baseUrl });
    const page = await context.newPage();

    // Fija el reloj del navegador en `fechaJornada - 1 día` para que Prereparto
    // asigne exactamente `fechaJornada` al inicializar `localDateString(1)`.
    await page.clock.install({ time: new Date(`${dates.fechaRelojNavegador}T09:00:00`) });
    await page.clock.resume();

    await login(page, credentials);

    if (config.etapas.prerreparto) {
      const persist = shouldPersistStage("prerreparto", selectedStages, config.autoGuardar);
      await runPrereparto(page, config, dates, persist, summary);
    }

    if (config.etapas.reparto) {
      const persist = shouldPersistStage("reparto", selectedStages, config.autoGuardar);
      await runReparto(page, config, dates, persist, summary);
    }

    if (config.etapas.cierre) {
      const persist = shouldPersistStage("cierre", selectedStages, config.autoGuardar);
      await runCierre(page, config, dates, persist, summary);
    }

    printSummary(config, dates, selectedStages, summary);

    if (!config.autoGuardar && !config.navegador.headless && config.navegador.mantenerAbiertoSiNoGuarda) {
      await waitForEnter("Formulario listo para revisión manual. Presiona ENTER aquí para cerrar el navegador...");
    }
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("\n[ERROR] La automatización se detuvo:", error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  buildAssignmentsPlan,
  buildAutoAbsencePlan,
  computeEffectiveProportions,
  config,
  fetchOtherCoordinatorAssignedWorkers,
  getOtherCoordinatorType,
  partitionWorkersForCoordinator,
  resolveCredentials,
  resolveCredentialsForType,
  resolveDates,
  selectReassignmentTarget,
  shouldPersistStage
};
