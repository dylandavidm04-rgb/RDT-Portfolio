/**
 * Gestión de Labores en el panel de Administración.
 */
import { filterAndSortLabors } from "../../labor-search.js";
import { adminData, getBaseLaborCode, getLaborCode, isFarmAdmin, state } from "../../state.js";
import { escapeHtml } from "../../utils.js";
import { renderAdminList } from "./shared.js";

export const laborEntity = {
  formName: "labor",

  renderList() {
    renderAdminList(
      "labors",
      adminData.labors,
      (item) => `${getLaborCode(item)} ${item.id} ${item.name} ${item.unit} ${item.process} ${item.coordinatorType || ""} ${item.farm || ""}`,
      (item) => {
        const extCode = getLaborCode(item);
        const codeLine = extCode
          ? `Cód. ${escapeHtml(extCode)} · ID ${escapeHtml(item.id)} · ${escapeHtml(item.unit)}`
          : `Código ${escapeHtml(item.id)} · ${escapeHtml(item.unit)}`;
        return `<article class="admin-list-card">
        <div class="admin-list-card-head">
          <div class="admin-list-card-info">
            <strong>${escapeHtml(item.name)}</strong>
            <span>${codeLine}</span>
          </div>
          <div class="admin-card-actions">
            <button type="button" class="admin-edit-btn" data-admin-edit="labor" data-id="${escapeHtml(item.id)}" data-farm="${escapeHtml(item.farm || "")}" aria-label="Editar labor ${escapeHtml(item.name)}">Editar</button>
            <button type="button" class="admin-delete-btn" data-admin-delete="labor" data-id="${escapeHtml(item.id)}" data-farm="${escapeHtml(item.farm || "")}" data-name="${escapeHtml(item.name)}" aria-label="Eliminar labor ${escapeHtml(item.name)}">Eliminar</button>
          </div>
        </div>
        <div class="admin-list-meta">
          ${item.coordinatorType ? `<span class="admin-tag">${escapeHtml(item.coordinatorType)}</span>` : '<span class="admin-tag">Ambas secciones</span>'}
          ${item.isCustom ? `<span class="admin-tag">Exclusiva ${escapeHtml(item.farm || "finca")}</span>` : ""}
        </div>
        <small>${escapeHtml(item.process || "Personalizadas")}</small>
      </article>`;
      },
      (item) => state.adminLaborSectionFilter === "ALL" || !item.coordinatorType || item.coordinatorType === state.adminLaborSectionFilter,
      {
        filterAndSort: (items, query) => filterAndSortLabors(items, query, {
          includeProcess: true,
          includeSection: true,
          includeFarm: true,
          fallbackCodeLookup: getBaseLaborCode
        })
      }
    );
  },

  getDialogMeta(isEdit) {
    return isEdit
      ? ["Editar · Labor", "Editar labor", "Modifica nombre, unidad, sección (Campo, Empacadora o Ambas) o proceso."]
      : ["Paso 3 · Labor", "Nueva labor", "Agrega una labor al catálogo disponible para los coordinadores."];
  },

  getEditState(item) {
    return { type: "labor", id: item.id, farm: item.farm || null };
  },

  findItem(dataset) {
    const laborFarm = dataset.farm || null;
    return adminData.labors.find((l) => l.id === dataset.id && (l.farm || null) === laborFarm);
  },

  populateDialog(dialog, item, isEdit) {
    const form = dialog.querySelector('[data-admin-form="labor"]');
    const codeInput = form.querySelector('[name="code"]');
    const extCodeInput = form.querySelector('[name="externalCode"]');
    codeInput.readOnly = isEdit;
    if (isEdit) {
      codeInput.value = item.id || "";
      if (extCodeInput) extCodeInput.value = item.externalCode || "";
      form.querySelector('[name="name"]').value = item.name || "";
      form.querySelector('[name="unit"]').value = item.unit || "";
      form.querySelector('[name="coordinatorType"]').value = item.coordinatorType || "AMBAS";
      form.querySelector('[name="process"]').value = item.process || "Personalizadas";
    } else {
      if (extCodeInput) extCodeInput.value = "";
      form.querySelector('[name="process"]').value = "Personalizadas";
    }
  },

  getDeleteConfig(dataset, farmQuery) {
    const id = dataset.id;
    const name = dataset.name || "";
    if (!id) return null;
    const itemFarm = dataset.farm || "";
    const effectiveLaborFarmQuery = !isFarmAdmin()
      ? (itemFarm ? `?farm=${encodeURIComponent(itemFarm)}` : farmQuery)
      : "";
    return {
      confirmMsg: `¿Deseas eliminar la labor ${name} (${id})${itemFarm ? ` de ${itemFarm}` : ""}? Esta acción no se puede deshacer.`,
      path: `/api/admin/labors/${encodeURIComponent(id)}${effectiveLaborFarmQuery}`,
      successMsg: "Labor eliminada del catálogo."
    };
  },

  buildSubmitRequest(form) {
    const values = new FormData(form);
    const isEdit = state.adminEditState?.type === "labor" && Boolean(state.adminEditState.id);
    const scopedFarm = isFarmAdmin()
      ? state.currentUser.farm
      : ((isEdit && state.adminEditState.farm) ? state.adminEditState.farm : (state.adminSelectedFarmFilter || undefined));
    const rawCoordType = String(values.get("coordinatorType") || "").trim();
    const payload = {
      code: values.get("code"),
      externalCode: String(values.get("externalCode") || "").trim(),
      name: values.get("name"),
      unit: values.get("unit"),
      coordinatorType: rawCoordType === "AMBAS" ? null : rawCoordType,
      process: values.get("process") || "Personalizadas",
      ...(scopedFarm ? { farm: scopedFarm } : {})
    };
    return {
      path: isEdit ? `/api/admin/labors/${encodeURIComponent(state.adminEditState.id)}` : "/api/admin/labors",
      method: isEdit ? "PUT" : "POST",
      payload,
      successMessage: isEdit ? "Labor actualizada correctamente." : "Labor agregada al catálogo."
    };
  }
};
