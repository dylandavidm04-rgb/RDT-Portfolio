/**
 * Vista de Prereparto: programación de tareas del día siguiente, borrador local y dictado por voz.
 */
import {
  ensureCoordinatorFarmContext,
  newReport,
  saveReport,
  setFormLocked,
  switchView,
  updateStageCopy
} from "../report-controller.js";
import {
  PREREPARTO_DRAFT_PREFIX,
  VOICE_MULTI_VALUE,
  activeFarm,
  activeReport,
  canManuallyEnterWorker,
  companyForCurrentUser,
  data,
  getAbsenceLaborNovelty,
  getBaseLaborCode,
  getLaborCode,
  isEmpacadoraCoordinator,
  isEmpacadoraLocation,
  isOptionalLotLabor,
  isPrerepartoStage,
  normalizeAssignedLocation,
  normalizeDetailForState,
  state
} from "../state.js";
import { escapeHtml, formatLongSpanishDate, localDateString, showToast } from "../utils.js";
import {
  clearVoiceSelectedWorkers,
  initPrerepartoVoice,
  setVoiceSelectedWorkers
} from "../voice-controller.js";
import { createSearchableCombobox, normalizeSearchText } from "../combobox.js";
import {
  buildLaborSearchEntry,
  getCodeVariants,
  matchesExactSearchKey,
  scoreSearchEntry
} from "../labor-search.js";

let laborCombobox = null;
let workerCombobox = null;
let workerSearchItems = [];

function renderWorkerChips() {
  const chipsEl = document.getElementById("pre-worker-chips");
  if (!chipsEl) return;
  const workers = Array.isArray(state.voiceSelectedWorkers) ? state.voiceSelectedWorkers : [];
  if (workers.length === 0 || canManuallyEnterWorker()) {
    chipsEl.classList.add("hidden");
    chipsEl.replaceChildren();
    return;
  }

  chipsEl.classList.remove("hidden");
  const fragment = document.createDocumentFragment();
  for (const worker of workers) {
    const chip = document.createElement("span");
    chip.className = "pre-worker-chip";
    chip.setAttribute("role", "listitem");
    chip.dataset.workerCode = worker.code;
    chip.innerHTML = `
      <span class="pre-worker-chip-code">${escapeHtml(worker.code)}</span>
      <span class="pre-worker-chip-sep" aria-hidden="true">·</span>
      <span class="pre-worker-chip-name">${escapeHtml(worker.name)}</span>
      <button type="button" class="pre-worker-chip-remove" data-remove-worker="${escapeHtml(worker.code)}" aria-label="Quitar a ${escapeHtml(worker.name)}" title="Quitar">×</button>`;
    fragment.append(chip);
  }
  if (workers.length > 1) {
    const counter = document.createElement("span");
    counter.className = "pre-worker-chips-count";
    counter.setAttribute("aria-live", "polite");
    counter.textContent = `${workers.length} seleccionados`;
    fragment.append(counter);
  }
  chipsEl.replaceChildren(fragment);
}

function addSelectedWorkerChips(newWorkers, { promoteExistingCode = "", preserveInput = false } = {}) {
  const merged = state.voiceSelectedWorkers.map((w) => ({ ...w }));
  const seen = new Set(merged.map((w) => w.code));

  if (promoteExistingCode && !seen.has(promoteExistingCode)) {
    const existingName = state.workerDirectory.get(promoteExistingCode);
    if (existingName) {
      merged.push({ code: promoteExistingCode, name: existingName, location: "" });
      seen.add(promoteExistingCode);
    }
  }

  for (const worker of newWorkers) {
    const code = String(worker?.code || "").trim();
    const name = String(worker?.name || state.workerDirectory.get(code) || "").trim();
    if (!code || !name || seen.has(code)) continue;
    merged.push({
      code,
      name,
      location: typeof worker?.location === "string" ? worker.location.trim() : ""
    });
    seen.add(code);
  }

  setVoiceSelectedWorkers(merged, { preserveInput });
  if (state.hasUnsavedPrereparto) {
    syncPrerepartoDraft();
  }
}

function removeSelectedWorkerChip(workerCode, { focusInput = true } = {}) {
  const next = state.voiceSelectedWorkers.filter((w) => w.code !== workerCode);
  if (next.length === 0) {
    const preWorker = document.getElementById("pre-worker");
    if (preWorker) preWorker.value = "";
    clearVoiceSelectedWorkers({ preserveInput: true });
  } else {
    setVoiceSelectedWorkers(next, { preserveInput: true });
  }
  if (state.hasUnsavedPrereparto) {
    syncPrerepartoDraft();
  }
  if (focusInput) {
    workerCombobox?.focus();
  }
}

function resolveWorkerSegment(rawSegment) {
  const trimmed = String(rawSegment || "").trim();
  const norm = normalizeSearchText(trimmed);
  if (!norm) return { status: "empty" };

  const exactMatches = workerSearchItems.filter((item) => matchesExactSearchKey(item, norm));
  if (exactMatches.length === 1) {
    return { status: "matched", item: exactMatches[0] };
  }
  if (exactMatches.length > 1) {
    return { status: "ambiguous", query: trimmed };
  }

  const filtered = workerSearchItems.filter((item) => scoreSearchEntry(item, norm) >= 0);
  if (filtered.length === 1) {
    return { status: "matched", item: filtered[0] };
  }
  if (filtered.length > 1) {
    return { status: "ambiguous", query: trimmed };
  }

  return { status: "not_found", query: trimmed };
}

