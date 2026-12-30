/**
 * Vista de Cierre: registro de cantidades y horas por lote/operario y envío final a nómina.
 */
import {
  apiRequest,
  isNetworkError,
  updateOfflineIndicator
} from "../api-client.js";
import {
  collectReport,
  focusPerformanceField,
  reloadServerReportsAndApply,
  saveReport,
  setFormLocked,
  switchView
} from "../report-controller.js";
import {
  CIERRE_DRAFT_PREFIX,
  getMaxDailyHours,
  activeReport,
  data,
  getLaborCode,
  normalizeDetailForState,
  offlineStore,
  state
} from "../state.js";
import { escapeHtml, formatLongSpanishDate, localDateString, showToast } from "../utils.js";
import { renderHome } from "./home.js";
import { renderHistory, renderPlanning } from "./history.js";

/**
 * Devuelve la clave de `localStorage` para el avance de Cierre de un reporte.
 */
export function cierreDraftStorageKey(reportId = activeReport.id) {
  return state.currentUser && state.currentUser.id && reportId
    ? `${CIERRE_DRAFT_PREFIX}${state.currentUser.id}:${reportId}`
    : null;
}

/**
 * Lee un borrador de avance de Cierre almacenado localmente.
 */
export function readStoredCierreDraft(reportId = activeReport.id) {
  const key = cierreDraftStorageKey(reportId);
  if (!key) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch (_err) {
    return null;
  }
}

/**
 * Escribe o limpia el borrador de avance de Cierre en `localStorage`.
 */
export function writeStoredCierreDraft(reportId, details) {
  const key = cierreDraftStorageKey(reportId);
  if (!key) return;
  try {
    if (!Array.isArray(details) || details.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(details));
    }
  } catch (_err) {}
}

/**
 * Elimina el borrador local de Cierre del reporte indicado.
 */
export function clearStoredCierreDraft(reportId = activeReport.id) {
  const key = cierreDraftStorageKey(reportId);
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch (_err) {}
}

/**
 * Combina valores locales no sincronizados de cantidad y horas sobre detalles del servidor.
 */
export function mergeCierreDraftDetails(baseDetails, draftDetails) {
  if (!Array.isArray(draftDetails) || draftDetails.length === 0) return baseDetails;
  const draftBuckets = new Map();
  for (const item of draftDetails) {
    if (!item || typeof item !== "object") continue;
    const key = `${(item.workerCode || "").trim()}::${(item.laborId || "").trim()}::${(item.location || "").trim().toLowerCase()}`;
    if (!draftBuckets.has(key)) draftBuckets.set(key, []);
    draftBuckets.get(key).push(item);
  }
  return baseDetails.map((detail) => {
    if (detail.attendance === "AUSENTE") return detail;
    const key = `${(detail.workerCode || "").trim()}::${(detail.laborId || "").trim()}::${(detail.location || "").trim().toLowerCase()}`;
    const bucket = draftBuckets.get(key);
    const match = bucket && bucket.length > 0 ? bucket.shift() : null;
    if (!match) return detail;
    const draftQty = match.quantity !== null && match.quantity !== undefined ? String(match.quantity).trim() : "";
    const draftHrs = match.hours !== null && match.hours !== undefined ? String(match.hours).trim() : "";
    const baseHasRecordedHours = detail.hours !== null && detail.hours !== undefined && String(detail.hours).trim() !== "";
    const baseQtyRaw = detail.quantity !== null && detail.quantity !== undefined ? String(detail.quantity).trim() : "";
    const baseQty = baseQtyRaw !== "" && (Number(baseQtyRaw) > 0 || baseHasRecordedHours)
      ? baseQtyRaw
      : "";
    const baseHrs = baseHasRecordedHours ? String(detail.hours).trim() : "";
    return {
      ...detail,
      quantity: draftQty !== "" ? draftQty : baseQty,
      hours: draftHrs !== "" ? draftHrs : baseHrs
    };
  });
}

/**
 * Actualiza el encabezado y estado de bloqueo de la pantalla de Cierre.
 */
