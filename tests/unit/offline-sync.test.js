"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { afterEach, beforeEach, describe, expect, test } = require("@jest/globals");
const offlineStore = require("../../assets/js/offline-store");

function loadApiClient({ state, activeReport, showToast, fetchImpl, navigatorObj, documentObj }) {
  const sourcePath = path.join(__dirname, "..", "..", "assets", "js", "api-client.js");
  let code = fs.readFileSync(sourcePath, "utf8");
  // Adaptar las 2 importaciones y exportaciones ESM para probar el código real bajo Jest CommonJS.
  code = code
    .replace(/^import\s+\{[^}]+\}\s+from\s+"\.\/state\.js";\r?\n/m, "")
    .replace(/^import\s+\{[^}]+\}\s+from\s+"\.\/utils\.js";\r?\n/m, "")
    .replace(/^export\s+(async\s+)?function\s+/gm, "$1function ");

  const factory = new Function(
    "activeReport",
    "offlineStore",
    "state",
    "showToast",
    "fetch",
    "navigator",
    "document",
    "console",
    `${code}\nreturn { apiRequest, isNetworkError, registerSyncRefreshHandler, syncPendingOperations, updateOfflineIndicator };`
  );
  return factory(activeReport, offlineStore, state, showToast, fetchImpl, navigatorObj, documentObj, console);
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload
  };
}

