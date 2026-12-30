/**
 * Coordinador de la vista de Administración: pestañas, carga de datos y despacho CRUD.
 */
import { apiRequest } from "../api-client.js";
import { adminData, isFarmAdmin, setFarmsCatalog, state, syncFarmSelectElements } from "../state.js";
import { showToast } from "../utils.js";
import {
  buildDashboardQuery,
  exportAdminReport,
  loadAdminDashboard,
  renderAdminDashboard,
  viewAdminReport
} from "./admin-dashboard.js";
import { almacenistaEntity } from "./admin/almacenistas.js";
import { coordinatorEntity } from "./admin/coordinators.js";
import { farmAdminEntity } from "./admin/farm-admins.js";
import { farmEntity } from "./admin/farms.js";
import { laborEntity } from "./admin/labors.js";
import { renderAssignableWorkers, setPasswordVisibility, submitAdminForm } from "./admin/shared.js";
import { workerEntity } from "./admin/workers.js";

const ENTITY_HANDLERS = {
  farm: farmEntity,
  "farm-admin": farmAdminEntity,
  almacenista: almacenistaEntity,
  coordinator: coordinatorEntity,
  worker: workerEntity,
  labor: laborEntity
};

export function setAdminTab(tabName) {
  document.querySelectorAll("[data-admin-tab]").forEach((tab) => {
    const active = tab.dataset.adminTab === tabName;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("[data-admin-panel]").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.adminPanel === tabName);
  });
}

export function syncAdminFilterButtons() {
  document.querySelectorAll("[data-dash-status]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.dashStatus === state.dashStatusFilter);
  });
  document.querySelectorAll("[data-dash-section]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.dashSection === state.dashSectionFilter);
  });
  document.querySelectorAll("[data-dash-range]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.dashRange) === state.dashDaysRange);
  });
  document.querySelectorAll("[data-admin-coord-section]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.adminCoordSection === state.adminCoordSectionFilter);
  });
  document.querySelectorAll("[data-admin-labor-section]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.adminLaborSection === state.adminLaborSectionFilter);
  });
}

export function renderAdminLists() {
  const counts = [
    ["coordinators", adminData.coordinators, "coordinadores"],
    ["workers", adminData.workers, "operativos"],
    ["labors", adminData.labors, "labores"]
  ];
  for (const [key, items, label] of counts) {
    const counter = document.getElementById(`admin-${key}-count`);
    counter.textContent = items.length;
    counter.setAttribute("aria-label", `${items.length} ${label}`);
    const tabBadge = document.getElementById(`admin-tab-${key}-count`);
    if (tabBadge) tabBadge.textContent = String(items.length);
  }
  for (const handler of Object.values(ENTITY_HANDLERS)) {
    handler.renderList();
  }
}

export async function loadAdminData() {
  const farmFilter = !isFarmAdmin() && state.adminSelectedFarmFilter
    ? `?farm=${encodeURIComponent(state.adminSelectedFarmFilter)}`
    : "";
  const requests = [
    apiRequest(`/api/admin/dashboard${buildDashboardQuery()}`),
    apiRequest(`/api/admin/coordinators${farmFilter}`),
    apiRequest(`/api/admin/workers${farmFilter}`),
    apiRequest(`/api/admin/labors${farmFilter}`),
    apiRequest(`/api/admin/almacenistas${farmFilter}`),
    apiRequest("/api/admin/farms")
  ];
  if (!isFarmAdmin()) {
    requests.push(apiRequest(`/api/admin/farm-admins${farmFilter}`));
  }
  const [dashboard, coordinators, workers, labors, almacenistasResult, farmsResult, farmAdminsResult] = await Promise.all(requests);
  if (farmsResult?.farms) {
    setFarmsCatalog(farmsResult.farms);
    syncFarmSelectElements();
  }
  adminData.dashboard = dashboard;
  adminData.coordinators = coordinators.coordinators;
  adminData.workers = workers.workers;
  if (isFarmAdmin() || !state.adminSelectedFarmFilter) {
    adminData.allWorkers = workers.workers;
  }
  adminData.labors = labors.labors;
  adminData.almacenistas = almacenistasResult ? (almacenistasResult.almacenistas || []) : [];
  adminData.occupiedAlmacenistaFarms = almacenistasResult ? (almacenistasResult.occupiedFarms || []) : [];
  adminData.farmAdmins = farmAdminsResult ? (farmAdminsResult.farmAdmins || []) : [];
  adminData.occupiedFarms = farmAdminsResult ? (farmAdminsResult.occupiedFarms || []) : [];
  renderAdminDashboard();
  renderAdminLists();
}