function buildUnresolvedWorkersMessage(notFound, ambiguous) {
  if (notFound.length > 0 && ambiguous.length === 0) {
    return notFound.length === 1
      ? `No se encontró el operario "${notFound[0]}" en el padrón.`
      : `No se encontraron estos operarios en el padrón: ${notFound.join(", ")}.`;
  }
  if (ambiguous.length > 0 && notFound.length === 0) {
    return ambiguous.length === 1
      ? `Hay varios operarios que coinciden con "${ambiguous[0]}". Selecciona uno de la lista.`
      : `Hay coincidencias ambiguas (${ambiguous.join(", ")}). Escribe el código o selecciona de la lista.`;
  }
  const combined = [...notFound, ...ambiguous];
  return `Algunos operarios no se pudieron resolver (${combined.join(", ")}). Verifica el código o selecciónalos de la lista.`;
}

function commitWorkerTokenList(rawText, { isFinal = false, showErrorToast = true } = {}) {
  const parts = String(rawText || "").split(/[,;]/);
  const trailing = isFinal ? "" : (parts.pop() ?? "");
  const matchedWorkers = [];
  const notFound = [];
  const ambiguous = [];
  const unresolved = [];

  for (const part of parts) {
    const res = resolveWorkerSegment(part);
    if (res.status === "empty") continue;
    if (res.status === "matched") {
      matchedWorkers.push({
        code: res.item.value,
        name: res.item.primaryText,
        location: ""
      });
    } else if (res.status === "ambiguous") {
      ambiguous.push(res.query);
      unresolved.push(res.query);
    } else {
      notFound.push(res.query);
      unresolved.push(res.query);
    }
  }

  if (matchedWorkers.length > 0) {
    addSelectedWorkerChips(matchedWorkers, { preserveInput: true });
  }

  if (unresolved.length > 0 && showErrorToast) {
    showToast(buildUnresolvedWorkersMessage(notFound, ambiguous), "error");
  }

  const trailingTrimmed = trailing.replace(/^\s+/, "");
  let remainingText = "";
  if (unresolved.length > 0 && trailingTrimmed) {
    remainingText = `${unresolved.join(", ")}, ${trailingTrimmed}`;
  } else if (unresolved.length > 0) {
    remainingText = unresolved.join(", ");
  } else {
    remainingText = trailingTrimmed;
  }

  return {
    matchedCount: matchedWorkers.length,
    unresolved,
    notFound,
    ambiguous,
    remainingText
  };
}

function syncPrerepartoLoteField() {
  const preLoteInput = document.getElementById("pre-lote");
  const preLaborSelect = document.getElementById("pre-labor");
  if (!preLoteInput) return;
  const laborId = preLaborSelect?.value?.trim() || "";
  const isNoveltyOptionalLot = isOptionalLotLabor(laborId);
  const isEmpacadora = isEmpacadoraCoordinator();
  const optionalLot = isNoveltyOptionalLot || isEmpacadora;
  preLoteInput.required = !optionalLot;
  preLoteInput.placeholder = isNoveltyOptionalLot
    ? "Opcional para novedades (se asignará N/A)"
    : (isEmpacadora ? "Opcional (ej. Empacadora o Lote 04)" : "Ej. Lote 04");
  const loteLabel = document.querySelector('label[for="pre-lote"]');
  if (loteLabel) {
    loteLabel.textContent = optionalLot ? "Lote (opcional)" : "Lote";
  }
}

function ensurePrerepartoComboboxes() {
  if (!laborCombobox) {
    laborCombobox = createSearchableCombobox({
      root: document.getElementById("pre-labor-combobox"),
      input: document.getElementById("pre-labor-input"),
      select: document.getElementById("pre-labor"),
      listbox: document.getElementById("pre-labor-listbox"),
      toggleBtn: document.getElementById("pre-labor-toggle"),
      clearBtn: document.getElementById("pre-labor-clear"),
      emptyText: "No se encontraron labores que coincidan."
    });
  }
  if (!workerCombobox) {
    workerCombobox = createSearchableCombobox({
      root: document.getElementById("pre-worker-combobox"),
      input: document.getElementById("pre-worker-input"),
      select: document.getElementById("pre-worker"),
      listbox: document.getElementById("pre-worker-listbox"),
      toggleBtn: document.getElementById("pre-worker-toggle"),
      clearBtn: document.getElementById("pre-worker-clear"),
      emptyText: "No se encontraron operarios en el padrón.",
      onUserClear: () => clearVoiceSelectedWorkers({ preserveInput: true }),
      multi: true,
      getSelectedValues: () => state.voiceSelectedWorkers.map((w) => w.code),
      onCommitMultiValue: (item, { promoteExistingCode = "" } = {}) => {
        addSelectedWorkerChips(
          [{ code: item.value, name: item.primaryText, location: "" }],
          { promoteExistingCode, preserveInput: false }
        );
      },
      onCommitTokenList: (rawText, { isFinal = false } = {}) => (
        commitWorkerTokenList(rawText, { isFinal, showErrorToast: true })
      ),
      onBackspaceEmpty: () => {
        if (state.voiceSelectedWorkers.length === 0) return false;
        const lastWorker = state.voiceSelectedWorkers[state.voiceSelectedWorkers.length - 1];
        removeSelectedWorkerChip(lastWorker.code, { focusInput: false });
        return true;
      }
    });
  }
}