export function syncCierreHeader() {
  const dateValue = activeReport.date;
  const cieTitle = document.getElementById("cie-title");
  const cieSubtitle = document.getElementById("cie-subtitle");
  const cieStatusPill = document.getElementById("cie-status-pill");
  const cieHintText = document.getElementById("cie-hint-text");
  if (!cieTitle || !cieSubtitle) return;

  const today = localDateString(0);
  const tomorrow = localDateString(1);
  const prettyDate = formatLongSpanishDate(dateValue);
  cieTitle.textContent = "CIERRE";
  if (!prettyDate) {
    cieSubtitle.textContent = "Rendimiento y horas trabajadas";
  } else if (dateValue === today) {
    cieSubtitle.textContent = `Fecha de hoy (${prettyDate})`;
  } else if (dateValue === tomorrow) {
    cieSubtitle.textContent = `Fecha de mañana (${prettyDate})`;
  } else {
    cieSubtitle.textContent = `Fecha programada (${prettyDate})`;
  }

  const isClosed = activeReport.status === "ENVIADO";
  if (cieStatusPill) cieStatusPill.classList.toggle("hidden", !isClosed);
  if (cieHintText) {
    cieHintText.textContent = isClosed
      ? "Jornada cerrada y enviada a nómina. Los valores están bloqueados para consulta."
      : "Ingresa y guarda la cantidad y horas de cada operario a medida que finalizan su labor.";
  }
}

function workerHasPositiveHours(detail, allDetails = activeReport.details) {
  const workerCode = String(detail?.workerCode || "").trim();
  if (!workerCode || !Array.isArray(allDetails)) return false;
  return allDetails.some((other) => {
    if (other === detail) return false;
    if ((other.attendance || "PRESENTE") === "AUSENTE") return false;
    if (String(other.workerCode || "").trim() !== workerCode) return false;
    const otherHrs = String(other.hours ?? "").trim();
    return otherHrs !== "" && Number.isFinite(Number(otherHrs)) && Number(otherHrs) > 0;
  });
}

/**
 * Clasifica un detalle en `"absent"`, `"complete"`, `"partial"` o `"pending"`.
 */
export function getDetailCierreState(detail, allDetails = activeReport.details) {
  const attendance = detail.attendance || "PRESENTE";
  if (attendance === "AUSENTE") return "absent";
  const qty = String(detail.quantity ?? "").trim();
  const hrs = String(detail.hours ?? "").trim();
  const hasQty = qty !== "" && Number.isFinite(Number(qty)) && Number(qty) >= 0;
  const numHrs = hrs === "" ? Number.NaN : Number(hrs);
  const hasValidHrsInput = hrs !== "" && Number.isFinite(numHrs) && numHrs >= 0;
  const hasCompleteHrs = hasValidHrsInput && (
    numHrs > 0 || (numHrs === 0 && workerHasPositiveHours(detail, allDetails))
  );
  if (hasQty && hasCompleteHrs) return "complete";
  if (hasQty || hasValidHrsInput) return "partial";
  return "pending";
}

/**
 * Valida las horas acumuladas por trabajador (ignorando ausentes) contra el tope diario.
 * Devuelve el primer detalle que excede el tope junto con los datos para reportar el error.
 */
export function findAccumulatedHoursOverflow(details, maxDailyHours) {
  const hoursByWorker = new Map();
  for (const detail of details || []) {
    if ((detail.attendance || "PRESENTE") === "AUSENTE") continue;
    const rawHours = String(detail.hours ?? "").trim();
    if (rawHours === "") continue;
    const numHours = Number(rawHours);
    if (!Number.isFinite(numHours) || numHours < 0) continue;
    const workerCode = String(detail.workerCode || "").trim();
    if (!workerCode) continue;
    const total = Math.round(((hoursByWorker.get(workerCode) || 0) + numHours) * 10000) / 10000;
    if (total > maxDailyHours) {
      return {
        detail,
        workerCode,
        workerName: String(detail.workerName || "").trim(),
        totalHours: total
      };
    }
    hoursByWorker.set(workerCode, total);
  }
  return null;
}

