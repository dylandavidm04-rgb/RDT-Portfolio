/**
 * Controlador central del ciclo de vida de reportes (Prereparto, Reparto, Cierre),
 * navegación entre vistas y sincronización de contexto de finca.
 */
import {
  apiRequest,
  isNetworkError,
  updateOfflineIndicator
} from "./api-client.js";
import {
  activeFarm,
  activeReport,
  buildAllLaborsCatalog,
  companyForCurrentUser,
  data,
  filterLaborsForCurrentUser,
  isCierreStage,
  isEmpacadoraCoordinator,
  isEmpacadoraLocation,
  isPrerepartoStage,
  isRepartoStage,
  normalizeDetailForState,
  offlineStore,
  state
} from "./state.js";
import { createId, localDateString, showToast } from "./utils.js";
import { clearVoiceSelectedWorkers, stopPrerepartoVoice } from "./voice-controller.js";
import { renderHome } from "./views/home.js";

const hooks = {
  syncPrerepartoHeader: () => {},
  populatePrerepartoSelects: () => {},
  renderPrerepartoList: () => {},
  syncPrerepartoDraft: () => {},
  clearPrerepartoDraft: () => {},
  syncRepartoHeader: () => {},
  renderRepartoList: () => {},
  syncCierreHeader: () => {},
  renderCierreList: () => {},
  updateCierreProgressUI: () => {},
  flushCierreProgressLocal: () => {},
  saveCierreProgress: async () => false,
  readStoredCierreDraft: () => null,
  clearStoredCierreDraft: () => {},
  mergeCierreDraftDetails: (baseDetails) => baseDetails,
  renderHistory: () => {},
  renderPlanning: () => {}
};

/**
 * Registra los callbacks de las vistas para mantener dependencias acíclicas.
 */
export function registerReportHooks(partialHooks = {}) {
  Object.assign(hooks, partialHooks);
}

/**
 * Enfoca el campo de rendimiento u asistencia correspondiente al detalle indicado.
 */
export function focusPerformanceField(detail, field) {
  if (!detail) return;
  if (isCierreStage()) {
    const laborKey = detail.laborId || "unassigned";
    state.cierreAccordionState.set(laborKey, true);
    const accordion = document.querySelector(`#cierre-list .accordion-card[data-labor-id="${CSS.escape(laborKey)}"]`);
    if (accordion) {
      accordion.querySelector(".accordion-head")?.setAttribute("aria-expanded", "true");
      accordion.querySelector(".accordion-body")?.classList.add("open");
    }
    const box = state.cierreWorkerBoxes.get(detail);
    const visibleInput = box?.querySelector(`[data-cie-field="${field}"]`);
    if (visibleInput) {
      visibleInput.scrollIntoView({ behavior: "smooth", block: "center" });
      visibleInput.focus();
    }
  } else if (isRepartoStage()) {
    const idx = activeReport.details.indexOf(detail);
    if (idx !== -1) {
      document.querySelectorAll("#reparto-list .reparto-card")[idx]
        ?.querySelector('[data-rep-attendance="PRESENTE"]')?.focus();
    }
  }
}

/**
 * Actualiza los botones de acción del formulario y la etapa visible según el estado.
 */
