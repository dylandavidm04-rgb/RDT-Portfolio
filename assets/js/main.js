/**
 * Punto de entrada de la aplicación frontend (ES Module nativo).
 * Registra el Service Worker, conecta hooks entre módulos e inicializa sesión y vistas.
 */
import {
  apiRequest,
  isNetworkError,
  registerSyncRefreshHandler,
  syncPendingOperations,
  updateOfflineIndicator
} from "./api-client.js";
import {
  applyWorkersRoster,
  deleteDraftOffline,
  loadCoordinatorWorkers,
  newReport,
  registerReportHooks,
  reloadServerReportsAndApply,
  switchView
} from "./report-controller.js";
import {
  CIERRE_DRAFT_PREFIX,
  PREREPARTO_DRAFT_PREFIX,
  activeReport,
  baseLaborsCatalog,
  buildAllLaborsCatalog,
  companyByFarm,
  companyForCurrentUser,
  data,
  filterLaborsForCurrentUser,
  isAdminUser,
  isAlmacenista,
  isFarmAdmin,
  isPrerepartoStage,
  offlineStore,
  resetSessionState,
  setFarmsCatalog,
  state,
  syncFarmSelectElements
} from "./state.js";
import { localDateString, showToast } from "./utils.js";
import { stopPrerepartoVoice } from "./voice-controller.js";
import {
  initAdminView,
  loadAdminData,
  setAdminTab,
  syncAdminFilterButtons
} from "./views/admin-crud.js";
import {
  clearStoredCierreDraft,
  flushCierreProgressLocal,
  initCierreView,
  mergeCierreDraftDetails,
  readStoredCierreDraft,
  renderCierreList,
  saveCierreProgress,
  syncCierreHeader,
  updateCierreProgressUI
} from "./views/cierre.js";
import {
  initHistoryView,
  openPlanning,
  renderHistory,
  renderPlanning
} from "./views/history.js";
import {
  clearPrerepartoDraft,
  initPrerepartoView,
  openPrereparto,
  populatePrerepartoSelects,
  readStoredPrerepartoDraft,
  renderPrerepartoList,
  restorePrerepartoDraft,
  syncPrerepartoDraft,
  syncPrerepartoHeader
} from "./views/prereparto.js";
import {
  initPayrollView,
  loadPayrollData,
  resetPayrollState
} from "./views/payroll.js";
import {
  initRepartoView,
  renderRepartoList,
  syncRepartoHeader
} from "./views/reparto.js";

if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("/service-worker.js")
    .catch((error) => console.error("No se pudo preparar el acceso offline de RDT.", error));
}

registerReportHooks({
  syncPrerepartoHeader,
  populatePrerepartoSelects,
  renderPrerepartoList,
  syncPrerepartoDraft,
  clearPrerepartoDraft,
  syncRepartoHeader,
  renderRepartoList,
  syncCierreHeader,
  renderCierreList,
  updateCierreProgressUI,
  flushCierreProgressLocal,
  saveCierreProgress,
  readStoredCierreDraft,
  clearStoredCierreDraft,
  mergeCierreDraftDetails,
  renderHistory,
  renderPlanning
});

registerSyncRefreshHandler(() => {
  renderHistory();
  renderPlanning();
});

