/**
 * Vista de Reparto: confirmación de asistencia, registro de novedades y reasignación de operativos.
 */
import {
  apiRequest,
  isNetworkError,
  updateOfflineIndicator
} from "../api-client.js";
import { createSearchableCombobox } from "../combobox.js";
import { buildLaborSearchEntry } from "../labor-search.js";
import {
  reloadServerReportsAndApply,
  saveReport,
  setFormLocked,
  switchView
} from "../report-controller.js";
import {
  activeReport,
  data,
  getAbsenceLaborNovelty,
  getBaseLaborCode,
  getLaborCode,
  isAbsenceLabor,
  isCierreStage,
  isRepartoStage,
  normalizeDetailForState,
  offlineStore,
  state
} from "../state.js";
import {
  REASSIGNED_OBSERVATION_PATTERN,
  buildAbsentObservation,
  escapeHtml,
  formatLongSpanishDate,
  localDateString,
  showToast,
  splitAbsentObservation
} from "../utils.js";
import { clearStoredCierreDraft, renderCierreList } from "./cierre.js";
import { renderHistory, renderPlanning } from "./history.js";
import { renderPrerepartoList } from "./prereparto.js";

/**
 * Sincroniza el título y fecha mostrados en la cabecera de Reparto.
 */
export function syncRepartoHeader() {
  const dateValue = activeReport.date;
  const repTitle = document.getElementById("rep-title");
  const repSubtitle = document.getElementById("rep-subtitle");
  if (!repTitle || !repSubtitle) return;
  const today = localDateString(0);
  const tomorrow = localDateString(1);
  const prettyDate = formatLongSpanishDate(dateValue);
  repTitle.textContent = dateValue === today ? "REPARTO DE HOY" : "REPARTO";
  if (!prettyDate) {
    repSubtitle.textContent = "Confirmación de asistencia";
  } else if (dateValue === today) {
    repSubtitle.textContent = `Fecha de hoy (${prettyDate})`;
  } else if (dateValue === tomorrow) {
    repSubtitle.textContent = `Fecha de mañana (${prettyDate})`;
  } else {
    repSubtitle.textContent = `Fecha programada (${prettyDate})`;
  }
}

let activeRepartoComboboxes = [];

function getAbsenceLaborsForNovelty(preferredNovelty = "") {
  const allAbsence = (data?.labors || []).filter((labor) => isAbsenceLabor(labor.id));
  if (!preferredNovelty) return allAbsence;
  return [...allAbsence].sort((a, b) => {
    const aMatch = getAbsenceLaborNovelty(a.id) === preferredNovelty ? 0 : 1;
    const bMatch = getAbsenceLaborNovelty(b.id) === preferredNovelty ? 0 : 1;
    return aMatch - bMatch;
  });
}

function restoreOriginalProductiveLabor(detail) {
  if (!detail || !detail.originalLaborId) return;
  detail.laborId = detail.originalLaborId;
  if (detail.originalUnit) detail.unit = detail.originalUnit;
  delete detail.originalLaborId;
  delete detail.originalUnit;
}

function applyAbsenceLaborToDetail(detail, laborId) {
  if (!detail) return;
  const cleanId = String(laborId || "").trim();
  if (!cleanId) {
    restoreOriginalProductiveLabor(detail);
    return;
  }
  const targetLabor = (data?.labors || []).find((item) => item.id === cleanId);
  if (!targetLabor || !isAbsenceLabor(targetLabor.id)) return;

  if (!detail.originalLaborId && !isAbsenceLabor(detail.laborId)) {
    detail.originalLaborId = detail.laborId;
    detail.originalUnit = detail.unit;
  }
  detail.laborId = targetLabor.id;
  detail.unit = targetLabor.unit;
  detail.attendance = "AUSENTE";
  detail.novelty = getAbsenceLaborNovelty(targetLabor.id) || detail.novelty || "AUSENCIA";
  detail.quantity = "0";
  detail.hours = "0";
}

/**
 * Actualiza la asistencia y valores derivados para todas las asignaciones de un operario.
 */
