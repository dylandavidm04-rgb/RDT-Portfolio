import { activeReport, offlineStore, state } from "./state.js";
import { showToast } from "./utils.js";

let syncRefreshHandler = () => {};

export function registerSyncRefreshHandler(handler) {
  syncRefreshHandler = typeof handler === "function" ? handler : () => {};
}

export function isNetworkError(error) {
  return Boolean(error && error.isNetworkError);
}

export async function apiRequest(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { "Content-Type": "application/json", ...options.headers }
    });
  } catch (networkError) {
    const error = new Error("Sin conexión con el servidor.");
    error.isNetworkError = true;
    error.cause = networkError;
    throw error;
  }

  let result = {};
  try {
    result = await response.json();
  } catch (_parseError) {
    if (!response.ok) {
      const error = new Error("El servidor no devolvió una respuesta válida.");
      error.status = response.status;
      if (response.status >= 502 && response.status <= 504) error.isNetworkError = true;
      throw error;
    }
  }
  if (!response.ok) {
    const error = new Error(result.error || "No se pudo completar la solicitud.");
    error.status = response.status;
    throw error;
  }
  return result;
}

export async function downloadWorkbookFromApi(endpoint, farm, date, button, logContext) {
  if (!navigator.onLine) {
    showToast("La exportación a Excel requiere conexión con el servidor.", "error");
    return;
  }
  button.disabled = true;
  try {
    const response = await fetch(endpoint, { credentials: "same-origin" });
    if (!response.ok) {
      let errorMessage = "No se pudo exportar el reporte.";
      try {
        const result = await response.json();
        if (result?.error) errorMessage = result.error;
      } catch (_parseErr) {
        if (response.status >= 502 && response.status <= 504) {
          errorMessage = "El servidor no respondió a tiempo al generar el Excel. Intenta nuevamente.";
        }
      }
      throw new Error(errorMessage);
    }
    const blob = await response.blob();
    const disposition = response.headers?.get?.("Content-Disposition") || "";
    const fileMatch = disposition.match(/filename="([^"]+)"/i);
    const headerFileName = fileMatch?.[1]?.replace(/[^A-Za-z0-9._-]/g, "");
    const farmName = (farm || "RDT").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_-]/g, "_");
    const fileName = headerFileName || `RDT_${farmName}_${(date || "").replaceAll("-", "")}.xlsx`;
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    showToast("Reporte exportado a Excel.");
  } catch (error) {
    console.error(logContext, error);
    showToast(error.name === "TypeError" ? "La exportación a Excel requiere conexión con el servidor." : error.message, "error");
  } finally {
    button.disabled = false;
  }
}

export async function updateOfflineIndicator() {
  const indicator = document.getElementById("offline-indicator");
  if (!indicator) return;
  const user = state.currentUser;
  const isCoord = Boolean(user && user.role === "COORDINATOR" && offlineStore);
  const [queue, failedOps] = isCoord
    ? await Promise.all([
      offlineStore.getQueue(user.id),
      typeof offlineStore.getFailedOps === "function" ? offlineStore.getFailedOps(user.id) : Promise.resolve([])
    ])
    : [[], []];
  const pending = queue.length;
  const failed = failedOps.length;
  indicator.classList.toggle("is-syncing", state.isSyncingOffline);
  indicator.classList.toggle("is-offline", !navigator.onLine);
  indicator.classList.toggle("is-failed", navigator.onLine && !state.isSyncingOffline && failed > 0);
  indicator.classList.toggle("is-pending", navigator.onLine && !state.isSyncingOffline && failed === 0 && pending > 0);

  let text = " Sincronizado con el servidor";
  if (state.isSyncingOffline) {
    text = " Sincronizando cambios…";
  } else if (!navigator.onLine) {
    text = pending
      ? ` Sin conexión · ${pending} ${pending === 1 ? "pendiente" : "pendientes"}`
      : " Sin conexión (modo local)";
  } else if (failed > 0) {
    text = ` ${failed} ${failed === 1 ? "error de sincronización" : "errores de sincronización"} · Ver`;
  } else if (pending > 0) {
    text = ` ${pending} ${pending === 1 ? "cambio pendiente" : "cambios pendientes"} · Sincronizar`;
  }
  if (indicator.lastChild) {
    indicator.lastChild.textContent = text;
  }
}