export function setFormLocked(locked, options = {}) {
  const passListButton = document.getElementById("pass-list");
  const sendButton = document.getElementById("send-report");
  const saveCierreButton = document.getElementById("save-cierre-progress");
  const savePlanButton = document.getElementById("save-plan");
  const resetButton = document.getElementById("reset-report");

  savePlanButton.hidden = activeReport.status !== "BORRADOR";
  savePlanButton.classList.toggle("hidden", activeReport.status !== "BORRADOR");
  savePlanButton.disabled = locked;

  const canStartWorkday = activeReport.status === "BORRADOR"
    && state.reportReturnView === "planning"
    && Boolean(activeReport.id);
  passListButton.hidden = !canStartWorkday;
  passListButton.classList.toggle("hidden", !canStartWorkday);
  passListButton.disabled = locked;
  passListButton.textContent = isRepartoStage() ? "Confirmar asistencia" : "Iniciar jornada →";

  if (saveCierreButton) {
    saveCierreButton.hidden = activeReport.status !== "EN_JORNADA";
    saveCierreButton.classList.toggle("hidden", activeReport.status !== "EN_JORNADA");
    saveCierreButton.disabled = locked;
  }

  sendButton.hidden = activeReport.status !== "EN_JORNADA";
  sendButton.classList.toggle("hidden", activeReport.status !== "EN_JORNADA");
  sendButton.disabled = locked;
  sendButton.textContent = activeReport.status === "EN_JORNADA"
    ? "Finalizar y guardar cierre"
    : "Reporte cerrado";

  if (resetButton) {
    resetButton.textContent = locked ? "Nueva jornada" : "Limpiar formulario";
  }
  updateStageCopy(options);
}

/**
 * Sincroniza los paneles visibles y cabeceras según la etapa activa del reporte.
 */
export function updateStageCopy(options = {}) {
  const isWorkday = activeReport.status !== "BORRADOR";
  const isStartingFromPlan = activeReport.status === "BORRADOR"
    && state.reportReturnView === "planning"
    && Boolean(activeReport.id);
  const isPrereparto = isPrerepartoStage();
  const isReparto = isRepartoStage();
  const isCierre = isCierreStage();

  document.getElementById("capture-view").classList.toggle("is-prereparto", isPrereparto);
  document.getElementById("capture-view").classList.toggle("is-reparto", isReparto);
  document.getElementById("capture-view").classList.toggle("is-cierre", isCierre);
  document.getElementById("prereparto-panel").classList.toggle("hidden", !isPrereparto);
  document.getElementById("reparto-panel").classList.toggle("hidden", !isReparto);
  document.getElementById("cierre-panel").classList.toggle("hidden", !isCierre);

  if (isPrereparto) {
    hooks.syncPrerepartoHeader();
    hooks.populatePrerepartoSelects();
    hooks.renderPrerepartoList();
  } else if (isReparto) {
    hooks.syncRepartoHeader();
    hooks.renderRepartoList();
  } else if (isCierre) {
    hooks.syncCierreHeader();
    if (!options.preserveCierreDom) {
      hooks.renderCierreList();
    } else {
      hooks.updateCierreProgressUI();
    }
  }

  document.getElementById("pass-list").classList.toggle("hidden", !isStartingFromPlan);
  document.getElementById("pass-list").hidden = !isStartingFromPlan;
  document.getElementById("save-plan").classList.toggle("hidden", isWorkday);
  document.getElementById("save-plan").hidden = isWorkday;
  const saveCierreBtn = document.getElementById("save-cierre-progress");
  if (saveCierreBtn) {
    saveCierreBtn.classList.toggle("hidden", activeReport.status !== "EN_JORNADA");
    saveCierreBtn.hidden = activeReport.status !== "EN_JORNADA";
  }
  document.getElementById("send-report").classList.toggle("hidden", activeReport.status !== "EN_JORNADA");
  document.getElementById("send-report").hidden = activeReport.status !== "EN_JORNADA";
}

/**
 * Construye una instantánea serializable del reporte activo desde memoria.
 */
export function collectReport() {
  return {
    id: activeReport.id || createId(),
    date: activeReport.date,
    farm: activeReport.farm,
    company: companyForCurrentUser(),
    section: String(activeReport.section || "").trim(),
    coordinator: state.currentUser.name,
    coordinatorType: state.currentUser.coordinatorType || "Campo",
    coordinatorId: state.currentUser.id,
    status: activeReport.status,
    updatedAt: new Date().toISOString(),
    details: activeReport.details.map((detail) => ({
      workerCode: String(detail.workerCode || "").trim(),
      workerName: String(detail.workerName || "").trim(),
      laborId: String(detail.laborId || "").trim(),
      location: String(detail.location || "").trim(),
      quantity: String(detail.quantity ?? "").trim(),
      unit: String(detail.unit || "").trim(),
      hours: String(detail.hours ?? "").trim(),
      novelty: String(detail.novelty || "NINGUNA").trim(),
      attendance: String(detail.attendance || "PENDIENTE").trim(),
      observation: String(detail.observation || "").trim()
    }))
  };
}

