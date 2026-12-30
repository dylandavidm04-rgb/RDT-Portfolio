/**
 * Vista de Historial y Jornadas pendientes: consulta, exportación a Excel y borrado de borradores.
 */
import {
  apiRequest,
  downloadWorkbookFromApi,
  isNetworkError
} from "../api-client.js";
import {
  applyReport,
  deleteDraftOffline,
  switchView
} from "../report-controller.js";
import { activeReport, offlineStore, state } from "../state.js";
import { formatDate, reportStatusLabel, showToast } from "../utils.js";
import { renderHome } from "./home.js";
import { clearPrerepartoDraft, renderPrerepartoList } from "./prereparto.js";

/**
 * Construye una tarjeta de resumen de jornada reutilizable en Historial y Jornada de hoy.
 */
export function buildJobCard(report) {
  const details = report.details || [];
  const workers = new Set(details.map((detail) => detail.workerCode)).size;
  const card = document.createElement("article");
  card.className = "job-card";
  const head = document.createElement("div");
  head.className = "job-card-head";
  const info = document.createElement("div");
  info.className = "job-card-info";
  const date = document.createElement("strong");
  date.textContent = formatDate(report.date);
  const farm = document.createElement("span");
  const typeTag = report.coordinatorType === "Empacadora" ? "Empacadora" : "";
  farm.textContent = [report.farm || "—", report.company, typeTag].filter(Boolean).join(" · ");
  info.append(date, farm);
  const status = document.createElement("span");
  status.className = `table-status ${report.status === "ENVIADO" ? "sent" : report.status === "EN_JORNADA" ? "active" : "draft"}`;
  status.textContent = reportStatusLabel(report.status);
  head.append(info, status);
  const meta = document.createElement("p");
  meta.className = "job-card-meta";
  meta.textContent = `${workers} ${workers === 1 ? "trabajador" : "trabajadores"} · ${details.length} ${details.length === 1 ? "tarea" : "tareas"}`;
  const actions = document.createElement("div");
  actions.className = "job-actions";
  card.append(head, meta, actions);
  return card;
}

/**
 * Exporta a Excel un reporte del coordinador actual.
 */
export async function exportReport(report, button) {
  return downloadWorkbookFromApi(
    `/api/reports/${encodeURIComponent(report.id)}/export`,
    report.farm,
    report.date,
    button,
    "No se pudo exportar el reporte a Excel."
  );
}

/**
 * Elimina un borrador en línea o localmente cuando no hay conexión.
 */
export async function deleteDraft(report, button) {
  if (report.status !== "BORRADOR"
    || !window.confirm(`¿Deseas borrar el borrador del ${formatDate(report.date)}? Esta acción no se puede deshacer.`)) return;

  button.disabled = true;
  const user = state.currentUser;
  if (!navigator.onLine && user?.role === "COORDINATOR" && offlineStore) {
    await deleteDraftOffline(report);
    showToast("Borrador eliminado sin conexión. Se sincronizará al volver internet.");
    return;
  }
  try {
    await apiRequest(`/api/reports/${encodeURIComponent(report.id)}`, { method: "DELETE" });
    state.reports = state.reports.filter((item) => item.id !== report.id);
    if (offlineStore && user?.role === "COORDINATOR") {
      await offlineStore.saveReports(user.id, state.reports);
    }
    if (state.prerepartoDraft?.id === report.id) {
      clearPrerepartoDraft();
    }
    if (activeReport.id === report.id) {
      activeReport.id = null;
      activeReport.status = "BORRADOR";
      activeReport.updatedAt = null;
      activeReport.serverUpdatedAt = null;
      activeReport.details = [];
      renderPrerepartoList();
    }
    renderHistory();
    renderPlanning();
    showToast("Borrador eliminado.");
  } catch (error) {
    if (isNetworkError(error) && user?.role === "COORDINATOR" && offlineStore) {
      await deleteDraftOffline(report);
      showToast("Sin conexión: borrador eliminado localmente para sincronizar más tarde.");
      return;
    }
    console.error("No se pudo eliminar el borrador desde el historial.", error);
    showToast(error.message, "error");
    button.disabled = false;
  }
}

/**
 * Renderiza el listado completo de reportes en la vista de Historial.
 */
export function renderHistory() {
  const historyRows = document.getElementById("history-rows");
  const count = state.reports.length;
  document.getElementById("history-count").textContent = count;
  document.getElementById("history-summary").textContent = count
    ? `${count} ${count === 1 ? "reporte guardado" : "reportes guardados"}${state.reportsHasMore ? " (hay reportes anteriores)." : " en la base de datos."}`
    : "Tus reportes aparecerán aquí.";
  document.getElementById("history-empty").hidden = count > 0;
  const loadMoreWrap = document.getElementById("history-load-more-wrap");
  if (loadMoreWrap) {
    loadMoreWrap.classList.toggle("hidden", !state.reportsHasMore);
  }
  historyRows.replaceChildren();

  for (const report of state.reports) {
    const card = buildJobCard(report);
    const actions = card.querySelector(".job-actions");
    const openButton = document.createElement("button");
    openButton.className = "history-open";
    openButton.type = "button";
    openButton.textContent = report.status === "ENVIADO" ? "Ver" : "Abrir";
    openButton.addEventListener("click", () => applyReport(report));
    actions.append(openButton);
    const exportButton = document.createElement("button");
    exportButton.className = "history-export";
    exportButton.type = "button";
    exportButton.textContent = "Excel";
    exportButton.setAttribute("aria-label", `Exportar el reporte del ${formatDate(report.date)} a Excel`);
    exportButton.addEventListener("click", () => exportReport(report, exportButton));
    actions.append(exportButton);
    if (report.status === "BORRADOR") {
      const deleteButton = document.createElement("button");
      deleteButton.className = "history-delete";
      deleteButton.type = "button";
      deleteButton.textContent = "Borrar";
      deleteButton.setAttribute("aria-label", `Borrar borrador del ${formatDate(report.date)}`);
      deleteButton.addEventListener("click", () => deleteDraft(report, deleteButton));
      actions.append(deleteButton);
    }
    historyRows.append(card);
  }
  renderHome();
}

