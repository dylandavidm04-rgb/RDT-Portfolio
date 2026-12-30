/**
 * Gestión de Administrativos de Finca en el panel de Administración.
 */
import { FARMS, adminData, companyByFarm, isFarmAdmin, state } from "../../state.js";
import { escapeHtml } from "../../utils.js";
import { configurePasswordField, renderAdminList, setAdminFormError } from "./shared.js";

export const farmAdminEntity = {
  formName: "farm-admin",

  renderList() {
    if (isFarmAdmin()) return;
    const farmAdminCount = adminData.farmAdmins.length;
    const farmAdminCounter = document.getElementById("admin-farm-admins-count");
    if (farmAdminCounter) {
      farmAdminCounter.textContent = farmAdminCount;
      farmAdminCounter.setAttribute("aria-label", `${farmAdminCount} administrativos`);
    }
    const farmAdminTabBadge = document.getElementById("admin-tab-farm-admins-count");
    if (farmAdminTabBadge) farmAdminTabBadge.textContent = String(farmAdminCount);
    const statusStrip = document.getElementById("admin-farm-admins-status");
    if (statusStrip) {
      const occupiedMap = new Map((adminData.occupiedFarms || []).map((entry) => [entry.farm, entry]));
      statusStrip.innerHTML = FARMS.map((farm) => {
        const occupant = occupiedMap.get(farm);
        return occupant
          ? `<div class="admin-farm-status-pill is-occupied"><strong>${escapeHtml(farm)}</strong><span>@${escapeHtml(occupant.username)}</span></div>`
          : `<div class="admin-farm-status-pill is-available"><strong>${escapeHtml(farm)}</strong><span>Disponible</span></div>`;
      }).join("");
    }
    renderAdminList(
      "farm-admins",
      adminData.farmAdmins,
      (item) => `${item.name} ${item.username} ${item.farm} ${companyByFarm[item.farm] || ""}`,
      (item) => `<article class="admin-list-card">
        <div class="admin-list-card-head">
          <div class="admin-list-card-info">
            <strong>${escapeHtml(item.name)}</strong>
            <span>@${escapeHtml(item.username)} · Administrativo de Finca</span>
          </div>
          <div class="admin-card-actions">
            <button type="button" class="admin-edit-btn" data-admin-edit="farm-admin" data-id="${escapeHtml(item.id)}" aria-label="Editar administrativo ${escapeHtml(item.name)}">Editar</button>
            <button type="button" class="admin-delete-btn" data-admin-delete="farm-admin" data-id="${escapeHtml(item.id)}" data-farm="${escapeHtml(item.farm)}" data-name="${escapeHtml(item.name)}" aria-label="Eliminar administrativo ${escapeHtml(item.name)}">Eliminar</button>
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
      ? ["Editar · Administrativo", "Editar administrativo de finca", "Actualiza datos de acceso o reasigna una finca disponible (máximo 1 por finca)."]
      : ["Administración · 1 por finca", "Nuevo administrativo de finca", "Asigna obligatoriamente una finca disponible para este acceso administrativo."];
  },

  getEditState(item) {
    return { type: "farm-admin", id: item.id };
  },

  findItem(dataset) {
    return adminData.farmAdmins.find((fa) => fa.id === dataset.id);
  },

  populateDialog(dialog, item, isEdit) {
    const form = dialog.querySelector('[data-admin-form="farm-admin"]');
    const farmSelect = form.querySelector('[name="farm"]');
    const passwordInput = form.querySelector('[name="password"]');
    const passwordRequiredMark = document.getElementById("admin-farm-admin-password-required");
    const passwordHint = document.getElementById("admin-farm-admin-password-hint");
    const submitBtn = document.getElementById("admin-farm-admin-submit");
    const occupiedMap = new Map((adminData.occupiedFarms || []).map((entry) => [entry.farm, entry]));
    const availableFarms = [];

    const options = [new Option("Selecciona una finca", "")];
    for (const farm of FARMS) {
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
      submitBtn.textContent = "Guardar administrativo";
      submitBtn.disabled = availableFarms.length === 0;
    }
    if (availableFarms.length === 0) {
      setAdminFormError(
        form,
        "Todas las fincas ya tienen un administrativo asignado. Elimina o edita uno existente para liberar una finca."
      );
    }
  },

  getDeleteConfig(dataset) {
    const id = dataset.id;
    const farm = dataset.farm || "";
    const name = dataset.name || "";
    if (!id) return null;
    return {
      confirmMsg: `¿Deseas eliminar al administrativo ${name} de la finca ${farm}? La finca quedará libre para asignar otro administrativo, sin borrar sus coordinadores, operativos, labores ni reportes.`,
      path: `/api/admin/farm-admins/${encodeURIComponent(id)}`,
      successMsg: "Administrativo eliminado. La finca quedó libre para asignar otro."
    };
  },

  buildSubmitRequest(form) {
    const values = new FormData(form);
    const isEdit = state.adminEditState?.type === "farm-admin" && Boolean(state.adminEditState.id);
    const farm = String(values.get("farm") || "").trim();
    const occupant = (adminData.occupiedFarms || []).find((entry) => entry.farm === farm);
    if (occupant && occupant.id !== state.adminEditState?.id) {
      setAdminFormError(form, `La finca ${farm} ya tiene un administrativo asignado (${occupant.name}).`);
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
      path: isEdit ? `/api/admin/farm-admins/${encodeURIComponent(state.adminEditState.id)}` : "/api/admin/farm-admins",
      method: isEdit ? "PUT" : "POST",
      payload,
      successMessage: isEdit ? "Administrativo actualizado correctamente." : "Administrativo creado correctamente."
    };
  }
};