/**
 * Recalcula las insignias de progreso por tarea, operario, labor y barra general.
 */
export function updateCierreProgressUI() {
  const cieList = document.getElementById("cierre-list");
  const progressCard = document.getElementById("cie-progress-card");
  const progressCount = document.getElementById("cie-progress-count");
  const progressFill = document.getElementById("cie-progress-fill");
  const details = activeReport.details;

  let totalPresent = 0;
  let completedPresent = 0;
  for (const detail of details) {
    const taskState = getDetailCierreState(detail, details);
    if (taskState !== "absent") {
      totalPresent += 1;
      if (taskState === "complete") completedPresent += 1;
    }
    const box = state.cierreWorkerBoxes.get(detail);
    if (box) {
      box.classList.toggle("is-complete", taskState === "complete");
      box.classList.toggle("is-partial", taskState === "partial");
      const badge = box.querySelector("[data-cie-status-badge]");
      if (badge) {
        badge.className = `cierre-task-badge is-${taskState}`;
        badge.textContent = taskState === "complete"
          ? "✓ Registrado"
          : taskState === "partial"
            ? "En progreso"
            : "Pendiente";
      }
    }
  }

  if (cieList) {
    for (const multiBox of cieList.querySelectorAll(".cierre-worker-box.has-multiple-lots")) {
      const entries = [...multiBox.querySelectorAll(".cierre-lot-entry")];
      const doneEntries = entries.filter((entry) => entry.classList.contains("is-complete")).length;
      const partialEntries = entries.filter((entry) => entry.classList.contains("is-partial")).length;
      const allDone = entries.length > 0 && doneEntries === entries.length;
      multiBox.classList.toggle("is-complete", allDone);
      multiBox.classList.toggle("is-partial", !allDone && (doneEntries > 0 || partialEntries > 0));
      const lotsBadge = multiBox.querySelector("[data-cie-worker-lots-badge]");
      if (lotsBadge) {
        lotsBadge.classList.toggle("is-complete", allDone);
        lotsBadge.textContent = allDone
          ? `✓ ${doneEntries}/${entries.length} lotes`
          : `${doneEntries}/${entries.length} lotes`;
      }
    }

    for (const accordion of cieList.querySelectorAll(".accordion-card")) {
      const laborId = accordion.dataset.laborId || "unassigned";
      const laborDetails = details.filter((d) => (d.laborId || "unassigned") === laborId);
      const presentLaborDetails = laborDetails.filter((d) => getDetailCierreState(d, details) !== "absent");
      const completedLaborDetails = presentLaborDetails.filter((d) => getDetailCierreState(d, details) === "complete");
      const progressSpan = accordion.querySelector("[data-cie-accordion-progress]");
      if (progressSpan) {
        progressSpan.textContent = presentLaborDetails.length > 0
          ? ` · ${completedLaborDetails.length}/${presentLaborDetails.length} ${presentLaborDetails.length === 1 ? "registrada" : "registradas"}`
          : "";
      }
    }
  }

  if (progressCard && progressCount && progressFill) {
    const pct = totalPresent > 0 ? Math.round((completedPresent / totalPresent) * 100) : 100;
    progressCount.textContent = `${completedPresent} de ${totalPresent} ${totalPresent === 1 ? "tarea registrada" : "tareas registradas"}`;
    progressFill.style.width = `${pct}%`;
    progressCard.classList.toggle("is-all-complete", totalPresent > 0 && completedPresent === totalPresent);
  }
}

/**
 * Persiste de inmediato en `localStorage` e IndexedDB el avance local del Cierre.
 */
export function flushCierreProgressLocal() {
  if (state.cierreSyncTimer) {
    window.clearTimeout(state.cierreSyncTimer);
    state.cierreSyncTimer = null;
  }
  if (activeReport.status !== "EN_JORNADA" || !activeReport.id) return;
  const snapshot = collectReport();
  snapshot.status = "EN_JORNADA";
  snapshot.serverUpdatedAt = activeReport.serverUpdatedAt || null;
  writeStoredCierreDraft(activeReport.id, snapshot.details);
  const index = state.reports.findIndex((item) => item.id === activeReport.id);
  if (index !== -1) {
    state.reports[index] = snapshot;
  }
  if (offlineStore && state.currentUser?.role === "COORDINATOR") {
    offlineStore.saveReports(state.currentUser.id, state.reports).catch(() => null);
  }
  renderHome();
}