/**
 * Guarda el reporte en almacenamiento offline cuando no hay conexión con el servidor.
 */
export async function saveReportOffline(report, status, options = {}) {
  const user = state.currentUser;
  if (!offlineStore || !user || user.role !== "COORDINATOR") return false;
  const duplicate = state.reports.find((item) => (
    item.id !== report.id
      && item.farm === report.farm
      && item.date === report.date
      && (item.coordinatorType || "Campo") === (report.coordinatorType || "Campo")
  ));
  if (duplicate) {
    showToast("Ya existe un RDT para esa finca y fecha. Ábrelo desde el historial.", "error");
    return false;
  }

  const existingLocal = state.reports.find((item) => item.id === report.id);
  const isNewOffline = !existingLocal;
  const serverUpdatedAt = activeReport.serverUpdatedAt
    || report.serverUpdatedAt
    || report.expectedUpdatedAt
    || existingLocal?.serverUpdatedAt
    || null;
  const saved = {
    ...report,
    status,
    updatedAt: new Date().toISOString(),
    serverUpdatedAt
  };
  const index = state.reports.findIndex((item) => item.id === saved.id);
  if (index === -1) state.reports.unshift(saved);
  else state.reports[index] = saved;

  const queuedPayload = { ...saved };
  if (status === "EN_JORNADA" && serverUpdatedAt) {
    queuedPayload.expectedUpdatedAt = serverUpdatedAt;
  }

  await offlineStore.saveReports(user.id, state.reports);
  await offlineStore.enqueueOp(user.id, {
    type: "UPSERT_REPORT",
    reportId: saved.id,
    payload: queuedPayload,
    isNewOffline
  });
  activeReport.id = saved.id;
  activeReport.status = saved.status;
  activeReport.updatedAt = saved.updatedAt;
  activeReport.serverUpdatedAt = serverUpdatedAt;
  setFormLocked(activeReport.status === "ENVIADO", options);
  hooks.renderHistory();
  hooks.renderPlanning();
  await updateOfflineIndicator();
  return "offline";
}

/**
 * Recarga desde el servidor la lista de reportes y actualiza un reporte específico si existe.
 */
export async function reloadServerReportsAndApply(reportId = null, { openIfFound = true } = {}) {
  const user = state.currentUser;
  const fresh = await apiRequest("/api/reports");
  state.reports = (fresh.reports || []).map((item) => ({
    ...item,
    serverUpdatedAt: item.updatedAt || null
  }));
  state.reportsHasMore = Boolean(fresh.hasMore);
  if (offlineStore && user?.role === "COORDINATOR") {
    await offlineStore.saveReports(user.id, state.reports);
  }
  if (reportId) {
    hooks.clearStoredCierreDraft(reportId);
    const serverVersion = state.reports.find((item) => item.id === reportId);
    if (serverVersion && openIfFound) {
      await applyReport(serverVersion, state.reportReturnView || "history");
    }
  }
  hooks.renderHistory();
  hooks.renderPlanning();
  await updateOfflineIndicator();
  return reportId ? state.reports.find((item) => item.id === reportId) || null : null;
}

/**
 * Envía o encola offline el guardado del reporte activo.
 */
