/**
 * Gestión de Almacenistas (1 por finca) en el panel de Administración.
 */
import { FARMS, adminData, companyByFarm, isFarmAdmin, state } from "../../state.js";
import { escapeHtml } from "../../utils.js";
import { configurePasswordField, renderAdminList, setAdminFormError } from "./shared.js";

export const almacenistaEntity = {
  formName: "almacenista",

  renderList() {
    const count = adminData.almacenistas.length;
    const counter = document.getElementById("admin-almacenistas-count");
    if (counter) {
      counter.textContent = count;
      counter.setAttribute("aria-label", `${count} almacenistas`);
    }
    const tabBadge = document.getElementById("admin-tab-almacenistas-count");
    if (tabBadge) tabBadge.textContent = String(count);

    const statusStrip = document.getElementById("admin-almacenistas-status");
    if (statusStrip) {
      const visibleFarms = isFarmAdmin() && state.currentUser?.farm ? [state.currentUser.farm] : FARMS;
      const occupiedMap = new Map((adminData.occupiedAlmacenistaFarms || []).map((entry) => [entry.farm, entry]));
      statusStrip.innerHTML = visibleFarms.map((farm) => {
        const occupant = occupiedMap.get(farm);
        return occupant
          ? `<div class="admin-farm-status-pill is-occupied"><strong>${escapeHtml(farm)}</strong><span>@${escapeHtml(occupant.username)}</span></div>`
          : `<div class="admin-farm-status-pill is-available"><strong>${escapeHtml(farm)}</strong><span>Disponible</span></div>`;
      }).join("");
    }

    renderAdminList(
      "almacenistas",
      adminData.almacenistas,
      (item) => `${item.name} ${item.username} ${item.farm} ${companyByFarm[item.farm] || ""}`,
      (item) => `<article class="admin-list-card">
        <div class="admin-list-card-head">
          <div class="admin-list-card-info">
            <strong>${escapeHtml(item.name)}</strong>
            <span>@${escapeHtml(item.username)} · Almacenista de Nómina</span>
          </div>
          <div class="admin-card-actions">
            <button type="button" class="admin-edit-btn" data-admin-edit="almacenista" data-id="${escapeHtml(item.id)}" aria-label="Editar almacenista ${escapeHtml(item.name)}">Editar</button>
            <button type="button" class="admin-delete-btn" data-admin-delete="almacenista" data-id="${escapeHtml(item.id)}" data-farm="${escapeHtml(item.farm)}" data-name="${escapeHtml(item.name)}" aria-label="Eliminar almacenista ${escapeHtml(item.name)}">Eliminar</button>
          </div>
        </div>
        <div class="admin-list-meta">
          <span class="admin-tag">${escapeHtml(item.farm)}</span>
          ${companyByFarm[item.farm] ? `<span class="admin-tag">${escapeHtml(companyByFarm[item.farm])}</span>` : ""}
        </div>
      </article>`
    );
  },

  getDialogMeta(isEdit) {
    return isEdit
      ? ["Editar · Almacenista", "Editar almacenista de finca", "Actualiza los datos de acceso del almacenista (máximo 1 por finca)."]
      : ["Nómina · 1 por finca", "Nuevo almacenista de finca", "Asigna la finca para este almacenista encargado de organizar la nómina y tarifas."];
  },

  getEditState(item) {
    return { type: "almacenista", id: item.id };
  },

  findItem(dataset) {
    return adminData.almacenistas.find((item) => item.id === dataset.id);
  },

  populateDialog(dialog, item, isEdit) {
    const form = dialog.querySelector('[data-admin-form="almacenista"]');
    const farmSelect = form.querySelector('[name="farm"]');
    const passwordInput = form.querySelector('[name="password"]');
    const passwordRequiredMark = document.getElementById("admin-almacenista-password-required");
    const passwordHint = document.getElementById("admin-almacenista-password-hint");
    const submitBtn = document.getElementById("admin-almacenista-submit");
    const occupiedMap = new Map((adminData.occupiedAlmacenistaFarms || []).map((entry) => [entry.farm, entry]));
    const allowedFarms = isFarmAdmin() && state.currentUser?.farm ? [state.currentUser.farm] : FARMS;
    const availableFarms = [];

    const options = isFarmAdmin() ? [] : [new Option("Selecciona una finca", "")];
    for (const farm of allowedFarms) {
      const occupant = occupiedMap.get(farm);
      const occupiedByOther = Boolean(occupant && occupant.id !== item?.id);
      const opt = new Option(
        occupiedByOther ? `${farm} (Asignada a ${occupant.name})` : farm,
        farm
      );
      opt.disabled = occupiedByOther;
      if (!occupiedByOther) availableFarms.push(farm);
      options.push(opt);
    }
    farmSelect.replaceChildren(...options);
    configurePasswordField(passwordInput, passwordRequiredMark, passwordHint, isEdit);

    if (isEdit) {
      form.querySelector('[name="name"]').value = item.name || "";
      form.querySelector('[name="username"]').value = item.username || "";
      farmSelect.value = item.farm || "";
      if (submitBtn) {
        submitBtn.textContent = "Guardar cambios";
        submitBtn.disabled = false;
      }
      return;
    }

    if (availableFarms.length === 1) {
      farmSelect.value = availableFarms[0];
    } else if (state.adminSelectedFarmFilter && availableFarms.includes(state.adminSelectedFarmFilter)) {
      farmSelect.value = state.adminSelectedFarmFilter;
    }
    if (submitBtn) {
      submitBtn.textContent = "Guardar almacenista";
      submitBtn.disabled = availableFarms.length === 0;
    }
    if (availableFarms.length === 0) {
      setAdminFormError(
        form,
        isFarmAdmin()
          ? `La finca ${state.currentUser?.farm || ""} ya tiene un almacenista asignado. Edítalo o elimínalo primero.`
          : "Todas las fincas ya tienen un almacenista asignado."
      );
    }
  },

  getDeleteConfig(dataset) {
    const id = dataset.id;
    const farm = dataset.farm || "";
    const name = dataset.name || "";
    if (!id) return null;
    return {
      confirmMsg: `¿Deseas eliminar al almacenista ${name} de la finca ${farm}? La finca quedará libre para asignar otro almacenista.`,
      path: `/api/admin/almacenistas/${encodeURIComponent(id)}`,
      successMsg: "Almacenista eliminado. La finca quedó libre para asignar otro."
    };
  },

  buildSubmitRequest(form) {
    const values = new FormData(form);
    const isEdit = state.adminEditState?.type === "almacenista" && Boolean(state.adminEditState.id);
    const farm = String(values.get("farm") || "").trim();
    const occupant = (adminData.occupiedAlmacenistaFarms || []).find((entry) => entry.farm === farm);
    if (occupant && occupant.id !== state.adminEditState?.id) {
      setAdminFormError(form, `La finca ${farm} ya tiene un almacenista asignado (${occupant.name}).`);
      return null;
    }
    const payload = {
      name: values.get("name"),
      username: values.get("username"),
      farm
    };
    const password = values.get("password");
    if (password || !isEdit) payload.password = password;
    return {
      path: isEdit ? `/api/admin/almacenistas/${encodeURIComponent(state.adminEditState.id)}` : "/api/admin/almacenistas",
      method: isEdit ? "PUT" : "POST",
      payload,
      successMessage: isEdit ? "Almacenista actualizado correctamente." : "Almacenista creado correctamente."
    };
  }
};
