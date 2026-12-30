/**
 * Vista dedicada para el rol Almacenista:
 * 1) Revisión y liquidación de RDT enviados (tarifas, recargos, códigos y correcciones operativas).
 * 2) Configuración de códigos externos y tarifas por finca.
 * 3) Períodos de pago y consolidados de nómina + exportación Excel.
 */
import { apiRequest, downloadWorkbookFromApi } from "../api-client.js";
import { filterAndSortLabors } from "../labor-search.js";
import { companyByFarm, getBaseLaborCode, state } from "../state.js";
import { escapeHtml, localDateString, showToast } from "../utils.js";

const ABSENCE_NOVELTIES = new Set(
  Array.isArray(window.RDT_CATALOG?.ABSENCE_NOVELTIES)
    ? window.RDT_CATALOG.ABSENCE_NOVELTIES
    : ["AUSENCIA", "INCAPACIDAD", "PERMISO"]
);

const payrollState = {
  reports: [],
  daySections: {},
  catalogLabors: [],
  farmSettings: { externalCode: "", documentCode: 19 },
  periods: [],
  selectedPeriodId: "",
  consolidated: null,
  consolidatedLoading: false,
  activeReport: null,
  editingLaborId: null,
  pendingDeleteLabor: null,
  activeTab: "reports"
};

let consolidatedRequestSeq = 0;

export function resetPayrollState() {
  consolidatedRequestSeq += 1;
  payrollState.reports = [];
  payrollState.daySections = {};
  payrollState.catalogLabors = [];
  payrollState.farmSettings = { externalCode: "", documentCode: 19 };
  payrollState.periods = [];
  payrollState.selectedPeriodId = "";
  payrollState.consolidated = null;
  payrollState.consolidatedLoading = false;
  payrollState.activeReport = null;
  payrollState.editingLaborId = null;
  payrollState.pendingDeleteLabor = null;
  payrollState.activeTab = "reports";

  const periodSelect = document.getElementById("payroll-consolidated-period");
  const startInput = document.getElementById("payroll-consolidated-start");
  const endInput = document.getElementById("payroll-consolidated-end");
  const sectionSelect = document.getElementById("payroll-consolidated-section");
  if (periodSelect) periodSelect.value = "";
  if (sectionSelect) sectionSelect.value = "";
  if (startInput) {
    startInput.disabled = false;
    startInput.removeAttribute("title");
    startInput.value = localDateString(-14);
  }
  if (endInput) {
    endInput.disabled = false;
    endInput.removeAttribute("title");
    endInput.value = localDateString(0);
  }
  const periodForm = document.getElementById("payroll-period-form");
  if (periodForm) {
    periodForm.reset();
    resetPayrollPeriodWeekSelectors();
  }
  const filtersBox = document.getElementById("payroll-filters-box");
  const filtersToggle = document.getElementById("payroll-filters-toggle");
  if (filtersBox) filtersBox.classList.remove("is-open");
  if (filtersToggle) filtersToggle.setAttribute("aria-expanded", "false");
  updatePayrollFiltersSummary();
}

function updatePayrollFiltersSummary() {
  const badge = document.getElementById("payroll-filters-badge");
  const summary = document.getElementById("payroll-filters-summary");
  const week = document.getElementById("payroll-filter-week")?.value || "";
  const start = document.getElementById("payroll-filter-start")?.value || "";
  const end = document.getElementById("payroll-filter-end")?.value || "";
  const section = document.getElementById("payroll-filter-section")?.value || "";
  const status = document.getElementById("payroll-filter-status")?.value || "";

  const parts = [];
  if (week) {
    parts.push(`Sem. ${week}`);
  } else if (start || end) {
    if (start && end) parts.push(`${start} a ${end}`);
    else if (start) parts.push(`Desde ${start}`);
    else parts.push(`Hasta ${end}`);
  }
  if (section) parts.push(section);
  if (status) {
    const statusLabels = { PENDIENTE: "Pendiente", REVISADO: "Revisado", LIQUIDADO: "Liquidado" };
    parts.push(statusLabels[status] || status);
  }

  if (badge) {
    badge.textContent = String(parts.length);
    badge.hidden = parts.length === 0;
  }
  if (summary) {
    summary.textContent = parts.length > 0 ? parts.join(" · ") : "Sin filtros activos";
  }
}

function formatCurrency(value) {
  if (value === null || value === undefined || value === "") return "—";
  return Number(value).toLocaleString("es-CO", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function formatShortDateTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" });
}

function getIsoWeeksInYear(year) {
  const dec28 = new Date(Date.UTC(year, 11, 28));
  dec28.setUTCDate(dec28.getUTCDate() + 4 - (dec28.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(dec28.getUTCFullYear(), 0, 1));
  return Math.ceil(((dec28 - yearStart) / 86400000 + 1) / 7);
}

function getIsoWeekDateRange(year, week) {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1Monday = Date.UTC(year, 0, 4 - (jan4Day - 1));
  const start = new Date(week1Monday + (week - 1) * 7 * 86400000);
  const end = new Date(start.getTime() + 6 * 86400000);
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10)
  };
}

function populatePayrollYearSelect(yearSelect, selectedYear = new Date().getFullYear()) {
  if (!yearSelect) return;
  const currentYear = new Date().getFullYear();
  const minYear = Math.min(2024, currentYear - 2);
  const yearOptions = [];
  for (let y = currentYear + 1; y >= minYear; y -= 1) {
    yearOptions.push(new Option(String(y), String(y), y === currentYear, y === currentYear));
  }
  yearSelect.replaceChildren(...yearOptions);
  const targetYear = String(selectedYear);
  yearSelect.value = yearOptions.some((opt) => opt.value === targetYear)
    ? targetYear
    : String(currentYear);
}

function populatePayrollWeekSelect(weekSelect, year, { selectedWeek = "", emptyLabel = "Todas" } = {}) {
  if (!weekSelect) return;
  const totalWeeks = getIsoWeeksInYear(year);
  const options = [new Option(emptyLabel, "", true, true)];
  for (let w = 1; w <= totalWeeks; w += 1) {
    options.push(new Option(`Semana ${w}`, String(w)));
  }
  weekSelect.replaceChildren(...options);
  const parsed = Number(selectedWeek);
  weekSelect.value = parsed >= 1 && parsed <= totalWeeks ? String(parsed) : "";
}

function resetPayrollPeriodWeekSelectors() {
  const periodYearSelect = document.getElementById("payroll-period-year");
  const periodWeekSelect = document.getElementById("payroll-period-week");
  const currentYear = new Date().getFullYear();
  populatePayrollYearSelect(periodYearSelect, currentYear);
  populatePayrollWeekSelect(periodWeekSelect, currentYear, { emptyLabel: "Personalizado" });
}

export function setPayrollTab(tabName) {
  payrollState.activeTab = tabName;
  document.querySelectorAll("[data-payroll-tab]").forEach((tab) => {
    const active = tab.dataset.payrollTab === tabName;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("[data-payroll-panel]").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.payrollPanel === tabName);
  });
}