async function restoreOfflineCoordinatorData() {
  const user = state.currentUser;
  if (!offlineStore || !user) return;
  const [cachedFarms, cachedLabors, cachedReports, cachedWorkers] = await Promise.all([
    typeof offlineStore.getFarms === "function" ? offlineStore.getFarms() : Promise.resolve([]),
    offlineStore.getLabors(user.id, user.farm),
    offlineStore.getReports(user.id),
    offlineStore.getWorkers(user.id, user.farm)
  ]);
  if (Array.isArray(cachedFarms) && cachedFarms.length) {
    setFarmsCatalog(cachedFarms);
    syncFarmSelectElements();
  }
  if (Array.isArray(cachedLabors) && cachedLabors.length) {
    state.allLaborsCatalog = buildAllLaborsCatalog(cachedLabors);
    data.labors = filterLaborsForCurrentUser(cachedLabors);
  } else {
    state.allLaborsCatalog = baseLaborsCatalog.slice();
    data.labors = filterLaborsForCurrentUser(baseLaborsCatalog);
  }
  state.reports = Array.isArray(cachedReports) ? cachedReports : [];
  state.reportsHasMore = false;
  activeReport.farm = user.farm;
  activeReport.company = companyForCurrentUser();
  applyWorkersRoster(user.farm, cachedWorkers);
  state.loadedContextFarm = user.farm;
  populatePrerepartoSelects();
  renderHistory();
  renderPlanning();
  const draft = readStoredPrerepartoDraft();
  if (!draft || !restorePrerepartoDraft(draft, { navigate: false })) {
    newReport();
  }
  switchView("home");
  await updateOfflineIndicator();
}