/**
 * Clave de almacenamiento local del borrador de Prereparto del coordinador actual.
 */
export function prerepartoDraftStorageKey() {
  return state.currentUser && state.currentUser.id ? `${PREREPARTO_DRAFT_PREFIX}${state.currentUser.id}` : null;
}

/**
 * Lee el borrador de Prereparto desde memoria o `localStorage`.
 */
export function readStoredPrerepartoDraft() {
  if (state.prerepartoDraft && Array.isArray(state.prerepartoDraft.details) && state.prerepartoDraft.details.length > 0) {
    return state.prerepartoDraft;
  }
  const key = prerepartoDraftStorageKey();
  if (!key) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.details) && parsed.details.length > 0) {
      state.prerepartoDraft = parsed;
      return parsed;
    }
  } catch (_err) {}
  return null;
}

/**
 * Persiste o elimina el borrador de Prereparto en memoria y `localStorage`.
 */
export function writeStoredPrerepartoDraft(draft) {
  state.prerepartoDraft = draft;
  const key = prerepartoDraftStorageKey();
  if (!key) return;
  try {
    if (!draft || !Array.isArray(draft.details) || draft.details.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(draft));
    }
  } catch (_err) {}
}

/**
 * Limpia el borrador local de Prereparto y marca que no hay cambios sin guardar.
 */
export function clearPrerepartoDraft() {
  state.hasUnsavedPrereparto = false;
  writeStoredPrerepartoDraft(null);
}

/**
 * Sincroniza en `localStorage` las asignaciones y el formulario parcial de Prereparto.
 */
export function syncPrerepartoDraft() {
  const user = state.currentUser;
  if (state.isRestoringPrerepartoDraft || !user || user.role !== "COORDINATOR" || !isPrerepartoStage()) {
    return;
  }
  const details = activeReport.details.map((detail) => ({ ...detail }));
  if (details.length === 0) {
    clearPrerepartoDraft();
    return;
  }
  state.hasUnsavedPrereparto = true;
  writeStoredPrerepartoDraft({
    id: activeReport.id || null,
    returnView: state.reportReturnView || "capture",
    date: activeReport.date,
    farm: activeReport.farm || user.farm,
    section: String(activeReport.section || "").trim(),
    details,
    entryForm: {
      worker: document.getElementById("pre-worker")?.value || "",
      workerCode: document.getElementById("pre-worker-code")?.value || "",
      workerName: document.getElementById("pre-worker-name")?.value || "",
      manualWorkerMode: Boolean(state.manualWorkerMode),
      labor: document.getElementById("pre-labor")?.value || "",
      lote: document.getElementById("pre-lote")?.value || "",
      voiceWorkers: state.voiceSelectedWorkers.slice()
    }
  });
}

/**
 * Actualiza el título, subtítulo y selector de finca de la cabecera de Prereparto.
 */
export function syncPrerepartoHeader() {
  const dateValue = activeReport.date;
  const preTitle = document.getElementById("pre-title");
  const preSubtitle = document.getElementById("pre-subtitle");
  if (!preTitle || !preSubtitle) return;
  const tomorrow = localDateString(1);
  const today = localDateString(0);
  const prettyDate = formatLongSpanishDate(dateValue);
  preTitle.textContent = dateValue === tomorrow ? "PREREPARTO MAÑANA" : "PREREPARTO";
  if (!prettyDate) {
    preSubtitle.textContent = "Selecciona la fecha de programación";
  } else if (dateValue === tomorrow) {
    preSubtitle.textContent = `Fecha de mañana (${prettyDate})`;
  } else if (dateValue === today) {
    preSubtitle.textContent = `Fecha de hoy (${prettyDate})`;
  } else {
    preSubtitle.textContent = `Fecha programada (${prettyDate})`;
  }
  if (state.currentUser?.coordinatorType === "Empacadora") {
    preSubtitle.textContent = `${preSubtitle.textContent} · Empacadora`;
  }
  const preFarmSelect = document.getElementById("pre-farm-select");
  const preFarmChip = document.getElementById("pre-farm-chip");
  if (preFarmSelect && preFarmChip) {
    const farms = Array.isArray(state.currentUser?.farms)
      ? state.currentUser.farms
      : (state.currentUser?.farm ? [state.currentUser.farm] : []);
    preFarmSelect.replaceChildren(...farms.map((farm) => new Option(farm, farm)));
    preFarmSelect.value = activeFarm() || "";
    preFarmChip.classList.toggle("hidden", farms.length <= 1);
  }
}