/**
 * Programa una escritura local diferida tras la edición de cantidad u horas.
 */
export function syncCierreProgressLocal() {
  updateCierreProgressUI();
  if (activeReport.status !== "EN_JORNADA" || !activeReport.id) return;
  state.hasUnsavedCierreChanges = true;
  if (state.cierreSyncTimer) window.clearTimeout(state.cierreSyncTimer);
  state.cierreSyncTimer = window.setTimeout(() => {
    state.cierreSyncTimer = null;
    flushCierreProgressLocal();
  }, 250);
}

/**
 * Valida y guarda el avance parcial de la jornada activa en el servidor u offline.
 */
export async function saveCierreProgress({ workerName = "", silent = false } = {}) {
  if (activeReport.status !== "EN_JORNADA" || !activeReport.id) return false;
  if (state.cierreSyncTimer) {
    window.clearTimeout(state.cierreSyncTimer);
    state.cierreSyncTimer = null;
  }
  const maxDailyHours = getMaxDailyHours(activeReport.date);
  const details = activeReport.details;
  for (const detail of details) {
    if ((detail.attendance || "PRESENTE") === "AUSENTE") continue;
    for (const field of ["quantity", "hours"]) {
      const val = String(detail[field] ?? "").trim();
      if (val !== "" && (!Number.isFinite(Number(val)) || Number(val) < 0)) {
        if (!silent) {
          showToast("Ingresa valores numéricos válidos mayores o iguales a cero.", "error");
          focusPerformanceField(detail, field);
        }
        return false;
      }
      if (field === "hours" && val !== "" && Number(val) > maxDailyHours) {
        if (!silent) {
          showToast(`Las horas trabajadas no pueden superar ${maxDailyHours} horas diarias.`, "error");
          focusPerformanceField(detail, field);
        }
        return false;
      }
    }
  }
  const accumulatedOverflow = findAccumulatedHoursOverflow(details, maxDailyHours);
  if (accumulatedOverflow) {
    if (!silent) {
      const label = accumulatedOverflow.workerName
        ? `${accumulatedOverflow.workerName} (${accumulatedOverflow.workerCode})`
        : `trabajador ${accumulatedOverflow.workerCode}`;
      showToast(
        `Las horas acumuladas de ${label} (${accumulatedOverflow.totalHours} h) no pueden superar ${maxDailyHours} horas diarias.`,
        "error"
      );
      focusPerformanceField(accumulatedOverflow.detail, "hours");
    }
    return false;
  }
  const clientDetails = details.map((detail) => ({ ...detail }));
  const saved = await saveReport("EN_JORNADA", { preserveCierreDom: true });
  if (!saved) return false;
  state.hasUnsavedCierreChanges = false;
  const savedOfflineOnly = saved === "offline";
  if (savedOfflineOnly) {
    writeStoredCierreDraft(activeReport.id, clientDetails);
  } else {
    clearStoredCierreDraft(activeReport.id);
  }
  updateCierreProgressUI();
  renderHome();
  if (!silent) {
    const presentDetails = details.filter((d) => getDetailCierreState(d, details) !== "absent");
    const doneDetails = presentDetails.filter((d) => getDetailCierreState(d, details) === "complete");
    showToast(workerName
      ? `Avance de ${workerName} guardado (${doneDetails.length}/${presentDetails.length} tareas registradas).`
      : `Avance guardado (${doneDetails.length}/${presentDetails.length} tareas registradas). Puedes continuar cuando terminen más operarios.`);
  }
  return true;
}

/**
 * Renderiza el acordeón de Cierre agrupado por labor y por trabajador/lote.
 */
