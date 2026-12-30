"use strict";

const crypto = require("node:crypto");
const { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } = require("@jest/globals");
const ExcelJS = require("exceljs");
const { Pool } = require("pg");
const request = require("supertest");
const { createServer } = require("../../server");

const databaseUrl = process.env.RDT_TEST_DATABASE_URL;
if (!databaseUrl && String(process.env.CI || "").toLowerCase() === "true") {
  throw new Error("RDT_TEST_DATABASE_URL es obligatoria cuando CI=true para ejecutar pruebas de integración API.");
}
const integration = databaseUrl ? describe : describe.skip;
let adminPool;
let pool;
let application;
let schema;
let api;

function sameOriginAgent(server) {
  const client = request.agent(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const method of ["post", "put", "patch", "delete"]) {
    const original = client[method].bind(client);
    client[method] = (urlPath) => original(urlPath)
      .set("Origin", origin)
      .set("Content-Type", "application/json");
  }
  return client;
}

async function teardownCase() {
  if (application?.server.listening) {
    await new Promise((resolve, reject) => {
      application.server.close((error) => error ? reject(error) : resolve());
      application.server.closeIdleConnections?.();
      application.server.closeAllConnections?.();
    });
  }
  if (application) {
    await application.close();
    application = null;
  }
  pool = null;
  api = null;
  if (adminPool && schema) {
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    schema = null;
  }
}

