/**
 * Helpers compartidos para renderizado de listas, formularios y asignación de operativos en Administración.
 */
import { apiRequest } from "../../api-client.js";
import { adminData, isFarmAdmin, state } from "../../state.js";
import { escapeHtml, showToast } from "../../utils.js";

/**
 * Filtra y renderiza una lista administrativa en su contenedor DOM.
 */
export function renderAdminList(key, items, searchable, template, extraFilter = () => true, options = {}) {
  const searchInput = document.querySelector(`[data-admin-search="${key}"]`);
  const rawQuery = searchInput ? searchInput.value.trim() : "";
  const prefiltered = items.filter((item) => extraFilter(item));
  let filtered;
  if (typeof options?.filterAndSort === "function") {
    filtered = options.filterAndSort(prefiltered, rawQuery);
  } else {
    const query = rawQuery.toLocaleLowerCase("es");
    filtered = prefiltered.filter((item) => searchable(item).toLocaleLowerCase("es").includes(query));
  }
  document.getElementById(`admin-${key}-list`).innerHTML = filtered.map(template).join("");
  document.getElementById(`admin-${key}-empty`).hidden = filtered.length > 0;
  return filtered.length;
}

/**
 * Muestra un mensaje de error dentro de un formulario modal administrativo.
 */
export function setAdminFormError(form, message) {
  const error = form.querySelector(".admin-form-error");
  error.textContent = message;
  error.hidden = false;
}

/**
 * Alterna la visibilidad de un campo de contraseña y sincroniza su botón asociado.
 */
export function setPasswordVisibility(input, visible) {
  if (!input) return;
  const isVisible = Boolean(visible);
  input.type = isVisible ? "text" : "password";
  const toggleBtn = input.closest(".password-input-wrap")?.querySelector("[data-password-toggle]");
  if (!toggleBtn) return;
  toggleBtn.setAttribute("aria-pressed", String(isVisible));
  const label = isVisible ? "Ocultar contraseña" : "Mostrar contraseña";
  toggleBtn.setAttribute("aria-label", label);
  toggleBtn.title = label;
  const eyeOpen = toggleBtn.querySelector(".icon-eye-open");
  const eyeClosed = toggleBtn.querySelector(".icon-eye-closed");
  if (eyeOpen) eyeOpen.classList.toggle("hidden", isVisible);
  if (eyeClosed) eyeClosed.classList.toggle("hidden", !isVisible);
}

/**
 * Configura el campo de contraseña según sea alta o edición.
 */
export function configurePasswordField(input, requiredMark, hintEl, isEdit) {
  input.required = !isEdit;
  if (isEdit) input.value = "";
  setPasswordVisibility(input, false);
  if (requiredMark) requiredMark.hidden = isEdit;
  if (hintEl) {
    hintEl.textContent = isEdit
      ? "Opcional: déjala vacía para conservar la contraseña actual (mínimo 12 caracteres si la cambias)."
      : "Mínimo 12 caracteres.";
  }
}

/**
 * Devuelve las fincas seleccionadas para el coordinador en el modal.
 */
export function selectedCoordinatorFarms() {
  if (isFarmAdmin()) return [state.currentUser.farm];
  return [...document.querySelectorAll("#admin-farm-options input:checked")].map((input) => input.value);
}

/**
 * Renderiza la lista de operativos disponibles según las fincas elegidas.
 */
export function renderAssignableWorkers() {
  const container = document.getElementById("admin-worker-checklist");
  const farms = selectedCoordinatorFarms();
  for (const key of state.assignedWorkerKeys) {
    if (!farms.includes(key.slice(0, key.indexOf("::")))) state.assignedWorkerKeys.delete(key);
  }
  const workerPool = !isFarmAdmin() && adminData.allWorkers.length ? adminData.allWorkers : adminData.workers;
  const workers = workerPool.filter((worker) => farms.includes(worker.farm));
  if (!workers.length) {
    container.innerHTML = "<p>Selecciona una finca con operativos disponibles.</p>";
    return;
  }
  container.innerHTML = workers.map((worker) => {
    const key = `${worker.farm}::${worker.code}`;
    return `<label class="admin-check-option"><input type="checkbox" data-admin-worker-key="${escapeHtml(key)}"${state.assignedWorkerKeys.has(key) ? " checked" : ""}><span>${escapeHtml(worker.code)} · ${escapeHtml(worker.name)} <small>(${escapeHtml(worker.farm)})</small></span></label>`;
  }).join("");
}

/**
 * Envía un formulario administrativo al backend y recarga los datos en caso de éxito.
 */
export async function submitAdminForm(form, path, body, successMessage, method = "POST", onReload = null) {
  try {
    await apiRequest(path, { method, body: JSON.stringify(body) });
    document.getElementById("admin-dialog").close();
    showToast(successMessage);
    if (typeof onReload === "function") {
      try {
        await onReload();
      } catch (error) {
        console.error("El registro se guardó, pero no se pudo actualizar la lista.", error);
        showToast("El registro se guardó, pero no se pudo actualizar la lista.", "error");
      }
    }
  } catch (error) {
    console.error("No se pudo guardar el registro de administración.", error);
    setAdminFormError(form, error.message);
  }
}