async function showAuthenticatedApp(user, { offlineOnly = false } = {}) {
  const loginView = document.getElementById("login-view");
  const appShell = document.getElementById("app-shell");
  const farms = Array.isArray(user.farms) && user.farms.length ? user.farms : (user.farm ? [user.farm] : []);
  state.currentUser = { ...user, farm: user.farm || farms[0] || "", farms };
  const currentUser = state.currentUser;
  if (!offlineOnly) {
    try {
      const farmsResult = await apiRequest("/api/farms");
      if (Array.isArray(farmsResult?.farms) && farmsResult.farms.length > 0) {
        setFarmsCatalog(farmsResult.farms);
        syncFarmSelectElements();
        if (offlineStore && typeof offlineStore.saveFarms === "function") {
          await offlineStore.saveFarms(farmsResult.farms);
        }
      }
    } catch (_farmsErr) {
      // Mantiene el catálogo local si aún no hay conexión.
    }
  }
  activeReport.farm = currentUser.farm;
  activeReport.company = companyForCurrentUser();
  loginView.classList.add("hidden");
  appShell.classList.remove("hidden");
  const isAdmin = isAdminUser(currentUser);
  const farmAdmin = isFarmAdmin(currentUser);
  const almacenista = isAlmacenista(currentUser);
  appShell.classList.toggle("is-admin", isAdmin || almacenista);
  document.getElementById("sidebar-user-name").textContent = currentUser.name;
  document.getElementById("sidebar-user-farm").lastChild.textContent = farmAdmin
    ? `Finca ${currentUser.farm}`
    : almacenista
      ? `Almacenista · ${currentUser.farm}`
      : isAdmin
        ? "Administración"
        : currentUser.farm;
  document.getElementById("home-user-name").textContent = currentUser.name;
  document.getElementById("home-user-type").textContent = farmAdmin
    ? "Administrativo de Finca"
    : almacenista
      ? "Almacenista de Nómina"
      : isAdmin
        ? "Administrador"
        : currentUser.coordinatorType || "Coordinador";
  document.getElementById("home-user-farm").textContent = farms.join(", ") || "—";
  const initials = (currentUser.name || "RD").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "RD";
  document.querySelector(".avatar").textContent = initials;

  if (almacenista) {
    await updateOfflineIndicator();
    try {
      await loadPayrollData();
      switchView("payroll");
    } catch (error) {
      console.error("No se pudieron cargar los datos de nómina.", error);
      showToast(error.message, "error");
      switchView("payroll");
    }
    return;
  }

  if (isAdmin) {
    state.adminSelectedFarmFilter = "";
    state.adminCoordFarmFilter = "";
    state.adminWorkerFarmFilter = "";
    state.dashStatusFilter = "ALL";
    state.dashSectionFilter = "ALL";
    state.adminCoordSectionFilter = "ALL";
    state.adminLaborSectionFilter = "ALL";
    for (const [wrapId, selectId] of [
      ["admin-farm-filter-wrap", "admin-farm-filter"],
      ["admin-coordinators-farm-filter-wrap", "admin-coordinators-farm-filter"],
      ["admin-workers-farm-filter-wrap", "admin-workers-farm-filter"]
    ]) {
      const wrap = document.getElementById(wrapId);
      const select = document.getElementById(selectId);
      if (select) select.value = "";
      if (wrap) wrap.classList.toggle("hidden", farmAdmin);
    }
    const farmsTab = document.getElementById("admin-tab-farms");
    if (farmsTab) farmsTab.hidden = farmAdmin;
    const farmAdminsTab = document.getElementById("admin-tab-farm-admins");
    if (farmAdminsTab) farmAdminsTab.hidden = farmAdmin;
    const eyebrow = document.getElementById("admin-eyebrow");
    const title = document.getElementById("admin-title");
    const subtitle = document.getElementById("admin-subtitle");
    if (farmAdmin) {
      const company = companyByFarm[currentUser.farm] || "";
      if (eyebrow) eyebrow.textContent = `ADMINISTRACIÓN DE FINCA${company ? ` · ${company.toUpperCase()}` : ""}`;
      if (title) title.textContent = `Panel de Finca · ${currentUser.farm}`;
      if (subtitle) subtitle.textContent = `Resumen operativo y gestión exclusiva de ${currentUser.farm}.`;
    } else {
      if (eyebrow) eyebrow.textContent = "CONFIGURACIÓN DEL SISTEMA";
      if (title) title.textContent = "Administración General";
      if (subtitle) subtitle.textContent = "Gestiona administrativos por finca, coordinadores, operativos y labores disponibles en RDT.";
    }
    syncAdminFilterButtons();
    setAdminTab("dashboard");
    await updateOfflineIndicator();
    try {
      await loadAdminData();
      switchView("admin");
    } catch (error) {
      console.error("No se pudieron cargar los datos de administración.", error);
      showToast(error.message, "error");
      switchView("admin");
    }
    return;
  }

  if (offlineStore) {
    await offlineStore.saveUser(currentUser);
  }

  if (offlineOnly) {
    await restoreOfflineCoordinatorData();
    showToast("Sin conexión: trabajando en modo local. Los cambios se sincronizarán al volver internet.");
    return;
  }

  try {
    let queueDrained = true;
    if (offlineStore) {
      queueDrained = await syncPendingOperations({ silentIfEmpty: true });
    }
    const [reportResult, laborResult] = await Promise.all([
      apiRequest("/api/reports"),
      apiRequest(`/api/labors?farm=${encodeURIComponent(currentUser.farm)}`),
      loadCoordinatorWorkers(currentUser.farm).then(() => null)
    ]);
    state.allLaborsCatalog = buildAllLaborsCatalog(laborResult.labors);
    data.labors = filterLaborsForCurrentUser(laborResult.labors);
    state.loadedContextFarm = currentUser.farm;
    if (offlineStore) {
      await offlineStore.saveLabors(currentUser.id, currentUser.farm, laborResult.labors);
    }
    if (queueDrained) {
      state.reports = (reportResult.reports || []).map((item) => ({
        ...item,
        serverUpdatedAt: item.updatedAt || null
      }));
      state.reportsHasMore = Boolean(reportResult.hasMore);
      if (offlineStore) {
        await offlineStore.saveReports(currentUser.id, state.reports);
      }
    } else if (offlineStore) {
      state.reports = await offlineStore.getReports(currentUser.id);
      state.reportsHasMore = false;
    } else {
      state.reports = (reportResult.reports || []).map((item) => ({
        ...item,
        serverUpdatedAt: item.updatedAt || null
      }));
      state.reportsHasMore = Boolean(reportResult.hasMore);
    }

    if (offlineStore && farms.length > 1) {
      Promise.all(
        farms.filter((farm) => farm !== currentUser.farm).flatMap((farm) => [
          apiRequest(`/api/workers?farm=${encodeURIComponent(farm)}`)
            .then((res) => offlineStore.saveWorkers(currentUser.id, farm, res.workers || []))
            .catch(() => null),
          apiRequest(`/api/labors?farm=${encodeURIComponent(farm)}`)
            .then((res) => offlineStore.saveLabors(currentUser.id, farm, res.labors || []))
            .catch(() => null)
        ])
      );
    }

    populatePrerepartoSelects();
    renderHistory();
    renderPlanning();
    const draft = readStoredPrerepartoDraft();
    if (!draft || !restorePrerepartoDraft(draft, { navigate: false })) {
      newReport();
    }
    switchView("home");
    await updateOfflineIndicator();
  } catch (error) {
    if (isNetworkError(error) && offlineStore) {
      await restoreOfflineCoordinatorData();
      showToast("Sin conexión: trabajando con los datos guardados en este dispositivo.");
      return;
    }
    console.error("No se pudieron cargar los reportes y catálogos desde el servidor.", error);
    showToast(error.message, "error");
  }
}