export function renderCierreList() {
  const cieList = document.getElementById("cierre-list");
  if (!cieList) return;

  state.cierreWorkerBoxes = new WeakMap();
  const details = activeReport.details;
  const groups = new Map();
  for (const detail of details) {
    const laborKey = detail.laborId || "unassigned";
    if (!groups.has(laborKey)) groups.set(laborKey, []);
    groups.get(laborKey).push(detail);
  }

  const locked = activeReport.status === "ENVIADO";
  const cards = [];
  let groupIndex = 0;

  for (const [laborKey, groupDetails] of groups) {
    const labor = data.labors.find((item) => item.id === laborKey);
    const fallbackUnit = groupDetails[0]?.unit || "Unidad";
    const unit = labor ? labor.unit : fallbackUnit;
    const laborName = labor ? labor.name : "Labor pendiente";
    const laborCode = getLaborCode(labor);
    const workerCount = new Set(groupDetails.map((detail) => (
      String(detail.workerCode || "").trim() || detail
    ))).size;

    const isOpen = state.cierreAccordionState.has(laborKey)
      ? Boolean(state.cierreAccordionState.get(laborKey))
      : groupIndex === 0;
    state.cierreAccordionState.set(laborKey, isOpen);

    const accordion = document.createElement("article");
    accordion.className = "accordion-card";
    accordion.dataset.laborId = laborKey;
    accordion.innerHTML = `
      <button type="button" class="accordion-head" aria-expanded="${isOpen}">
        <div class="accordion-title">
          <h3>${escapeHtml(laborName)}</h3>
          <p>${laborCode ? `Cód. <strong>${escapeHtml(laborCode)}</strong> · ` : ""}Unidad: <strong>${escapeHtml(unit)}</strong> · ${workerCount} ${workerCount === 1 ? "operario" : "operarios"}<span data-cie-accordion-progress></span></p>
        </div>
        <svg class="accordion-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      <div class="accordion-body${isOpen ? " open" : ""}"></div>`;

    const head = accordion.querySelector(".accordion-head");
    const body = accordion.querySelector(".accordion-body");
    head.addEventListener("click", () => {
      const nextOpen = !body.classList.contains("open");
      state.cierreAccordionState.set(laborKey, nextOpen);
      body.classList.toggle("open", nextOpen);
      head.setAttribute("aria-expanded", String(nextOpen));
    });

    const workerGroups = [];
    const workerGroupMap = new Map();
    for (const detail of groupDetails) {
      const code = String(detail.workerCode || "").trim();
      const isAbsent = (detail.attendance || "PRESENTE") === "AUSENTE";
      const groupKey = code && !isAbsent ? `present:${code}` : null;
      if (groupKey && workerGroupMap.has(groupKey)) {
        workerGroupMap.get(groupKey).push(detail);
      } else {
        const entry = [detail];
        if (groupKey) workerGroupMap.set(groupKey, entry);
        workerGroups.push(entry);
      }
    }

    for (const workerDetails of workerGroups) {
      const firstDetail = workerDetails[0];
      const code = String(firstDetail.workerCode || "").trim();
      const name = String(firstDetail.workerName || "").trim() || "Trabajador pendiente";
      const attendance = firstDetail.attendance || "PRESENTE";
      const novelty = firstDetail.novelty || "AUSENCIA";
      const isAbsent = attendance === "AUSENTE";
      const inputDisabled = locked || isAbsent;
      const noveltyText = novelty === "INCAPACIDAD"
        ? "Incapacidad"
        : novelty === "PERMISO" ? "Permiso" : "Ausencia";

      if (workerDetails.length > 1) {
        const box = document.createElement("div");
        box.className = "cierre-worker-box has-multiple-lots";
        box.innerHTML = `
          <div class="cierre-worker-top">
            <div>
              <div class="cierre-worker-name">${escapeHtml(name)} <span class="worker-code">· ${escapeHtml(code || "—")}</span></div>
              <div class="cierre-worker-location">${workerDetails.length} lotes asignados</div>
            </div>
            <span class="cierre-lots-badge" data-cie-worker-lots-badge>0/${workerDetails.length} lotes</span>
          </div>
          <div class="cierre-lot-list"></div>
          ${!locked ? `
            <div class="cierre-worker-footer">
              <button type="button" class="cierre-save-worker-btn">Guardar avance de operario</button>
            </div>
          ` : ""}`;

        const lotList = box.querySelector(".cierre-lot-list");
        for (const detail of workerDetails) {
          const rawLocation = String(detail.location || "").trim();
          const lotLabel = rawLocation
            ? (/^\d+[a-zA-Z]?$/.test(rawLocation) ? `Lote ${rawLocation}` : rawLocation)
            : "Sin lote";
          const lotEntry = document.createElement("div");
          lotEntry.className = "cierre-lot-entry";
          lotEntry.dataset.lot = rawLocation;
          lotEntry.innerHTML = `
            <div class="cierre-lot-header">
              <div class="cierre-lot-title">${escapeHtml(lotLabel)}</div>
              <span class="cierre-task-badge is-pending" data-cie-status-badge>Pendiente</span>
            </div>
            <div class="cierre-inputs">
              <div>
                <label>Cantidad (${escapeHtml(unit)})</label>
                <input type="number" min="0" step="any" inputmode="decimal" placeholder="0" data-cie-field="quantity" aria-label="Cantidad (${escapeHtml(unit)}) para ${escapeHtml(name)} en ${escapeHtml(lotLabel)}" value="${escapeHtml(String(detail.quantity ?? ""))}" ${inputDisabled ? "disabled" : ""}>
              </div>
              <div>
                <label>Horas (máx. ${getMaxDailyHours(activeReport.date)})</label>
                <input type="number" min="0" max="${getMaxDailyHours(activeReport.date)}" step="any" inputmode="decimal" placeholder="0" data-cie-field="hours" aria-label="Horas para ${escapeHtml(name)} en ${escapeHtml(lotLabel)}" value="${escapeHtml(String(detail.hours ?? ""))}" ${inputDisabled ? "disabled" : ""}>
              </div>
            </div>`;

          const cieQuantity = lotEntry.querySelector('[data-cie-field="quantity"]');
          const cieHours = lotEntry.querySelector('[data-cie-field="hours"]');
          cieQuantity.addEventListener("input", (event) => {
            detail.quantity = event.target.value;
            syncCierreProgressLocal();
          });
          cieHours.addEventListener("input", (event) => {
            detail.hours = event.target.value;
            syncCierreProgressLocal();
          });

          state.cierreWorkerBoxes.set(detail, lotEntry);
          lotList.append(lotEntry);
        }

        const saveWorkerBtn = box.querySelector(".cierre-save-worker-btn");
        if (saveWorkerBtn) {
          saveWorkerBtn.addEventListener("click", async () => {
            saveWorkerBtn.disabled = true;
            try {
              await saveCierreProgress({ workerName: name });
            } finally {
              saveWorkerBtn.disabled = false;
            }
          });
        }

        body.append(box);
        continue;
      }

      const detail = firstDetail;
      const location = String(detail.location || "").trim() || "Sin lote";

      const box = document.createElement("div");
      box.className = `cierre-worker-box${isAbsent ? " is-absent" : ""}`;
      box.innerHTML = `
        <div class="cierre-worker-top">
          <div>
            <div class="cierre-worker-name">${escapeHtml(name)} <span class="worker-code">· ${escapeHtml(code || "—")}</span></div>
            <div class="cierre-worker-location">${escapeHtml(location)}</div>
          </div>
          ${isAbsent
            ? `<span class="cierre-absent-badge">Ausente · ${escapeHtml(noveltyText)}</span>`
            : `<span class="cierre-task-badge is-pending" data-cie-status-badge>Pendiente</span>`}
        </div>
        <div class="cierre-inputs">
          <div>
            <label>Cantidad (${escapeHtml(unit)})</label>
            <input type="number" min="0" step="any" inputmode="decimal" placeholder="0" data-cie-field="quantity" value="${escapeHtml(String(detail.quantity ?? ""))}" ${inputDisabled ? "disabled" : ""}>
          </div>
          <div>
            <label>Horas (máx. ${getMaxDailyHours(activeReport.date)})</label>
            <input type="number" min="0" max="${getMaxDailyHours(activeReport.date)}" step="any" inputmode="decimal" placeholder="0" data-cie-field="hours" value="${escapeHtml(String(detail.hours ?? ""))}" ${inputDisabled ? "disabled" : ""}>
          </div>
        </div>
        ${!locked && !isAbsent ? `
          <div class="cierre-worker-footer">
            <button type="button" class="cierre-save-worker-btn">Guardar avance de operario</button>
          </div>
        ` : ""}`;

      const cieQuantity = box.querySelector('[data-cie-field="quantity"]');
      const cieHours = box.querySelector('[data-cie-field="hours"]');
      cieQuantity.addEventListener("input", (event) => {
        detail.quantity = event.target.value;
        syncCierreProgressLocal();
      });
      cieHours.addEventListener("input", (event) => {
        detail.hours = event.target.value;
        syncCierreProgressLocal();
      });

      const saveWorkerBtn = box.querySelector(".cierre-save-worker-btn");
      if (saveWorkerBtn) {
        saveWorkerBtn.addEventListener("click", async () => {
          saveWorkerBtn.disabled = true;
          try {
            await saveCierreProgress({ workerName: name });
          } finally {
            saveWorkerBtn.disabled = false;
          }
        });
      }

      state.cierreWorkerBoxes.set(detail, box);
      body.append(box);
    }

    cards.push(accordion);
    groupIndex += 1;
  }

  cieList.replaceChildren(...cards);
  updateCierreProgressUI();
}