export function setWorkerAttendance(targetDetail, attendance) {
  const workerCode = String(targetDetail.workerCode || "").trim();
  const relatedDetails = workerCode
    ? activeReport.details.filter((candidate) => String(candidate.workerCode || "").trim() === workerCode)
    : [targetDetail];
  for (const related of relatedDetails) {
    related.attendance = attendance;
    if (attendance === "AUSENTE") {
      const mappedNovelty = getAbsenceLaborNovelty(related.laborId);
      if (mappedNovelty) {
        related.novelty = mappedNovelty;
      } else if (!["AUSENCIA", "INCAPACIDAD", "PERMISO"].includes(related.novelty)) {
        related.novelty = "AUSENCIA";
      }
      related.quantity = "0";
      related.hours = "0";
    } else if (["AUSENCIA", "INCAPACIDAD", "PERMISO"].includes(related.novelty) || related.originalLaborId) {
      restoreOriginalProductiveLabor(related);
      related.novelty = "NINGUNA";
      related.quantity = "";
      related.hours = "";
      if (!/^Reasignada de /.test(String(related.observation || "").trim())) {
        const { reassignedClause } = splitAbsentObservation(related.observation);
        related.observation = reassignedClause;
      }
    }
  }
  if (isRepartoStage()) renderRepartoList();
}

/**
 * Devuelve el conjunto de códigos de operarios marcados como ausentes en el reporte activo.
 */
export function getAbsentWorkerCodes() {
  const absentCodes = new Set();
  for (const detail of activeReport.details) {
    const code = String(detail.workerCode || "").trim();
    if (code && detail.attendance === "AUSENTE") {
      absentCodes.add(code);
    }
  }
  return absentCodes;
}

/**
 * Abre el diálogo modal para reasignar una tarea de un operario ausente.
 */
function isReassignManualMode() {
  return state.currentFarmWorkers.length === 0 || Boolean(state.reassignManualMode);
}

function syncReassignModeUI(originalCode) {
  const selectWrap = document.getElementById("reassign-select-wrap");
  const workerSelect = document.getElementById("reassign-worker-select");
  const manualFields = document.getElementById("reassign-manual-fields");
  const manualToggle = document.getElementById("reassign-manual-toggle");
  const codeInput = document.getElementById("reassign-worker-code");
  const nameInput = document.getElementById("reassign-worker-name");
  const hasRoster = state.currentFarmWorkers.length > 0;
  if (!hasRoster) state.reassignManualMode = false;
  const useSelect = !isReassignManualMode();

  selectWrap.classList.toggle("hidden", !useSelect);
  manualFields.classList.toggle("hidden", useSelect);
  codeInput.required = !useSelect;
  nameInput.required = !useSelect;
  workerSelect.required = useSelect;

  if (manualToggle) {
    manualToggle.classList.toggle("hidden", !hasRoster);
    manualToggle.setAttribute("aria-pressed", String(Boolean(state.reassignManualMode)));
    manualToggle.textContent = state.reassignManualMode ? "Volver al padrón" : "+ Operario no registrado";
  }

  if (useSelect) {
    const absentCodes = getAbsentWorkerCodes();
    const options = state.currentFarmWorkers
      .filter((worker) => !absentCodes.has(worker.code) && worker.code !== originalCode)
      .map((worker) => `<option value="${escapeHtml(worker.code)}">${escapeHtml(worker.code)} — ${escapeHtml(worker.name)}</option>`)
      .join("");
    workerSelect.innerHTML = options || '<option value="">Sin operarios disponibles</option>';
    return true;
  }

  codeInput.value = "";
  nameInput.value = "";
  delete nameInput.dataset.autofilledCode;
  nameInput.readOnly = false;
  nameInput.placeholder = "Nombre del trabajador";
  return false;
}