export async function saveReport(status, options = {}) {
  const user = state.currentUser;
  const report = collectReport();
  report.status = status;
  if (status === "EN_JORNADA" && activeReport.serverUpdatedAt) {
    report.expectedUpdatedAt = activeReport.serverUpdatedAt;
  }
  if (user?.role === "COORDINATOR") {
    const allowedLaborIds = new Set(data.labors.map((item) => item.id));
    const disallowed = report.details.find((detail) => detail.laborId && !allowedLaborIds.has(detail.laborId));
    if (disallowed) {
      const laborInfo = state.allLaborsCatalog.find((item) => item.id === disallowed.laborId);
      const laborLabel = laborInfo ? laborInfo.name : disallowed.laborId;
      showToast(`La labor "${laborLabel}" no está disponible para coordinadores de ${user.coordinatorType || "Campo"}.`, "error");
      return false;
    }
  }
  if (!isEmpacadoraCoordinator() && report.details.some((detail) => isEmpacadoraLocation(detail.location))) {
    showToast('Solo los coordinadores de Empacadora pueden asignar "Empacadora" como lote.', "error");
    return false;
  }
  if (!navigator.onLine && user?.role === "COORDINATOR" && offlineStore) {
    const savedLocally = await saveReportOffline(report, status, options);
    if (savedLocally) {
      showToast("Guardado sin conexión en este dispositivo. Se sincronizará al volver internet.");
    }
    return savedLocally;
  }
  try {
    const result = await apiRequest("/api/reports", {
      method: "POST",
      body: JSON.stringify(report)
    });
    const serverReport = {
      ...result.report,
      serverUpdatedAt: result.report.updatedAt || null
    };
    const index = state.reports.findIndex((item) => item.id === serverReport.id);
    if (index === -1) state.reports.unshift(serverReport);
    else state.reports[index] = serverReport;
    if (offlineStore && user?.role === "COORDINATOR") {
      await offlineStore.saveReports(user.id, state.reports);
    }
    activeReport.id = serverReport.id;
    activeReport.status = serverReport.status;
    activeReport.updatedAt = serverReport.updatedAt || null;
    activeReport.serverUpdatedAt = serverReport.serverUpdatedAt;
    setFormLocked(activeReport.status === "ENVIADO", options);
    hooks.renderHistory();
    hooks.renderPlanning();
    return true;
  } catch (error) {
    if (isNetworkError(error) && user?.role === "COORDINATOR" && offlineStore) {
      const savedLocally = await saveReportOffline(report, status, options);
      if (savedLocally) {
        showToast("Sin conexión: guardado localmente para sincronizar más tarde.");
      }
      return savedLocally;
    }
    if (error.status === 409 && user?.role === "COORDINATOR" && navigator.onLine) {
      showToast(error.message, "error");
      if (window.confirm(`${error.message}\n\n¿Deseas recargar la versión vigente del servidor para resolver el conflicto?`)) {
        try {
          await reloadServerReportsAndApply(report.id, { openIfFound: true });
          showToast("Versión vigente recargada desde el servidor.");
        } catch (reloadError) {
          console.error("No se pudo recargar el reporte desde el servidor.", reloadError);
          showToast(reloadError.message, "error");
        }
      }
      return false;
    }
    console.error("No se pudo guardar el reporte en el servidor.", error);
    showToast(error.message, "error");
    return false;
  }
}

/**
 * Elimina un borrador localmente y encola la operación de borrado para sincronización.
 */
export async function deleteDraftOffline(report) {
  state.reports = state.reports.filter((item) => item.id !== report.id);
  if (state.prerepartoDraft?.id === report.id) {
    hooks.clearPrerepartoDraft();
  }
  if (activeReport.id === report.id) {
    activeReport.id = null;
    activeReport.status = "BORRADOR";
    activeReport.updatedAt = null;
    activeReport.serverUpdatedAt = null;
    activeReport.details = [];
    hooks.renderPrerepartoList();
  }
  if (offlineStore && state.currentUser?.role === "COORDINATOR") {
    await offlineStore.saveReports(state.currentUser.id, state.reports);
    await offlineStore.enqueueOp(state.currentUser.id, {
      type: "DELETE_REPORT",
      reportId: report.id
    });
  }
  hooks.renderHistory();
  hooks.renderPlanning();
  await updateOfflineIndicator();
}

/**
 * Aplica el padrón de trabajadores de una finca al estado y datalists locales.
 */