/**
 * Llena los selectores de operarios y labores del formulario de Prereparto.
 */
export function populatePrerepartoSelects() {
  const preWorkerSelect = document.getElementById("pre-worker");
  const preLaborSelect = document.getElementById("pre-labor");
  const selectWrap = document.getElementById("pre-worker-select-field");
  const manualWrap = document.getElementById("pre-worker-manual-field");
  const manualToggle = document.getElementById("pre-worker-manual-toggle");
  const codeInput = document.getElementById("pre-worker-code");
  const nameInput = document.getElementById("pre-worker-name");
  if (!preWorkerSelect || !preLaborSelect) return;

  ensurePrerepartoComboboxes();

  const hasRoster = state.workerDirectory.size > 0;
  if (!hasRoster) {
    state.manualWorkerMode = false;
  }
  const isManual = canManuallyEnterWorker();
  if (selectWrap && manualWrap) {
    selectWrap.classList.toggle("hidden", isManual);
    manualWrap.classList.toggle("hidden", !isManual);
    preWorkerSelect.required = !isManual;
    if (codeInput) codeInput.required = isManual;
    if (nameInput) nameInput.required = isManual;
  }
  if (manualToggle) {
    manualToggle.classList.toggle("hidden", !hasRoster);
    manualToggle.setAttribute("aria-pressed", String(Boolean(state.manualWorkerMode)));
    manualToggle.textContent = state.manualWorkerMode ? "Volver al padrón" : "+ Operario no registrado";
  }

  const previousWorker = preWorkerSelect.value;
  const workerOptions = state.currentFarmWorkers.map((worker) => (
    `<option value="${escapeHtml(worker.code)}">${escapeHtml(worker.code)} — ${escapeHtml(worker.name)}</option>`
  )).join("");
  preWorkerSelect.innerHTML = `<option value="">Selecciona operario...</option>${workerOptions}`;
  if (state.voiceSelectedWorkers.length > 0) {
    const validSelected = state.voiceSelectedWorkers.filter((w) => state.workerDirectory.has(w.code));
    if (validSelected.length > 0) {
      setVoiceSelectedWorkers(validSelected, { preserveInput: true });
    } else {
      clearVoiceSelectedWorkers();
    }
  } else if (previousWorker && state.workerDirectory.has(previousWorker)) {
    preWorkerSelect.value = previousWorker;
  }

  const previousLabor = preLaborSelect.value;
  const laborOptions = data.labors.map((labor) => (
    `<option value="${escapeHtml(labor.id)}">${escapeHtml(labor.name)} (${escapeHtml(labor.unit)})</option>`
  )).join("");
  preLaborSelect.innerHTML = `<option value="">Selecciona labor...</option>${laborOptions}`;
  if (previousLabor && data.labors.some((labor) => labor.id === previousLabor)) {
    preLaborSelect.value = previousLabor;
  }

  const workerItems = state.currentFarmWorkers.map((worker) => {
    const label = `${worker.code} — ${worker.name}`;
    const codeKeys = getCodeVariants(worker.code);
    const nameKey = normalizeSearchText(worker.name);
    return {
      value: worker.code,
      label,
      primaryText: worker.name,
      secondaryText: worker.code,
      codeKeys,
      nameKey,
      searchText: normalizeSearchText([...codeKeys, worker.name].join(" ")),
      exactKeys: [...new Set([
        ...codeKeys,
        nameKey,
        normalizeSearchText(label),
        normalizeSearchText(`${worker.code} - ${worker.name}`),
        normalizeSearchText(`${worker.code} ${worker.name}`)
      ].filter(Boolean))]
    };
  });
  workerSearchItems = workerItems;
  workerCombobox?.setItems(workerItems);
  renderWorkerChips();

  const laborItems = data.labors.map((labor) => buildLaborSearchEntry(labor, {
    includeProcess: false,
    includeSection: false,
    includeFarm: false,
    fallbackCodeLookup: getBaseLaborCode
  }));
  laborCombobox?.setItems(laborItems);

  syncPrerepartoLoteField();
}

/**
 * Renderiza el acordeón de asignaciones agrupado por labor desde `activeReport.details`.
 */
