/**
 * Gestión de Fincas en el panel de Administración General.
 */
import { adminData, isFarmAdmin, state } from "../../state.js";
import { escapeHtml } from "../../utils.js";
import { renderAdminList } from "./shared.js";

export const farmEntity = {
  formName: "farm",

  renderList() {
    if (isFarmAdmin()) return;
    const count = adminData.farms.length;
    const counter = document.getElementById("admin-farms-count");
    if (counter) {
      counter.textContent = count;
      counter.setAttribute("aria-label", `${count} fincas`);
    }
    const tabBadge = document.getElementById("admin-tab-farms-count");
    if (tabBadge) tabBadge.textContent = String(count);

    renderAdminList(
      "farms",
      adminData.farms,
      (item) => `${item.name} ${item.company || ""} ${item.externalCode || ""}`,
      (item) => `<article class="admin-list-card">
        <div class="admin-list-card-head">
          <div class="admin-list-card-info">
            <strong>${escapeHtml(item.name)}</strong>
            <span>${escapeHtml(item.company || "Sin sociedad")} · Cód. SMSolucion: ${escapeHtml(item.externalCode || "—")} · Doc: ${escapeHtml(String(item.documentCode || 19))}</span>
          </div>
          <div class="admin-card-actions">
            <button type="button" class="admin-edit-btn" data-admin-edit="farm" data-name="${escapeHtml(item.name)}" aria-label="Editar finca ${escapeHtml(item.name)}">Editar</button>
            <button type="button" class="admin-delete-btn" data-admin-delete="farm" data-name="${escapeHtml(item.name)}" aria-label="Eliminar finca ${escapeHtml(item.name)}">Eliminar</button>
          </div>
        </div>
      </article>`
    );
  },

  getDialogMeta(isEdit) {
    return isEdit
      ? ["Editar · Finca", "Editar finca", "Actualiza la sociedad, código SMSolucion y código de documento de la finca."]
      : ["Administración · Fincas", "Nueva finca", "Registra una nueva finca para habilitar administrativos, almacenistas, coordinadores y operativos."];
  },

  getEditState(item) {
    return { type: "farm", name: item.name };
  },

  findItem(dataset) {
    return adminData.farms.find((item) => item.name === dataset.name);
  },

  populateDialog(dialog, item, isEdit) {
    const form = dialog.querySelector('[data-admin-form="farm"]');
    const nameInput = form.querySelector('[name="name"]');
    const companyInput = form.querySelector('[name="company"]');
    const extInput = form.querySelector('[name="externalCode"]');
    const docInput = form.querySelector('[name="documentCode"]');
    const submitBtn = document.getElementById("admin-farm-submit");

    nameInput.readOnly = isEdit;
    if (isEdit) {
      nameInput.value = item.name || "";
      companyInput.value = item.company || "";
      extInput.value = item.externalCode || "";
      docInput.value = String(item.documentCode || 19);
      if (submitBtn) submitBtn.textContent = "Guardar cambios";
      return;
    }

    docInput.value = "19";
    if (submitBtn) submitBtn.textContent = "Guardar finca";
  },

  getDeleteConfig(dataset) {
    const name = dataset.name || "";
    if (!name) return null;
    return {
      confirmMsg: `¿Deseas eliminar la finca "${name}"? Solo se puede eliminar si no tiene usuarios, operativos, labores ni reportes asociados.`,
      path: `/api/admin/farms/${encodeURIComponent(name)}`,
      successMsg: `Finca "${name}" eliminada.`
    };
  },

  buildSubmitRequest(form) {
    const values = new FormData(form);
    const isEdit = state.adminEditState?.type === "farm" && Boolean(state.adminEditState.name);
    const payload = {
      name: String(values.get("name") || "").trim(),
      company: String(values.get("company") || "").trim(),
      externalCode: String(values.get("externalCode") || "").trim(),
      documentCode: values.get("documentCode")
    };
    return {
      path: isEdit ? `/api/admin/farms/${encodeURIComponent(state.adminEditState.name)}` : "/api/admin/farms",
      method: isEdit ? "PUT" : "POST",
      payload,
      successMessage: isEdit ? "Finca actualizada correctamente." : "Finca creada correctamente."
    };
  }
};