export function openAdminDialog(type, item = null) {
  const handler = ENTITY_HANDLERS[type];
  if (!handler) return;
  const dialog = document.getElementById("admin-dialog");
  const isEdit = Boolean(item);
  state.adminEditState = isEdit ? handler.getEditState(item) : null;

  dialog.classList.remove("admin-dialog-coordinator", "admin-dialog-worker", "admin-dialog-labor", "admin-dialog-farm-admin", "admin-dialog-almacenista", "admin-dialog-farm");
  dialog.classList.add(`admin-dialog-${type}`);
  const [step, title, description] = handler.getDialogMeta(isEdit);
  document.getElementById("admin-dialog-step").textContent = step;
  document.getElementById("admin-dialog-title").textContent = title;
  document.getElementById("admin-dialog-description").textContent = description;

  dialog.querySelectorAll("[data-admin-form]").forEach((form) => {
    form.hidden = form.dataset.adminForm !== type;
    form.reset();
    const error = form.querySelector(".admin-form-error");
    error.hidden = true;
    error.textContent = "";
  });
  state.assignedWorkerKeys.clear();

  handler.populateDialog(dialog, item, isEdit);
  dialog.showModal();
  dialog.querySelector(`[data-admin-form="${type}"] input:not([readonly]), [data-admin-form="${type}"] select:not(:disabled)`)?.focus();
}