function isConflictFailedOp(op) {
  return Boolean(
    op && (
      op.errorStatus === 409
      || /\b409\b|modificado en otro dispositivo|ya no está en el estado|no se pueden modificar|no se puede cambiar la finca/i.test(op.errorMessage || "")
    )
  );
}

function clearLocalUserDrafts(userId, { keepReportIds = null } = {}) {
  if (!userId) return;
  try {
    const preKey = `${PREREPARTO_DRAFT_PREFIX}${userId}`;
    const keepSet = keepReportIds instanceof Set ? keepReportIds : null;
    if (!keepSet || keepSet.size === 0) {
      window.localStorage.removeItem(preKey);
    } else {
      const rawPre = window.localStorage.getItem(preKey);
      if (rawPre) {
        try {
          const parsed = JSON.parse(rawPre);
          if (!parsed?.id || !keepSet.has(parsed.id)) {
            window.localStorage.removeItem(preKey);
          }
        } catch (_parseErr) {
          window.localStorage.removeItem(preKey);
        }
      }
    }
    const cierrePrefix = `${CIERRE_DRAFT_PREFIX}${userId}:`;
    const toRemove = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(cierrePrefix)) continue;
      const reportId = key.slice(cierrePrefix.length);
      if (!keepSet || !keepSet.has(reportId)) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      window.localStorage.removeItem(key);
    }
  } catch (_err) {}
}