export function openReassignDialog(detail) {
  state.reassignTargetDetail = detail;
  state.reassignManualMode = false;
  const reassignForm = document.getElementById("reassign-form");
  const workerSelect = document.getElementById("reassign-worker-select");
  const codeInput = document.getElementById("reassign-worker-code");
  const subtitle = document.getElementById("reassign-subtitle");
  reassignForm.reset();
  document.getElementById("reassign-error").hidden = true;

  const originalCode = String(detail.workerCode || "").trim();
  const originalName = String(detail.workerName || "").trim();
  const productiveLaborId = detail.originalLaborId || detail.laborId;
  const labor = data.labors.find((item) => item.id === productiveLaborId);
  const location = String(detail.location || "").trim();
  if (subtitle) {
    subtitle.textContent = `${originalName || "Operario"} · ${labor ? labor.name : "Labor"}${location ? ` (${location})` : ""}`;
  }

  const useSelect = syncReassignModeUI(originalCode);
  document.getElementById("reassign-dialog").showModal();
  if (useSelect) {
    workerSelect.focus();
  } else {
    codeInput.focus();
  }
}

/**
 * Registra la tarea reasignada a favor del trabajador suplente en `activeReport.details`.
 */
export function completeReassignment(targetDetail, normalizedCode, replacementName) {
  const originalCode = String(targetDetail.workerCode || "").trim();
  const originalName = String(targetDetail.workerName || "").trim();
  const snapshot = { ...targetDetail };

  targetDetail.attendance = "AUSENTE";
  targetDetail.quantity = "0";
  targetDetail.hours = "0";
  const { detail: absentDetail } = splitAbsentObservation(targetDetail.observation);
  targetDetail.observation = buildAbsentObservation(
    absentDetail,
    `Tarea reasignada a ${replacementName} (${normalizedCode}).`
  );

  for (const existingDetail of activeReport.details) {
    if (existingDetail === targetDetail) continue;
    if (String(existingDetail.workerCode || "").trim() !== normalizedCode) continue;
    existingDetail.attendance = "PRESENTE";
    if (["AUSENCIA", "INCAPACIDAD", "PERMISO"].includes(existingDetail.novelty)) {
      existingDetail.novelty = "NINGUNA";
    }
  }

  const productiveLaborId = targetDetail.originalLaborId || targetDetail.laborId;
  const productiveUnit = targetDetail.originalUnit || targetDetail.unit;
  const replacementDetail = {
    workerCode: normalizedCode,
    workerName: replacementName,
    laborId: productiveLaborId,
    location: snapshot.location,
    unit: productiveUnit,
    quantity: "0",
    hours: "",
    attendance: "PRESENTE",
    novelty: "NINGUNA",
    observation: `Reasignada de ${originalName} (${originalCode}).`
  };
  const targetIndex = activeReport.details.indexOf(targetDetail);
  if (targetIndex !== -1) {
    activeReport.details.splice(targetIndex + 1, 0, replacementDetail);
  } else {
    activeReport.details.push(replacementDetail);
  }
  if (isRepartoStage()) renderRepartoList();
  else if (isCierreStage()) renderCierreList();
  else renderPrerepartoList();
  showToast(`Tarea reasignada a ${replacementName}.`);
}

/**
 * Renderiza la lista de tarjetas de asistencia de Reparto desde `activeReport.details`.
 */