export function initAdminView() {
  const adminDialog = document.getElementById("admin-dialog");
  adminDialog?.addEventListener("close", () => {
    document.querySelectorAll("[data-admin-form]").forEach((form) => form.reset());
    adminDialog.querySelectorAll('[name="password"]').forEach((input) => setPasswordVisibility(input, false));
    state.assignedWorkerKeys.clear();
    state.adminEditState = null;
  });

  adminDialog?.addEventListener("click", (event) => {
    const toggleBtn = event.target.closest("[data-password-toggle]");
    if (!toggleBtn) return;
    const input = document.getElementById(toggleBtn.dataset.passwordToggle);
    if (!input) return;
    setPasswordVisibility(input, input.type === "password");
    input.focus();
  });

  document.querySelectorAll("[data-admin-search]").forEach((input) => {
    input.addEventListener("input", renderAdminLists);
  });

  document.getElementById("admin-refresh")?.addEventListener("click", async () => {
    try {
      await loadAdminData();
      showToast("Información actualizada.");
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.getElementById("admin-farm-filter")?.addEventListener("change", async (event) => {
    const nextFarm = event.target.value;
    state.adminSelectedFarmFilter = nextFarm;
    state.adminCoordFarmFilter = nextFarm;
    state.adminWorkerFarmFilter = nextFarm;
    const coordFarmSelect = document.getElementById("admin-coordinators-farm-filter");
    const workerFarmSelect = document.getElementById("admin-workers-farm-filter");
    if (coordFarmSelect) coordFarmSelect.value = nextFarm;
    if (workerFarmSelect) workerFarmSelect.value = nextFarm;
    try {
      await loadAdminData();
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.querySelectorAll("[data-admin-panel-farm-filter]").forEach((select) => {
    select.addEventListener("change", async (event) => {
      const target = event.currentTarget.dataset.adminPanelFarmFilter;
      const nextFarm = event.currentTarget.value;
      if (target === "coordinators") state.adminCoordFarmFilter = nextFarm;
      if (target === "workers") state.adminWorkerFarmFilter = nextFarm;
      if (state.adminSelectedFarmFilter && state.adminSelectedFarmFilter !== nextFarm) {
        state.adminSelectedFarmFilter = "";
        const globalFarmSelect = document.getElementById("admin-farm-filter");
        if (globalFarmSelect) globalFarmSelect.value = "";
        try {
          await loadAdminData();
        } catch (error) {
          showToast(error.message, "error");
        }
        return;
      }
      renderAdminLists();
    });
  });

  document.getElementById("admin-view")?.addEventListener("click", async (event) => {
    const gotoBtn = event.target.closest("[data-dash-goto]");
    if (gotoBtn) {
      setAdminTab(gotoBtn.dataset.dashGoto);
      return;
    }

    const statusBtn = event.target.closest("[data-dash-status]");
    if (statusBtn) {
      state.dashStatusFilter = statusBtn.dataset.dashStatus;
      syncAdminFilterButtons();
      renderAdminDashboard();
      loadAdminDashboard().catch(() => null);
      return;
    }

    const sectionBtn = event.target.closest("[data-dash-section]");
    if (sectionBtn) {
      state.dashSectionFilter = sectionBtn.dataset.dashSection;
      syncAdminFilterButtons();
      renderAdminDashboard();
      loadAdminDashboard().catch(() => null);
      return;
    }

    const rangeBtn = event.target.closest("[data-dash-range]");
    if (rangeBtn) {
      const nextDays = Number(rangeBtn.dataset.dashRange);
      if (nextDays && nextDays !== state.dashDaysRange) {
        state.dashDaysRange = nextDays;
        syncAdminFilterButtons();
        loadAdminDashboard().catch((error) => showToast(error.message, "error"));
      }
      return;
    }

    const coordSectionBtn = event.target.closest("[data-admin-coord-section]");
    if (coordSectionBtn) {
      state.adminCoordSectionFilter = coordSectionBtn.dataset.adminCoordSection;
      syncAdminFilterButtons();
      renderAdminLists();
      return;
    }

    const laborSectionBtn = event.target.closest("[data-admin-labor-section]");
    if (laborSectionBtn) {
      state.adminLaborSectionFilter = laborSectionBtn.dataset.adminLaborSection;
      syncAdminFilterButtons();
      renderAdminLists();
      return;
    }

    const viewBtn = event.target.closest("[data-dash-view]");
    if (viewBtn) {
      await viewAdminReport(viewBtn.dataset.dashView, viewBtn);
      return;
    }

    const exportBtn = event.target.closest("[data-dash-export]");
    if (exportBtn) {
      await exportAdminReport(exportBtn.dataset.dashExport, exportBtn.dataset.farm, exportBtn.dataset.date, exportBtn);
      return;
    }

    const editBtn = event.target.closest("[data-admin-edit]");
    if (editBtn) {
      const type = editBtn.dataset.adminEdit;
      const handler = ENTITY_HANDLERS[type];
      const item = handler?.findItem(editBtn.dataset);
      if (item) openAdminDialog(type, item);
      return;
    }

    const deleteBtn = event.target.closest("[data-admin-delete]");
    if (!deleteBtn) return;
    const type = deleteBtn.dataset.adminDelete;
    const handler = ENTITY_HANDLERS[type];
    if (!handler) return;

    const farmQuery = !isFarmAdmin() && state.adminSelectedFarmFilter
      ? `?farm=${encodeURIComponent(state.adminSelectedFarmFilter)}`
      : "";
    const deleteConfig = handler.getDeleteConfig(deleteBtn.dataset, farmQuery);
    if (!deleteConfig || !window.confirm(deleteConfig.confirmMsg)) return;

    deleteBtn.disabled = true;
    try {
      const result = await apiRequest(deleteConfig.path, { method: "DELETE" });
      const message = typeof deleteConfig.formatSuccessToast === "function"
        ? deleteConfig.formatSuccessToast(result)
        : deleteConfig.successMsg;
      showToast(message);
      await loadAdminData();
    } catch (error) {
      console.error("No se pudo eliminar el registro de administración.", error);
      showToast(error.message, "error");
      deleteBtn.disabled = false;
    }
  });

  document.querySelectorAll("[data-admin-tab]").forEach((button) => {
    button.addEventListener("click", () => setAdminTab(button.dataset.adminTab));
  });
  document.querySelectorAll("[data-admin-create]").forEach((button) => {
    button.addEventListener("click", () => openAdminDialog(button.dataset.adminCreate));
  });
  document.querySelectorAll("[data-admin-close]").forEach((button) => {
    button.addEventListener("click", () => document.getElementById("admin-dialog").close());
  });
  const reportDialog = document.getElementById("admin-report-dialog");
  document.querySelectorAll("[data-admin-report-close]").forEach((button) => {
    button.addEventListener("click", () => reportDialog?.close());
  });
  reportDialog?.addEventListener("click", (event) => {
    if (event.target === reportDialog) reportDialog.close();
  });
  document.getElementById("admin-report-export-btn")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    if (!btn.dataset.reportId) return;
    await exportAdminReport(btn.dataset.reportId, btn.dataset.farm, btn.dataset.date, btn);
  });
  document.getElementById("admin-farm-options")?.addEventListener("change", renderAssignableWorkers);
  document.getElementById("admin-worker-checklist")?.addEventListener("change", (event) => {
    const input = event.target.closest("[data-admin-worker-key]");
    if (!input) return;
    if (input.checked) state.assignedWorkerKeys.add(input.dataset.adminWorkerKey);
    else state.assignedWorkerKeys.delete(input.dataset.adminWorkerKey);
  });
  document.querySelectorAll("[data-admin-type]").forEach((button) => {
    button.addEventListener("click", () => {
      state.adminType = button.dataset.adminType;
      document.querySelectorAll("[data-admin-type]").forEach((option) => {
        const active = option.dataset.adminType === state.adminType;
        option.classList.toggle("active", active);
        option.setAttribute("aria-pressed", String(active));
      });
    });
  });

  for (const [type, handler] of Object.entries(ENTITY_HANDLERS)) {
    document.getElementById(`admin-${type}-form`)?.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const req = handler.buildSubmitRequest(form);
      if (!req) return;
      submitAdminForm(form, req.path, req.payload, req.successMessage, req.method, loadAdminData);
    });
  }
}
