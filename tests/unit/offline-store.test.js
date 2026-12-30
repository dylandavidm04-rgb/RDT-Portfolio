"use strict";

const {
  coalesceQueue,
  parseAssignedLots,
  expandDetailsByLot,
  buildOfflinePassListReport,
  buildOfflineSendReport,
  saveUser,
  getUser,
  clearUser,
  saveLabors,
  getLabors,
  saveWorkers,
  getWorkers,
  saveReports,
  getReports,
  enqueueOp,
  getQueue,
  clearQueue,
  addFailedOp,
  getFailedOps,
  clearFailedOps
} = require("../../assets/js/offline-store");

describe("almacenamiento y cola offline de RDT", () => {
  test("fusiona múltiples guardados BORRADOR consecutivos del mismo reporte", () => {
    let queue = [];
    queue = coalesceQueue(queue, {
      type: "UPSERT_REPORT",
      reportId: "rep-1",
      payload: { id: "rep-1", status: "BORRADOR", details: [{ workerCode: "101" }] },
      isNewOffline: true
    });
    queue = coalesceQueue(queue, {
      type: "UPSERT_REPORT",
      reportId: "rep-1",
      payload: { id: "rep-1", status: "BORRADOR", details: [{ workerCode: "101" }, { workerCode: "102" }] }
    });

    expect(queue).toHaveLength(1);
    expect(queue[0].payload.details).toHaveLength(2);
    expect(queue[0].isNewOffline).toBe(true);
  });

  test("no fusiona UPSERT después de un PASS_LIST y mantiene el orden causal", () => {
    let queue = [];
    queue = coalesceQueue(queue, {
      type: "UPSERT_REPORT",
      reportId: "rep-1",
      payload: { id: "rep-1", status: "BORRADOR" },
      isNewOffline: true
    });
    queue = coalesceQueue(queue, { type: "PASS_LIST", reportId: "rep-1" });
    queue = coalesceQueue(queue, {
      type: "UPSERT_REPORT",
      reportId: "rep-1",
      payload: { id: "rep-1", status: "EN_JORNADA", details: [{ quantity: "4" }] }
    });
    queue = coalesceQueue(queue, { type: "SEND_REPORT", reportId: "rep-1" });

    expect(queue.map((op) => op.type)).toEqual([
      "UPSERT_REPORT",
      "PASS_LIST",
      "UPSERT_REPORT",
      "SEND_REPORT"
    ]);
  });

  test("elimina por completo operaciones de un borrador creado offline al borrarlo", () => {
    let queue = [];
    queue = coalesceQueue(queue, {
      type: "UPSERT_REPORT",
      reportId: "rep-offline",
      payload: { id: "rep-offline", status: "BORRADOR" },
      isNewOffline: true
    });
    queue = coalesceQueue(queue, { type: "DELETE_REPORT", reportId: "rep-offline" });

    expect(queue).toHaveLength(0);
  });

  test("mantiene DELETE_REPORT cuando el borrador ya existía en el servidor", () => {
    let queue = [];
    queue = coalesceQueue(queue, {
      type: "UPSERT_REPORT",
      reportId: "rep-server",
      payload: { id: "rep-server", status: "BORRADOR" },
      isNewOffline: false
    });
    queue = coalesceQueue(queue, { type: "DELETE_REPORT", reportId: "rep-server" });

    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ type: "DELETE_REPORT", reportId: "rep-server" });
  });

  test("replica las transiciones de estado offline para Reparto y Cierre", () => {
    const draft = {
      id: "rep-2",
      status: "BORRADOR",
      details: [{ workerCode: "101", quantity: "", hours: "", attendance: "PRESENTE" }]
    };
    const inWorkday = buildOfflinePassListReport(draft);
    expect(inWorkday.status).toBe("EN_JORNADA");
    expect(inWorkday.details[0].quantity).toBe("0");
    expect(inWorkday.details[0].hours).toBe("");

    const sent = buildOfflineSendReport(inWorkday);
    expect(sent.status).toBe("ENVIADO");
  });

  test("expande asignaciones con varios lotes al iniciar jornada offline", () => {
    expect(parseAssignedLots("lote 03, lote 04")).toEqual(["lote 03", "lote 04"]);
    const draft = {
      id: "rep-multi-lot",
      status: "BORRADOR",
      details: [
        { workerCode: "101", laborId: "desmache", location: "lote 2, lote 3", attendance: "PRESENTE", quantity: "", hours: "" },
        { workerCode: "102", laborId: "desmache", location: "lote 4, lote 5", attendance: "AUSENTE", novelty: "AUSENCIA", quantity: "0", hours: "0" }
      ]
    };
    const inWorkday = buildOfflinePassListReport(draft);
    expect(inWorkday.status).toBe("EN_JORNADA");
    expect(inWorkday.details).toHaveLength(3);
    expect(inWorkday.details[0]).toMatchObject({ workerCode: "101", location: "lote 2", quantity: "0", hours: "" });
    expect(inWorkday.details[1]).toMatchObject({ workerCode: "101", location: "lote 3", quantity: "0", hours: "" });
    expect(inWorkday.details[2]).toMatchObject({ workerCode: "102", location: "lote 4, lote 5", attendance: "AUSENTE" });
    expect(expandDetailsByLot(inWorkday.details)).toHaveLength(3);
  });

  test("guarda y recupera usuario, padrón, reportes y cola en almacenamiento local", async () => {
    await clearQueue("u1");
    await saveUser({ id: "u1", name: "Coordinador", role: "COORDINATOR", farm: "Tábano" });
    await saveWorkers("u1", "Tábano", [{ code: "101", name: "Carlos Hernández" }]);
    await saveReports("u1", [{ id: "r1", date: "2026-11-17", status: "BORRADOR", details: [] }]);
    await enqueueOp("u1", { type: "UPSERT_REPORT", reportId: "r1", payload: { id: "r1", status: "BORRADOR" } });

    expect((await getUser()).id).toBe("u1");
    expect(await getWorkers("u1", "Tábano")).toHaveLength(1);
    expect(await getReports("u1")).toHaveLength(1);
    expect(await getQueue("u1")).toHaveLength(1);

    await clearUser();
    expect(await getUser()).toBeNull();
  });

  test("aisla catálogo de labores offline por usuario y finca, conserva rendimiento al expandir y gestiona fallos", async () => {
    await saveLabors("u-tabano", "Tábano", [{ id: "deshoje-tabano", name: "Deshoje Tábano" }]);
    await saveLabors("u-venecia", "Venecia", [{ id: "desmache", name: "Desmache" }]);
    expect(await getLabors("u-tabano", "Tábano")).toEqual([{ id: "deshoje-tabano", name: "Deshoje Tábano" }]);
    expect(await getLabors("u-venecia", "Venecia")).toEqual([{ id: "desmache", name: "Desmache" }]);

    const expanded = expandDetailsByLot([
      { workerCode: "101", laborId: "desmache", location: "Lote 1, Lote 2", attendance: "PRESENTE", quantity: "5", hours: "4" }
    ], { resetPerformance: false });
    expect(expanded).toHaveLength(2);
    expect(expanded[0]).toMatchObject({ location: "Lote 1", quantity: "5", hours: "4" });
    expect(expanded[1]).toMatchObject({ location: "Lote 2", quantity: "5", hours: "4" });

    await clearFailedOps("u1");
    await addFailedOp("u1", { id: "op-1", type: "UPSERT_REPORT", reportId: "r-conflict" }, "Conflicto 409");
    expect(await getFailedOps("u1")).toHaveLength(1);
    await clearFailedOps("u1");
    expect(await getFailedOps("u1")).toEqual([]);
  });
});