async function endSession() {
  const user = state.currentUser;
  let hasPendingQueue = false;
  const pendingReportIds = new Set();
  if (offlineStore && user?.role === "COORDINATOR") {
    const [pendingQueue, failedOps] = await Promise.all([
      offlineStore.getQueue(user.id),
      typeof offlineStore.getFailedOps === "function" ? offlineStore.getFailedOps(user.id) : Promise.resolve([])
    ]);
    if (pendingQueue.length > 0 || failedOps.length > 0) {
      const promptMessage = pendingQueue.length > 0 && failedOps.length > 0
        ? `Tienes ${pendingQueue.length} ${pendingQueue.length === 1 ? "cambio pendiente" : "cambios pendientes"} y ${failedOps.length} ${failedOps.length === 1 ? "error" : "errores"} de sincronización. Si sales ahora, deberás volver a entrar con este usuario cuando haya internet para resolverlos. ¿Deseas salir?`
        : pendingQueue.length > 0
          ? `Tienes ${pendingQueue.length} ${pendingQueue.length === 1 ? "cambio pendiente" : "cambios pendientes"} de sincronizar. Si sales ahora, deberás volver a entrar con este usuario cuando haya internet para enviarlos. ¿Deseas salir?`
          : `Tienes ${failedOps.length} ${failedOps.length === 1 ? "error" : "errores"} de sincronización sin resolver. Si sales ahora, deberás volver a entrar con este usuario para revisarlos. ¿Deseas salir?`;
      if (!window.confirm(promptMessage)) {
        return;
      }
      hasPendingQueue = true;
      for (const op of pendingQueue) {
        if (op?.reportId) pendingReportIds.add(op.reportId);
      }
      for (const op of failedOps) {
        if (op?.reportId) pendingReportIds.add(op.reportId);
      }
    }
  }

  if (navigator.onLine) {
    try {
      await apiRequest("/api/auth/logout", { method: "POST", body: "{}" });
    } catch (error) {
      if (!isNetworkError(error)) {
        console.error("No se pudo cerrar la sesión del coordinador.", error);
        showToast(error.message, "error");
        return;
      }
    }
  }

  stopPrerepartoVoice();
  if (state.cierreSyncTimer) {
    window.clearTimeout(state.cierreSyncTimer);
    state.cierreSyncTimer = null;
  }
  if (offlineStore) {
    if (user?.id && typeof offlineStore.clearUserData === "function") {
      await offlineStore.clearUserData(user.id, {
        keepPendingQueue: hasPendingQueue,
        pendingReportIds: [...pendingReportIds]
      });
    } else {
      await offlineStore.clearUser();
    }
  }
  if (user?.id) {
    clearLocalUserDrafts(user.id, {
      keepReportIds: hasPendingQueue ? pendingReportIds : null
    });
  }
  resetPayrollState();
  resetSessionState();
  document.querySelectorAll("[data-admin-search]").forEach((input) => {
    input.value = "";
  });
  const appShell = document.getElementById("app-shell");
  const loginView = document.getElementById("login-view");
  appShell.classList.remove("is-admin");
  appShell.classList.add("hidden");
  loginView.classList.remove("hidden");
  document.getElementById("login-form").reset();
  setLoginPasswordVisibility(false);
  document.getElementById("login-error").hidden = true;
}

function setLoginPasswordVisibility(visible) {
  const passwordInput = document.getElementById("login-password");
  const toggleBtn = document.getElementById("login-password-toggle");
  if (!passwordInput || !toggleBtn) return;
  const isVisible = Boolean(visible);
  passwordInput.type = isVisible ? "text" : "password";
  toggleBtn.setAttribute("aria-pressed", String(isVisible));
  const label = isVisible ? "Ocultar contraseña" : "Mostrar contraseña";
  toggleBtn.setAttribute("aria-label", label);
  toggleBtn.title = label;
  const eyeOpen = toggleBtn.querySelector(".icon-eye-open");
  const eyeClosed = toggleBtn.querySelector(".icon-eye-closed");
  if (eyeOpen) eyeOpen.classList.toggle("hidden", isVisible);
  if (eyeClosed) eyeClosed.classList.toggle("hidden", !isVisible);
}