integration("administración de coordinadores, operativos y labores", () => {
  beforeAll(async () => {
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query("SELECT 1");
  }, 30_000);

  beforeEach(async () => {
    schema = `rdt_admin_${crypto.randomBytes(8).toString("hex")}`;
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`
    });
    application = await createServer({
      pool,
      taiwanPassword: "TaiwanPass2026!",
      tabanoPassword: "TabanoPass2026!",
      veneciaPassword: "VeneciaPass2026!",
      adminTaiwanPassword: "AdminTaiwanPass2026!",
      adminTabanoPassword: "AdminTabanoPass2026!",
      adminVeneciaPassword: "AdminVeneciaPass2026!",
      adminPassword: "AdminPassword2026!",
      workers: [{ code: "123", name: "Operativo Tábano" }],
      taiwanWorkers: [],
      veneciaWorkers: [{ code: "789", name: "Operativo Venecia" }]
    });
    await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
    api = sameOriginAgent(application.server);
  }, 30_000);

  afterEach(async () => {
    await teardownCase();
  }, 30_000);

  afterAll(async () => {
    if (application?.server.listening) {
      await new Promise((resolve, reject) => {
        application.server.close((error) => error ? reject(error) : resolve());
        application.server.closeIdleConnections?.();
        application.server.closeAllConnections?.();
      });
    }
    if (application) await application.close();
    if (adminPool) {
      if (schema) await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await adminPool.end();
    }
  }, 30_000);

  test("protege la administración y publica los nuevos registros en los flujos coordinadores", async () => {
    const adminLogin = await api.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user).toMatchObject({ role: "ADMIN", farm: null });
    expect(adminLogin.body.user.farms).toEqual([]);
    expect((await api.get("/api/admin/coordinators")).status).toBe(200);

    const coordinator = sameOriginAgent(application.server);
    const coordinatorLogin = await coordinator.post("/api/auth/login").send({
      username: "taiwan", password: "TaiwanPass2026!"
    });
    expect(coordinatorLogin.status).toBe(200);
    expect((await coordinator.get("/api/admin/workers")).status).toBe(403);

    const createdWorker = await api.post("/api/admin/workers").send({
      farm: "Taiwan", code: "TW-ADMIN-1", name: "Operativo creado por administrador"
    });
    expect(createdWorker.status).toBe(201);
    expect((await coordinator.get("/api/workers?farm=Taiwan")).body.workers).toContainEqual({
      code: "TW-ADMIN-1", name: "Operativo creado por administrador"
    });

    const missingSection = await api.post("/api/admin/labors").send({
      code: "cosecha-caja", name: "Cosecha por caja", unit: "Caja"
    });
    expect(missingSection.status).toBe(400);

    const invalidSection = await api.post("/api/admin/labors").send({
      code: "cosecha-caja", name: "Cosecha por caja", unit: "Caja", coordinatorType: "Otro"
    });
    expect(invalidSection.status).toBe(400);

    const createdLabor = await api.post("/api/admin/labors").send({
      code: "cosecha-caja", name: "Cosecha por caja", unit: "Caja", coordinatorType: "Empacadora"
    });
    expect(createdLabor.status).toBe(201);
    expect(createdLabor.body.labor.coordinatorType).toBe("Empacadora");

    const invalidEmbolse = await api.post("/api/admin/labors").send({
      code: "8", name: "Embolse", unit: "Hectárea", coordinatorType: "Empacadora"
    });
    expect(invalidEmbolse.status).toBe(400);

    const customEmbolse = await api.post("/api/admin/labors").send({
      code: "8", name: "Embolse", unit: "Hectárea", coordinatorType: "Campo"
    });
    expect(customEmbolse.status).toBe(201);
    expect(customEmbolse.body.labor.coordinatorType).toBe("Campo");

    const createdCoordinator = await api.post("/api/admin/coordinators").send({
      name: "Coordinador de varias fincas",
      username: "multi-farm",
      password: "MultiFarmPassword2026!",
      type: "Empacadora",
      farms: ["Tábano", "Venecia"],
      workers: [{ farm: "Tábano", code: "123" }]
    });
    expect(createdCoordinator.status).toBe(201);
    expect(JSON.stringify(createdCoordinator.body)).not.toMatch(/password|hash/i);

    const multiFarm = sameOriginAgent(application.server);
    const multiLogin = await multiFarm.post("/api/auth/login").send({
      username: "multi-farm", password: "MultiFarmPassword2026!"
    });
    expect(multiLogin.status).toBe(200);
    expect(multiLogin.body.user.role).toBe("COORDINATOR");
    expect(new Set(multiLogin.body.user.farms)).toEqual(new Set(["Tábano", "Venecia"]));
    expect((await multiFarm.get("/api/workers?farm=Taiwan")).status).toBe(403);
    expect((await multiFarm.get("/api/labors")).body.labors).toContainEqual({
      id: "cosecha-caja",
      name: "Cosecha por caja",
      unit: "Caja",
      process: "Personalizadas",
      coordinatorType: "Empacadora",
      externalCode: ""
    });
    expect((await coordinator.get("/api/labors")).body.labors.some(
      (labor) => labor.id === "cosecha-caja"
    )).toBe(false);
    expect((await api.get("/api/admin/labors")).body.labors).toContainEqual(
      expect.objectContaining({ id: "8", coordinatorType: "Campo" })
    );
    expect((await multiFarm.get("/api/labors")).body.labors.some(
      (labor) => labor.id === "8" || labor.name.toLowerCase() === "embolse"
    )).toBe(false);
    expect((await coordinator.get("/api/labors")).body.labors.some(
      (labor) => labor.id === "8"
    )).toBe(true);
    expect((await api.delete("/api/admin/labors/8")).status).toBe(200);

    const report = await multiFarm.post("/api/reports").send({
      id: "dynamic-labor-admin-test",
      date: "2099-12-30",
      farm: "Tábano",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "cosecha-caja",
        location: "Lote 1",
        quantity: "0",
        unit: "Caja",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PENDIENTE",
        observation: ""
      }]
    });
    expect(report.status).toBe(200);
    expect(report.body.report.details[0]).toMatchObject({ laborId: "cosecha-caja", unit: "Caja" });

    const exported = await multiFarm
      .get("/api/reports/dynamic-labor-admin-test/export")
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => callback(null, Buffer.concat(chunks)));
      });
    expect(exported.status).toBe(200);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.body);
    const sheet = workbook.getWorksheet("RDT");
    expect(sheet).toBeDefined();
    expect(sheet.getCell("K12").value.result).toBe("Cosecha por caja");
    expect(sheet.getCell("BA12").value).toBe("Caja");

    // Eliminación de operativo, labor y coordinador por el administrador
    expect((await coordinator.delete("/api/admin/workers/Taiwan/TW-ADMIN-1")).status).toBe(403);
    const deletedWorker = await api.delete("/api/admin/workers/Taiwan/TW-ADMIN-1");
    expect(deletedWorker.status).toBe(200);
    expect((await coordinator.get("/api/workers?farm=Taiwan")).body.workers).not.toContainEqual({
      code: "TW-ADMIN-1", name: "Operativo creado por administrador"
    });

    const deletedLabor = await api.delete("/api/admin/labors/cosecha-caja");
    expect(deletedLabor.status).toBe(200);
    expect((await multiFarm.get("/api/labors")).body.labors).not.toContainEqual(
      expect.objectContaining({ id: "cosecha-caja" })
    );

    const deletedCoordinator = await api.delete(`/api/admin/coordinators/${encodeURIComponent(createdCoordinator.body.coordinator.id)}`);
    expect(deletedCoordinator.status).toBe(200);
    expect((await api.get("/api/admin/coordinators")).body.coordinators).not.toContainEqual(
      expect.objectContaining({ id: createdCoordinator.body.coordinator.id })
    );
  }, 30_000);

  test("aisla datos por finca para FARM_ADMIN, permite edición CRUD y entrega métricas de Dashboard", async () => {
    const adminTabano = sameOriginAgent(application.server);
    const tabanoLogin = await adminTabano.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    });
    expect(tabanoLogin.status).toBe(200);
    expect(tabanoLogin.body.user).toMatchObject({
      role: "FARM_ADMIN",
      farm: "Tábano",
      farms: ["Tábano"]
    });
    expect((await adminTabano.get("/api/reports")).status).toBe(403);
    expect((await adminTabano.get("/api/admin/workers?farm=Venecia")).status).toBe(403);

    const adminVenecia = sameOriginAgent(application.server);
    const veneciaLogin = await adminVenecia.post("/api/auth/login").send({
      username: "admin_venecia", password: "AdminVeneciaPass2026!"
    });
    expect(veneciaLogin.status).toBe(200);
    expect(veneciaLogin.body.user).toMatchObject({ role: "FARM_ADMIN", farm: "Venecia" });

    // Operativos visibles solo para la finca asignada
    const tabanoWorkersList = await adminTabano.get("/api/admin/workers");
    expect(tabanoWorkersList.status).toBe(200);
    expect(tabanoWorkersList.body.workers.every((w) => w.farm === "Tábano")).toBe(true);
    expect(tabanoWorkersList.body.workers).toContainEqual({
      farm: "Tábano", code: "123", name: "Operativo Tábano"
    });

    // Bloqueo cruzado de creación, edición y borrado en otra finca
    expect((await adminTabano.post("/api/admin/workers").send({
      farm: "Venecia", code: "VEN-X", name: "Intruso"
    })).status).toBe(403);
    expect((await adminTabano.put("/api/admin/workers/Venecia/789").send({
      code: "789", name: "Alterado"
    })).status).toBe(403);
    expect((await adminTabano.delete("/api/admin/workers/Venecia/789")).status).toBe(403);
    expect((await adminTabano.post("/api/admin/coordinators").send({
      name: "Intruso Venecia",
      username: "intruso-ven",
      password: "IntrusoPass2026!",
      type: "Campo",
      farms: ["Venecia"],
      workers: []
    })).status).toBe(403);
    expect((await adminTabano.put("/api/admin/coordinators/coordinator-venecia").send({
      name: "Alterado",
      username: "venecia",
      type: "Campo",
      workers: []
    })).status).toBe(403);
    expect((await adminTabano.delete("/api/admin/coordinators/coordinator-venecia")).status).toBe(403);

    // Crear y editar operativo en Tábano
    const createdWorker = await adminTabano.post("/api/admin/workers").send({
      farm: "Tábano", code: "TB-90", name: "Operativo Nuevo Tábano"
    });
    expect(createdWorker.status).toBe(201);
    const updatedWorker = await adminTabano.put("/api/admin/workers/T%C3%A1bano/TB-90").send({
      code: "TB-91", name: "Operativo Editado Tábano"
    });
    expect(updatedWorker.status).toBe(200);
    expect(updatedWorker.body.worker).toEqual({
      farm: "Tábano", code: "TB-91", name: "Operativo Editado Tábano"
    });

    // Crear y editar coordinador exclusivo de Tábano
    const createdCoord = await adminTabano.post("/api/admin/coordinators").send({
      name: "Coord Aux Tábano",
      username: "aux_tabano",
      password: "AuxTabanoPass2026!",
      type: "Campo",
      farms: ["Tábano"],
      workers: [{ farm: "Tábano", code: "TB-91" }]
    });
    expect(createdCoord.status).toBe(201);
    const coordId = createdCoord.body.coordinator.id;

    const coordAgent = sameOriginAgent(application.server);
    expect((await coordAgent.post("/api/auth/login").send({
      username: "aux_tabano", password: "AuxTabanoPass2026!"
    })).status).toBe(200);
    expect((await coordAgent.get("/api/workers?farm=T%C3%A1bano")).body.workers).toEqual([
      { code: "TB-91", name: "Operativo Editado Tábano" }
    ]);

    const updatedCoord = await adminTabano.put(`/api/admin/coordinators/${encodeURIComponent(coordId)}`).send({
      name: "Coord Aux Tábano Editado",
      username: "aux_tabano",
      password: "AuxTabanoNew2026!",
      type: "Empacadora",
      workers: [{ farm: "Tábano", code: "123" }, { farm: "Tábano", code: "TB-91" }]
    });
    expect(updatedCoord.status).toBe(200);
    expect(updatedCoord.body.coordinator).toMatchObject({
      name: "Coord Aux Tábano Editado",
      type: "Empacadora",
      farms: ["Tábano"]
    });
    // La sesión previa del coordinador debió revocarse al cambiar contraseña
    expect((await coordAgent.get("/api/reports")).status).toBe(401);
    expect((await coordAgent.post("/api/auth/login").send({
      username: "aux_tabano", password: "AuxTabanoNew2026!"
    })).status).toBe(200);

    // Crear y editar labor exclusiva de Tábano, y editar una labor base solo para Tábano
    const createdLabor = await adminTabano.post("/api/admin/labors").send({
      code: "deshoje-tabano",
      name: "Deshoje Finca Tábano",
      unit: "Mata",
      coordinatorType: "Campo",
      process: "Cultivo / campo"
    });
    expect(createdLabor.status).toBe(201);
    expect(createdLabor.body.labor).toMatchObject({
      id: "deshoje-tabano",
      farm: "Tábano",
      isCustom: true,
      coordinatorType: "Campo"
    });

    const editedLabor = await adminTabano.put("/api/admin/labors/deshoje-tabano").send({
      name: "Deshoje Selectivo Tábano",
      unit: "Hectárea",
      coordinatorType: "Campo",
      process: "Cultivo / campo"
    });
    expect(editedLabor.status).toBe(200);
    expect(editedLabor.body.labor.name).toBe("Deshoje Selectivo Tábano");

    const editedBaseLabor = await adminTabano.put("/api/admin/labors/desmache").send({
      name: "Desmache Técnico Tábano",
      unit: "Hectárea",
      coordinatorType: "Campo",
      process: "Cultivo / campo"
    });
    expect(editedBaseLabor.status).toBe(200);

    // Verificar aislamiento del catálogo de labores entre Tábano y Venecia
    const tabanoCoord = sameOriginAgent(application.server);
    expect((await tabanoCoord.post("/api/auth/login").send({
      username: "tabano", password: "TabanoPass2026!"
    })).status).toBe(200);
    const veneciaCoord = sameOriginAgent(application.server);
    expect((await veneciaCoord.post("/api/auth/login").send({
      username: "venecia", password: "VeneciaPass2026!"
    })).status).toBe(200);

    const tabanoLabors = (await tabanoCoord.get("/api/labors")).body.labors;
    const veneciaLabors = (await veneciaCoord.get("/api/labors")).body.labors;
    expect(tabanoLabors).toContainEqual(expect.objectContaining({ id: "deshoje-tabano", name: "Deshoje Selectivo Tábano" }));
    expect(tabanoLabors).toContainEqual(expect.objectContaining({ id: "desmache", name: "Desmache Técnico Tábano" }));
    expect(veneciaLabors.some((l) => l.id === "deshoje-tabano")).toBe(false);
    expect(veneciaLabors).toContainEqual(expect.objectContaining({ id: "desmache", name: "Desmache" }));

    // Crear reporte en Tábano con la labor exclusiva y reporte en Venecia
    const tabanoReport = await tabanoCoord.post("/api/reports").send({
      id: "farm-admin-tabano-rep",
      date: "2099-11-15",
      farm: "Tábano",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "deshoje-tabano",
        location: "Lote 2",
        quantity: "0",
        unit: "Hectárea",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PENDIENTE",
        observation: ""
      }]
    });
    expect(tabanoReport.status).toBe(200);

    const veneciaReport = await veneciaCoord.post("/api/reports").send({
      id: "farm-admin-venecia-rep",
      date: "2099-11-15",
      farm: "Venecia",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: "789",
        workerName: "Operativo Venecia",
        laborId: "desmache",
        location: "Lote 1",
        quantity: "0",
        unit: "Hectárea",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PENDIENTE",
        observation: ""
      }]
    });
    expect(veneciaReport.status).toBe(200);

    // Dashboard de Tábano: métricas y reportes recientes solo de Tábano
    const tabanoDash = await adminTabano.get("/api/admin/dashboard");
    expect(tabanoDash.status).toBe(200);
    expect(tabanoDash.body.farm).toBe("Tábano");
    expect(tabanoDash.body.isFarmAdmin).toBe(true);
    expect(tabanoDash.body.metrics.activeWorkers).toBe(2);
    expect(tabanoDash.body.metrics.coordinators.total).toBe(3);
    expect(tabanoDash.body.metrics.coordinators.campo).toBe(1);
    expect(tabanoDash.body.metrics.coordinators.empacadora).toBe(2);
    expect(tabanoDash.body.metrics.labors.campo).toBeGreaterThanOrEqual(14);
    expect(tabanoDash.body.metrics.labors.empacadora).toBeGreaterThanOrEqual(13);
    expect(tabanoDash.body.metrics.reportsSummary.prereparto).toBeGreaterThanOrEqual(1);
    expect(tabanoDash.body.recentReports.every((r) => r.farm === "Tábano")).toBe(true);
    expect(tabanoDash.body.recentReports).toContainEqual(
      expect.objectContaining({ id: "farm-admin-tabano-rep", farm: "Tábano", status: "BORRADOR" })
    );
    expect(tabanoDash.body.recentReports.some((r) => r.id === "farm-admin-venecia-rep")).toBe(false);
    expect(tabanoDash.body.charts).toMatchObject({
      days: 14,
      comparison: { mode: "coordinators" }
    });
    expect(tabanoDash.body.charts.daily).toHaveLength(14);
    expect(tabanoDash.body.charts.statusTotals.draft).toBeGreaterThanOrEqual(1);
    expect(tabanoDash.body.charts.topLabors).toContainEqual(
      expect.objectContaining({ laborId: "deshoje-tabano", section: "Campo", tasks: 1 })
    );
    const dash7 = await adminTabano.get("/api/admin/dashboard?days=7");
    expect(dash7.status).toBe(200);
    expect(dash7.body.charts.days).toBe(7);
    expect(dash7.body.charts.daily).toHaveLength(7);
    expect((await adminTabano.get("/api/admin/dashboard?days=99")).status).toBe(400);

    // Exportación Excel aislada por finca
    expect((await adminTabano.get("/api/admin/reports/farm-admin-venecia-rep/export")).status).toBe(403);
    const exported = await adminTabano
      .get("/api/admin/reports/farm-admin-tabano-rep/export")
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => callback(null, Buffer.concat(chunks)));
      });
    expect(exported.status).toBe(200);

    // Limpieza CRUD desde FARM_ADMIN
    expect((await adminTabano.delete("/api/admin/labors/deshoje-tabano")).status).toBe(200);
    expect((await adminTabano.delete(`/api/admin/coordinators/${encodeURIComponent(coordId)}`)).status).toBe(200);
    expect((await adminTabano.delete("/api/admin/workers/T%C3%A1bano/TB-91")).status).toBe(200);
  }, 30_000);

  test("permite al Administrador gestionar CRUD de administrativos de finca con unicidad 1 a 1", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const farmAdminAgent = sameOriginAgent(application.server);
    expect((await farmAdminAgent.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);

    // Un FARM_ADMIN no puede gestionar otros administrativos
    expect((await farmAdminAgent.get("/api/admin/farm-admins")).status).toBe(403);
    expect((await farmAdminAgent.post("/api/admin/farm-admins").send({
      name: "Intruso", username: "intruso_fa", password: "IntrusoPass2026!", farm: "Tábano"
    })).status).toBe(403);
    expect((await farmAdminAgent.delete("/api/admin/farm-admins/admin-taiwan")).status).toBe(403);

    // Listado inicial y validación 1 a 1 en creación
    const initialList = await admin.get("/api/admin/farm-admins");
    expect(initialList.status).toBe(200);
    expect(initialList.body.farmAdmins.map((item) => item.farm)).toEqual(["Tábano", "Taiwan", "Venecia"]);
    expect(initialList.body.occupiedFarms).toHaveLength(3);

    const missingFarm = await admin.post("/api/admin/farm-admins").send({
      name: "Sin Finca", username: "sin_finca", password: "SinFincaPass2026!"
    });
    expect(missingFarm.status).toBe(400);

    const duplicateFarmCreate = await admin.post("/api/admin/farm-admins").send({
      name: "Segundo Tábano",
      username: "tabano_admin_2",
      password: "TabanoAdmin2Pass2026!",
      farm: "Tábano"
    });
    expect(duplicateFarmCreate.status).toBe(409);
    expect(duplicateFarmCreate.body.error).toMatch(/Tábano ya tiene un administrativo asignado/);

    // Preparar un reporte en Tábano para comprobar preservación tras eliminar admin-tabano
    const tabanoCoordSeed = sameOriginAgent(application.server);
    expect((await tabanoCoordSeed.post("/api/auth/login").send({
      username: "tabano", password: "TabanoPass2026!"
    })).status).toBe(200);
    expect((await tabanoCoordSeed.post("/api/reports").send({
      id: "farm-admin-tabano-rep",
      date: "2099-11-15",
      farm: "Tábano",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "desmache",
        location: "Lote 2",
        quantity: "0",
        unit: "Hectárea",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PENDIENTE",
        observation: ""
      }]
    })).status).toBe(200);

    // Eliminar admin-tabano libera Tábano sin borrar datos operativos de la finca
    const deletedTabano = await admin.delete("/api/admin/farm-admins/admin-tabano");
    expect(deletedTabano.status).toBe(200);
    expect((await farmAdminAgent.get("/api/admin/dashboard")).status).toBe(401);

    const tabanoDashAfterDelete = await admin.get("/api/admin/dashboard?farm=T%C3%A1bano");
    expect(tabanoDashAfterDelete.status).toBe(200);
    expect(tabanoDashAfterDelete.body.metrics.activeWorkers).toBeGreaterThanOrEqual(1);
    expect(tabanoDashAfterDelete.body.metrics.coordinators.total).toBeGreaterThanOrEqual(2);
    expect(tabanoDashAfterDelete.body.recentReports).toContainEqual(
      expect.objectContaining({ id: "farm-admin-tabano-rep", farm: "Tábano" })
    );

    // Crear nuevo administrativo para Tábano
    const createdTabano = await admin.post("/api/admin/farm-admins").send({
      name: "Nuevo Admin Tábano",
      username: "nuevo_admin_tabano",
      password: "NuevoTabanoPass2026!",
      farm: "Tábano"
    });
    expect(createdTabano.status).toBe(201);
    expect(createdTabano.body.farmAdmin).toMatchObject({
      username: "nuevo_admin_tabano",
      name: "Nuevo Admin Tábano",
      farm: "Tábano"
    });
    expect(JSON.stringify(createdTabano.body)).not.toMatch(/password|hash/i);

    const newTabanoId = createdTabano.body.farmAdmin.id;
    const newTabanoSession = sameOriginAgent(application.server);
    expect((await newTabanoSession.post("/api/auth/login").send({
      username: "nuevo_admin_tabano", password: "NuevoTabanoPass2026!"
    })).status).toBe(200);
    expect((await newTabanoSession.get("/api/admin/dashboard")).body.farm).toBe("Tábano");

    // No se puede asignar otro administrativo a Tábano mientras esté ocupado
    expect((await admin.post("/api/admin/farm-admins").send({
      name: "Otro Tábano", username: "otro_tabano", password: "OtroTabanoPass2026!", farm: "Tábano"
    })).status).toBe(409);

    // No se puede editar hacia una finca ya ocupada (Venecia)
    const moveOccupied = await admin.put(`/api/admin/farm-admins/${encodeURIComponent(newTabanoId)}`).send({
      name: "Nuevo Admin Tábano",
      username: "nuevo_admin_tabano",
      farm: "Venecia"
    });
    expect(moveOccupied.status).toBe(409);
    expect(moveOccupied.body.error).toMatch(/Venecia ya tiene un administrativo asignado/);

    // Editar datos y contraseña en la misma finca revoca sesiones anteriores
    const updatedTabano = await admin.put(`/api/admin/farm-admins/${encodeURIComponent(newTabanoId)}`).send({
      name: "Admin Tábano Editado",
      username: "admin_tabano_editado",
      password: "EditadoTabanoPass2026!",
      farm: "Tábano"
    });
    expect(updatedTabano.status).toBe(200);
    expect(updatedTabano.body.farmAdmin).toMatchObject({
      id: newTabanoId,
      name: "Admin Tábano Editado",
      username: "admin_tabano_editado",
      farm: "Tábano"
    });
    expect((await newTabanoSession.get("/api/admin/dashboard")).status).toBe(401);

    const relogin = sameOriginAgent(application.server);
    expect((await relogin.post("/api/auth/login").send({
      username: "admin_tabano_editado", password: "EditadoTabanoPass2026!"
    })).status).toBe(200);

    // Liberar Venecia y reasignar por edición (revoca sesión previa por cambio de finca)
    expect((await admin.delete("/api/admin/farm-admins/admin-venecia")).status).toBe(200);
    const movedToVenecia = await admin.put(`/api/admin/farm-admins/${encodeURIComponent(newTabanoId)}`).send({
      name: "Admin Movido Venecia",
      username: "admin_tabano_editado",
      farm: "Venecia"
    });
    expect(movedToVenecia.status).toBe(200);
    expect(movedToVenecia.body.farmAdmin.farm).toBe("Venecia");
    expect((await relogin.get("/api/admin/dashboard")).status).toBe(401);

    // Reiniciar createServer sobre el mismo pool no falla aunque Venecia tenga un administrativo con ID personalizado
    const restartedApp = await createServer({
      pool,
      taiwanPassword: "TaiwanPass2026!",
      tabanoPassword: "TabanoPass2026!",
      veneciaPassword: "VeneciaPass2026!",
      adminTaiwanPassword: "AdminTaiwanPass2026!",
      adminTabanoPassword: "AdminTabanoPass2026!",
      adminVeneciaPassword: "AdminVeneciaPass2026!",
      adminPassword: "AdminPassword2026!",
      workers: [{ code: "123", name: "Operativo Tábano" }],
      taiwanWorkers: [],
      veneciaWorkers: [{ code: "789", name: "Operativo Venecia" }]
    });
    expect(restartedApp.server).toBeDefined();
  }, 30_000);

  test("protege coordinadores multi-finca, preserva reportes enviados/activos al eliminar coordinador, permite operarios manuales en cualquier finca y respeta cambios tras reinicio", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const adminTabano = sameOriginAgent(application.server);
    expect((await adminTabano.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);

    // Personalizar nombre de labor base solo para Tábano (independiente de otras pruebas)
    expect((await adminTabano.put("/api/admin/labors/desmache").send({
      name: "Desmache Técnico Tábano",
      unit: "Hectárea",
      coordinatorType: "Campo",
      process: "Cultivo / campo"
    })).status).toBe(200);

    // 1. FARM_ADMIN no puede editar un coordinador multi-finca
    const multiCoordRes = await admin.post("/api/admin/coordinators").send({
      name: "Multi Coord Seguridad",
      username: "multi_sec_coord",
      password: "MultiSecPassword2026!",
      type: "Campo",
      farms: ["Tábano", "Venecia"],
      workers: [{ farm: "Tábano", code: "123" }, { farm: "Venecia", code: "789" }]
    });
    expect(multiCoordRes.status).toBe(201);
    const multiId = multiCoordRes.body.coordinator.id;

    const hijackAttempt = await adminTabano.put(`/api/admin/coordinators/${encodeURIComponent(multiId)}`).send({
      name: "Secuestrado",
      username: "multi_sec_coord",
      password: "HijackPassword2026!",
      type: "Campo",
      workers: [{ farm: "Tábano", code: "123" }]
    });
    expect(hijackAttempt.status).toBe(409);
    expect(hijackAttempt.body.error).toMatch(/varias fincas/i);

    // 2. Nuevo coordinador en Venecia sin padrón asignado: permite borrador vacío, rechaza códigos no asignados (400)
    const venCoordRes = await admin.post("/api/admin/coordinators").send({
      name: "Nuevo Coord Venecia",
      username: "ven_nuevo_coord",
      password: "VenNuevoPassword2026!",
      type: "Campo",
      farms: ["Venecia"],
      workers: []
    });
    expect(venCoordRes.status).toBe(201);
    const venCoordId = venCoordRes.body.coordinator.id;

    const venAgent = sameOriginAgent(application.server);
    expect((await venAgent.post("/api/auth/login").send({
      username: "ven_nuevo_coord", password: "VenNuevoPassword2026!"
    })).status).toBe(200);

    const venEmptyDraft = await venAgent.post("/api/reports").send({
      id: "ven-empty-draft-rep",
      date: "2099-08-09",
      farm: "Venecia",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: []
    });
    expect(venEmptyDraft.status).toBe(200);

    const venUnauthorized = await venAgent.post("/api/reports").send({
      id: "ven-manual-new-coord-rep",
      date: "2099-08-10",
      farm: "Venecia",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: "VEN-99",
        workerName: "Operario Nuevo Venecia",
        laborId: "desmache",
        location: "Lote 1",
        quantity: "0",
        unit: "Hectárea",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PRESENTE",
        observation: ""
      }]
    });
    expect(venUnauthorized.status).toBe(400);
    expect(venUnauthorized.body.error).toMatch(/padrón activo/i);

    // Registrar y asignar VEN-99 al coordinador para poder crear y mantener el reporte activo
    expect((await admin.post("/api/admin/workers").send({
      farm: "Venecia", code: "VEN-99", name: "Operario Nuevo Venecia"
    })).status).toBe(201);
    expect((await admin.put(`/api/admin/coordinators/${encodeURIComponent(venCoordId)}`).send({
      name: "Nuevo Coord Venecia",
      username: "ven_nuevo_coord",
      type: "Campo",
      farms: ["Venecia"],
      workers: [{ farm: "Venecia", code: "VEN-99" }]
    })).status).toBe(200);

    const venReport = await venAgent.post("/api/reports").send({
      id: "ven-manual-new-coord-rep",
      date: "2099-08-10",
      farm: "Venecia",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: "VEN-99",
        workerName: "Operario Nuevo Venecia",
        laborId: "desmache",
        location: "Lote 1",
        quantity: "0",
        unit: "Hectárea",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PRESENTE",
        observation: ""
      }]
    });
    expect(venReport.status).toBe(200);
    expect((await venAgent.post("/api/reports/ven-manual-new-coord-rep/pass-list")).status).toBe(200);

    // 3. Eliminar coordinador preserva jornadas activas/enviadas y expone los conteos
    const coordsBeforeDelete = await admin.get("/api/admin/coordinators?farm=Venecia");
    const listedVen = coordsBeforeDelete.body.coordinators.find((c) => c.id === venCoordId);
    expect(listedVen.activeReportsCount).toBe(1);

    const delVen = await admin.delete(`/api/admin/coordinators/${encodeURIComponent(venCoordId)}`);
    expect(delVen.status).toBe(200);
    expect(delVen.body.preservedActiveReports).toBe(1);

    const preservedRow = await pool.query("SELECT id, user_id, status FROM reports WHERE id = $1", ["ven-manual-new-coord-rep"]);
    expect(preservedRow.rowCount).toBe(1);
    expect(preservedRow.rows[0]).toEqual({ id: "ven-manual-new-coord-rep", user_id: null, status: "EN_JORNADA" });

    expect((await admin.delete(`/api/admin/coordinators/${encodeURIComponent(multiId)}`)).status).toBe(200);

    // 4. Persistencia de cambios administrativos tras reinicio del servidor
    const renamedWorker = await admin.put("/api/admin/workers/T%C3%A1bano/123").send({
      code: "123", name: "Nombre Editado Persistente"
    });
    expect(renamedWorker.status).toBe(200);

    await createServer({
      pool,
      taiwanPassword: "TaiwanPass2026!",
      tabanoPassword: "TabanoPass2026!",
      veneciaPassword: "VeneciaPass2026!",
      adminTaiwanPassword: "AdminTaiwanPass2026!",
      adminTabanoPassword: "AdminTabanoPass2026!",
      adminVeneciaPassword: "AdminVeneciaPass2026!",
      adminPassword: "AdminPassword2026!",
      workers: [{ code: "123", name: "Operativo Tábano" }],
      taiwanWorkers: [],
      veneciaWorkers: [{ code: "789", name: "Operativo Venecia" }]
    });
    const afterRestartWorker = await pool.query("SELECT name FROM workers WHERE farm = 'Tábano' AND code = '123'");
    expect(afterRestartWorker.rows[0].name).toBe("Nombre Editado Persistente");

    // 5. Excel usa el nombre dinámico personalizado por finca y dashboard soporta filtros de servidor
    const adminAfterRestart = sameOriginAgent(application.server);
    expect((await adminAfterRestart.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const allLaborsGlobal = await adminAfterRestart.get("/api/admin/labors");
    expect(allLaborsGlobal.status).toBe(200);
    expect(allLaborsGlobal.body.labors).toContainEqual(
      expect.objectContaining({ id: "desmache", farm: "Tábano", isCustom: true, name: "Desmache Técnico Tábano" })
    );

    const tabanoCoord = sameOriginAgent(application.server);
    expect((await tabanoCoord.post("/api/auth/login").send({
      username: "tabano", password: "TabanoPass2026!"
    })).status).toBe(200);
    const customNameRep = await tabanoCoord.post("/api/reports").send({
      id: "excel-custom-labor-name-rep",
      date: "2099-07-10",
      farm: "Tábano",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Nombre Editado Persistente",
        laborId: "desmache",
        location: "Lote 1",
        quantity: "2",
        unit: "Hectárea",
        hours: "4",
        novelty: "NINGUNA",
        attendance: "PRESENTE",
        observation: ""
      }]
    });
    expect(customNameRep.status).toBe(200);
    const exportedCustom = await adminAfterRestart
      .get("/api/admin/reports/excel-custom-labor-name-rep/export")
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => callback(null, Buffer.concat(chunks)));
      });
    expect(exportedCustom.status).toBe(200);
    const wbCustom = new ExcelJS.Workbook();
    await wbCustom.xlsx.load(exportedCustom.body);
    expect(wbCustom.getWorksheet("RDT").getCell("K12").value.result).toBe("Desmache Técnico Tábano");

    const filteredDash = await adminAfterRestart.get("/api/admin/dashboard?farm=T%C3%A1bano&status=BORRADOR&section=Campo");
    expect(filteredDash.status).toBe(200);
    expect(filteredDash.body.recentReports.every((r) => r.status === "BORRADOR" && r.coordinatorType === "Campo")).toBe(true);
    expect((await adminAfterRestart.get("/api/admin/dashboard?status=INVALIDO")).status).toBe(400);

    // 6. Consulta de detalle de reporte para ADMIN y FARM_ADMIN con aislamiento de finca
    const adminViewDetail = await adminAfterRestart.get("/api/admin/reports/excel-custom-labor-name-rep");
    expect(adminViewDetail.status).toBe(200);
    expect(adminViewDetail.body.report).toMatchObject({
      id: "excel-custom-labor-name-rep",
      farm: "Tábano",
      status: "BORRADOR"
    });
    expect(adminViewDetail.body.report.details[0]).toMatchObject({
      workerCode: "123",
      laborId: "desmache",
      laborName: "Desmache Técnico Tábano",
      hours: 4
    });

    const tabanoAdminAgent = sameOriginAgent(application.server);
    expect((await tabanoAdminAgent.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);
    const tabanoAdminView = await tabanoAdminAgent.get("/api/admin/reports/excel-custom-labor-name-rep");
    expect(tabanoAdminView.status).toBe(200);
    expect(tabanoAdminView.body.report.id).toBe("excel-custom-labor-name-rep");
    expect((await tabanoAdminAgent.get("/api/admin/reports/ven-manual-new-coord-rep")).status).toBe(403);
    expect((await tabanoCoord.get("/api/admin/reports/excel-custom-labor-name-rep")).status).toBe(403);
    expect((await adminAfterRestart.get("/api/admin/reports/no-existe-reporte")).status).toBe(404);
  }, 30_000);

  test("rechaza duplicados (409) y recursos o rutas inexistentes (404) en CRUD de administración", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    // Ruta admin inexistente -> 404
    expect((await admin.get("/api/admin/ruta-inexistente")).status).toBe(404);

    // Duplicados 409 en workers, coordinators, farm-admins y labors
    expect((await admin.post("/api/admin/workers").send({
      farm: "Tábano", code: "123", name: "Duplicado Tábano"
    })).status).toBe(409);

    expect((await admin.post("/api/admin/coordinators").send({
      name: "Duplicado Username",
      username: "TABANO",
      password: "DupCoordPassword2026!",
      type: "Campo",
      farms: ["Tábano"],
      workers: []
    })).status).toBe(409);

    expect((await admin.post("/api/admin/farm-admins").send({
      name: "Duplicado FA",
      username: "ADMIN_TAIWAN",
      password: "DupFarmAdminPass2026!",
      farm: "Tábano"
    })).status).toBe(409);

    expect((await admin.post("/api/admin/labors").send({
      code: "desmache",
      name: "Desmache Duplicado",
      unit: "Hectárea",
      coordinatorType: "Campo"
    })).status).toBe(409);

    // Recursos inexistentes 404 en PUT y DELETE
    expect((await admin.put("/api/admin/workers/T%C3%A1bano/NO-EXISTE").send({
      code: "NO-EXISTE", name: "Nadie"
    })).status).toBe(404);
    expect((await admin.delete("/api/admin/workers/T%C3%A1bano/NO-EXISTE")).status).toBe(404);

    expect((await admin.put("/api/admin/coordinators/coord-no-existe").send({
      name: "Nadie", username: "nadie_coord", type: "Campo", farms: ["Tábano"], workers: []
    })).status).toBe(404);
    expect((await admin.delete("/api/admin/coordinators/coord-no-existe")).status).toBe(404);

    expect((await admin.put("/api/admin/farm-admins/fa-no-existe").send({
      name: "Nadie", username: "nadie_fa", farm: "Tábano"
    })).status).toBe(404);
    expect((await admin.delete("/api/admin/farm-admins/fa-no-existe")).status).toBe(404);

    expect((await admin.put("/api/admin/labors/labor-no-existe").send({
      name: "Labor Inexistente", unit: "Hectárea", coordinatorType: "Campo"
    })).status).toBe(404);
    expect((await admin.delete("/api/admin/labors/labor-no-existe")).status).toBe(404);
  }, 30_000);

  test("reasigna reporte a otro coordinador sincronizando coordinator_workers y acota recentReports con limit", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    // Crear segundo coordinador de Campo en Tábano SIN operativos asignados inicialmente
    const newCoordRes = await admin.post("/api/admin/coordinators").send({
      name: "Coordinador Suplente Tábano",
      username: "tabano_suplente",
      password: "SuplentePassword2026!",
      type: "Campo",
      farms: ["Tábano"],
      workers: []
    });
    expect(newCoordRes.status).toBe(201);
    const newCoordId = newCoordRes.body.coordinator.id;

    // Coordinador original crea e inicia un reporte con el operativo "123"
    const origCoord = sameOriginAgent(application.server);
    expect((await origCoord.post("/api/auth/login").send({
      username: "tabano", password: "TabanoPass2026!"
    })).status).toBe(200);

    const reportId = "rep-reassign-sync-workers";
    const createRes = await origCoord.post("/api/reports").send({
      id: reportId,
      date: "2026-11-24",
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "desmache",
        location: "Lote 1",
        quantity: 0,
        unit: "Hectárea",
        hours: null,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    });
    expect(createRes.status).toBe(200);
    expect((await origCoord.post(`/api/reports/${reportId}/pass-list`).send()).status).toBe(200);

    // Segundo reporte en Tábano para verificar que ?limit=1 acota la lista sin alterar KPIs
    expect((await origCoord.post("/api/reports").send({
      id: "rep-reassign-extra-kpi",
      date: "2026-11-25",
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "desmache",
        location: "Lote 2",
        quantity: 0,
        unit: "Hectárea",
        hours: null,
        attendance: "PENDIENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    })).status).toBe(200);

    // Admin reasigna el reporte al coordinador suplente
    const reassignRes = await admin.post(`/api/admin/reports/${reportId}/reassign-coordinator`).send({
      coordinatorId: newCoordId
    });
    expect(reassignRes.status).toBe(200);
    expect(reassignRes.body.report.coordinatorId).toBe(newCoordId);

    // El nuevo coordinador puede guardar y enviar el reporte sin error de padrón
    const newCoord = sameOriginAgent(application.server);
    expect((await newCoord.post("/api/auth/login").send({
      username: "tabano_suplente", password: "SuplentePassword2026!"
    })).status).toBe(200);

    const saveAsNewCoord = await newCoord.post("/api/reports").send({
      id: reportId,
      date: "2026-11-24",
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "EN_JORNADA",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "desmache",
        location: "Lote 1",
        quantity: 3,
        unit: "Hectárea",
        hours: 6,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    });
    expect(saveAsNewCoord.status).toBe(200);
    expect((await newCoord.post(`/api/reports/${reportId}/send`).send()).status).toBe(200);

    // Reasignar un reporte ya ENVIADO debe devolver 409
    const reassignSent = await admin.post(`/api/admin/reports/${reportId}/reassign-coordinator`).send({
      coordinatorId: "coordinator-tabano"
    });
    expect(reassignSent.status).toBe(409);

    // Dashboard respeta ?limit=1 sin alterar los contadores KPI
    const limitedDash = await admin.get("/api/admin/dashboard?farm=T%C3%A1bano&limit=1");
    expect(limitedDash.status).toBe(200);
    expect(limitedDash.body.recentReports.length).toBeLessThanOrEqual(1);
    expect(limitedDash.body.metrics.reportsSummary.total).toBeGreaterThanOrEqual(2);
  }, 30_000);

  test("GET/POST/PUT /api/admin/labors devuelve y valida externalCode preservando códigos existentes", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const listRes = await admin.get("/api/admin/labors");
    expect(listRes.status).toBe(200);
    expect(listRes.body.labors).toContainEqual(expect.objectContaining({
      id: "desmache",
      externalCode: "17"
    }));
    expect(listRes.body.labors).toContainEqual(expect.objectContaining({
      id: "fertilizante",
      externalCode: "20"
    }));

    // Rechaza externalCode > 30 caracteres
    const tooLongExt = await admin.post("/api/admin/labors").send({
      code: "labor-ext-largo",
      name: "Labor Ext Largo",
      unit: "Hora",
      coordinatorType: "Campo",
      externalCode: "1".repeat(31)
    });
    expect(tooLongExt.status).toBe(400);

    // Crea labor global con externalCode y valida respuesta
    const created = await admin.post("/api/admin/labors").send({
      code: "labor-ext-admin",
      name: "Labor Código Externo Admin",
      unit: "Hora",
      coordinatorType: "Campo",
      process: "Personalizadas",
      externalCode: "812"
    });
    expect(created.status).toBe(201);
    expect(created.body.labor).toMatchObject({
      id: "labor-ext-admin",
      externalCode: "812"
    });

    // PUT sin externalCode preserva "812"
    const updatedKeep = await admin.put("/api/admin/labors/labor-ext-admin").send({
      name: "Labor Código Externo Editada",
      unit: "Hora",
      coordinatorType: "Campo",
      process: "Personalizadas"
    });
    expect(updatedKeep.status).toBe(200);
    expect(updatedKeep.body.labor).toMatchObject({
      id: "labor-ext-admin",
      name: "Labor Código Externo Editada",
      externalCode: "812"
    });

    // PUT con nuevo externalCode lo actualiza y lo devuelve
    const updatedCode = await admin.put("/api/admin/labors/labor-ext-admin").send({
      name: "Labor Código Externo Editada",
      unit: "Hora",
      coordinatorType: "Campo",
      process: "Personalizadas",
      externalCode: "813"
    });
    expect(updatedCode.status).toBe(200);
    expect(updatedCode.body.labor).toMatchObject({
      id: "labor-ext-admin",
      externalCode: "813"
    });

    expect((await admin.delete("/api/admin/labors/labor-ext-admin")).status).toBe(200);

    // Permite crear labor transversal ("AMBAS" / null), visible en /api/admin/labors, manteniendo Embolse exclusiva de Campo
    const transversal = await admin.post("/api/admin/labors").send({
      code: "labor-transversal-test",
      name: "Capacitación General",
      unit: "Hora",
      coordinatorType: null,
      process: "Apoyo / otros",
      externalCode: "899"
    });
    expect(transversal.status).toBe(201);
    expect(transversal.body.labor).toMatchObject({
      id: "labor-transversal-test",
      coordinatorType: null,
      externalCode: "899"
    });

    const embolseTransversal = await admin.post("/api/admin/labors").send({
      code: "embolse-ambas",
      name: "Embolse",
      unit: "Hectárea",
      coordinatorType: null
    });
    expect(embolseTransversal.status).toBe(400);

    expect((await admin.delete("/api/admin/labors/labor-transversal-test")).status).toBe(200);
  });
});