export function renderPrerepartoList() {
  const preList = document.getElementById("pre-list");
  const preBadge = document.getElementById("pre-count-badge");
  const preEmpty = document.getElementById("pre-empty");
  if (!preList || !preBadge || !preEmpty) return;

  const details = activeReport.details;
  const uniqueWorkerCodes = new Set();
  const groups = new Map();
  for (const detail of details) {
    const code = String(detail.workerCode || "").trim();
    if (code) uniqueWorkerCodes.add(code);
    const laborKey = detail.laborId || "unassigned";
    if (!groups.has(laborKey)) groups.set(laborKey, []);
    groups.get(laborKey).push(detail);
  }

  const uniqueWorkers = uniqueWorkerCodes.size || details.length;
  preBadge.textContent = `${uniqueWorkers} ${uniqueWorkers === 1 ? "operario" : "operarios"}`;
  preEmpty.hidden = details.length > 0;

  for (const key of state.preAccordionState.keys()) {
    if (!groups.has(key)) state.preAccordionState.delete(key);
  }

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

    const isOpen = state.preAccordionState.has(laborKey)
      ? Boolean(state.preAccordionState.get(laborKey))
      : groupIndex === 0;
    state.preAccordionState.set(laborKey, isOpen);

    const accordion = document.createElement("article");
    accordion.className = "accordion-card";
    accordion.dataset.laborId = laborKey;
    accordion.innerHTML = `
      <button type="button" class="accordion-head" aria-expanded="${isOpen}">
        <div class="accordion-title">
          <h3>${escapeHtml(laborName)}</h3>
          <p>${laborCode ? `Cód. <strong>${escapeHtml(laborCode)}</strong> · ` : ""}Unidad: <strong>${escapeHtml(unit)}</strong> · ${workerCount} ${workerCount === 1 ? "operario" : "operarios"}${groupDetails.length > workerCount ? ` · ${groupDetails.length} asignaciones` : ""}</p>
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
      state.preAccordionState.set(laborKey, nextOpen);
      body.classList.toggle("open", nextOpen);
      head.setAttribute("aria-expanded", String(nextOpen));
    });

    for (const detail of groupDetails) {
      const code = String(detail.workerCode || "").trim();
      const name = String(detail.workerName || "").trim() || "Operario sin nombre";
      const location = String(detail.location || "").trim() || "Sin lote";
      const absenceNote = detail.attendance === "AUSENTE"
        ? ` · Ausente (${detail.novelty === "INCAPACIDAD" ? "Incapacidad" : detail.novelty === "PERMISO" ? "Permiso" : "Ausencia"})`
        : "";

      const box = document.createElement("div");
      box.className = "pre-worker-box";
      box.innerHTML = `
        <div class="pre-worker-info">
          <div class="pre-worker-name">${escapeHtml(name)} <span class="worker-code">· ${escapeHtml(code || "—")}</span></div>
          <div class="pre-worker-location">${escapeHtml(location)}${escapeHtml(absenceNote)}</div>
        </div>
        <button type="button" class="pre-remove-btn" aria-label="Eliminar asignación de ${escapeHtml(name)}">Eliminar</button>`;

      box.querySelector(".pre-remove-btn").addEventListener("click", () => {
        const index = activeReport.details.indexOf(detail);
        if (index !== -1) activeReport.details.splice(index, 1);
        renderPrerepartoList();
        syncPrerepartoDraft();
        showToast("Asignación eliminada.");
      });

      body.append(box);
    }

    cards.push(accordion);
    groupIndex += 1;
  }

  preList.replaceChildren(...cards);
}

/**
 * Restaura en memoria y pantalla un borrador de Prereparto guardado localmente.
 */
export function restorePrerepartoDraft(draft, { navigate = true } = {}) {
  if (!draft || !Array.isArray(draft.details) || draft.details.length === 0) return false;
  state.isRestoringPrerepartoDraft = true;
  try {
    state.preAccordionState.clear();
    state.cierreAccordionState.clear();
    clearVoiceSelectedWorkers();
    activeReport.id = draft.id || null;
    activeReport.status = "BORRADOR";
    activeReport.updatedAt = null;
    activeReport.serverUpdatedAt = null;
    state.reportReturnView = draft.returnView || "capture";
    const targetFarm = draft.farm && state.currentUser?.farms?.includes(draft.farm)
      ? draft.farm
      : (state.currentUser?.farm || activeReport.farm);
    const farmChanged = activeReport.farm !== targetFarm;
    activeReport.farm = targetFarm;
    activeReport.company = companyForCurrentUser();
    activeReport.date = draft.date || localDateString(1);
    activeReport.section = draft.section || "";
    activeReport.details = draft.details.map((detail) => normalizeDetailForState(detail, "BORRADOR"));
    state.hasUnsavedPrereparto = true;
    setFormLocked(false);
    if (draft.entryForm) {
      state.manualWorkerMode = Boolean(draft.entryForm.manualWorkerMode);
      populatePrerepartoSelects();
      const preWorker = document.getElementById("pre-worker");
      const preWorkerCode = document.getElementById("pre-worker-code");
      const preWorkerName = document.getElementById("pre-worker-name");
      const preLabor = document.getElementById("pre-labor");
      const preLote = document.getElementById("pre-lote");
      if (Array.isArray(draft.entryForm.voiceWorkers) && draft.entryForm.voiceWorkers.length > 0) {
        setVoiceSelectedWorkers(draft.entryForm.voiceWorkers);
      } else {
        if (preWorker && draft.entryForm.worker) preWorker.value = draft.entryForm.worker;
        if (preWorkerCode) preWorkerCode.value = draft.entryForm.workerCode || "";
        if (preWorkerName) preWorkerName.value = draft.entryForm.workerName || "";
      }
      if (preLabor && draft.entryForm.labor) preLabor.value = draft.entryForm.labor;
      if (preLote) preLote.value = draft.entryForm.lote || "";
      workerCombobox?.syncFromSelect();
      laborCombobox?.syncFromSelect();
      syncPrerepartoLoteField();
    }
    if (farmChanged && state.currentUser?.role === "COORDINATOR") {
      ensureCoordinatorFarmContext(targetFarm).catch(() => null);
    }
    if (navigate) {
      switchView("capture");
    }
    return true;
  } finally {
    state.isRestoringPrerepartoDraft = false;
  }
}

/**
 * Abre Prereparto restaurando un borrador local pendiente o iniciando una jornada nueva.
 */
export function openPrereparto() {
  if (state.hasUnsavedPrereparto && isPrerepartoStage() && activeReport.details.length > 0) {
    updateStageCopy();
    switchView("capture");
    return;
  }
  const draft = readStoredPrerepartoDraft();
  if (draft && restorePrerepartoDraft(draft, { navigate: true })) {
    return;
  }
  newReport();
}

const MAX_REPORT_DETAILS = 500;
const MAX_LOTS_PER_TASK = window.RDT_CATALOG?.MAX_LOTS || 9;

function validateLocationAssignment(location) {
  const value = String(location || "").trim();
  if (!value) return null;
  if (!isEmpacadoraCoordinator() && isEmpacadoraLocation(value)) {
    return 'Solo los coordinadores de Empacadora pueden asignar "Empacadora" como lote.';
  }
  const parsedLots = window.RDT_LOTS?.parseAssignedLots
    ? window.RDT_LOTS.parseAssignedLots(value)
    : [value];
  const locationParts = parsedLots.length > 1
    ? parsedLots
    : (window.RDT_LOTS?.splitLocationTokens ? window.RDT_LOTS.splitLocationTokens(value) : [value]);
  if (locationParts.length > 1
    && locationParts.some((lot) => isEmpacadoraLocation(lot))
    && locationParts.some((lot) => !isEmpacadoraLocation(lot))) {
    return 'No se puede mezclar "Empacadora" con lotes de campo en una misma tarea.';
  }
  const commaLots = value.split(/[,;\r\n]+/).map((lot) => lot.trim()).filter(Boolean);
  if (commaLots.length > MAX_LOTS_PER_TASK || parsedLots.length > MAX_LOTS_PER_TASK) {
    return `La hoja RDT permite exportar hasta ${MAX_LOTS_PER_TASK} lotes por tarea.`;
  }
  return null;
}

/**
 * Valida y agrega una asignación del formulario o del dictado por voz a `activeReport.details`.
 */
export function submitPrerepartoEntry({ fromVoice = false, silentToast = false } = {}) {
  ensurePrerepartoComboboxes();
  if (!fromVoice) {
    laborCombobox?.resolveInputText();
    if (!canManuallyEnterWorker()) {
      const rawWorkerInput = document.getElementById("pre-worker-input")?.value || "";
      if (state.voiceSelectedWorkers.length > 0 || /[,;]/.test(rawWorkerInput)) {
        if (rawWorkerInput.trim()) {
          const tokenResult = commitWorkerTokenList(rawWorkerInput, { isFinal: true, showErrorToast: true });
          workerCombobox?.setInputValue(tokenResult.remainingText);
          if (tokenResult.unresolved.length > 0) {
            workerCombobox?.focus();
            workerCombobox?.open({ showAll: false });
            return null;
          }
        }
      } else {
        workerCombobox?.resolveInputText();
      }
    }
  }

  const laborSelect = document.getElementById("pre-labor");
  const laborId = laborSelect.value.trim();
  const labor = data.labors.find((item) => item.id === laborId);
  if (!labor) {
    if (!fromVoice && laborCombobox?.hasTypedText()) {
      const msg = laborCombobox.getMatchesCount() > 1
        ? "Hay varias labores que coinciden. Selecciona una de la lista."
        : "No se encontró esa labor en el catálogo. Selecciona una labor válida.";
      showToast(msg, "error");
      laborCombobox.focus();
      laborCombobox.open({ showAll: false });
    } else {
      showToast(fromVoice ? "Dicta o selecciona una labor antes de decir siguiente." : "Selecciona una labor.", "error");
      (laborCombobox || laborSelect).focus();
    }
    return null;
  }

  const isManual = canManuallyEnterWorker();
  let workersToAssign = [];

  if (isManual) {
    if (state.voiceSelectedWorkers.length > 0) {
      workersToAssign = state.voiceSelectedWorkers.slice();
    } else {
      const codeInput = document.getElementById("pre-worker-code");
      const nameInput = document.getElementById("pre-worker-name");
      const workerCode = codeInput.value.trim();
      const workerName = nameInput.value.trim();
      if (!workerCode || !workerName) {
        showToast("Ingresa el código y el nombre del operativo.", "error");
        (!workerCode ? codeInput : nameInput).focus();
        return null;
      }
      workersToAssign = [{ code: workerCode, name: workerName, location: "" }];
    }
  } else {
    const workerSelect = document.getElementById("pre-worker");
    const selectedValue = workerSelect.value.trim();
    if (state.voiceSelectedWorkers.length > 0) {
      workersToAssign = state.voiceSelectedWorkers.slice();
    } else {
      const workerName = state.workerDirectory.get(selectedValue) || "";
      if (!selectedValue || !workerName) {
        if (!fromVoice && workerCombobox?.hasTypedText()) {
          const msg = workerCombobox.getMatchesCount() > 1
            ? "Hay varios operarios que coinciden. Selecciona uno de la lista."
            : 'No se encontró ese operario en el padrón. Selecciónalo de la lista o usa "+ Operario no registrado".';
          showToast(msg, "error");
          workerCombobox.focus();
          workerCombobox.open({ showAll: false });
        } else {
          showToast(
            fromVoice ? `Dicta o selecciona los operativos para ${labor.name}.` : "Selecciona un operario.",
            "error"
          );
          (workerCombobox || workerSelect).focus();
        }
        return null;
      }
      const matchedVoice = state.voiceSelectedWorkers.find((w) => w.code === selectedValue);
      workersToAssign = [{
        code: selectedValue,
        name: workerName,
        location: matchedVoice?.location || ""
      }];
    }
  }

  const loteInput = document.getElementById("pre-lote");
  const isNoveltyOptionalLot = isOptionalLotLabor(labor.id);
  const isEmpacadora = isEmpacadoraCoordinator();
  const absenceNovelty = getAbsenceLaborNovelty(labor.id);
  const targetAttendance = absenceNovelty ? "AUSENTE" : "PENDIENTE";
  const hasPerWorkerLots = Boolean(loteInput.dataset.perWorkerLots)
    || workersToAssign.some((w) => Boolean(w.location));
  let fallbackLocation = loteInput.dataset.perWorkerLots
    ? (workersToAssign.find((w) => Boolean(w.location))?.location || "")
    : normalizeAssignedLocation(loteInput.value.trim());
  if (!fallbackLocation && isNoveltyOptionalLot) {
    fallbackLocation = "N/A";
  } else if (!fallbackLocation && !isEmpacadora && fromVoice) {
    fallbackLocation = String(activeReport.section || "").trim() || "Sin lote";
  }
  if (!isEmpacadora && !fallbackLocation && !workersToAssign.every((w) => Boolean(w.location))) {
    showToast("Ingresa el lote o ubicación.", "error");
    loteInput.focus();
    return null;
  }

  for (const targetWorker of workersToAssign) {
    const workerCode = String(targetWorker.code || "").trim();
    const existingForWorker = activeReport.details.find(
      (item) => String(item.workerCode || "").trim() === workerCode
    );
    if (existingForWorker && existingForWorker.attendance !== targetAttendance) {
      showToast(
        `${targetWorker.name} ya tiene otra asignación con asistencia diferente en esta jornada. Elimínala antes de agregar esta labor.`,
        "error"
      );
      return null;
    }
  }

  const fallbackLocationError = validateLocationAssignment(fallbackLocation);
  if (fallbackLocationError) {
    showToast(fallbackLocationError, "error");
    loteInput.focus();
    return null;
  }

  for (const targetWorker of workersToAssign) {
    const workerLocation = normalizeAssignedLocation(
      (hasPerWorkerLots && targetWorker.location)
        ? targetWorker.location
        : (fallbackLocation || targetWorker.location)
    );
    const workerLocationError = validateLocationAssignment(workerLocation);
    if (workerLocationError) {
      showToast(workerLocationError, "error");
      loteInput.focus();
      return null;
    }
  }

  if (activeReport.details.length + workersToAssign.length > MAX_REPORT_DETAILS) {
    showToast(`El reporte admite hasta ${MAX_REPORT_DETAILS} líneas de detalle.`, "error");
    return null;
  }

  for (const targetWorker of workersToAssign) {
    const workerLocation = normalizeAssignedLocation(
      (hasPerWorkerLots && targetWorker.location)
        ? targetWorker.location
        : (fallbackLocation || targetWorker.location)
    );
    activeReport.details.push({
      workerCode: targetWorker.code,
      workerName: targetWorker.name,
      laborId: labor.id,
      location: workerLocation,
      unit: labor.unit,
      quantity: absenceNovelty ? "0" : "",
      hours: absenceNovelty ? "0" : "",
      attendance: targetAttendance,
      novelty: absenceNovelty || "NINGUNA",
      observation: ""
    });
  }
  state.preAccordionState.set(labor.id, true);
  clearVoiceSelectedWorkers();
  renderPrerepartoList();

  loteInput.value = "";
  if (isManual) {
    document.getElementById("pre-worker-code").value = "";
    document.getElementById("pre-worker-name").value = "";
    document.getElementById("pre-worker-code").focus();
  } else {
    document.getElementById("pre-worker").value = "";
    document.getElementById("pre-labor").value = "";
    workerCombobox?.syncFromSelect();
    workerCombobox?.close();
    laborCombobox?.syncFromSelect();
    laborCombobox?.close();
    syncPrerepartoLoteField();
    (laborCombobox || document.getElementById("pre-labor")).focus();
  }
  syncPrerepartoDraft();
  const summaryText = workersToAssign.length > 1
    ? `Asignados ${workersToAssign.length} operativos a ${labor.name}`
    : `Asignado a ${workersToAssign[0].name}`;
  if (!silentToast) {
    showToast(summaryText);
  }
  return { labor, workers: workersToAssign, location: fallbackLocation, summaryText };
}

/**
 * Conecta los escuchadores de Prereparto y el módulo de dictado por voz.
 */
export function initPrerepartoView() {
  ensurePrerepartoComboboxes();

  document.getElementById("pre-back").addEventListener("click", () => {
    switchView(state.reportReturnView && state.reportReturnView !== "capture" ? state.reportReturnView : "home");
  });

  document.getElementById("pre-farm-select").addEventListener("change", async (event) => {
    const selectedFarm = event.target.value;
    activeReport.farm = selectedFarm;
    activeReport.company = companyForCurrentUser();
    state.manualWorkerMode = false;
    clearVoiceSelectedWorkers();
    if (state.currentUser?.role === "COORDINATOR") {
      document.getElementById("sidebar-user-farm").lastChild.textContent = selectedFarm;
      try {
        state.loadedContextFarm = null;
        await ensureCoordinatorFarmContext(selectedFarm);
      } catch (error) {
        console.error("No se pudo cargar el padrón de la finca seleccionada.", error);
        showToast(error.message, "error");
      }
    }
    if (isPrerepartoStage() && state.hasUnsavedPrereparto) {
      syncPrerepartoDraft();
    }
  });

  document.getElementById("pre-worker-manual-toggle")?.addEventListener("click", () => {
    if (state.workerDirectory.size === 0) return;
    state.manualWorkerMode = !state.manualWorkerMode;
    clearVoiceSelectedWorkers();
    populatePrerepartoSelects();
    if (state.manualWorkerMode) {
      document.getElementById("pre-worker-code")?.focus();
    } else {
      (workerCombobox || document.getElementById("pre-worker"))?.focus();
    }
    if (state.hasUnsavedPrereparto) syncPrerepartoDraft();
  });

  document.getElementById("pre-labor")?.addEventListener("change", syncPrerepartoLoteField);
  document.getElementById("pre-labor")?.addEventListener("rdt:sync-combobox", syncPrerepartoLoteField);

  document.getElementById("pre-worker")?.addEventListener("change", (event) => {
    if (event.target.value !== VOICE_MULTI_VALUE) {
      clearVoiceSelectedWorkers();
    }
  });
  document.getElementById("pre-worker")?.addEventListener("rdt:sync-combobox", renderWorkerChips);
  document.getElementById("pre-worker-chips")?.addEventListener("click", (event) => {
    const removeBtn = event.target.closest(".pre-worker-chip-remove");
    if (!removeBtn) return;
    const code = removeBtn.dataset.removeWorker;
    if (code) {
      removeSelectedWorkerChip(code, { focusInput: true });
    }
  });
  document.getElementById("pre-worker-code")?.addEventListener("input", () => {
    if (state.voiceSelectedWorkers.length > 1) clearVoiceSelectedWorkers();
  });
  document.getElementById("pre-worker-name")?.addEventListener("input", () => {
    if (state.voiceSelectedWorkers.length > 1) clearVoiceSelectedWorkers();
  });

  document.getElementById("pre-lote")?.addEventListener("input", (event) => {
    delete event.target.dataset.perWorkerLots;
  });

  const preEntryForm = document.getElementById("pre-entry-form");
  preEntryForm.addEventListener("submit", (event) => {
    event.preventDefault();
    submitPrerepartoEntry({ fromVoice: false });
  });
  preEntryForm.addEventListener("reset", () => {
    clearVoiceSelectedWorkers();
    queueMicrotask(() => {
      laborCombobox?.syncFromSelect();
      laborCombobox?.close();
      workerCombobox?.syncFromSelect();
      workerCombobox?.close();
      renderWorkerChips();
      syncPrerepartoLoteField();
    });
  });
  preEntryForm.addEventListener("input", () => {
    if (state.hasUnsavedPrereparto) syncPrerepartoDraft();
  });
  preEntryForm.addEventListener("change", () => {
    if (state.hasUnsavedPrereparto) syncPrerepartoDraft();
  });

  initPrerepartoVoice({
    onSubmitEntry: submitPrerepartoEntry,
    onSyncDraft: syncPrerepartoDraft
  });

  document.getElementById("save-plan").addEventListener("click", async () => {
    if (!activeReport.date) {
      showToast("Selecciona la fecha programada antes de guardar.", "error");
      return;
    }
    if (activeReport.details.length === 0) {
      showToast("Agrega al menos una asignación antes de guardar.", "error");
      return;
    }
    if (activeReport.details.length > MAX_REPORT_DETAILS) {
      showToast(`El reporte admite hasta ${MAX_REPORT_DETAILS} líneas de detalle.`, "error");
      return;
    }
    for (const detail of activeReport.details) {
      const locationError = validateLocationAssignment(detail.location);
      if (locationError) {
        showToast(locationError, "error");
        return;
      }
    }
    if (!await saveReport("BORRADOR")) return;
    clearPrerepartoDraft();
    state.reportReturnView = "planning";
    switchView("home");
    showToast("Asignación guardada. Estará disponible en la fecha programada.");
  });
}