export async function syncPendingOperations({ silentIfEmpty = false } = {}) {
  const user = state.currentUser;
  if (!user || user.role !== "COORDINATOR" || !offlineStore) return false;
  if (!navigator.onLine || state.isSyncingOffline) return false;
  const queue = await offlineStore.getQueue(user.id);
  if (!queue.length) {
    await updateOfflineIndicator();
    return true;
  }

  state.isSyncingOffline = true;
  await updateOfflineIndicator();
  let syncedCount = 0;
  let isolatedFailures = 0;
  let remaining = queue.slice();

  try {
    while (remaining.length > 0) {
      const op = remaining[0];
      try {
        let serverReport = null;
        if (op.type === "UPSERT_REPORT") {
          const res = await apiRequest("/api/reports", {
            method: "POST",
            body: JSON.stringify(op.payload)
          });
          serverReport = res.report || null;
        } else if (op.type === "PASS_LIST") {
          const res = await apiRequest(`/api/reports/${encodeURIComponent(op.reportId)}/pass-list`, {
            method: "POST"
          });
          serverReport = res.report || null;
        } else if (op.type === "SEND_REPORT") {
          await apiRequest(`/api/reports/${encodeURIComponent(op.reportId)}/send`, {
            method: "POST"
          });
        } else if (op.type === "DELETE_REPORT") {
          try {
            await apiRequest(`/api/reports/${encodeURIComponent(op.reportId)}`, {
              method: "DELETE"
            });
          } catch (deleteError) {
            if (deleteError.status !== 404) throw deleteError;
          }
        }
        remaining.shift();
        if (serverReport?.updatedAt) {
          for (const queued of remaining) {
            if (queued.reportId === op.reportId && queued.type === "UPSERT_REPORT" && queued.payload) {
              queued.payload.expectedUpdatedAt = serverReport.updatedAt;
              queued.payload.serverUpdatedAt = serverReport.updatedAt;
            }
          }
        }
        syncedCount += 1;
        await offlineStore.setQueue(user.id, remaining);
      } catch (opError) {
        if (isNetworkError(opError) || opError.status >= 500) {
          break;
        }
        if (opError.status === 401) {
          showToast("Tu sesión expiró. Inicia sesión para sincronizar los cambios guardados.", "error");
          break;
        }
        const affectedOps = remaining.filter((item) => item.reportId === op.reportId);
        if (typeof offlineStore.addFailedOp === "function") {
          for (let i = 0; i < affectedOps.length; i += 1) {
            const affected = affectedOps[i];
            const message = i === 0
              ? opError.message
              : `Detenida por error en operación previa (${opError.message})`;
            await offlineStore.addFailedOp(user.id, affected, message, { status: opError.status || null });
          }
        }
        remaining = remaining.filter((item) => item.reportId !== op.reportId);
        await offlineStore.setQueue(user.id, remaining);
        isolatedFailures += 1;
        showToast(`Cambio rechazado por el servidor (${opError.message}). Los demás reportes seguirán sincronizando.`, "error");
      }
    }

    if (syncedCount > 0 && remaining.length === 0) {
      try {
        const fresh = await apiRequest("/api/reports");
        state.reports = (fresh.reports || []).map((item) => ({
          ...item,
          serverUpdatedAt: item.updatedAt || null
        }));
        state.reportsHasMore = Boolean(fresh.hasMore);
        await offlineStore.saveReports(user.id, state.reports);
        if (activeReport.id) {
          const active = state.reports.find((item) => item.id === activeReport.id);
          if (active) {
            activeReport.status = active.status;
            activeReport.updatedAt = active.updatedAt || null;
            activeReport.serverUpdatedAt = active.serverUpdatedAt || null;
          }
        }
        syncRefreshHandler();
      } catch (_refreshError) {
        // Conservamos la vista local ya actualizada si falla el refresco final.
      }
    }

    if (syncedCount > 0 && isolatedFailures === 0 && !silentIfEmpty) {
      showToast(`${syncedCount} ${syncedCount === 1 ? "cambio sincronizado" : "cambios sincronizados"} con el servidor.`);
    } else if (syncedCount > 0 && isolatedFailures === 0) {
      showToast(`Conexión recuperada: ${syncedCount} ${syncedCount === 1 ? "cambio sincronizado" : "cambios sincronizados"}.`);
    }
    return remaining.length === 0;
  } finally {
    state.isSyncingOffline = false;
    await updateOfflineIndicator();
  }
}