export function renderRepartoList() {
  const repList = document.getElementById("reparto-list");
  const repPresent = document.getElementById("rep-present");
  const repAbsent = document.getElementById("rep-absent");
  if (!repList || !repPresent || !repAbsent) return;

  for (const cb of activeRepartoComboboxes) {
    cb?.destroy?.();
  }
  activeRepartoComboboxes = [];

  const details = activeReport.details;
  let presentCount = 0;
  let absentCount = 0;

  const cards = details.map((detail, cardIndex) => {
    const code = String(detail.workerCode || "").trim();
    const name = String(detail.workerName || "").trim() || "Operario pendiente";
    const labor = data.labors.find((item) => item.id === detail.laborId);
    const laborCode = getLaborCode(labor);
    const laborDisplay = labor
      ? (laborCode ? `${labor.name} (Cód. ${laborCode})` : labor.name)
      : "Labor";
    const location = String(detail.location || "").trim();
    const attendance = detail.attendance || "PENDIENTE";
    const novelty = detail.novelty || "AUSENCIA";
    const observation = String(detail.observation || "").trim();
    const currentIsAbsenceLabor = isAbsenceLabor(detail.laborId);
    const absenceLabors = attendance === "AUSENTE" ? getAbsenceLaborsForNovelty(novelty) : [];
    const absenceOptionsHtml = absenceLabors.map((item) => (
      `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} (${escapeHtml(item.unit)})</option>`
    )).join("");

    if (attendance === "PRESENTE") presentCount += 1;
    else if (attendance === "AUSENTE") absentCount += 1;

    let replacedLabel = "";
    const replacedMatch = observation.match(/^Reasignada de (.+?)\s*\([^)]+\)\.?$/);
    if (replacedMatch) {
      replacedLabel = `Suple a ${replacedMatch[1]}`;
    }

    let reassignedLabel = "";
    const reassignedMatch = observation.match(REASSIGNED_OBSERVATION_PATTERN);
    if (attendance === "AUSENTE" && reassignedMatch) {
      reassignedLabel = `Reasignada a ${reassignedMatch[1]}`;
    }
    const canReassign = !reassignedLabel && (!currentIsAbsenceLabor || Boolean(detail.originalLaborId));
    const absentDetail = attendance === "AUSENTE"
      ? splitAbsentObservation(observation).detail
      : "";

    const card = document.createElement("article");
    card.className = `reparto-card${attendance === "PRESENTE" ? " present" : attendance === "AUSENTE" ? " absent" : ""}`;
    card.innerHTML = `
      <div class="reparto-top">
        <div class="worker-main">
          <div class="worker-name">${escapeHtml(name)} <span class="worker-code">· ${escapeHtml(code || "—")}</span></div>
          <div class="worker-sub">${escapeHtml(laborDisplay)}${location ? ` · ${escapeHtml(location)}` : ""}</div>
          ${replacedLabel ? `<span class="rep-badge">${escapeHtml(replacedLabel)}</span>` : ""}
          ${reassignedLabel ? `<span class="rep-badge is-reassigned">${escapeHtml(reassignedLabel)}</span>` : ""}
        </div>
        <div class="att-actions" role="group" aria-label="Asistencia de ${escapeHtml(name)}">
          <button type="button" class="btn-att ok${attendance === "PRESENTE" ? " active" : ""}" data-rep-attendance="PRESENTE" aria-pressed="${attendance === "PRESENTE"}" aria-label="Asistió ${escapeHtml(name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </button>
          <button type="button" class="btn-att no${attendance === "AUSENTE" ? " active" : ""}" data-rep-attendance="AUSENTE" aria-pressed="${attendance === "AUSENTE"}" aria-label="Ausente ${escapeHtml(name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>
      ${attendance === "AUSENTE" ? `
        <div class="rep-absent-actions">
          <div class="rep-novelty-row">
            <span>Motivo de ausencia</span>
            <select class="rep-novelty-select" aria-label="Motivo de ausencia de ${escapeHtml(name)}">
              <option value="AUSENCIA"${novelty === "AUSENCIA" ? " selected" : ""}>Ausencia</option>
              <option value="INCAPACIDAD"${novelty === "INCAPACIDAD" ? " selected" : ""}>Incapacidad</option>
              <option value="PERMISO"${novelty === "PERMISO" ? " selected" : ""}>Permiso</option>
            </select>
          </div>
          ${absenceLabors.length > 0 ? `
            <div class="rep-absence-labor-row">
              <label for="rep-abs-labor-input-${cardIndex}">Labor de novedad / ausencia</label>
              <div class="pre-combobox rep-absence-labor-combobox" id="rep-abs-labor-combobox-${cardIndex}">
                <input
                  id="rep-abs-labor-input-${cardIndex}"
                  type="text"
                  class="pre-input pre-combobox-input rep-absence-labor-input"
                  placeholder="Opcional: código o nombre (ej. 445, 460, 342)..."
                  autocomplete="off"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded="false"
                  aria-controls="rep-abs-labor-listbox-${cardIndex}"
                >
                <button type="button" class="pre-combobox-clear hidden" id="rep-abs-labor-clear-${cardIndex}" aria-label="Quitar labor de ausencia" title="Quitar" tabindex="-1">×</button>
                <button type="button" class="pre-combobox-toggle" id="rep-abs-labor-toggle-${cardIndex}" aria-label="Mostrar labores de ausencia" tabindex="-1">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
                <ul class="pre-combobox-list hidden" id="rep-abs-labor-listbox-${cardIndex}" role="listbox" aria-label="Labores de ausencia disponibles"></ul>
                <select id="rep-abs-labor-select-${cardIndex}" class="pre-select sr-only rep-absence-labor-select" tabindex="-1" aria-hidden="true">
                  <option value="">Conservar labor asignada...</option>
                  ${absenceOptionsHtml}
                </select>
              </div>
            </div>
          ` : ""}
          <div class="pre-extra-detail rep-absent-detail">
            <strong>Detalle:</strong>
            <input class="pre-extra-note rep-absent-note" type="text" maxlength="200" value="${escapeHtml(absentDetail)}" placeholder="Descripción del motivo de ausencia (opcional)" aria-label="Detalle de ausencia de ${escapeHtml(name)}">
          </div>
          ${canReassign ? `
            <button type="button" class="btn-reassign-full">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 2v6h-6M3 12a9 9 0 0 1 15-6.7L21 8M3 22v-6h6M21 12a9 9 0 0 1-15 6.7L3 16" />
              </svg>
              Reasignar operativo
            </button>
          ` : ""}
        </div>
      ` : ""}`;

    card.querySelectorAll("[data-rep-attendance]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setWorkerAttendance(detail, btn.dataset.repAttendance);
      });
    });

    const noveltySelect = card.querySelector(".rep-novelty-select");
    if (noveltySelect) {
      noveltySelect.addEventListener("change", (event) => {
        detail.novelty = event.target.value;
        if (isAbsenceLabor(detail.laborId) && getAbsenceLaborNovelty(detail.laborId) !== detail.novelty) {
          if (detail.originalLaborId) {
            restoreOriginalProductiveLabor(detail);
          }
        }
        renderRepartoList();
      });
    }

    const absenceComboRoot = card.querySelector(`#rep-abs-labor-combobox-${cardIndex}`);
    if (absenceComboRoot) {
      const absenceSelect = card.querySelector(`#rep-abs-labor-select-${cardIndex}`);
      const absenceCombo = createSearchableCombobox({
        root: absenceComboRoot,
        input: card.querySelector(`#rep-abs-labor-input-${cardIndex}`),
        select: absenceSelect,
        listbox: card.querySelector(`#rep-abs-labor-listbox-${cardIndex}`),
        toggleBtn: card.querySelector(`#rep-abs-labor-toggle-${cardIndex}`),
        clearBtn: card.querySelector(`#rep-abs-labor-clear-${cardIndex}`),
        emptyText: "No se encontraron labores de ausencia."
      });
      if (absenceCombo && absenceSelect) {
        if (currentIsAbsenceLabor) {
          absenceSelect.value = detail.laborId;
        }
        const items = absenceLabors.map((item) => buildLaborSearchEntry(item, {
          includeProcess: false,
          includeSection: false,
          includeFarm: false,
          fallbackCodeLookup: getBaseLaborCode
        }));
        absenceCombo.setItems(items);
        absenceSelect.addEventListener("change", () => {
          const nextLaborId = absenceSelect.value.trim();
          if (nextLaborId) {
            applyAbsenceLaborToDetail(detail, nextLaborId);
            renderRepartoList();
          } else if (detail.originalLaborId) {
            applyAbsenceLaborToDetail(detail, "");
            renderRepartoList();
          }
        });
        activeRepartoComboboxes.push(absenceCombo);
      }
    }

    const absentNoteInput = card.querySelector(".rep-absent-note");
    if (absentNoteInput) {
      absentNoteInput.addEventListener("input", (event) => {
        const { reassignedClause } = splitAbsentObservation(detail.observation);
        detail.observation = buildAbsentObservation(event.target.value, reassignedClause);
      });
    }

    const reassignBtn = card.querySelector(".btn-reassign-full");
    if (reassignBtn) {
      reassignBtn.addEventListener("click", () => {
        openReassignDialog(detail);
      });
    }

    return card;
  });

  repPresent.textContent = String(presentCount);
  repAbsent.textContent = String(absentCount);
  repList.replaceChildren(...cards);
}