describe("drenaje offline en api-client.js (401, 409 y 500)", () => {
  const userId = "coord-drain-test";
  let state;
  let activeReport;
  let toasts;
  let indicator;
  let documentObj;
  let navigatorObj;

  beforeEach(async () => {
    await offlineStore.clearQueue(userId);
    await offlineStore.clearFailedOps(userId);
    state = {
      currentUser: { id: userId, role: "COORDINATOR", farm: "Tábano" },
      reports: [],
      reportsHasMore: false,
      isSyncingOffline: false
    };
    activeReport = { id: null, status: null, updatedAt: null, serverUpdatedAt: null };
    toasts = [];
    const classes = new Set();
    indicator = {
      lastChild: { textContent: "" },
      classList: {
        toggle: (name, flag) => (flag ? classes.add(name) : classes.delete(name)),
        contains: (name) => classes.has(name)
      }
    };
    documentObj = { getElementById: (id) => (id === "offline-indicator" ? indicator : null) };
    navigatorObj = { onLine: true };
  });

  afterEach(async () => {
    await offlineStore.clearQueue(userId);
    await offlineStore.clearFailedOps(userId);
  });

  test("401 detiene el drenaje sin descartar ni aislar operaciones y muestra aviso de sesión expirada", async () => {
    await offlineStore.setQueue(userId, [
      { id: "op-1", type: "UPSERT_REPORT", reportId: "rep-1", payload: { id: "rep-1", status: "BORRADOR" } },
      { id: "op-2", type: "UPSERT_REPORT", reportId: "rep-2", payload: { id: "rep-2", status: "BORRADOR" } }
    ]);

    const fetchMock = jest.fn(async () => jsonResponse(401, { error: "Inicia sesión para continuar." }));
    const client = loadApiClient({
      state,
      activeReport,
      showToast: (msg, type) => toasts.push({ msg, type }),
      fetchImpl: fetchMock,
      navigatorObj,
      documentObj
    });

    const drained = await client.syncPendingOperations();
    expect(drained).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await offlineStore.getQueue(userId)).toHaveLength(2);
    expect(await offlineStore.getFailedOps(userId)).toEqual([]);
    expect(state.isSyncingOffline).toBe(false);
    expect(toasts).toContainEqual({
      msg: expect.stringMatching(/sesión expiró/i),
      type: "error"
    });
  });

  test("409 aísla el reporte en conflicto junto con sus operaciones dependientes y continúa sincronizando otros reportes", async () => {
    await offlineStore.setQueue(userId, [
      { id: "op-c1", type: "UPSERT_REPORT", reportId: "rep-conflict", payload: { id: "rep-conflict", status: "EN_JORNADA" } },
      { id: "op-ok", type: "UPSERT_REPORT", reportId: "rep-ok", payload: { id: "rep-ok", status: "BORRADOR" } },
      { id: "op-c2", type: "SEND_REPORT", reportId: "rep-conflict", payload: null },
      { id: "op-ok-pass", type: "PASS_LIST", reportId: "rep-ok", payload: null }
    ]);

    const calls = [];
    const fetchMock = jest.fn(async (url, opts = {}) => {
      calls.push(`${opts.method || "GET"} ${url}`);
      if (url === "/api/reports" && opts.method === "POST") {
        const body = JSON.parse(opts.body);
        if (body.id === "rep-conflict") {
          return jsonResponse(409, { error: "Este reporte fue modificado en otro dispositivo." });
        }
        return jsonResponse(200, { report: { id: body.id, status: body.status, updatedAt: "2026-12-21T12:00:00.000Z" } });
      }
      if (url === "/api/reports/rep-ok/pass-list" && opts.method === "POST") {
        return jsonResponse(200, { report: { id: "rep-ok", status: "EN_JORNADA", updatedAt: "2026-12-21T12:01:00.000Z" } });
      }
      if (url === "/api/reports" && (!opts.method || opts.method === "GET")) {
        return jsonResponse(200, {
          reports: [{ id: "rep-ok", status: "EN_JORNADA", updatedAt: "2026-12-21T12:01:00.000Z" }],
          hasMore: false
        });
      }
      throw new Error(`Llamada inesperada: ${opts.method} ${url}`);
    });

    const onRefresh = jest.fn();
    const client = loadApiClient({
      state,
      activeReport,
      showToast: (msg, type) => toasts.push({ msg, type }),
      fetchImpl: fetchMock,
      navigatorObj,
      documentObj
    });
    client.registerSyncRefreshHandler(onRefresh);

    const drained = await client.syncPendingOperations();
    expect(drained).toBe(true);
    expect(await offlineStore.getQueue(userId)).toEqual([]);

    const failed = await offlineStore.getFailedOps(userId);
    expect(failed).toHaveLength(2);
    expect(failed.map((op) => ({ id: op.id, errorStatus: op.errorStatus }))).toEqual([
      { id: "op-c1", errorStatus: 409 },
      { id: "op-c2", errorStatus: 409 }
    ]);
    expect(failed[0].errorMessage).toMatch(/otro dispositivo/i);
    expect(failed[1].errorMessage).toMatch(/Detenida por error en operación previa/i);

    expect(calls).toContain("POST /api/reports/rep-ok/pass-list");
    expect(calls).not.toContain("POST /api/reports/rep-conflict/send");
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(indicator.classList.contains("is-failed")).toBe(true);
    expect(toasts.some((t) => t.type === "error" && /rechazado por el servidor/i.test(t.msg))).toBe(true);
  });

  test("500 detiene el drenaje conservando la cola intacta para reintento y sin marcar errores permanentes", async () => {
    await offlineStore.setQueue(userId, [
      { id: "op-ok-1", type: "UPSERT_REPORT", reportId: "rep-1", payload: { id: "rep-1", status: "BORRADOR" } },
      { id: "op-500", type: "UPSERT_REPORT", reportId: "rep-2", payload: { id: "rep-2", status: "BORRADOR" } },
      { id: "op-after", type: "SEND_REPORT", reportId: "rep-1", payload: null }
    ]);

    const fetchMock = jest.fn(async (_url, opts = {}) => {
      if (opts.method === "POST") {
        const body = JSON.parse(opts.body);
        if (body.id === "rep-1") {
          return jsonResponse(200, { report: { id: "rep-1", status: "BORRADOR", updatedAt: "2026-12-21T12:00:00.000Z" } });
        }
        return jsonResponse(500, { error: "Ocurrió un error interno al procesar la solicitud." });
      }
      throw new Error(`Llamada inesperada: ${opts.method} ${_url}`);
    });

    const client = loadApiClient({
      state,
      activeReport,
      showToast: (msg, type) => toasts.push({ msg, type }),
      fetchImpl: fetchMock,
      navigatorObj,
      documentObj
    });

    const drained = await client.syncPendingOperations();
    expect(drained).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const remaining = await offlineStore.getQueue(userId);
    expect(remaining.map((op) => op.id)).toEqual(["op-500", "op-after"]);
    expect(await offlineStore.getFailedOps(userId)).toEqual([]);
    expect(state.isSyncingOffline).toBe(false);
    expect(indicator.classList.contains("is-pending")).toBe(true);
  });
});