export function applyWorkersRoster(farm, workerList) {
  if (!state.currentUser || state.currentUser.role !== "COORDINATOR"
    || activeFarm() !== farm) return;
  state.currentFarmWorkers = workerList.slice();
  state.workerDirectory.clear();
  state.workerNameDirectory.clear();
  const workerOptions = workerList.map((worker) => {
    state.workerDirectory.set(worker.code, worker.name);
    const option = document.createElement("option");
    option.value = worker.code;
    option.label = `${worker.code} - ${worker.name}`;
    const normalizedName = worker.name.trim().toLocaleLowerCase("es");
    const matchingWorkers = state.workerNameDirectory.get(normalizedName) || [];
    matchingWorkers.push(worker);
    state.workerNameDirectory.set(normalizedName, matchingWorkers);
    return option;
  });
  const workerNameOptions = workerList.map((worker) => {
    const option = document.createElement("option");
    option.value = worker.name;
    option.label = `${worker.name} - ${worker.code}`;
    return option;
  });
  document.getElementById("worker-options").replaceChildren(...workerOptions);
  document.getElementById("worker-name-options").replaceChildren(...workerNameOptions);
  hooks.populatePrerepartoSelects();
}

/**
 * Obtiene el padrón de trabajadores para la finca indicada (red o caché offline).
 */
export async function loadCoordinatorWorkers(farm) {
  const user = state.currentUser;
  if (!navigator.onLine && offlineStore && user?.role === "COORDINATOR") {
    const cachedWorkers = await offlineStore.getWorkers(user.id, farm);
    applyWorkersRoster(farm, cachedWorkers);
    return;
  }
  try {
    const result = await apiRequest(`/api/workers?farm=${encodeURIComponent(farm)}`);
    if (offlineStore && user?.role === "COORDINATOR") {
      await offlineStore.saveWorkers(user.id, farm, result.workers || []);
    }
    applyWorkersRoster(farm, result.workers || []);
  } catch (error) {
    if (isNetworkError(error) && offlineStore && user?.role === "COORDINATOR") {
      const cachedWorkers = await offlineStore.getWorkers(user.id, farm);
      applyWorkersRoster(farm, cachedWorkers);
      return;
    }
    throw error;
  }
}

/**
 * Carga trabajadores y labores de la finca seleccionada para un coordinador.
 */
export async function ensureCoordinatorFarmContext(farm) {
  const user = state.currentUser;
  if (!user || user.role !== "COORDINATOR" || !farm) return;
  if (activeReport.farm !== farm) {
    activeReport.farm = farm;
  }
  activeReport.company = companyForCurrentUser();
  document.getElementById("sidebar-user-farm").lastChild.textContent = farm;
  if (state.loadedContextFarm === farm) {
    return;
  }
  const loadLaborsForFarm = async () => {
    if (navigator.onLine) {
      try {
        const laborResult = await apiRequest(`/api/labors?farm=${encodeURIComponent(farm)}`);
        if (Array.isArray(laborResult.labors)) {
          if (offlineStore) {
            await offlineStore.saveLabors(user.id, farm, laborResult.labors);
          }
          return laborResult.labors;
        }
      } catch (_err) {
        // Si falla la red, intentamos desde caché por finca
      }
    }
    if (offlineStore) {
      const cached = await offlineStore.getLabors(user.id, farm);
      if (Array.isArray(cached) && cached.length) return cached;
    }
    return null;
  };

  const [, farmLabors] = await Promise.all([
    loadCoordinatorWorkers(farm).catch(() => null),
    loadLaborsForFarm()
  ]);
  if (Array.isArray(farmLabors)) {
    state.allLaborsCatalog = buildAllLaborsCatalog(farmLabors);
    data.labors = filterLaborsForCurrentUser(farmLabors);
    hooks.populatePrerepartoSelects();
  }
  state.loadedContextFarm = farm;
}

/**
 * Carga un reporte existente en memoria y lo muestra en su etapa correspondiente.
 */