async function applySendResult(updatedReport, offline = false) {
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
  setFormLocked(true);
  renderHistory();
  renderPlanning();
  await updateOfflineIndicator();
  showToast(offline
    ? "Cierre guardado sin conexión. Se enviará a nómina al recuperar internet."
    : "Reporte enviado a nómina y bloqueado.");
}

/**
 * Conecta los eventos de la vista de Cierre y su diálogo de envío final.
 */
export function initCierreView() {
  document.getElementById("cie-back").addEventListener("click", () => {
    switchView(state.reportReturnView && state.reportReturnView !== "capture"
      ? state.reportReturnView
      : (activeReport.status === "ENVIADO" ? "history" : "planning"));
  });

  const saveCierreProgressBtn = document.getElementById("save-cierre-progress");
  if (saveCierreProgressBtn) {
    saveCierreProgressBtn.addEventListener("click", async () => {
      saveCierreProgressBtn.disabled = true;
      try {
        await saveCierreProgress();
      } finally {
        saveCierreProgressBtn.disabled = false;
      }
    });
  }

  document.getElementById("send-report").addEventListener("click", () => {
    if (activeReport.details.length === 0) {
      showToast("Agrega al menos un trabajador antes de enviar.", "error");
      return;
    }
    const pendingAttendance = activeReport.details
      .find((detail) => detail.attendance === "PENDIENTE");
    if (pendingAttendance) {
      showToast("Confirma la asistencia de todos los trabajadores antes de enviar.", "error");
      focusPerformanceField(pendingAttendance, "attendance");
      return;
    }
    const incompleteQuantity = activeReport.details
      .find((detail) => String(detail.quantity ?? "").trim() === "");
    if (incompleteQuantity) {
      showToast("Completa la cantidad o rendimiento de cada tarea antes de enviar.", "error");
      focusPerformanceField(incompleteQuantity, "quantity");
      return;
    }
    const invalidQuantity = activeReport.details.find((detail) => {
      if (detail.attendance === "AUSENTE") return false;
      const val = Number(String(detail.quantity ?? "").trim());
      return !Number.isFinite(val) || val < 0;
    });
    if (invalidQuantity) {
      showToast("Ingresa valores numéricos válidos mayores o iguales a cero.", "error");
      focusPerformanceField(invalidQuantity, "quantity");
      return;
    }
    const missingHours = activeReport.details.find((detail) => {
      const absent = detail.attendance === "AUSENTE";
      return !absent && String(detail.hours ?? "").trim() === "";
    });
    if (missingHours) {
      showToast("Completa las horas trabajadas de cada tarea antes de cerrar la jornada.", "error");
      focusPerformanceField(missingHours, "hours");
      return;
    }
    const invalidHours = activeReport.details.find((detail) => {
      const absent = detail.attendance === "AUSENTE";
      if (absent) return false;
      const val = Number(String(detail.hours ?? "").trim());
      return !Number.isFinite(val) || val < 0;
    });
    if (invalidHours) {
      showToast("Ingresa valores numéricos válidos mayores o iguales a cero.", "error");
      focusPerformanceField(invalidHours, "hours");
      return;
    }
    const zeroOnlyHours = activeReport.details.find((detail) => {
      const absent = detail.attendance === "AUSENTE";
      if (absent) return false;
      const val = Number(String(detail.hours ?? "").trim());
      return val === 0 && !workerHasPositiveHours(detail, activeReport.details);
    });
    if (zeroOnlyHours) {
      showToast("Cada operario presente debe registrar horas mayores a 0 en al menos una labor antes de cerrar la jornada.", "error");
      focusPerformanceField(zeroOnlyHours, "hours");
      return;
    }
    const maxDailyHours = getMaxDailyHours(activeReport.date);
    const excessiveHours = activeReport.details.find((detail) => {
      const absent = detail.attendance === "AUSENTE";
      const val = Number(detail.hours);
      return !absent && Number.isFinite(val) && val > maxDailyHours;
    });
    if (excessiveHours) {
      showToast(`Las horas trabajadas por tarea no pueden superar ${maxDailyHours} horas diarias.`, "error");
      focusPerformanceField(excessiveHours, "hours");
      return;
    }
    const accumulatedOverflow = findAccumulatedHoursOverflow(activeReport.details, maxDailyHours);
    if (accumulatedOverflow) {
      const label = accumulatedOverflow.workerName
        ? `${accumulatedOverflow.workerName} (${accumulatedOverflow.workerCode})`
        : `trabajador ${accumulatedOverflow.workerCode}`;
      showToast(
        `Las horas acumuladas de ${label} (${accumulatedOverflow.totalHours} h) no pueden superar ${maxDailyHours} horas diarias.`,
        "error"
      );
      focusPerformanceField(accumulatedOverflow.detail, "hours");
      return;
    }
    if (!activeReport.date) {
      showToast("Selecciona la fecha de la jornada antes de enviar.", "error");
      return;
    }
    document.getElementById("send-dialog").showModal();
  });

  document.getElementById("cancel-send").addEventListener("click", () => {
    document.getElementById("send-dialog").close();
  });

  document.getElementById("confirm-send").addEventListener("click", async () => {
    document.getElementById("send-dialog").close();
    if (!await saveReport("EN_JORNADA")) return;

    const user = state.currentUser;
    if (!navigator.onLine && user?.role === "COORDINATOR" && offlineStore) {
      const target = state.reports.find((item) => item.id === activeReport.id);
      if (target) {
        const updated = offlineStore.buildOfflineSendReport(target);
        await offlineStore.enqueueOp(user.id, { type: "SEND_REPORT", reportId: activeReport.id });
        await applySendResult(updated, true);
      }
      return;
    }

    try {
      const result = await apiRequest(`/api/reports/${encodeURIComponent(activeReport.id)}/send`, { method: "POST" });
      await applySendResult(result.report, false);
    } catch (error) {
      if (isNetworkError(error) && user?.role === "COORDINATOR" && offlineStore) {
        const target = state.reports.find((item) => item.id === activeReport.id);
        if (target) {
          const updated = offlineStore.buildOfflineSendReport(target);
          await offlineStore.enqueueOp(user.id, { type: "SEND_REPORT", reportId: activeReport.id });
          await applySendResult(updated, true);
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
      console.error("No se pudo enviar el reporte a nómina.", error);
      showToast(error.message, "error");
    }
  });
}