async function applyPassListResult(updatedReport, offline = false) {
  const normalizedReport = offline
    ? { ...updatedReport, serverUpdatedAt: updatedReport.serverUpdatedAt ?? activeReport.serverUpdatedAt ?? null }
    : { ...updatedReport, serverUpdatedAt: updatedReport.updatedAt || null };
  const index = state.reports.findIndex((item) => item.id === normalizedReport.id);
  if (index !== -1) state.reports[index] = normalizedReport;
  if (offlineStore && state.currentUser?.role === "COORDINATOR") {
    await offlineStore.saveReports(state.currentUser.id, state.reports);
  }
  state.hasUnsavedCierreChanges = false;
  clearStoredCierreDraft(normalizedReport.id);
  activeReport.status = normalizedReport.status;
  activeReport.updatedAt = normalizedReport.updatedAt || null;
  activeReport.serverUpdatedAt = normalizedReport.serverUpdatedAt;
  activeReport.details = (normalizedReport.details || []).map((detail) => normalizeDetailForState(detail, normalizedReport.status));
  setFormLocked(false);
  state.planningScope = "cierre";
  renderHistory();
  renderPlanning();
  switchView("home");
  await updateOfflineIndicator();
  showToast(offline
    ? "Jornada iniciada sin conexión. Se sincronizará al recuperar internet."
    : "Jornada iniciada. La asistencia quedó confirmada; registra el rendimiento al cierre.");
}