export async function applyReport(report, returnView = "history") {
  state.preAccordionState.clear();
  state.cierreAccordionState.clear();
  state.hasUnsavedPrereparto = false;
  activeReport.id = report.id;
  activeReport.status = report.status;
  activeReport.updatedAt = report.updatedAt || null;
  activeReport.serverUpdatedAt = report.serverUpdatedAt ?? report.updatedAt ?? null;
  activeReport.date = report.date || "";
  activeReport.farm = report.farm || "";
  activeReport.company = companyForCurrentUser();
  activeReport.section = report.section || "";
  state.reportReturnView = returnView;
  if (state.currentUser?.role === "COORDINATOR" && report.farm) {
    await ensureCoordinatorFarmContext(report.farm);
  }
  const expandedDetails = report.status === "EN_JORNADA" && offlineStore?.expandDetailsByLot
    ? offlineStore.expandDetailsByLot(report.details || [])
    : (report.details || []);
  const details = report.status === "EN_JORNADA"
    ? hooks.mergeCierreDraftDetails(expandedDetails, hooks.readStoredCierreDraft(report.id))
    : expandedDetails;
  state.hasUnsavedCierreChanges = false;
  activeReport.details = details.map((detail) => normalizeDetailForState(detail, report.status));
  setFormLocked(report.status === "ENVIADO");
  switchView("capture");
}

/**
 * Reinicia `activeReport` para comenzar una nueva programación de Prereparto.
 */
export function newReport() {
  const user = state.currentUser;
  const form = document.getElementById("rdt-form");
  state.preAccordionState.clear();
  state.cierreAccordionState.clear();
  clearVoiceSelectedWorkers();
  state.hasUnsavedPrereparto = false;
  state.manualWorkerMode = false;
  activeReport.id = null;
  activeReport.status = "BORRADOR";
  activeReport.updatedAt = null;
  activeReport.serverUpdatedAt = null;
  activeReport.date = localDateString(1);
  activeReport.farm = user.farm;
  activeReport.company = companyForCurrentUser();
  activeReport.section = user?.coordinatorType === "Empacadora"
    ? "Empacadora"
    : "";
  activeReport.details = [];
  state.reportReturnView = "capture";
  form?.reset();
  document.getElementById("pre-entry-form")?.reset();
  if (user?.role === "COORDINATOR" && state.loadedContextFarm !== user.farm) {
    ensureCoordinatorFarmContext(user.farm).catch(() => null);
  }
  setFormLocked(false);
  switchView("capture");
  renderHome();
}

/**
 * Cambia entre las vistas principales de la aplicación y guarda borradores pendientes.
 */
export function switchView(name) {
  const captureCaption = isCierreStage()
    ? (activeReport.status === "ENVIADO" ? "Historial" : "Cierre")
    : isRepartoStage()
      ? "Reparto"
      : "Prereparto";
  const captions = { home: "Inicio", capture: captureCaption, planning: "Jornada", history: "Historial", admin: "Administración", payroll: "Nómina" };
  if (name !== state.activeView) {
    if (state.activeView === "capture") {
      stopPrerepartoVoice();
    }
    if (state.activeView === "capture" && isPrerepartoStage() && state.hasUnsavedPrereparto) {
      hooks.syncPrerepartoDraft();
    } else if (state.activeView === "capture" && activeReport.status === "EN_JORNADA" && activeReport.id && state.hasUnsavedCierreChanges) {
      hooks.flushCierreProgressLocal();
      hooks.saveCierreProgress({ silent: true }).catch(() => null);
    }
    state.previousView = state.activeView;
    state.activeView = name;
  }
  for (const view of Object.keys(captions)) {
    document.getElementById(`${view}-view`).classList.toggle("hidden", name !== view);
  }
  const navKey = name === "planning"
    ? (state.planningScope === "cierre" ? "cierre" : "planning")
    : name === "capture" && activeReport.id
      ? (activeReport.status === "ENVIADO" ? "history" : isCierreStage() ? "cierre" : isRepartoStage() ? "planning" : "capture")
      : name;
  document.querySelectorAll(".nav-link").forEach((button) => {
    const active = button.dataset.view === navKey;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}
