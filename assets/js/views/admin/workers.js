/**
 * Gestión de Operativos (padrón por finca) en el panel de Administración.
 */
import { FARMS, adminData, isFarmAdmin, state } from "../../state.js";
import { escapeHtml } from "../../utils.js";
import { renderAdminList } from "./shared.js";

export const workerEntity = {
  formName: "worker",

  renderList() {
    const farmFilter = !isFarmAdmin() ? state.adminWorkerFarmFilter : "";
    const count = renderAdminList(
      "workers",
      adminData.workers,
      (item) => `${item.code} ${item.name} ${item.farm}`,
      (item) => `<article class="admin-list-card">
        <div class="admin-list-card-head">
          <div class="admin-list-card-info">
            <strong>${escapeHtml(item.name)}</strong>
            <span>Código ${escapeHtml(item.code)}</span>
          </div>
          <div class="admin-card-actions">
            <button type="button" class="admin-edit-btn" data-admin-edit="worker" data-farm="${escapeHtml(item.farm)}" data-code="${escapeHtml(item.code)}" aria-label="Editar operativo ${escapeHtml(item.name)}">Editar</button>
            <button type="button" class="admin-delete-btn" data-admin-delete="worker" data-farm="${escapeHtml(item.farm)}" data-code="${escapeHtml(item.code)}" data-name="${escapeHtml(item.name)}" aria-label="Eliminar operativo ${escapeHtml(item.name)}">Eliminar</button>
          </div>
        </div>
        <div class="admin-list-meta"><span class="admin-tag">${escapeHtml(item.farm)}</span></div>
      </article>`,
      (item) => !farmFilter || item.farm === farmFilter
    );
    const counter = document.getElementById("admin-workers-count");
    if (counter) {
      counter.textContent = String(count);
      counter.setAttribute("aria-label", `${count} operativos`);
    }
  },

  getDialogMeta(isEdit) {
    return isEdit
      ? ["Editar · Operativo", "Editar operativo", "Modifica código o nombre del operativo en el padrón de su finca."]
      : ["Paso 2 · Operativo", "Nuevo operativo", "Agrega un trabajador al padrón de una finca."];
  },

  getEditState(item) {
    return { type: "worker", farm: item.farm, code: item.code };
  },

  findItem(dataset) {
    return adminData.workers.find((w) => w.farm === dataset.farm && w.code === dataset.code);
  },

  populateDialog(dialog, item, isEdit) {
    const form = dialog.querySelector('[data-admin-form="worker"]');
    const farmSelect = form.querySelector('[name="farm"]');
    const farmAdmin = isFarmAdmin();
    const defaultFarm = FARMS.find((farm) => farm === "Tábano") || FARMS[0] || "";
    const targetFarm = isEdit
      ? item.farm
      : (farmAdmin ? state.currentUser.farm : (state.adminWorkerFarmFilter || state.adminSelectedFarmFilter || defaultFarm));
    farmSelect.value = targetFarm;
    farmSelect.disabled = farmAdmin || isEdit;
    if (isEdit) {
      form.querySelector('[name="code"]').value = item.code || "";
      form.querySelector('[name="name"]').value = item.name || "";
    }
  },

  getDeleteConfig(dataset) {
    const farm = dataset.farm;
    const code = dataset.code;
    const name = dataset.name || "";
    if (!farm || !code) return null;
    return {
      confirmMsg: `¿Deseas eliminar al operativo ${name} (${code}) de ${farm}? Esta acción no se puede deshacer.`,
      path: `/api/admin/workers/${encodeURIComponent(farm)}/${encodeURIComponent(code)}`,
      successMsg: "Operativo eliminado del padrón."
    };
  },

  buildSubmitRequest(form) {
    const values = new FormData(form);
    const isEdit = state.adminEditState?.type === "worker"
      && Boolean(state.adminEditState.farm)
      && Boolean(state.adminEditState.code);
    const targetFarm = isEdit
      ? state.adminEditState.farm
      : (isFarmAdmin() ? state.currentUser.farm : (values.get("farm") || form.querySelector('[name="farm"]').value));
    return {
      path: isEdit
        ? `/api/admin/workers/${encodeURIComponent(state.adminEditState.farm)}/${encodeURIComponent(state.adminEditState.code)}`
        : "/api/admin/workers",
      method: isEdit ? "PUT" : "POST",
      payload: isEdit
        ? { code: values.get("code"), name: values.get("name") }
        : { farm: targetFarm, code: values.get("code"), name: values.get("name") },
      successMessage: isEdit ? "Operativo actualizado correctamente." : "Operativo agregado al padrón."
    };
  }
};