/**
 * Conecta los eventos de Reparto, el pase de lista y el diálogo de reasignación.
 */
export function initRepartoView() {
  document.getElementById("reassign-manual-toggle")?.addEventListener("click", () => {
    if (state.currentFarmWorkers.length === 0) return;
    state.reassignManualMode = !state.reassignManualMode;
    document.getElementById("reassign-error").hidden = true;
    const originalCode = String(state.reassignTargetDetail?.workerCode || "").trim();
    const useSelect = syncReassignModeUI(originalCode);
    if (useSelect) {
      document.getElementById("reassign-worker-select")?.focus();
    } else {
      document.getElementById("reassign-worker-code")?.focus();
    }
  });

  document.getElementById("reassign-worker-code").addEventListener("input", (event) => {
    const code = event.target.value.trim();
    const nameInput = document.getElementById("reassign-worker-name");
    const name = state.workerDirectory.get(code);
    if (name) {
      nameInput.value = name;
      nameInput.dataset.autofilledCode = code;
      nameInput.readOnly = true;
    } else {
      if (nameInput.dataset.autofilledCode && nameInput.dataset.autofilledCode !== code) {
        nameInput.value = "";
        delete nameInput.dataset.autofilledCode;
      }
      nameInput.readOnly = false;
    }
  });

  document.getElementById("reassign-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!state.reassignTargetDetail) return;
    const originalCode = String(state.reassignTargetDetail.workerCode || "").trim();
    const absentCodes = getAbsentWorkerCodes();
    const useSelect = !isReassignManualMode();
    const code = useSelect
      ? document.getElementById("reassign-worker-select").value.trim()
      : document.getElementById("reassign-worker-code").value.trim();
    const nameInDirectory = state.workerDirectory.get(code);
    const name = useSelect
      ? (nameInDirectory || "")
      : document.getElementById("reassign-worker-name").value.trim();
    const error = document.getElementById("reassign-error");
    if (code && (absentCodes.has(code) || code === originalCode)) {
      error.textContent = "No se puede reasignar la labor a un operario ausente.";
      error.hidden = false;
      return;
    }
    if (!code || !name || (useSelect && !nameInDirectory)) {
      error.textContent = useSelect
        ? "Selecciona un trabajador activo distinto del padrón de esta finca."
        : "Ingresa un código y nombre válidos, distintos del trabajador ausente.";
      error.hidden = false;
      return;
    }
    completeReassignment(state.reassignTargetDetail, code, nameInDirectory || name);
    state.reassignTargetDetail = null;
    document.getElementById("reassign-dialog").close();
  });

  document.getElementById("cancel-reassign").addEventListener("click", () => {
    state.reassignTargetDetail = null;
    document.getElementById("reassign-dialog").close();
  });

  document.getElementById("rep-back").addEventListener("click", () => {
    switchView(state.reportReturnView && state.reportReturnView !== "capture" ? state.reportReturnView : "planning");
  });

  document.getElementById("pass-list").addEventListener("click", async () => {
    for (const cb of activeRepartoComboboxes) {
      cb?.resolveInputText?.();
    }
    const pendingIndex = activeReport.details
      .findIndex((detail) => detail.attendance === "PENDIENTE");
    if (pendingIndex !== -1) {
      showToast("Confirma la asistencia de todos los trabajadores antes de iniciar la jornada.", "error");
      if (isRepartoStage()) {
        document.querySelectorAll("#reparto-list .reparto-card")[pendingIndex]
          ?.querySelector('[data-rep-attendance="PRESENTE"]')?.focus();
      }
      return;
    }
    if (!activeReport.date) {
      showToast("Selecciona la fecha de la jornada antes de continuar.", "error");
      return;
    }
    if (activeReport.details.length === 0) {
      showToast("Agrega al menos una asignación antes de iniciar la jornada.", "error");
      return;
    }
    if (offlineStore?.expandDetailsByLot) {
      const expanded = offlineStore.expandDetailsByLot(activeReport.details, { resetPerformance: true });
      if (expanded.length > 500) {
        showToast("Al dividir los lotes asignados se supera el máximo de 500 tareas por reporte. Divide la programación antes de iniciar la jornada.", "error");
        return;
      }
    }
    if (!await saveReport("BORRADOR")) return;

    const user = state.currentUser;
    if (!navigator.onLine && user?.role === "COORDINATOR" && offlineStore) {
      const target = state.reports.find((item) => item.id === activeReport.id);
      if (target) {
        const updated = offlineStore.buildOfflinePassListReport(target);
        await offlineStore.enqueueOp(user.id, { type: "PASS_LIST", reportId: activeReport.id });
        await applyPassListResult(updated, true);
      }
      return;
    }

    try {
      const result = await apiRequest(`/api/reports/${encodeURIComponent(activeReport.id)}/pass-list`, { method: "POST" });
      await applyPassListResult(result.report, false);
    } catch (error) {
      if (isNetworkError(error) && user?.role === "COORDINATOR" && offlineStore) {
        const target = state.reports.find((item) => item.id === activeReport.id);
        if (target) {
          const updated = offlineStore.buildOfflinePassListReport(target);
          await offlineStore.enqueueOp(user.id, { type: "PASS_LIST", reportId: activeReport.id });
          await applyPassListResult(updated, true);
          return;
        }
      }
      if (error.status === 409 && user?.role === "COORDINATOR" && navigator.onLine) {
        showToast(error.message, "error");
        if (window.confirm(`${error.message}\n\n¿Deseas recargar la versión vigente del servidor para resolver el conflicto?`)) {
          try {
            await reloadServerReportsAndApply(activeReport.id, { openIfFound: true });
            showToast("Versión vigente recargada desde el servidor.");
          } catch (reloadError) {
            showToast(reloadError.message, "error");
          }
        }
        return;
      }
      console.error("No se pudo iniciar el pase de lista.", error);
      showToast(error.message, "error");
    }
  });
}