/**
 * Renderiza la vista de jornadas pendientes (`planning`) filtrada según el ámbito activo.
 */
export function renderPlanning() {
  const planningRows = document.getElementById("planning-rows");
  const pendingReports = state.reports.filter((report) => report.status !== "ENVIADO");
  const scope = state.planningScope;
  const visibleReports = scope === "reparto"
    ? pendingReports.filter((report) => report.status === "BORRADOR")
    : scope === "cierre"
      ? pendingReports.filter((report) => report.status === "EN_JORNADA")
      : pendingReports;
  const emptyStates = {
    all: ["No hay jornadas pendientes", "Asigna las labores el día anterior y aparecerán aquí en la fecha programada."],
    reparto: ["No hay asignaciones por iniciar", "Las jornadas programadas aparecerán aquí para confirmar la asistencia."],
    cierre: ["No hay jornadas abiertas para cierre", "Cuando inicies una jornada, podrás registrar aquí el rendimiento y las horas."]
  };
  const stageLabel = scope === "reparto"
    ? visibleReports.length === 1 ? "asignación por iniciar" : "asignaciones por iniciar"
    : visibleReports.length === 1 ? "jornada abierta para cierre" : "jornadas abiertas para cierre";
  document.getElementById("planning-count").textContent = state.reports.filter((report) => report.status === "BORRADOR").length;
  document.getElementById("cierre-count").textContent = state.reports.filter((report) => report.status === "EN_JORNADA").length;
  for (const id of ["planning-count", "cierre-count"]) {
    const badge = document.getElementById(id);
    badge.hidden = badge.textContent === "0";
  }
  document.getElementById("planning-summary").textContent = scope === "all"
    ? pendingReports.length
      ? `${pendingReports.length} ${pendingReports.length === 1 ? "asignación pendiente" : "asignaciones pendientes"} de iniciar o cerrar.`
      : "Programa las labores el día anterior; aparecerán aquí en la fecha asignada."
    : `${visibleReports.length} ${stageLabel}.`;
  document.getElementById("planning-title").textContent = { all: "JORNADA DE HOY", reparto: "REPARTO DE HOY", cierre: "CIERRE DE HOY" }[scope];
  document.getElementById("planning-empty-title").textContent = emptyStates[scope][0];
  document.getElementById("planning-empty-description").textContent = emptyStates[scope][1];
  document.getElementById("planning-empty").hidden = visibleReports.length > 0;
  planningRows.replaceChildren();

  for (const report of visibleReports) {
    const card = buildJobCard(report);
    const openButton = document.createElement("button");
    openButton.className = "history-open job-primary";
    openButton.type = "button";
    openButton.textContent = report.status === "EN_JORNADA" ? "Continuar jornada" : "Iniciar jornada";
    openButton.addEventListener("click", () => {
      applyReport(report, "planning");
      showToast(report.status === "EN_JORNADA"
        ? "La asistencia ya fue confirmada y está bloqueada. Completa el rendimiento al cierre."
        : "Revisa las asignaciones y confirma la asistencia para iniciar el trabajo.");
    });
    card.querySelector(".job-actions").append(openButton);
    planningRows.append(card);
  }
  renderHome();
}

/**
 * Abre la vista de jornadas pendientes en el ámbito indicado (`"reparto"`, `"cierre"` o `"all"`).
 */
export function openPlanning(scope) {
  state.planningScope = scope;
  renderPlanning();
  switchView("planning");
}

/**
 * Solicita la siguiente página de reportes enviados y los añade al historial en memoria.
 */
export async function loadMoreHistoryReports(button) {
  const user = state.currentUser;
  if (!user || user.role !== "COORDINATOR") return;
  if (!navigator.onLine) {
    showToast("Conéctate a internet para cargar reportes anteriores.", "error");
    return;
  }
  if (button) button.disabled = true;
  try {
    const sentOffset = state.reports.filter((report) => report.status === "ENVIADO").length;
    const result = await apiRequest(`/api/reports?limit=60&offset=${encodeURIComponent(sentOffset)}`);
    const existingIds = new Set(state.reports.map((report) => report.id));
    const appended = (result.reports || [])
      .filter((report) => !existingIds.has(report.id))
      .map((report) => ({ ...report, serverUpdatedAt: report.updatedAt || null }));
    state.reports = [...state.reports, ...appended].sort((a, b) => (
      String(b.date || "").localeCompare(String(a.date || ""))
      || new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
    ));
    state.reportsHasMore = Boolean(result.hasMore);
    if (offlineStore) {
      await offlineStore.saveReports(user.id, state.reports);
    }
    renderHistory();
  } catch (error) {
    console.error("No se pudieron cargar más reportes del historial.", error);
    showToast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

/**
 * Conecta los botones de regreso y paginación de Historial y Jornada.
 */
export function initHistoryView() {
  document.getElementById("planning-back").addEventListener("click", () => switchView("home"));
  document.getElementById("history-back").addEventListener("click", () => {
    switchView(state.previousView === "history" ? "capture" : state.previousView);
  });
  const loadMoreBtn = document.getElementById("history-load-more");
  if (loadMoreBtn) {
    loadMoreBtn.addEventListener("click", () => loadMoreHistoryReports(loadMoreBtn));
  }
}
