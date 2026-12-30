(function (root) {
  "use strict";

  const lotsDomain = (typeof require === "function" && typeof module !== "undefined" && module.exports)
    ? require("./domain-lots")
    : root.RDT_LOTS;
  if (!lotsDomain) {
    throw new Error("RDT_LOTS debe cargarse antes de offline-store.js");
  }
  const { parseAssignedLots, expandDetailsByLot } = lotsDomain;

  const DB_NAME = "RDT_OfflineDB";
  const STORE_NAME = "kv";
  const FALLBACK_PREFIX = "rdt-offline:";
  const memoryFallback = new Map();
  let dbPromise = null;

  function openDb() {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        request.onsuccess = () => {
          request.result.onversionchange = () => request.result.close();
          resolve(request.result);
        };
        request.onerror = () => {
          dbPromise = null;
          resolve(null);
        };
        request.onblocked = () => resolve(null);
      } catch (_err) {
        dbPromise = null;
        resolve(null);
      }
    });
    return dbPromise;
  }

  function readFallback(key) {
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(`${FALLBACK_PREFIX}${key}`);
        return raw ? JSON.parse(raw) : null;
      }
    } catch (_err) {}
    return memoryFallback.has(key) ? memoryFallback.get(key) : null;
  }

  function writeFallback(key, value) {
    memoryFallback.set(key, value);
    try {
      if (typeof localStorage !== "undefined") {
        if (value === null || value === undefined) {
          localStorage.removeItem(`${FALLBACK_PREFIX}${key}`);
        } else {
          localStorage.setItem(`${FALLBACK_PREFIX}${key}`, JSON.stringify(value));
        }
      }
    } catch (_err) {}
  }

  async function readValue(key) {
    const db = await openDb();
    if (!db) return readFallback(key);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result === undefined ? readFallback(key) : req.result);
        req.onerror = () => resolve(readFallback(key));
      } catch (_err) {
        resolve(readFallback(key));
      }
    });
  }

  async function writeValue(key, value) {
    const db = await openDb();
    if (!db) {
      writeFallback(key, value);
      return;
    }
    if (value === null || value === undefined) {
      writeFallback(key, null);
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        if (value === null || value === undefined) store.delete(key);
        else store.put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => {
          writeFallback(key, value);
          resolve();
        };
        tx.onabort = () => {
          writeFallback(key, value);
          resolve();
        };
      } catch (_err) {
        writeFallback(key, value);
        resolve();
      }
    });
  }

  async function deleteKeys(predicate) {
    if (typeof predicate !== "function") return;
    for (const key of Array.from(memoryFallback.keys())) {
      if (predicate(key)) memoryFallback.delete(key);
    }
    try {
      if (typeof localStorage !== "undefined") {
        const toRemove = [];
        for (let i = 0; i < localStorage.length; i += 1) {
          const storageKey = localStorage.key(i);
          if (storageKey && storageKey.startsWith(FALLBACK_PREFIX)) {
            const logicalKey = storageKey.slice(FALLBACK_PREFIX.length);
            if (predicate(logicalKey)) toRemove.push(storageKey);
          }
        }
        for (const storageKey of toRemove) {
          localStorage.removeItem(storageKey);
        }
      }
    } catch (_err) {}
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        if (typeof store.getAllKeys === "function") {
          const keysReq = store.getAllKeys();
          keysReq.onsuccess = () => {
            const keys = Array.isArray(keysReq.result) ? keysReq.result : [];
            for (const key of keys) {
              if (predicate(String(key))) store.delete(key);
            }
          };
        } else if (typeof store.openCursor === "function") {
          const cursorReq = store.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) return;
            if (predicate(String(cursor.key))) cursor.delete();
            cursor.continue();
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch (_err) {
        resolve();
      }
    });
  }

  function coalesceQueue(queue, nextOp) {
    const list = Array.isArray(queue) ? queue.slice() : [];
    const op = {
      id: nextOp.id || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      type: nextOp.type,
      reportId: nextOp.reportId,
      payload: nextOp.payload || null,
      isNewOffline: Boolean(nextOp.isNewOffline),
      createdAt: nextOp.createdAt || new Date().toISOString()
    };

    if (op.type === "UPSERT_REPORT") {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const prev = list[i];
        if (prev.reportId !== op.reportId) continue;
        if (prev.type === "UPSERT_REPORT" && prev.payload?.status === op.payload?.status) {
          const expectedUpdatedAt = prev.payload?.expectedUpdatedAt ?? op.payload?.expectedUpdatedAt;
          const mergedPayload = op.payload
            ? (expectedUpdatedAt ? { ...op.payload, expectedUpdatedAt } : { ...op.payload })
            : op.payload;
          list[i] = {
            ...op,
            id: prev.id,
            payload: mergedPayload,
            isNewOffline: prev.isNewOffline || op.isNewOffline
          };
          return list;
        }
        break;
      }
      list.push(op);
      return list;
    }

    if (op.type === "DELETE_REPORT") {
      const hadOnlyNewOfflineOps = list.some((item) => item.reportId === op.reportId && item.isNewOffline)
        && !list.some((item) => item.reportId === op.reportId && (item.type === "PASS_LIST" || item.type === "SEND_REPORT"));
      const filtered = list.filter((item) => item.reportId !== op.reportId);
      if (!hadOnlyNewOfflineOps) {
        filtered.push(op);
      }
      return filtered;
    }

    list.push(op);
    return list;
  }

  function buildOfflinePassListReport(report) {
    return {
      ...report,
      status: "EN_JORNADA",
      updatedAt: new Date().toISOString(),
      serverUpdatedAt: report.serverUpdatedAt ?? report.updatedAt ?? null,
      details: expandDetailsByLot(report.details || [], {
        resetPerformance: true,
        quantityValue: "0",
        hoursValue: ""
      })
    };
  }

  function buildOfflineSendReport(report) {
    return {
      ...report,
      status: "ENVIADO",
      updatedAt: new Date().toISOString(),
      serverUpdatedAt: report.serverUpdatedAt ?? report.updatedAt ?? null
    };
  }

  async function saveUser(user) {
    await writeValue("offline_user", user || null);
  }

  async function getUser() {
    return readValue("offline_user");
  }

  async function clearUser() {
    await writeValue("offline_user", null);
  }

  async function saveFarms(farms) {
    if (!Array.isArray(farms)) return;
    await writeValue("farms_catalog", farms);
  }

  async function getFarms() {
    const cached = await readValue("farms_catalog");
    return Array.isArray(cached) ? cached : [];
  }

  async function saveLabors(userIdOrLabors, farm, labors) {
    if (Array.isArray(userIdOrLabors)) {
      await writeValue("labors", userIdOrLabors);
      return;
    }
    if (!userIdOrLabors || !farm || !Array.isArray(labors)) return;
    await writeValue(`labors:${userIdOrLabors}:${farm}`, labors);
  }

  async function getLabors(userId, farm) {
    const key = userId && farm ? `labors:${userId}:${farm}` : "labors";
    const cached = await readValue(key);
    return Array.isArray(cached) ? cached : null;
  }

  async function getFailedOps(userId) {
    if (!userId) return [];
    const cached = await readValue(`failed_ops:${userId}`);
    return Array.isArray(cached) ? cached : [];
  }

  async function setFailedOps(userId, ops) {
    if (!userId) return;
    await writeValue(`failed_ops:${userId}`, Array.isArray(ops) ? ops : []);
  }

  async function addFailedOp(userId, op, errorMessage, meta = {}) {
    if (!userId || !op) return [];
    const current = await getFailedOps(userId);
    const entry = {
      ...op,
      errorMessage: String(errorMessage || "Error de sincronización"),
      failedAt: new Date().toISOString()
    };
    if (meta && meta.status) {
      entry.errorStatus = Number(meta.status) || null;
    }
    const updated = [
      ...current.filter((item) => item.id !== op.id),
      entry
    ];
    await setFailedOps(userId, updated);
    return updated;
  }

  async function clearFailedOps(userId) {
    await setFailedOps(userId, []);
  }

  async function clearUserData(userId, { keepPendingQueue = false, pendingReportIds = [] } = {}) {
    await clearUser();
    if (!userId) return;

    const userPrefixLabors = `labors:${userId}:`;
    const userPrefixWorkers = `workers:${userId}:`;
    await deleteKeys((key) => (
      key.startsWith(userPrefixLabors)
      || key.startsWith(userPrefixWorkers)
      || (!keepPendingQueue && (
        key === "labors"
        || key === `reports:${userId}`
        || key === `queue:${userId}`
        || key === `failed_ops:${userId}`
      ))
    ));

    if (keepPendingQueue) {
      const keepIds = new Set(Array.isArray(pendingReportIds) ? pendingReportIds.filter(Boolean) : []);
      if (keepIds.size === 0) {
        await deleteKeys((key) => key === `reports:${userId}`);
      } else {
        const cachedReports = await getReports(userId);
        const unsyncedReports = cachedReports.filter((item) => item && keepIds.has(item.id));
        if (unsyncedReports.length > 0) {
          await saveReports(userId, unsyncedReports);
        } else {
          await deleteKeys((key) => key === `reports:${userId}`);
        }
      }
    }
  }

  async function saveWorkers(userId, farm, workers) {
    if (!userId || !farm || !Array.isArray(workers)) return;
    await writeValue(`workers:${userId}:${farm}`, workers);
  }

  async function getWorkers(userId, farm) {
    if (!userId || !farm) return [];
    const cached = await readValue(`workers:${userId}:${farm}`);
    return Array.isArray(cached) ? cached : [];
  }

  async function saveReports(userId, reports) {
    if (!userId || !Array.isArray(reports)) return;
    await writeValue(`reports:${userId}`, reports);
  }

  async function getReports(userId) {
    if (!userId) return [];
    const cached = await readValue(`reports:${userId}`);
    return Array.isArray(cached) ? cached : [];
  }

  async function getQueue(userId) {
    if (!userId) return [];
    const cached = await readValue(`queue:${userId}`);
    return Array.isArray(cached) ? cached : [];
  }

  async function setQueue(userId, queue) {
    if (!userId) return;
    await writeValue(`queue:${userId}`, Array.isArray(queue) ? queue : []);
  }

  async function enqueueOp(userId, op) {
    if (!userId || !op) return [];
    const current = await getQueue(userId);
    const updated = coalesceQueue(current, op);
    await setQueue(userId, updated);
    return updated;
  }

  async function clearQueue(userId) {
    await setQueue(userId, []);
  }

  const api = {
    coalesceQueue,
    parseAssignedLots,
    expandDetailsByLot,
    buildOfflinePassListReport,
    buildOfflineSendReport,
    saveUser,
    getUser,
    clearUser,
    saveFarms,
    getFarms,
    saveLabors,
    getLabors,
    saveWorkers,
    getWorkers,
    saveReports,
    getReports,
    getQueue,
    setQueue,
    enqueueOp,
    clearQueue,
    getFailedOps,
    setFailedOps,
    addFailedOp,
    clearFailedOps,
    clearUserData
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.RDTOfflineStore = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