function initGlobalNavigationAndConnectivity() {
  const passwordToggleBtn = document.getElementById("login-password-toggle");
  if (passwordToggleBtn) {
    passwordToggleBtn.addEventListener("click", () => {
      const passwordInput = document.getElementById("login-password");
      if (!passwordInput) return;
      setLoginPasswordVisibility(passwordInput.type === "password");
      passwordInput.focus();
    });
  }

  document.getElementById("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = document.getElementById("login-username").value.trim().toLowerCase();
    const password = document.getElementById("login-password").value;
    const error = document.getElementById("login-error");

    try {
      const result = await apiRequest("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password })
      });
      error.hidden = true;
      setLoginPasswordVisibility(false);
      await showAuthenticatedApp(result.user);
    } catch (loginError) {
      console.error("No se pudo iniciar sesión.", loginError);
      error.textContent = loginError.status === 401
        ? loginError.message
        : !navigator.onLine || isNetworkError(loginError)
          ? "Sin conexión a internet. Conéctate para iniciar sesión en este dispositivo."
          : "No se pudo conectar con el servidor. Comprueba que esté en ejecución e inténtalo de nuevo.";
      error.hidden = false;
      document.getElementById("login-password").value = "";
      document.getElementById("login-password").focus();
    }
  });

  document.getElementById("logout-button").addEventListener("click", endSession);

  document.getElementById("reset-report").addEventListener("click", async () => {
    if (activeReport.status === "ENVIADO") {
      newReport();
      return;
    }
    if (activeReport.id && activeReport.status === "EN_JORNADA") {
      if (!window.confirm("La jornada activa seguirá guardada. ¿Deseas salir y comenzar una nueva?")) return;
      newReport();
      return;
    }
    if (activeReport.id && !window.confirm("Esta programación guardada se eliminará. ¿Deseas continuar?")) return;
    if (activeReport.id && activeReport.status === "BORRADOR") {
      const user = state.currentUser;
      if (!navigator.onLine && user?.role === "COORDINATOR" && offlineStore) {
        await deleteDraftOffline({ id: activeReport.id });
        showToast("Borrador eliminado sin conexión.");
      } else {
        try {
          await apiRequest(`/api/reports/${encodeURIComponent(activeReport.id)}`, { method: "DELETE" });
          state.reports = state.reports.filter((report) => report.id !== activeReport.id);
          if (offlineStore && user?.role === "COORDINATOR") {
            await offlineStore.saveReports(user.id, state.reports);
          }
          renderHistory();
          renderPlanning();
        } catch (error) {
          if (isNetworkError(error) && user?.role === "COORDINATOR" && offlineStore) {
            await deleteDraftOffline({ id: activeReport.id });
            showToast("Sin conexión: borrador eliminado localmente.");
          } else {
            console.error("No se pudo eliminar el borrador.", error);
            showToast(error.message, "error");
            return;
          }
        }
      }
    }
    clearPrerepartoDraft();
    newReport();
  });

  document.getElementById("new-report").addEventListener("click", openPrereparto);
  document.getElementById("new-plan").addEventListener("click", openPrereparto);
  document.getElementById("home-prereparto").addEventListener("click", openPrereparto);
  document.getElementById("home-reparto").addEventListener("click", () => openPlanning("reparto"));
  document.getElementById("home-cierre").addEventListener("click", () => openPlanning("cierre"));
  document.getElementById("home-history").addEventListener("click", () => switchView("history"));
  document.querySelectorAll(".nav-link").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.view === "capture") {
        if (state.activeView === "capture" && isPrerepartoStage()) return;
        openPrereparto();
        return;
      }
      if (button.dataset.view === "planning" || button.dataset.view === "cierre") {
        openPlanning(button.dataset.view === "cierre" ? "cierre" : "reparto");
        return;
      }
      switchView(button.dataset.view);
    });
  });

  window.addEventListener("pagehide", () => {
    if (state.hasUnsavedPrereparto) syncPrerepartoDraft();
    if (state.hasUnsavedCierreChanges) flushCierreProgressLocal();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (state.hasUnsavedPrereparto) syncPrerepartoDraft();
      if (state.hasUnsavedCierreChanges) flushCierreProgressLocal();
    }
  });

  const offlineIndicator = document.getElementById("offline-indicator");
  if (offlineIndicator) {
    offlineIndicator.addEventListener("click", async () => {
      const user = state.currentUser;
      if (!user || user.role !== "COORDINATOR") return;
      if (!navigator.onLine) {
        showToast("Sin conexión: tus cambios siguen guardados en este dispositivo.");
        return;
      }
      if (offlineStore && typeof offlineStore.getFailedOps === "function") {
        const failed = await offlineStore.getFailedOps(user.id);
        if (failed.length > 0) {
          const details = failed.map((item) => `• ${item.type} (${item.reportId}): ${item.errorMessage}`).join("\n");
          const conflictReportIds = new Set(failed.filter(isConflictFailedOp).map((item) => item.reportId).filter(Boolean));
          if (conflictReportIds.size > 0) {
            if (window.confirm(`Hay ${conflictReportIds.size} reporte(s) con conflicto (409) respecto a la versión vigente del servidor:\n\n${details}\n\nPulsa Aceptar para recargar la versión vigente del servidor y descartar los cambios en conflicto, o Cancelar para ver otras opciones.`)) {
              try {
                const targetId = (activeReport.id && conflictReportIds.has(activeReport.id))
                  ? activeReport.id
                  : [...conflictReportIds][0];
                for (const reportId of conflictReportIds) {
                  clearStoredCierreDraft(reportId);
                }
                await reloadServerReportsAndApply(targetId, { openIfFound: Boolean(activeReport.id && conflictReportIds.has(activeReport.id)) });
                const remainingFailed = failed.filter((item) => !conflictReportIds.has(item.reportId));
                if (typeof offlineStore.setFailedOps === "function") {
                  await offlineStore.setFailedOps(user.id, remainingFailed);
                } else {
                  await offlineStore.clearFailedOps(user.id);
                }
                await updateOfflineIndicator();
                showToast("Versión vigente recargada desde el servidor.");
              } catch (reloadError) {
                console.error("No se pudo recargar la versión vigente del servidor.", reloadError);
                showToast(reloadError.message, "error");
              }
              return;
            }
          }
          if (window.confirm(`Hay ${failed.length} cambio(s) con error de sincronización:\n\n${details}\n\nPulsa Aceptar para reintentar su envío al servidor, o Cancelar para ver la opción de descarte.`)) {
            const existingQueue = await offlineStore.getQueue(user.id);
            const requeued = [
              ...failed.map(({ errorMessage: _err, failedAt: _at, errorStatus: _st, ...op }) => op),
              ...existingQueue
            ];
            await offlineStore.setQueue(user.id, requeued);
            await offlineStore.clearFailedOps(user.id);
            await syncPendingOperations();
            return;
          }
          if (window.confirm("¿Deseas descartar definitivamente estos avisos de sincronización?")) {
            await offlineStore.clearFailedOps(user.id);
            await updateOfflineIndicator();
            showToast("Avisos de sincronización descartados.");
          }
          return;
        }
      }
      syncPendingOperations();
    });
  }

  window.addEventListener("online", () => {
    updateOfflineIndicator();
    if (state.currentUser?.role === "COORDINATOR") {
      syncPendingOperations({ silentIfEmpty: true });
    }
  });
  window.addEventListener("offline", () => {
    updateOfflineIndicator();
    if (state.currentUser?.role === "COORDINATOR") {
      showToast("Sin conexión: puedes seguir trabajando, tus cambios se guardarán localmente.");
    }
  });

  document.getElementById("rdt-form").addEventListener("submit", (event) => event.preventDefault());
}

initPrerepartoView();
initRepartoView();
initCierreView();
initHistoryView();
initAdminView();
initPayrollView();
initGlobalNavigationAndConnectivity();

activeReport.date = localDateString(1);
renderPrerepartoList();
document.getElementById("app-shell").classList.add("hidden");
document.getElementById("login-view").classList.remove("hidden");

apiRequest("/api/auth/session")
  .then((result) => {
    if (result.user) return showAuthenticatedApp(result.user);
    return undefined;
  })
  .catch(async (error) => {
    if (isNetworkError(error) && offlineStore) {
      const cachedUser = await offlineStore.getUser();
      if (cachedUser && cachedUser.role === "COORDINATOR") {
        await showAuthenticatedApp(cachedUser, { offlineOnly: true });
        return;
      }
    }
    if (error.status !== 401) {
      console.error("No se pudo restaurar la sesión del servidor.", error);
      document.getElementById("login-error").textContent = "No se pudo conectar con el servidor. Comprueba que esté en ejecución.";
      document.getElementById("login-error").hidden = false;
    }
  });
