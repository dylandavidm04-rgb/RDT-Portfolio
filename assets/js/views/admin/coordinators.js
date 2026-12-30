/**
 * Gestión de Coordinadores en el panel de Administración.
 */
import { apiRequest } from "../../api-client.js";
import { FARMS, adminData, isFarmAdmin, state } from "../../state.js";
import { escapeHtml } from "../../utils.js";
import {
  configurePasswordField,
  renderAdminList,
  renderAssignableWorkers,
  selectedCoordinatorFarms
} from "./shared.js";

export const coordinatorEntity = {
  formName: "coordinator",

  renderList() {
    const farmFilter = !isFarmAdmin() ? state.adminCoordFarmFilter : "";
    const count = renderAdminList(
      "coordinators",
      adminData.coordinators,
      (item) => [item.name, item.username, item.type, ...(item.farms || []), ...(item.workers || []).map((worker) => worker.name)].join(" "),
      (item) => `<article class="admin-list-card">
        <div class="admin-list-card-head">
          <div class="admin-list-card-info">
            <strong>${escapeHtml(item.name)}</strong>
            <span>@${escapeHtml(item.username)} · ${escapeHtml(item.type || "Campo")}</span>
          </div>
          <div class="admin-card-actions">
            <button type="button" class="admin-edit-btn" data-admin-edit="coordinator" data-id="${escapeHtml(item.id)}" aria-label="Editar coordinador ${escapeHtml(item.name)}">Editar</button>
            <button type="button" class="admin-delete-btn" data-admin-delete="coordinator" data-id="${escapeHtml(item.id)}" data-name="${escapeHtml(item.name)}" aria-label="Eliminar coordinador ${escapeHtml(item.name)}">Eliminar</button>
          </div>
        </div>
        <div class="admin-list-meta">${(item.farms || []).map((farm) => `<span class="admin-tag">${escapeHtml(farm)}</span>`).join("")}${item.isMultiFarm ? '<span class="admin-tag">Multifinca</span>' : ""}${item.activeReportsCount ? `<span class="admin-tag">${item.activeReportsCount} ${item.activeReportsCount === 1 ? "jornada activa" : "jornadas activas"}</span>` : ""}${item.sentReportsCount ? `<span class="admin-tag">${item.sentReportsCount} ${item.sentReportsCount === 1 ? "reporte enviado" : "reportes enviados"}</span>` : ""}</div>
        <small>${(item.workers || []).length} ${(item.workers || []).length === 1 ? "operativo asignado" : "operativos asignados"}</small>
      </article>`,
      (item) => (state.adminCoordSectionFilter === "ALL" || (item.type || "Campo") === state.adminCoordSectionFilter)
        && (!farmFilter || (item.farms || []).includes(farmFilter))
    );
    const counter = document.getElementById("admin-coordinators-count");
    if (counter) {
      counter.textContent = String(count);
      counter.setAttribute("aria-label", `${count} coordinadores`);
    }
  },

  getDialogMeta(isEdit) {
    return isEdit
      ? ["Editar · Coordinador", "Editar coordinador", "Actualiza datos, sección, contraseña opcional y operativos asignados."]
      : ["Paso 1 · Coordinador", "Nuevo coordinador", "Crea el acceso y asigna fincas y operativos."];
  },

  getEditState(item) {
    return { type: "coordinator", id: item.id };
  },

  findItem(dataset) {
    return adminData.coordinators.find((coord) => coord.id === dataset.id);
  },

  populateDialog(dialog, item, isEdit) {
    const form = dialog.querySelector('[data-admin-form="coordinator"]');
    const farmAdmin = isFarmAdmin();
    const lockedBadge = document.getElementById("admin-coord-farm-locked");
    const farmFieldset = document.getElementById("admin-farm-fieldset");
    const passwordInput = form.querySelector('[name="password"]');
    const passwordRequiredMark = document.getElementById("admin-password-required");
    const passwordHint = document.getElementById("admin-password-hint");
    const submitBtn = document.getElementById("admin-coord-submit");

    state.adminType = item?.type === "Empacadora" ? "Empacadora" : "Campo";
    document.querySelectorAll("[data-admin-type]").forEach((button) => {
      const active = button.dataset.adminType === state.adminType;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });

    if (farmAdmin) {
      lockedBadge.textContent = `Finca asignada: ${state.currentUser.farm}`;
      lockedBadge.hidden = false;
      farmFieldset.hidden = true;
    } else {
      lockedBadge.hidden = true;
      farmFieldset.hidden = false;
      const selectedFarms = new Set(item?.farms || []);
      document.getElementById("admin-farm-options").innerHTML = FARMS
        .map((farm) => `<label class="admin-check-option"><input type="checkbox" value="${escapeHtml(farm)}"${selectedFarms.has(farm) ? " checked" : ""}><span>${escapeHtml(farm)}</span></label>`)
        .join("");
    }

    if (!farmAdmin && state.adminSelectedFarmFilter) {
      apiRequest("/api/admin/workers")
        .then((res) => {
          adminData.allWorkers = res.workers || [];
          renderAssignableWorkers();
        })
        .catch(() => null);
    }

    configurePasswordField(passwordInput, passwordRequiredMark, passwordHint, isEdit);

    if (isEdit) {
      form.querySelector('[name="name"]').value = item.name || "";
      form.querySelector('[name="username"]').value = item.username || "";
      if (submitBtn) submitBtn.textContent = "Guardar cambios";
      for (const worker of item.workers || []) {
        state.assignedWorkerKeys.add(`${worker.farm}::${worker.code}`);
      }
      renderAssignableWorkers();
      return;
    }

    if (submitBtn) submitBtn.textContent = "Guardar coordinador";
    if (farmAdmin) {
      renderAssignableWorkers();
    } else {
      document.getElementById("admin-worker-checklist").innerHTML = "<p>Selecciona una finca para ver sus operativos.</p>";
    }
  },

  getDeleteConfig(dataset) {
    const id = dataset.id;
    const name = dataset.name || "";
    if (!id) return null;
    const coord = adminData.coordinators.find((c) => c.id === id);
    const activeCount = coord?.activeReportsCount || 0;
    const sentCount = coord?.sentReportsCount || 0;
    const notes = [];
    if (activeCount > 0) notes.push(`${activeCount} ${activeCount === 1 ? "jornada activa" : "jornadas activas"}`);
    if (sentCount > 0) notes.push(`${sentCount} ${sentCount === 1 ? "reporte enviado" : "reportes enviados"}`);
    return {
      confirmMsg: notes.length > 0
        ? `Atención: ${name} tiene ${notes.join(" y ")}. Esos reportes se conservarán en el historial (solo se borrarán sus borradores). ¿Deseas eliminar al coordinador?`
        : `¿Deseas eliminar al coordinador ${name}? Esta acción no se puede deshacer.`,
      path: `/api/admin/coordinators/${encodeURIComponent(id)}`,
      formatSuccessToast(result) {
        if ((result?.preservedActiveReports || 0) > 0 || (result?.preservedSentReports || 0) > 0) {
          const preserved = [];
          if (result.preservedActiveReports > 0) {
            preserved.push(`${result.preservedActiveReports} ${result.preservedActiveReports === 1 ? "jornada activa" : "jornadas activas"}`);
          }
          if (result.preservedSentReports > 0) {
            preserved.push(`${result.preservedSentReports} ${result.preservedSentReports === 1 ? "reporte enviado" : "reportes enviados"}`);
          }
          return `Coordinador eliminado. Se conservaron ${preserved.join(" y ")} en el historial.`;
        }
        return "Coordinador eliminado correctamente.";
      }
    };
  },

  buildSubmitRequest(form) {
    const values = new FormData(form);
    const workers = [...state.assignedWorkerKeys].map((key) => {
      const separator = key.indexOf("::");
      return { farm: key.slice(0, separator), code: key.slice(separator + 2) };
    });
    const isEdit = state.adminEditState?.type === "coordinator" && Boolean(state.adminEditState.id);
    const payload = {
      name: values.get("name"),
      username: values.get("username"),
      type: state.adminType,
      farms: selectedCoordinatorFarms(),
      workers
    };
    const password = values.get("password");
    if (password || !isEdit) payload.password = password;
    return {
      path: isEdit ? `/api/admin/coordinators/${encodeURIComponent(state.adminEditState.id)}` : "/api/admin/coordinators",
      method: isEdit ? "PUT" : "POST",
      payload,
      successMessage: isEdit ? "Coordinador actualizado correctamente." : "Coordinador creado correctamente."
    };
  }
};