function renderPayrollReportsList() {
  const list = document.getElementById("payroll-reports-list");
  const empty = document.getElementById("payroll-reports-empty");
  const badge = document.getElementById("payroll-tab-reports-count");
  if (badge) badge.textContent = String(payrollState.reports.length);
  if (!list || !empty) return;

  if (payrollState.reports.length === 0) {
    list.innerHTML = "";
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  const groupedByDate = new Map();
  for (const r of payrollState.reports) {
    if (!groupedByDate.has(r.date)) groupedByDate.set(r.date, []);
    groupedByDate.get(r.date).push(r);
  }

  const sectionRank = (type) => (type === "Campo" ? 0 : (type === "Empacadora" ? 1 : 2));

  list.innerHTML = Array.from(groupedByDate.entries()).map(([date, dayReports]) => {
    const orderedReports = [...dayReports].sort((a, b) => (
      sectionRank(a.coordinatorType) - sectionRank(b.coordinatorType)
    ));
    const closedSections = Array.isArray(payrollState.daySections?.[date])
      ? payrollState.daySections[date]
      : Array.from(new Set(orderedReports.map((r) => r.coordinatorType || "Campo")));
    const hasCampo = closedSections.includes("Campo");
    const hasEmpacadora = closedSections.includes("Empacadora");
    const isDayComplete = hasCampo && hasEmpacadora;
    const missingLabel = !hasCampo && !hasEmpacadora
      ? "Faltan cierres de Campo y Empacadora"
      : (!hasCampo ? "Falta cierre de Campo" : "Falta cierre de Empacadora");

    const cardsHtml = orderedReports.map((r) => {
      const statusClass = r.payrollStatus === "LIQUIDADO"
        ? "is-sent"
        : r.payrollStatus === "REVISADO"
          ? "is-active"
          : "is-draft";
      const missingWarn = (r.missingRatesCount > 0 || r.missingCodesCount > 0)
        ? `<span class="admin-tag is-warn">${r.missingRatesCount} sin tarifa · ${r.missingCodesCount} sin cód.</span>`
        : "";
      return `<article class="admin-list-card">
        <div class="admin-list-card-head">
          <div class="admin-list-card-info">
            <strong>${escapeHtml(r.date)} · ${escapeHtml(r.coordinatorType || "Campo")}</strong>
            <span>${escapeHtml(r.coordinator || "")} · ${r.workerCount} trabajadores · ${r.totalHours} hrs · Total: $${formatCurrency(r.totalAmount)}</span>
          </div>
          <div class="admin-card-actions">
            <button type="button" class="admin-edit-btn" data-payroll-review="${escapeHtml(r.id)}">Revisar / Liquidar</button>
            <button type="button" class="button button-secondary payroll-export-link" data-payroll-export-report="${escapeHtml(r.id)}" data-payroll-export-date="${escapeHtml(r.date || "")}">Excel</button>
          </div>
        </div>
        <div class="admin-list-meta">
          <span class="dash-chip ${statusClass}">${escapeHtml(r.payrollStatus || "PENDIENTE")}</span>
          ${r.periodCode ? `<span class="admin-tag">Período: ${escapeHtml(r.periodCode)}</span>` : ""}
          ${missingWarn}
        </div>
      </article>`;
    }).join("");

    return `<section class="payroll-day-group${isDayComplete ? " is-complete" : " is-incomplete"}" data-payroll-day="${escapeHtml(date)}">
      <header class="payroll-day-head">
        <div class="payroll-day-info">
          <strong class="payroll-day-date">${escapeHtml(date)}</strong>
          <div class="payroll-day-sections">
            <span class="payroll-section-chip ${hasCampo ? "is-done" : "is-missing"}">Campo ${hasCampo ? "✓" : "· Pendiente"}</span>
            <span class="payroll-section-chip ${hasEmpacadora ? "is-done" : "is-missing"}">Empacadora ${hasEmpacadora ? "✓" : "· Pendiente"}</span>
            ${!isDayComplete ? `<span class="admin-tag is-warn payroll-day-warn">${escapeHtml(missingLabel)}</span>` : ""}
          </div>
        </div>
        <div class="payroll-day-actions">
          <button
            type="button"
            class="button button-primary payroll-export-day-btn"
            data-payroll-export-day="${escapeHtml(date)}"
            ${isDayComplete ? "" : `disabled title="${escapeHtml(missingLabel)}"`}
          >Excel del día</button>
        </div>
      </header>
      <div class="payroll-day-cards">
        ${cardsHtml}
      </div>
    </section>`;
  }).join("");
}

function renderPayrollCatalog() {
  const extInput = document.getElementById("payroll-farm-ext-code");
  const docInput = document.getElementById("payroll-farm-doc-code");
  if (extInput) extInput.value = payrollState.farmSettings.externalCode || "";
  if (docInput) docInput.value = String(payrollState.farmSettings.documentCode || 19);

  const tbody = document.getElementById("payroll-catalog-tbody");
  const search = (document.getElementById("payroll-catalog-search")?.value || "").trim();
  if (!tbody) return;

  const filtered = filterAndSortLabors(payrollState.catalogLabors, search, {
    includeProcess: true,
    includeSection: true,
    includeFarm: false,
    fallbackCodeLookup: getBaseLaborCode
  });

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr class="payroll-empty-row"><td colspan="5" class="admin-empty">No hay labores que coincidan con la búsqueda.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map((l) => `
    <tr data-payroll-labor-row="${escapeHtml(l.id)}">
      <td class="payroll-catalog-cell-info" data-label="Labor">
        <strong>${escapeHtml(l.name)}</strong>
        <br>
        <small>${escapeHtml(l.id)} · ${escapeHtml(l.coordinatorType || "Ambas")} · ${escapeHtml(l.unit)} · ${escapeHtml(l.process || "Personalizadas")}</small>
      </td>
      <td class="payroll-catalog-cell-ext" data-label="Cód. Externo"><input type="text" class="payroll-inline-input" data-labor-field="externalCode" maxlength="30" value="${escapeHtml(l.externalCode || "")}" placeholder="Cód. SAP/ext"></td>
      <td class="payroll-catalog-cell-num" data-label="Valor Unidad"><input type="number" class="payroll-inline-input" data-labor-field="unitValue" min="0" step="0.01" value="${l.unitValue ?? ""}" placeholder="0"></td>
      <td class="payroll-catalog-cell-num" data-label="% Recargo"><input type="number" class="payroll-inline-input" data-labor-field="surchargePct" min="0" max="500" step="0.1" value="${l.surchargePct ?? ""}" placeholder="0"></td>
      <td class="payroll-catalog-cell-actions" data-label="Acciones">
        <div class="payroll-labor-actions">
          <button type="button" class="button button-secondary payroll-save-labor-btn" data-payroll-save-labor="${escapeHtml(l.id)}">Guardar</button>
          <button type="button" class="admin-edit-btn" data-payroll-edit-labor="${escapeHtml(l.id)}" aria-label="Editar labor ${escapeHtml(l.name)}">Editar</button>
          <button type="button" class="admin-delete-btn" data-payroll-delete-labor="${escapeHtml(l.id)}" aria-label="Eliminar labor ${escapeHtml(l.name)}">Eliminar</button>
        </div>
      </td>
    </tr>
  `).join("");
}

function setDialogError(elementId, message) {
  const el = document.getElementById(elementId);
  if (!el) return;
  if (message) {
    el.textContent = message;
    el.hidden = false;
  } else {
    el.textContent = "";
    el.hidden = true;
  }
}

function openPayrollCreateLaborDialog() {
  const dialog = document.getElementById("payroll-labor-dialog");
  const form = document.getElementById("payroll-labor-form");
  if (!dialog || !form) return;
  payrollState.editingLaborId = null;
  form.reset();
  const stepEl = document.getElementById("payroll-labor-dialog-step");
  const titleEl = document.getElementById("payroll-labor-dialog-title");
  const descEl = document.getElementById("payroll-labor-dialog-description");
  const submitBtn = document.getElementById("payroll-labor-submit");
  const codeInput = document.getElementById("payroll-labor-code");
  const processInput = document.getElementById("payroll-labor-process");
  if (stepEl) stepEl.textContent = "TARIFAS Y CÓDIGOS · NUEVA LABOR";
  if (titleEl) titleEl.textContent = "Nueva labor";
  if (descEl) {
    descEl.textContent = "Agrega una labor al catálogo de tu finca. Los campos de tarifa y código externo son opcionales.";
  }
  if (submitBtn) submitBtn.textContent = "Crear labor";
  if (codeInput) codeInput.readOnly = false;
  if (processInput) processInput.value = "Personalizadas";
  setDialogError("payroll-labor-error", "");
  dialog.showModal();
  codeInput?.focus();
}

function openPayrollEditLaborDialog(laborId, sourceRow = null) {
  const dialog = document.getElementById("payroll-labor-dialog");
  const form = document.getElementById("payroll-labor-form");
  const labor = payrollState.catalogLabors.find((item) => item.id === laborId);
  if (!dialog || !form || !labor) return;

  payrollState.editingLaborId = labor.id;
  form.reset();
  const farm = state.currentUser?.farm || "tu finca";
  const stepEl = document.getElementById("payroll-labor-dialog-step");
  const titleEl = document.getElementById("payroll-labor-dialog-title");
  const descEl = document.getElementById("payroll-labor-dialog-description");
  const submitBtn = document.getElementById("payroll-labor-submit");
  const codeInput = document.getElementById("payroll-labor-code");
  const nameInput = document.getElementById("payroll-labor-name");
  const unitInput = document.getElementById("payroll-labor-unit");
  const sectionInput = document.getElementById("payroll-labor-section");
  const processInput = document.getElementById("payroll-labor-process");
  const extCodeInput = document.getElementById("payroll-labor-ext-code");
  const unitValInput = document.getElementById("payroll-labor-unit-value");
  const surchargeInput = document.getElementById("payroll-labor-surcharge");

  if (stepEl) stepEl.textContent = "TARIFAS Y CÓDIGOS · EDITAR LABOR";
  if (titleEl) titleEl.textContent = "Editar labor";
  if (descEl) {
    descEl.textContent = `Modifica los datos y tarifas de esta labor. Los cambios aplican únicamente al catálogo de ${farm}.`;
  }
  if (submitBtn) submitBtn.textContent = "Guardar cambios";

  if (codeInput) {
    codeInput.value = labor.id || "";
    codeInput.readOnly = true;
  }
  if (nameInput) nameInput.value = labor.name || "";
  if (unitInput) unitInput.value = labor.unit || "";
  if (sectionInput) sectionInput.value = labor.coordinatorType ? labor.coordinatorType : "AMBAS";
  if (processInput) processInput.value = labor.process || "Personalizadas";

  const rowExtInput = sourceRow?.querySelector('[data-labor-field="externalCode"]');
  const rowUnitValInput = sourceRow?.querySelector('[data-labor-field="unitValue"]');
  const rowSurchargeInput = sourceRow?.querySelector('[data-labor-field="surchargePct"]');
  const externalCode = rowExtInput ? rowExtInput.value : (labor.externalCode || "");
  const unitValue = rowUnitValInput ? rowUnitValInput.value : (labor.unitValue ?? "");
  const surchargePct = rowSurchargeInput ? rowSurchargeInput.value : (labor.surchargePct ?? "");

  if (extCodeInput) extCodeInput.value = externalCode;
  if (unitValInput) unitValInput.value = unitValue === null || unitValue === undefined ? "" : String(unitValue);
  if (surchargeInput) surchargeInput.value = surchargePct === null || surchargePct === undefined ? "" : String(surchargePct);

  setDialogError("payroll-labor-error", "");
  dialog.showModal();
  nameInput?.focus();
}

function openPayrollDeleteLaborDialog(laborId) {
  const dialog = document.getElementById("payroll-delete-labor-dialog");
  const labor = payrollState.catalogLabors.find((item) => item.id === laborId);
  if (!dialog || !labor) return;

  payrollState.pendingDeleteLabor = labor;
  const farm = state.currentUser?.farm || "tu finca";
  const summaryEl = document.getElementById("payroll-delete-labor-summary");
  const noteEl = document.getElementById("payroll-delete-labor-note");
  const confirmBtn = document.getElementById("payroll-delete-labor-confirm");

  if (summaryEl) {
    summaryEl.textContent = `Labor: ${labor.name} (${labor.id}) · ${labor.coordinatorType || "Sin sección"} · ${labor.unit}`;
  }

  const reportCount = Number(labor.associatedReportsCount) || 0;
  let noteText = "";
  let confirmLabel = "Eliminar labor";
  if (labor.inActiveWorkday) {
    noteText = `Atención: esta labor está asignada en una jornada actualmente en curso (En jornada) en ${farm} y no podrá eliminarse hasta que se cierre dicha jornada.`;
  } else if (reportCount > 0) {
    noteText = `Esta labor tiene ${reportCount} ${reportCount === 1 ? "reporte asociado" : "reportes asociados"} en ${farm}. Se desactivará (borrado lógico) para nuevos reportes, preservando el historial y los cálculos de nómina.`;
    confirmLabel = "Desactivar labor";
  } else if (labor.hasGlobal) {
    noteText = `Esta labor pertenece al catálogo base del sistema. Se desactivará únicamente para ${farm} sin afectar otras fincas.`;
    confirmLabel = "Desactivar labor";
  } else {
    noteText = `Esta labor exclusiva de ${farm} no tiene reportes asociados y se eliminará definitivamente del catálogo. Esta acción no se puede deshacer.`;
    confirmLabel = "Eliminar definitivamente";
  }

  if (noteEl) {
    noteEl.textContent = noteText;
    noteEl.classList.toggle("is-warn", Boolean(labor.inActiveWorkday || reportCount > 0 || labor.hasGlobal));
  }
  if (confirmBtn) {
    confirmBtn.disabled = false;
    confirmBtn.textContent = confirmLabel;
  }
  setDialogError("payroll-delete-labor-error", "");
  dialog.showModal();
}

function validatePayrollLaborForm(form, { editingCode = null } = {}) {
  const values = new FormData(form);
  const code = editingCode
    ? String(editingCode).trim().toLowerCase()
    : String(values.get("code") || "").trim().toLowerCase();
  const name = String(values.get("name") || "").trim();
  const unit = String(values.get("unit") || "").trim();
  const coordinatorType = String(values.get("coordinatorType") || "").trim();
  const process = String(values.get("process") || "").trim() || "Personalizadas";
  const externalCode = String(values.get("externalCode") || "").trim();
  const unitValueRaw = String(values.get("unitValue") ?? "").trim();
  const surchargeRaw = String(values.get("surchargePct") ?? "").trim();

  if (!editingCode) {
    if (!code) {
      return { error: "El código de la labor es obligatorio.", fieldId: "payroll-labor-code" };
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(code)) {
      return {
        error: "El código debe iniciar con letra o número y solo puede contener letras, números, guiones o guion bajo.",
        fieldId: "payroll-labor-code"
      };
    }
    if (payrollState.catalogLabors.some((item) => item.id.toLowerCase() === code)) {
      return {
        error: `El código de labor "${code}" ya está registrado en el catálogo de tu finca.`,
        fieldId: "payroll-labor-code"
      };
    }
  }
  if (!name || name.length > 120) {
    return { error: "El nombre de la labor es obligatorio (máximo 120 caracteres).", fieldId: "payroll-labor-name" };
  }
  if (!unit) {
    return { error: "Debes seleccionar una unidad de medida.", fieldId: "payroll-labor-unit" };
  }
  if (!["Campo", "Empacadora", "AMBAS"].includes(coordinatorType)) {
    return { error: "Debes seleccionar la sección (Campo, Empacadora o Ambas).", fieldId: "payroll-labor-section" };
  }
  const normalizedName = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if ((code === "embolse" || normalizedName === "embolse") && coordinatorType !== "Campo") {
    return { error: 'La labor "Embolse" pertenece exclusivamente a la sección Campo.', fieldId: "payroll-labor-section" };
  }
  if (process.length > 80) {
    return { error: "El proceso no puede superar 80 caracteres.", fieldId: "payroll-labor-process" };
  }
  if (externalCode.length > 30) {
    return { error: "El código externo no puede superar 30 caracteres.", fieldId: "payroll-labor-ext-code" };
  }
  if (unitValueRaw !== "") {
    const num = Number(unitValueRaw);
    if (!Number.isFinite(num) || num < 0) {
      return { error: "El valor por unidad debe ser un número mayor o igual a 0.", fieldId: "payroll-labor-unit-value" };
    }
  }
  if (surchargeRaw !== "") {
    const num = Number(surchargeRaw);
    if (!Number.isFinite(num) || num < 0 || num > 500) {
      return { error: "El porcentaje de recargo debe estar entre 0 y 500.", fieldId: "payroll-labor-surcharge" };
    }
  }

  return {
    payload: {
      ...(editingCode ? {} : { code }),
      name,
      unit,
      coordinatorType: coordinatorType === "AMBAS" ? null : coordinatorType,
      process,
      externalCode,
      unitValue: unitValueRaw === "" ? null : Number(unitValueRaw),
      surchargePct: surchargeRaw === "" ? null : Number(surchargeRaw)
    }
  };
}

function syncConsolidatedDateInputs() {
  const select = document.getElementById("payroll-consolidated-period");
  const startInput = document.getElementById("payroll-consolidated-start");
  const endInput = document.getElementById("payroll-consolidated-end");
  const periodId = payrollState.selectedPeriodId || select?.value || "";
  const period = payrollState.periods.find((p) => p.id === periodId) || null;

  if (period) {
    if (startInput) {
      startInput.value = period.startDate;
      startInput.disabled = true;
      startInput.title = "Fechas definidas por el período seleccionado";
    }
    if (endInput) {
      endInput.value = period.endDate;
      endInput.disabled = true;
      endInput.title = "Fechas definidas por el período seleccionado";
    }
  } else {
    if (startInput) {
      startInput.disabled = false;
      startInput.removeAttribute("title");
      if (!startInput.value) startInput.value = localDateString(-14);
    }
    if (endInput) {
      endInput.disabled = false;
      endInput.removeAttribute("title");
      if (!endInput.value) endInput.value = localDateString(0);
    }
  }
}

function renderPayrollPeriods() {
  const list = document.getElementById("payroll-periods-list");
  const select = document.getElementById("payroll-consolidated-period");
  const countBadge = document.getElementById("payroll-periods-count");
  const summaryHint = document.getElementById("payroll-periods-summary-hint");

  const validSelected = payrollState.periods.some((p) => p.id === payrollState.selectedPeriodId)
    ? payrollState.selectedPeriodId
    : "";
  if (validSelected !== payrollState.selectedPeriodId) {
    payrollState.selectedPeriodId = validSelected;
    if (!validSelected && payrollState.consolidated?.period) {
      payrollState.consolidated = null;
    }
  }

  if (countBadge) {
    countBadge.textContent = String(payrollState.periods.length);
  }

  const selectedPeriod = payrollState.periods.find((p) => p.id === payrollState.selectedPeriodId) || null;
  if (summaryHint) {
    if (selectedPeriod) {
      summaryHint.textContent = `Seleccionado: Período ${selectedPeriod.periodCode} (${selectedPeriod.startDate} al ${selectedPeriod.endDate})`;
    } else if (payrollState.periods.length > 0) {
      summaryHint.textContent = "Selecciona un período para ver su consolidado o gestionar su estado";
    } else {
      summaryHint.textContent = "Crea un período arriba para organizar tus consolidados";
    }
  }

  if (select) {
    select.innerHTML = '<option value="">Rango de fechas libre</option>' + payrollState.periods.map((p) => (
      `<option value="${escapeHtml(p.id)}">${escapeHtml(p.periodCode)} (${escapeHtml(p.startDate)} a ${escapeHtml(p.endDate)}) · ${escapeHtml(p.status)}</option>`
    )).join("");
    select.value = payrollState.selectedPeriodId;
  }
  syncConsolidatedDateInputs();

  if (!list) return;
  if (payrollState.periods.length === 0) {
    list.innerHTML = '<p class="admin-empty">No hay períodos creados aún.</p>';
    return;
  }
  list.innerHTML = payrollState.periods.map((p) => {
    const isSelected = p.id === payrollState.selectedPeriodId;
    return `
    <article class="admin-list-card${isSelected ? " is-selected" : ""}">
      <div class="admin-list-card-head">
        <div class="admin-list-card-info">
          <strong>Período ${escapeHtml(p.periodCode)}</strong>
          <span>${escapeHtml(p.startDate)} al ${escapeHtml(p.endDate)}</span>
        </div>
        <div class="admin-card-actions">
          <button type="button" class="admin-edit-btn payroll-preview-period-btn${isSelected ? " is-active" : ""}" data-period-preview="${escapeHtml(p.id)}">${isSelected ? "Viendo consolidado" : "Ver vista previa"}</button>
          ${p.status === "ABIERTO"
            ? `<button type="button" class="admin-edit-btn" data-period-close="${escapeHtml(p.id)}">Cerrar período</button>`
            : `<button type="button" class="admin-edit-btn" data-period-reopen="${escapeHtml(p.id)}">Reabrir</button>`}
          <button type="button" class="admin-delete-btn" data-period-delete="${escapeHtml(p.id)}">Eliminar</button>
        </div>
      </div>
      <div class="admin-list-meta">
        <span class="dash-chip ${p.status === "CERRADO" ? "is-sent" : "is-active"}">${escapeHtml(p.status)}</span>
        ${isSelected ? '<span class="admin-tag">Seleccionado</span>' : ""}
      </div>
    </article>
  `;
  }).join("");
}

function renderConsolidatedPreview() {
  const container = document.getElementById("payroll-consolidated-preview");
  if (!container) return;

  if (payrollState.consolidatedLoading) {
    container.innerHTML = '<div class="payroll-preview-loading">Cargando vista previa consolidada...</div>';
    return;
  }

  const data = payrollState.consolidated;
  if (!data) {
    const emptyMsg = payrollState.periods.length > 0
      ? 'Selecciona un período en el desplegable o define un rango de fechas y presiona "Vista previa".'
      : 'Selecciona un rango de fechas y presiona "Vista previa", o crea un período arriba.';
    container.innerHTML = `<p class="admin-empty">${emptyMsg}</p>`;
    return;
  }

  const s = data.summary || {
    reportsCount: 0,
    workersCount: 0,
    totalHours: 0,
    totalUnits: 0,
    totalAmount: 0,
    missingRatesCount: 0
  };
  const period = data.period || null;
  const activeSection = document.getElementById("payroll-consolidated-section")?.value || "";
  const titleText = period ? `Período ${period.periodCode}` : "Consolidado por rango libre";
  const metaParts = [`${data.startDate} al ${data.endDate}`];
  if (data.farm) metaParts.push(`Finca ${data.farm}`);
  if (activeSection) metaParts.push(`Sección: ${activeSection}`);
  if (period?.closedAt) {
    const closedLabel = formatShortDateTime(period.closedAt);
    if (closedLabel) metaParts.push(`Cerrado: ${closedLabel}`);
  }

  const statusTag = period
    ? `<span class="dash-chip ${period.status === "CERRADO" ? "is-sent" : "is-active"}">${escapeHtml(period.status)}</span>`
    : '<span class="admin-tag">Rango libre</span>';
  const missingRatesTag = s.missingRatesCount > 0
    ? `<span class="admin-tag is-warn">${s.missingRatesCount} ${s.missingRatesCount === 1 ? "tarea sin tarifa" : "tareas sin tarifa"}</span>`
    : "";

  const workers = Array.isArray(data.workers) ? data.workers : [];
  const labors = Array.isArray(data.labors) ? data.labors : [];

  const tablesHtml = s.reportsCount === 0
    ? '<p class="admin-empty">No hay reportes RDT enviados en este período para los filtros seleccionados.</p>'
    : `
      <h3 class="payroll-subtitle">Resumen por Trabajador <span class="admin-count">${workers.length}</span></h3>
      <div class="payroll-table-wrap payroll-summary-table-wrap">
        <table class="payroll-table payroll-summary-table">
          <thead><tr><th>Código</th><th>Trabajador</th><th>Días</th><th>Horas</th><th>Unidades</th><th>Ausencias</th><th>Total a Pagar</th></tr></thead>
          <tbody>
            ${workers.map((w) => `<tr>
              <td data-label="Código">${escapeHtml(w.workerCode)}</td>
              <td class="payroll-summary-cell-title" data-label="Trabajador">${escapeHtml(w.workerName)}</td>
              <td data-label="Días">${w.daysWorked}</td>
              <td data-label="Horas">${w.totalHours}</td>
              <td data-label="Unidades">${w.totalUnits}</td>
              <td data-label="Ausencias">${w.absences}</td>
              <td class="payroll-summary-cell-total" data-label="Total a Pagar"><strong>$${formatCurrency(w.totalAmount)}</strong></td>
            </tr>`).join("")}
          </tbody>
        </table>
      </div>
      ${labors.length > 0 ? `
        <h3 class="payroll-subtitle">Resumen por Labor <span class="admin-count">${labors.length}</span></h3>
        <div class="payroll-table-wrap payroll-summary-table-wrap">
          <table class="payroll-table payroll-summary-table">
            <thead><tr><th>Cód. Externo</th><th>Labor</th><th>Sección</th><th>Unidad</th><th>Unidades</th><th>Horas</th><th>Total</th></tr></thead>
            <tbody>
              ${labors.map((l) => `<tr>
                <td data-label="Cód. Externo">${escapeHtml(l.externalCode || "—")}</td>
                <td class="payroll-summary-cell-title" data-label="Labor"><strong>${escapeHtml(l.laborName)}</strong></td>
                <td data-label="Sección">${escapeHtml(l.section || "—")}</td>
                <td data-label="Unidad">${escapeHtml(l.unit || "—")}</td>
                <td data-label="Unidades">${l.totalUnits}</td>
                <td data-label="Horas">${l.totalHours}</td>
                <td class="payroll-summary-cell-total" data-label="Total"><strong>$${formatCurrency(l.totalAmount)}</strong></td>
              </tr>`).join("")}
            </tbody>
          </table>
        </div>
      ` : ""}
    `;

  container.innerHTML = `
    <div class="payroll-preview-header">
      <div class="payroll-preview-header-info">
        <strong>${escapeHtml(titleText)}</strong>
        <span>${escapeHtml(metaParts.join(" · "))}</span>
      </div>
      <div class="payroll-preview-header-tags">
        ${statusTag}
        ${missingRatesTag}
      </div>
    </div>
    <div class="dash-kpi-grid payroll-kpi-grid">
      <article class="dash-kpi-card"><div class="dash-kpi-head"><span>Reportes</span></div><strong class="dash-kpi-value">${s.reportsCount}</strong></article>
      <article class="dash-kpi-card"><div class="dash-kpi-head"><span>Trabajadores</span></div><strong class="dash-kpi-value">${s.workersCount}</strong></article>
      <article class="dash-kpi-card"><div class="dash-kpi-head"><span>Total Horas</span></div><strong class="dash-kpi-value">${s.totalHours}</strong></article>
      <article class="dash-kpi-card"><div class="dash-kpi-head"><span>Total Unidades</span></div><strong class="dash-kpi-value">${s.totalUnits}</strong></article>
      <article class="dash-kpi-card payroll-kpi-total"><div class="dash-kpi-head"><span>Total Nómina</span></div><strong class="dash-kpi-value">$${formatCurrency(s.totalAmount)}</strong></article>
    </div>
    ${tablesHtml}
  `;
}

function buildConsolidatedParams() {
  const periodId = payrollState.selectedPeriodId || document.getElementById("payroll-consolidated-period")?.value || "";
  const startDate = document.getElementById("payroll-consolidated-start")?.value || "";
  const endDate = document.getElementById("payroll-consolidated-end")?.value || "";
  const coordinatorType = document.getElementById("payroll-consolidated-section")?.value || "";
  const params = new URLSearchParams();
  if (periodId) params.set("periodId", periodId);
  else {
    if (startDate) params.set("startDate", startDate);
    if (endDate) params.set("endDate", endDate);
  }
  if (coordinatorType) params.set("coordinatorType", coordinatorType);
  return params;
}

async function loadConsolidatedPreview({ scrollToPreview = false } = {}) {
  const seq = ++consolidatedRequestSeq;
  payrollState.consolidatedLoading = true;
  renderConsolidatedPreview();
  try {
    const params = buildConsolidatedParams();
    const data = await apiRequest(`/api/payroll/consolidated?${params.toString()}`);
    if (seq !== consolidatedRequestSeq) return;
    payrollState.consolidated = data;
    payrollState.consolidatedLoading = false;
    renderConsolidatedPreview();
    if (scrollToPreview) {
      document.getElementById("payroll-consolidated-preview")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  } catch (err) {
    if (seq !== consolidatedRequestSeq) return;
    payrollState.consolidatedLoading = false;
    renderConsolidatedPreview();
    showToast(err.message, "error");
  }
}

export async function loadPayrollData() {
  const startDate = document.getElementById("payroll-filter-start")?.value || "";
  const endDate = document.getElementById("payroll-filter-end")?.value || "";
  const coordinatorType = document.getElementById("payroll-filter-section")?.value || "";
  const payrollStatus = document.getElementById("payroll-filter-status")?.value || "";

  const params = new URLSearchParams();
  if (startDate) params.set("startDate", startDate);
  if (endDate) params.set("endDate", endDate);
  if (coordinatorType) params.set("coordinatorType", coordinatorType);
  if (payrollStatus) params.set("payrollStatus", payrollStatus);

  const [reportsRes, catalogRes, periodsRes] = await Promise.all([
    apiRequest(`/api/payroll/reports?${params.toString()}`),
    apiRequest("/api/payroll/catalog"),
    apiRequest("/api/payroll/periods")
  ]);

  payrollState.reports = reportsRes.reports || [];
  payrollState.daySections = reportsRes.daySections || {};
  payrollState.catalogLabors = catalogRes.labors || [];
  payrollState.farmSettings = catalogRes.farmSettings || { externalCode: "", documentCode: 19 };
  payrollState.periods = periodsRes.periods || [];

  const farm = state.currentUser?.farm || "";
  const company = companyByFarm[farm] || "";
  const eyebrow = document.getElementById("payroll-eyebrow");
  const title = document.getElementById("payroll-title");
  if (eyebrow) eyebrow.textContent = `NÓMINA DE FINCA${company ? ` · ${company.toUpperCase()}` : ""}`;
  if (title) title.textContent = `Almacenista · ${farm}`;

  renderPayrollReportsList();
  renderPayrollCatalog();
  renderPayrollPeriods();
  if (payrollState.selectedPeriodId) {
    await loadConsolidatedPreview();
  } else {
    renderConsolidatedPreview();
  }
}

async function openPayrollReportDialog(reportId) {
  const data = await apiRequest(`/api/payroll/reports/${encodeURIComponent(reportId)}`);
  payrollState.activeReport = data.report;
  const dialog = document.getElementById("payroll-report-dialog");
  document.getElementById("payroll-dialog-title").textContent = `RDT ${data.report.date} · ${data.report.coordinatorType}`;
  document.getElementById("payroll-dialog-subtitle").textContent = `${data.report.farm} · Coordinador: ${data.report.coordinator}`;
  document.getElementById("payroll-dialog-period-code").value = data.report.periodCode || "";
  document.getElementById("payroll-dialog-status").value = data.report.payrollStatus || "REVISADO";

  const tbody = document.getElementById("payroll-dialog-details-tbody");
  const laborMap = new Map((data.labors || []).map((l) => [l.id, l]));
  tbody.innerHTML = (data.report.details || []).map((d) => {
    const cat = laborMap.get(d.laborId) || {};
    const extCode = d.externalLaborCode || cat.externalCode || "";
    const unitVal = d.unitValue ?? cat.unitValue ?? "";
    const surcharge = d.surchargePct ?? cat.surchargePct ?? "";
    const detailLocation = String(d.location || "").trim();
    return `<tr data-detail-id="${escapeHtml(String(d.id))}">
      <td class="payroll-cell-worker" data-label="Trabajador"><strong>${escapeHtml(d.workerName)}</strong><br><small>${escapeHtml(d.workerCode)}</small></td>
      <td class="payroll-cell-labor" data-label="Labor / Lote">${escapeHtml(cat.name || d.laborId)}${detailLocation ? `<br><small>${escapeHtml(detailLocation)}</small>` : ""}</td>
      <td class="payroll-cell-num" data-label="Unidades"><input type="number" class="payroll-inline-input" data-field="quantity" min="0" step="0.01" value="${d.quantity ?? 0}"></td>
      <td class="payroll-cell-num" data-label="Horas"><input type="number" class="payroll-inline-input" data-field="hours" min="0" max="24" step="0.5" value="${d.hours ?? ""}"></td>
      <td class="payroll-cell-full" data-label="Novedad">
        <select class="payroll-inline-input" data-field="novelty">
          <option value="NINGUNA"${d.novelty === "NINGUNA" ? " selected" : ""}>Ninguna</option>
          <option value="TARDE"${d.novelty === "TARDE" ? " selected" : ""}>Tarde</option>
          <option value="AUSENCIA"${d.novelty === "AUSENCIA" ? " selected" : ""}>Ausencia</option>
          <option value="INCAPACIDAD"${d.novelty === "INCAPACIDAD" ? " selected" : ""}>Incapacidad</option>
          <option value="PERMISO"${d.novelty === "PERMISO" ? " selected" : ""}>Permiso</option>
        </select>
      </td>
      <td class="payroll-cell-full" data-label="Cód. Labor"><input type="text" class="payroll-inline-input" data-field="externalLaborCode" maxlength="30" value="${escapeHtml(extCode)}"></td>
      <td class="payroll-cell-num" data-label="Valor Unit."><input type="number" class="payroll-inline-input" data-field="unitValue" min="0" step="0.01" value="${unitVal}"></td>
      <td class="payroll-cell-num" data-label="% Rec."><input type="number" class="payroll-inline-input" data-field="surchargePct" min="0" max="500" step="0.1" value="${surcharge}"></td>
      <td class="payroll-cell-full" data-label="Observación"><input type="text" class="payroll-inline-input" data-field="observation" maxlength="250" value="${escapeHtml(d.observation || "")}"></td>
    </tr>`;
  }).join("");

  dialog.showModal();
}

export function initPayrollView() {
  const startInput = document.getElementById("payroll-consolidated-start");
  const endInput = document.getElementById("payroll-consolidated-end");
  if (startInput && !startInput.value) startInput.value = localDateString(-14);
  if (endInput && !endInput.value) endInput.value = localDateString(0);

  document.querySelectorAll("[data-payroll-tab]").forEach((tab) => {
    tab.addEventListener("click", () => setPayrollTab(tab.dataset.payrollTab));
  });

  document.getElementById("payroll-refresh")?.addEventListener("click", () => {
    loadPayrollData().then(() => showToast("Nómina actualizada.")).catch((err) => showToast(err.message, "error"));
  });

  const yearSelect = document.getElementById("payroll-filter-year");
  const weekSelect = document.getElementById("payroll-filter-week");
  const filterStartInput = document.getElementById("payroll-filter-start");
  const filterEndInput = document.getElementById("payroll-filter-end");
  if (yearSelect) {
    const currentYear = new Date().getFullYear();
    populatePayrollYearSelect(yearSelect, currentYear);
    populatePayrollWeekSelect(weekSelect, currentYear, { emptyLabel: "Todas" });
  }

  const periodForm = document.getElementById("payroll-period-form");
  if (periodForm) {
    periodForm.reset();
    resetPayrollPeriodWeekSelectors();
  }
  const filtersBox = document.getElementById("payroll-filters-box");
  const filtersToggle = document.getElementById("payroll-filters-toggle");
  filtersToggle?.addEventListener("click", () => {
    if (!filtersBox) return;
    const isOpen = filtersBox.classList.toggle("is-open");
    filtersToggle.setAttribute("aria-expanded", String(isOpen));
  });

  function applyWeekFilter() {
    const week = Number(weekSelect?.value || 0);
    const year = Number(yearSelect?.value || new Date().getFullYear());
    if (week >= 1 && filterStartInput && filterEndInput) {
      const { startDate, endDate } = getIsoWeekDateRange(year, week);
      filterStartInput.value = startDate;
      filterEndInput.value = endDate;
    } else if (!week && filterStartInput && filterEndInput) {
      filterStartInput.value = "";
      filterEndInput.value = "";
    }
    updatePayrollFiltersSummary();
    loadPayrollData().catch((err) => showToast(err.message, "error"));
  }

  weekSelect?.addEventListener("change", applyWeekFilter);
  yearSelect?.addEventListener("change", () => {
    const year = Number(yearSelect.value || new Date().getFullYear());
    const prevWeek = weekSelect?.value || "";
    populatePayrollWeekSelect(weekSelect, year, { selectedWeek: prevWeek, emptyLabel: "Todas" });
    updatePayrollFiltersSummary();
    if (weekSelect?.value) applyWeekFilter();
  });

  ["payroll-filter-start", "payroll-filter-end"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => {
      if (weekSelect) weekSelect.value = "";
      updatePayrollFiltersSummary();
      loadPayrollData().catch((err) => showToast(err.message, "error"));
    });
  });

  ["payroll-filter-section", "payroll-filter-status"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => {
      updatePayrollFiltersSummary();
      loadPayrollData().catch((err) => showToast(err.message, "error"));
    });
  });

  updatePayrollFiltersSummary();

  document.getElementById("payroll-farm-settings-save")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const extInput = document.getElementById("payroll-farm-ext-code");
    const docInput = document.getElementById("payroll-farm-doc-code");
    const externalCode = String(extInput?.value || "").trim();
    const rawDoc = String(docInput?.value ?? "").trim();
    const documentCode = rawDoc === "" ? 19 : Number(rawDoc);

    if (externalCode.length > 20) {
      showToast("El código externo de la finca no puede superar 20 caracteres.", "error");
      extInput?.focus();
      return;
    }
    if (!Number.isInteger(documentCode) || documentCode < 1 || documentCode > 999999) {
      showToast("El código de documento debe ser un entero entre 1 y 999999.", "error");
      docInput?.focus();
      return;
    }

    button.disabled = true;
    try {
      const res = await apiRequest("/api/payroll/farm-settings", {
        method: "PUT",
        body: JSON.stringify({ externalCode, documentCode })
      });
      payrollState.farmSettings = res.farmSettings || { externalCode, documentCode };
      if (extInput) extInput.value = payrollState.farmSettings.externalCode || "";
      if (docInput) docInput.value = String(payrollState.farmSettings.documentCode || 19);
      showToast("Configuración de finca guardada.");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("payroll-catalog-search")?.addEventListener("input", renderPayrollCatalog);

  document.getElementById("payroll-create-labor-btn")?.addEventListener("click", openPayrollCreateLaborDialog);

  const laborDialog = document.getElementById("payroll-labor-dialog");
  document.querySelectorAll("[data-payroll-labor-close]").forEach((btn) => {
    btn.addEventListener("click", () => laborDialog?.close());
  });
  laborDialog?.addEventListener("click", (event) => {
    if (event.target === laborDialog) laborDialog.close();
  });
  laborDialog?.addEventListener("close", () => {
    payrollState.editingLaborId = null;
    const codeInput = document.getElementById("payroll-labor-code");
    if (codeInput) codeInput.readOnly = false;
    document.getElementById("payroll-labor-form")?.reset();
    setDialogError("payroll-labor-error", "");
  });

  document.getElementById("payroll-labor-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = document.getElementById("payroll-labor-submit");
    const editingCode = payrollState.editingLaborId;
    const validation = validatePayrollLaborForm(form, { editingCode });
    if (validation.error) {
      setDialogError("payroll-labor-error", validation.error);
      if (validation.fieldId) document.getElementById(validation.fieldId)?.focus();
      return;
    }
    setDialogError("payroll-labor-error", "");
    if (submitBtn) submitBtn.disabled = true;
    try {
      if (editingCode) {
        await apiRequest(`/api/payroll/labors/${encodeURIComponent(editingCode)}`, {
          method: "PUT",
          body: JSON.stringify(validation.payload)
        });
        laborDialog?.close();
        showToast("Labor actualizada en el catálogo de la finca.");
      } else {
        await apiRequest("/api/payroll/labors", {
          method: "POST",
          body: JSON.stringify(validation.payload)
        });
        laborDialog?.close();
        showToast("Labor creada en el catálogo de la finca.");
      }
      await loadPayrollData();
    } catch (err) {
      setDialogError("payroll-labor-error", err.message);
      showToast(err.message, "error");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  const deleteLaborDialog = document.getElementById("payroll-delete-labor-dialog");
  document.querySelectorAll("[data-payroll-delete-close]").forEach((btn) => {
    btn.addEventListener("click", () => deleteLaborDialog?.close());
  });
  deleteLaborDialog?.addEventListener("click", (event) => {
    if (event.target === deleteLaborDialog) deleteLaborDialog.close();
  });
  deleteLaborDialog?.addEventListener("close", () => {
    payrollState.pendingDeleteLabor = null;
    setDialogError("payroll-delete-labor-error", "");
  });

  document.getElementById("payroll-delete-labor-confirm")?.addEventListener("click", async () => {
    const labor = payrollState.pendingDeleteLabor;
    if (!labor) return;
    const confirmBtn = document.getElementById("payroll-delete-labor-confirm");
    setDialogError("payroll-delete-labor-error", "");
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      const res = await apiRequest(`/api/payroll/labors/${encodeURIComponent(labor.id)}`, {
        method: "DELETE"
      });
      deleteLaborDialog?.close();
      showToast(res.message || "Labor eliminada del catálogo.");
      await loadPayrollData();
    } catch (err) {
      setDialogError("payroll-delete-labor-error", err.message);
      showToast(err.message, "error");
    } finally {
      if (confirmBtn) confirmBtn.disabled = false;
    }
  });

  document.getElementById("payroll-reports-list")?.addEventListener("click", (event) => {
    const exportReportBtn = event.target.closest("[data-payroll-export-report]");
    if (exportReportBtn && !exportReportBtn.disabled) {
      const reportId = exportReportBtn.dataset.payrollExportReport;
      const date = exportReportBtn.dataset.payrollExportDate || "";
      if (reportId) {
        downloadWorkbookFromApi(
          `/api/payroll/reports/${encodeURIComponent(reportId)}/export`,
          state.currentUser?.farm || "RDT",
          date,
          exportReportBtn,
          "No se pudo exportar el reporte de nómina."
        );
      }
      return;
    }
    const exportDayBtn = event.target.closest("[data-payroll-export-day]");
    if (exportDayBtn && !exportDayBtn.disabled) {
      const date = exportDayBtn.dataset.payrollExportDay;
      if (date) {
        downloadWorkbookFromApi(
          `/api/payroll/reports/export-day?date=${encodeURIComponent(date)}`,
          state.currentUser?.farm || "RDT",
          date,
          exportDayBtn,
          "No se pudo exportar el RDT del día."
        );
      }
      return;
    }
    const btn = event.target.closest("[data-payroll-review]");
    if (btn) {
      openPayrollReportDialog(btn.dataset.payrollReview).catch((err) => showToast(err.message, "error"));
    }
  });

  document.getElementById("payroll-catalog-tbody")?.addEventListener("click", async (event) => {
    const editBtn = event.target.closest("[data-payroll-edit-labor]");
    if (editBtn) {
      openPayrollEditLaborDialog(editBtn.dataset.payrollEditLabor, editBtn.closest("tr"));
      return;
    }
    const deleteBtn = event.target.closest("[data-payroll-delete-labor]");
    if (deleteBtn) {
      openPayrollDeleteLaborDialog(deleteBtn.dataset.payrollDeleteLabor);
      return;
    }
    const btn = event.target.closest("[data-payroll-save-labor]");
    if (!btn) return;
    const code = btn.dataset.payrollSaveLabor;
    const row = btn.closest("tr");
    const externalCode = row.querySelector('[data-labor-field="externalCode"]').value;
    const unitValue = row.querySelector('[data-labor-field="unitValue"]').value;
    const surchargePct = row.querySelector('[data-labor-field="surchargePct"]').value;
    try {
      await apiRequest(`/api/payroll/labors/${encodeURIComponent(code)}`, {
        method: "PUT",
        body: JSON.stringify({ externalCode, unitValue, surchargePct })
      });
      showToast("Tarifa y código guardados.");
      await loadPayrollData();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  function selectConsolidatedPeriod(periodId, { scrollToPreview = false } = {}) {
    const normalizedId = periodId || "";
    payrollState.selectedPeriodId = normalizedId;
    const select = document.getElementById("payroll-consolidated-period");
    if (select && select.value !== normalizedId) {
      select.value = normalizedId;
    }
    renderPayrollPeriods();
    if (normalizedId) {
      loadConsolidatedPreview({ scrollToPreview });
    } else {
      consolidatedRequestSeq += 1;
      payrollState.consolidatedLoading = false;
      payrollState.consolidated = null;
      renderConsolidatedPreview();
    }
  }

  const periodYearSelect = document.getElementById("payroll-period-year");
  const periodWeekSelect = document.getElementById("payroll-period-week");
  const periodStartInput = document.getElementById("payroll-period-start");
  const periodEndInput = document.getElementById("payroll-period-end");

  resetPayrollPeriodWeekSelectors();

  function applyPeriodWeekSelection() {
    const week = Number(periodWeekSelect?.value || 0);
    const year = Number(periodYearSelect?.value || new Date().getFullYear());
    if (week >= 1 && periodStartInput && periodEndInput) {
      const { startDate, endDate } = getIsoWeekDateRange(year, week);
      periodStartInput.value = startDate;
      periodEndInput.value = endDate;
    }
  }

  periodWeekSelect?.addEventListener("change", applyPeriodWeekSelection);
  periodYearSelect?.addEventListener("change", () => {
    const year = Number(periodYearSelect.value || new Date().getFullYear());
    const prevWeek = periodWeekSelect?.value || "";
    populatePayrollWeekSelect(periodWeekSelect, year, {
      selectedWeek: prevWeek,
      emptyLabel: "Personalizado"
    });
    if (periodWeekSelect?.value) {
      applyPeriodWeekSelection();
    }
  });

  [periodStartInput, periodEndInput].forEach((input) => {
    const clearPeriodWeek = () => {
      if (periodWeekSelect && periodWeekSelect.value) {
        periodWeekSelect.value = "";
      }
    };
    input?.addEventListener("input", clearPeriodWeek);
    input?.addEventListener("change", clearPeriodWeek);
  });

  document.getElementById("payroll-period-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await apiRequest("/api/payroll/periods", {
        method: "POST",
        body: JSON.stringify({
          periodCode: document.getElementById("payroll-period-code").value,
          startDate: document.getElementById("payroll-period-start").value,
          endDate: document.getElementById("payroll-period-end").value
        })
      });
      event.target.reset();
      resetPayrollPeriodWeekSelectors();
      const dropdown = document.getElementById("payroll-periods-dropdown");
      if (dropdown) dropdown.open = true;
      showToast("Período creado.");
      await loadPayrollData();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("payroll-periods-list")?.addEventListener("click", async (event) => {
    const previewBtn = event.target.closest("[data-period-preview]");
    const closeBtn = event.target.closest("[data-period-close]");
    const reopenBtn = event.target.closest("[data-period-reopen]");
    const deleteBtn = event.target.closest("[data-period-delete]");
    try {
      if (previewBtn) {
        selectConsolidatedPeriod(previewBtn.dataset.periodPreview, { scrollToPreview: true });
      } else if (closeBtn) {
        const periodId = closeBtn.dataset.periodClose;
        await apiRequest(`/api/payroll/periods/${encodeURIComponent(periodId)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "CERRADO" })
        });
        showToast("Período cerrado y reportes liquidados.");
        await loadPayrollData();
      } else if (reopenBtn) {
        const periodId = reopenBtn.dataset.periodReopen;
        await apiRequest(`/api/payroll/periods/${encodeURIComponent(periodId)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "ABIERTO" })
        });
        showToast("Período reabierto.");
        await loadPayrollData();
      } else if (deleteBtn) {
        const periodId = deleteBtn.dataset.periodDelete;
        if (!window.confirm("¿Seguro que deseas eliminar este período de nómina?")) return;
        await apiRequest(`/api/payroll/periods/${encodeURIComponent(periodId)}`, {
          method: "DELETE"
        });
        if (payrollState.selectedPeriodId === periodId) {
          payrollState.selectedPeriodId = "";
          payrollState.consolidated = null;
        }
        showToast("Período eliminado.");
        await loadPayrollData();
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("payroll-consolidated-period")?.addEventListener("change", (event) => {
    selectConsolidatedPeriod(event.target.value);
  });

  document.getElementById("payroll-consolidated-section")?.addEventListener("change", () => {
    if (payrollState.selectedPeriodId || payrollState.consolidated) {
      loadConsolidatedPreview();
    }
  });

  document.getElementById("payroll-consolidated-preview-btn")?.addEventListener("click", () => {
    loadConsolidatedPreview();
  });

  document.getElementById("payroll-consolidated-export-btn")?.addEventListener("click", (event) => {
    const params = buildConsolidatedParams();
    const startDate = document.getElementById("payroll-consolidated-start")?.value || "";
    const endDate = document.getElementById("payroll-consolidated-end")?.value || "";
    const selectedPeriod = payrollState.periods.find((p) => p.id === payrollState.selectedPeriodId);
    const label = selectedPeriod?.periodCode || [startDate, endDate].filter(Boolean).join("_") || "consolidado";
    downloadWorkbookFromApi(
      `/api/payroll/consolidated/export?${params.toString()}`,
      state.currentUser?.farm || "RDT",
      label,
      event.currentTarget,
      "No se pudo exportar el consolidado de nómina."
    );
  });

  document.getElementById("payroll-dialog-details-tbody")?.addEventListener("change", (event) => {
    const noveltySelect = event.target.closest('[data-field="novelty"]');
    if (!noveltySelect) return;
    if (!ABSENCE_NOVELTIES.has(noveltySelect.value)) return;
    const row = noveltySelect.closest("tr");
    const qtyInput = row?.querySelector('[data-field="quantity"]');
    const hrsInput = row?.querySelector('[data-field="hours"]');
    if (qtyInput) qtyInput.value = "0";
    if (hrsInput) hrsInput.value = "0";
  });

  document.querySelectorAll("[data-payroll-dialog-close]").forEach((btn) => {
    btn.addEventListener("click", () => document.getElementById("payroll-report-dialog")?.close());
  });

  document.getElementById("payroll-report-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!payrollState.activeReport) return;
    const rows = Array.from(document.querySelectorAll("#payroll-dialog-details-tbody tr"));
    const details = [];
    for (const tr of rows) {
      const qtyInput = tr.querySelector('[data-field="quantity"]');
      const hrsInput = tr.querySelector('[data-field="hours"]');
      const noveltySelect = tr.querySelector('[data-field="novelty"]');
      const quantity = qtyInput.value;
      const hours = hrsInput.value;
      const novelty = noveltySelect.value;
      const numericQty = Number(quantity);
      if (!Number.isFinite(numericQty) || numericQty < 0) {
        showToast("La cantidad debe ser un número mayor o igual a 0.", "error");
        qtyInput.focus();
        return;
      }
      if (hours !== "") {
        const numericHours = Number(hours);
        if (!Number.isFinite(numericHours) || numericHours < 0 || numericHours > 24) {
          showToast("Las horas deben estar entre 0 y 24.", "error");
          hrsInput.focus();
          return;
        }
      }
      if (ABSENCE_NOVELTIES.has(novelty) && (numericQty !== 0 || (hours !== "" && Number(hours) !== 0))) {
        showToast("Un trabajador ausente debe tener cantidad 0 y horas en 0.", "error");
        if (numericQty !== 0) qtyInput.focus();
        else hrsInput.focus();
        return;
      }
      details.push({
        id: tr.dataset.detailId,
        quantity,
        hours,
        novelty,
        externalLaborCode: tr.querySelector('[data-field="externalLaborCode"]').value,
        unitValue: tr.querySelector('[data-field="unitValue"]').value,
        surchargePct: tr.querySelector('[data-field="surchargePct"]').value,
        observation: tr.querySelector('[data-field="observation"]')?.value
      });
    }
    try {
      await apiRequest(`/api/payroll/reports/${encodeURIComponent(payrollState.activeReport.id)}`, {
        method: "PUT",
        body: JSON.stringify({
          periodCode: document.getElementById("payroll-dialog-period-code").value,
          payrollStatus: document.getElementById("payroll-dialog-status").value,
          details
        })
      });
      document.getElementById("payroll-report-dialog").close();
      showToast("Reporte actualizado en nómina.");
      await loadPayrollData();
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}
