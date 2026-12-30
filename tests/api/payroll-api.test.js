"use strict";

const crypto = require("node:crypto");
const { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } = require("@jest/globals");
const ExcelJS = require("exceljs");
const { Pool } = require("pg");
const request = require("supertest");
const { createServer } = require("../../server");
const { getMaxDailyHours } = require("../../src/domain/validations");

const databaseUrl = process.env.RDT_TEST_DATABASE_URL;
if (!databaseUrl && String(process.env.CI || "").toLowerCase() === "true") {
  throw new Error("RDT_TEST_DATABASE_URL es obligatoria cuando CI=true para ejecutar pruebas de integración API.");
}
const integration = databaseUrl ? describe : describe.skip;
let adminPool;
let pool;
let application;
let schema;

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
  if (adminPool && schema) {
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    schema = null;
  }
}

async function loginAs(username, password) {
  const agent = sameOriginAgent(application.server);
  const res = await agent.post("/api/auth/login").send({ username, password });
  expect(res.status).toBe(200);
  return agent;
}

async function createAlmacenista(adminAgent, { name, username, password, farm }) {
  const res = await adminAgent.post("/api/admin/almacenistas").send({ name, username, password, farm });
  expect(res.status).toBe(201);
  return res.body.almacenista;
}

async function createAndSendFieldReport(coordAgent, { id, date, quantity = 4, hours = null }) {
  const reportHours = hours ?? Math.min(8, getMaxDailyHours(date));
  const draftRes = await coordAgent.post("/api/reports").send({
    id,
    date,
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
  expect(draftRes.status).toBe(200);
  expect((await coordAgent.post(`/api/reports/${id}/pass-list`).send()).status).toBe(200);
  expect((await coordAgent.post("/api/reports").send({
    id,
    date,
    farm: "Tábano",
    company: "Agrotes",
    section: "Campo",
    status: "EN_JORNADA",
    details: [{
      workerCode: "123",
      workerName: "Operativo Tábano",
      laborId: "desmache",
      location: "Lote 1",
      quantity,
      unit: "Hectárea",
      hours: reportHours,
      attendance: "PRESENTE",
      novelty: "NINGUNA",
      observation: ""
    }]
  })).status).toBe(200);
  expect((await coordAgent.post(`/api/reports/${id}/send`).send()).status).toBe(200);
  return { reportHours };
}

integration("rol Almacenista por finca, tarifas y consolidados de nómina", () => {
  beforeAll(async () => {
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query("SELECT 1");
  }, 30_000);

  beforeEach(async () => {
    schema = `rdt_payroll_${crypto.randomBytes(8).toString("hex")}`;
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

  test("FARM_ADMIN crea un único almacenista para su finca y el almacenista organiza nómina, tarifas y consolidados", async () => {
    const farmAdmin = sameOriginAgent(application.server);
    const faLogin = await farmAdmin.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    });
    expect(faLogin.status).toBe(200);

    // No puede crear almacenista en otra finca
    const crossFarmCreate = await farmAdmin.post("/api/admin/almacenistas").send({
      name: "Almacenista Venecia",
      username: "alm_venecia",
      password: "AlmacenistaPass2026!",
      farm: "Venecia"
    });
    expect(crossFarmCreate.status).toBe(403);

    // Crea el almacenista de Tábano
    const createdAlm = await farmAdmin.post("/api/admin/almacenistas").send({
      name: "Almacenista Tábano",
      username: "alm_tabano",
      password: "AlmacenistaPass2026!",
      farm: "Tábano"
    });
    expect(createdAlm.status).toBe(201);
    expect(createdAlm.body.almacenista.farm).toBe("Tábano");

    // Solo 1 almacenista por finca -> 409
    const dupAlm = await farmAdmin.post("/api/admin/almacenistas").send({
      name: "Segundo Almacenista",
      username: "alm_tabano_2",
      password: "AlmacenistaPass2026!",
      farm: "Tábano"
    });
    expect(dupAlm.status).toBe(409);

    // Coordinador de Tábano crea y envía un RDT
    const reportDate = "2026-11-18";
    const reportHours = Math.min(8, getMaxDailyHours(reportDate));
    const coord = sameOriginAgent(application.server);
    await coord.post("/api/auth/login").send({ username: "tabano", password: "TabanoPass2026!" });
    const draftRes = await coord.post("/api/reports").send({
      id: "rep-alm-1",
      date: reportDate,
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
    expect(draftRes.status).toBe(200);
    await coord.post("/api/reports/rep-alm-1/pass-list").send();
    await coord.post("/api/reports").send({
      id: "rep-alm-1",
      date: reportDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "EN_JORNADA",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "desmache",
        location: "Lote 1",
        quantity: 4,
        unit: "Hectárea",
        hours: reportHours,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    });
    const sendRes = await coord.post("/api/reports/rep-alm-1/send").send();
    expect(sendRes.status).toBe(200);

    // Login como Almacenista
    const alm = sameOriginAgent(application.server);
    const almLogin = await alm.post("/api/auth/login").send({
      username: "alm_tabano",
      password: "AlmacenistaPass2026!"
    });
    expect(almLogin.status).toBe(200);
    expect(almLogin.body.user.role).toBe("ALMACENISTA");

    // RBAC: no puede acceder a /api/admin ni a /api/reports
    expect((await alm.get("/api/admin/workers")).status).toBe(403);
    expect((await alm.get("/api/reports")).status).toBe(403);

    // Configura código de finca y tarifa de labor
    const farmSet = await alm.put("/api/payroll/farm-settings").send({
      externalCode: "008",
      documentCode: 19
    });
    expect(farmSet.status).toBe(200);

    const laborCfg = await alm.put("/api/payroll/labors/desmache").send({
      externalCode: "17",
      unitValue: 2000,
      surchargePct: 10
    });
    expect(laborCfg.status).toBe(200);
    expect(laborCfg.body.labor.unitValue).toBe(2000);

    // Lista reportes enviados de su finca
    const listRes = await alm.get("/api/payroll/reports");
    expect(listRes.status).toBe(200);
    expect(listRes.body.reports.length).toBe(1);

    // Revisa reporte: corrige cantidad y fija tarifa/período
    const detailRes = await alm.get("/api/payroll/reports/rep-alm-1");
    expect(detailRes.status).toBe(200);
    const detailId = detailRes.body.report.details[0].id;

    const updateRes = await alm.put("/api/payroll/reports/rep-alm-1").send({
      periodCode: "2026112",
      payrollStatus: "REVISADO",
      details: [{
        id: detailId,
        quantity: 5,
        hours: reportHours,
        novelty: "NINGUNA",
        observation: "Ajustado en nómina",
        externalLaborCode: "17",
        unitValue: 2000,
        surchargePct: 10
      }]
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.report.periodCode).toBe("2026112");
    expect(updateRes.body.report.details[0].quantity).toBe(5);

    // Crea y cierra período
    const periodRes = await alm.post("/api/payroll/periods").send({
      periodCode: "2026112",
      startDate: "2026-11-16",
      endDate: "2026-11-30"
    });
    expect(periodRes.status).toBe(201);
    const periodId = periodRes.body.period.id;

    const closeRes = await alm.patch(`/api/payroll/periods/${periodId}`).send({ status: "CERRADO" });
    expect(closeRes.status).toBe(200);
    expect(closeRes.body.period.status).toBe("CERRADO");

    // Consolidado JSON
    const consRes = await alm.get(`/api/payroll/consolidated?periodId=${encodeURIComponent(periodId)}`);
    expect(consRes.status).toBe(200);
    expect(consRes.body.summary.totalAmount).toBe(11000);
    expect(consRes.body.workers[0].totalAmount).toBe(11000);

    // Exportación consolidado Excel
    const exportRes = await alm.get(`/api/payroll/consolidated/export?periodId=${encodeURIComponent(periodId)}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(exportRes.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exportRes.body);
    expect(wb.getWorksheet("Nómina Trabajadores").getCell("G4").value).toBe(11000);
  }, 30_000);

  test("cubre endpoints faltantes de nómina, filtros, validaciones y aislamiento entre fincas", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const farmAdmin = sameOriginAgent(application.server);
    expect((await farmAdmin.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);

    const coord = sameOriginAgent(application.server);
    expect((await coord.post("/api/auth/login").send({
      username: "tabano", password: "TabanoPass2026!"
    })).status).toBe(200);

    // RBAC: ADMIN, FARM_ADMIN y COORDINATOR no pueden acceder a /api/payroll/*
    expect((await admin.get("/api/payroll/reports")).status).toBe(403);
    expect((await farmAdmin.get("/api/payroll/catalog")).status).toBe(403);
    expect((await coord.get("/api/payroll/periods")).status).toBe(403);

    // Crear almacenistas independientes para Tábano y Venecia
    await createAlmacenista(admin, {
      name: "Almacenista Tábano",
      username: "alm_tabano",
      password: "AlmacenistaPass2026!",
      farm: "Tábano"
    });
    await createAlmacenista(admin, {
      name: "Almacenista Venecia",
      username: "alm_venecia",
      password: "AlmacenistaPass2026!",
      farm: "Venecia"
    });

    const almTabano = await loginAs("alm_tabano", "AlmacenistaPass2026!");
    const almVenecia = await loginAs("alm_venecia", "AlmacenistaPass2026!");

    // Preparar settings, tarifa, reporte liquidado y período cerrado propios de este test
    const { reportHours } = await createAndSendFieldReport(coord, { id: "rep-alm-1", date: "2026-11-18" });
    expect((await almTabano.put("/api/payroll/farm-settings").send({ externalCode: "008", documentCode: 19 })).status).toBe(200);
    expect((await almTabano.put("/api/payroll/labors/desmache").send({
      externalCode: "17", unitValue: 2000, surchargePct: 10
    })).status).toBe(200);
    const repDetail = await almTabano.get("/api/payroll/reports/rep-alm-1");
    expect(repDetail.status).toBe(200);
    const repDetailId = repDetail.body.report.details[0].id;
    expect((await almTabano.put("/api/payroll/reports/rep-alm-1").send({
      periodCode: "2026112",
      payrollStatus: "REVISADO",
      details: [{
        id: repDetailId,
        quantity: 5,
        hours: reportHours,
        novelty: "NINGUNA",
        observation: "Ajustado en nómina",
        externalLaborCode: "17",
        unitValue: 2000,
        surchargePct: 10
      }]
    })).status).toBe(200);
    const closedPeriodRes = await almTabano.post("/api/payroll/periods").send({
      periodCode: "2026112",
      startDate: "2026-11-16",
      endDate: "2026-11-30"
    });
    expect(closedPeriodRes.status).toBe(201);
    expect((await almTabano.patch(`/api/payroll/periods/${closedPeriodRes.body.period.id}`).send({ status: "CERRADO" })).status).toBe(200);

    // Reporte BORRADOR en Tábano: no debe poder editarse ni consultarse en nómina
    const draftOnly = await coord.post("/api/reports").send({
      id: "rep-alm-draft-only",
      date: "2026-11-19",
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
        attendance: "PENDIENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    });
    expect(draftOnly.status).toBe(200);
    expect((await almTabano.get("/api/payroll/reports/rep-alm-draft-only")).status).toBe(404);
    expect((await almTabano.put("/api/payroll/reports/rep-alm-draft-only").send({
      payrollStatus: "REVISADO",
      details: []
    })).status).toBe(409);

    // Aislamiento entre fincas: Venecia no puede ver, editar ni exportar reporte de Tábano
    expect((await almVenecia.get("/api/payroll/reports/rep-alm-1")).status).toBe(404);
    expect((await almVenecia.put("/api/payroll/reports/rep-alm-1").send({
      payrollStatus: "REVISADO",
      details: []
    })).status).toBe(404);
    expect((await almVenecia.get("/api/payroll/reports/rep-alm-1/export")).status).toBe(404);

    // GET /api/payroll/catalog y GET /api/payroll/reports/:id/export en Tábano
    const catalogRes = await almTabano.get("/api/payroll/catalog");
    expect(catalogRes.status).toBe(200);
    expect(catalogRes.body.farm).toBe("Tábano");
    expect(catalogRes.body.farmSettings).toMatchObject({ externalCode: "008", documentCode: 19 });
    expect(Array.isArray(catalogRes.body.labors)).toBe(true);

    const exportReportRes = await almTabano.get("/api/payroll/reports/rep-alm-1/export")
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(exportReportRes.status).toBe(200);
    expect(exportReportRes.headers["content-type"]).toMatch(/spreadsheetml\.sheet/);

    // Filtros en GET /api/payroll/reports
    const filteredHit = await almTabano.get(
      "/api/payroll/reports?startDate=2026-11-18&endDate=2026-11-18&coordinatorType=Campo&payrollStatus=LIQUIDADO"
    );
    expect(filteredHit.status).toBe(200);
    expect(filteredHit.body.reports.map((r) => r.id)).toContain("rep-alm-1");

    const filteredMiss = await almTabano.get(
      "/api/payroll/reports?coordinatorType=Empacadora&payrollStatus=PENDIENTE"
    );
    expect(filteredMiss.status).toBe(200);
    expect(filteredMiss.body.reports).toEqual([]);

    // Consolidado y export filtrando por startDate/endDate/coordinatorType sin periodId
    const consRange = await almTabano.get(
      "/api/payroll/consolidated?startDate=2026-11-18&endDate=2026-11-18&coordinatorType=Campo"
    );
    expect(consRange.status).toBe(200);
    expect(consRange.body.summary.reportsCount).toBe(1);
    expect(consRange.body.summary.totalAmount).toBe(11000);

    const consRangeExport = await almTabano.get(
      "/api/payroll/consolidated/export?startDate=2026-11-18&endDate=2026-11-18&coordinatorType=Campo"
    )
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(consRangeExport.status).toBe(200);

    // Validaciones 400 / 409 en settings, tarifas, detalles y períodos
    expect((await almTabano.put("/api/payroll/farm-settings").send({
      externalCode: "008",
      documentCode: 0
    })).status).toBe(400);
    expect((await almTabano.put("/api/payroll/labors/desmache").send({
      unitValue: -10,
      surchargePct: 10
    })).status).toBe(400);
    expect((await almTabano.put("/api/payroll/labors/desmache").send({
      unitValue: 1000,
      surchargePct: -5
    })).status).toBe(400);
    expect((await almTabano.put("/api/payroll/reports/rep-alm-1").send({
      payrollStatus: "INVALIDO",
      details: []
    })).status).toBe(400);
    expect((await almTabano.put("/api/payroll/reports/rep-alm-1").send({
      payrollStatus: "REVISADO",
      details: [{ id: 99999999, quantity: 1, hours: 1 }]
    })).status).toBe(400);

    // Períodos: GET, validaciones, duplicado 409, aislamiento y DELETE
    expect((await almTabano.post("/api/payroll/periods").send({
      periodCode: "2026112",
      startDate: "2026-11-16",
      endDate: "2026-11-30"
    })).status).toBe(409);
    expect((await almTabano.post("/api/payroll/periods").send({
      periodCode: "2026120",
      startDate: "2026-12-15",
      endDate: "2026-12-01"
    })).status).toBe(400);

    const openPeriodRes = await almTabano.post("/api/payroll/periods").send({
      periodCode: "2026121",
      startDate: "2026-12-01",
      endDate: "2026-12-15"
    });
    expect(openPeriodRes.status).toBe(201);
    const openPeriodId = openPeriodRes.body.period.id;

    const periodsList = await almTabano.get("/api/payroll/periods");
    expect(periodsList.status).toBe(200);
    expect(periodsList.body.periods.some((p) => p.id === openPeriodId)).toBe(true);

    // Venecia no puede borrar período de Tábano
    expect((await almVenecia.delete(`/api/payroll/periods/${encodeURIComponent(openPeriodId)}`)).status).toBe(404);
    expect((await almTabano.delete(`/api/payroll/periods/${encodeURIComponent(openPeriodId)}`)).status).toBe(200);
  }, 30_000);

  test("gestiona CRUD completo de almacenistas (GET, PUT, DELETE) con aislamiento por finca y revocación de sesión", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const farmAdminTabano = sameOriginAgent(application.server);
    expect((await farmAdminTabano.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);

    const farmAdminVenecia = await loginAs("admin_venecia", "AdminVeneciaPass2026!");

    // Crear almacenistas independientes para Tábano y Venecia
    await createAlmacenista(admin, {
      name: "Almacenista Tábano",
      username: "alm_tabano",
      password: "AlmacenistaPass2026!",
      farm: "Tábano"
    });
    await createAlmacenista(admin, {
      name: "Almacenista Venecia",
      username: "alm_venecia",
      password: "AlmacenistaPass2026!",
      farm: "Venecia"
    });

    // GET /api/admin/almacenistas aislado por finca para FARM_ADMIN y completo para ADMIN
    const allAlm = await admin.get("/api/admin/almacenistas");
    expect(allAlm.status).toBe(200);
    expect(allAlm.body.almacenistas.length).toBeGreaterThanOrEqual(2);

    const tabanoAlmList = await farmAdminTabano.get("/api/admin/almacenistas");
    expect(tabanoAlmList.status).toBe(200);
    expect(tabanoAlmList.body.almacenistas.every((a) => a.farm === "Tábano")).toBe(true);
    const almTabanoId = tabanoAlmList.body.almacenistas[0].id;
    const almVeneciaId = allAlm.body.almacenistas.find((a) => a.farm === "Venecia").id;

    // Sesión activa del almacenista de Tábano antes de editar
    const almSession = sameOriginAgent(application.server);
    expect((await almSession.post("/api/auth/login").send({
      username: "alm_tabano", password: "AlmacenistaPass2026!"
    })).status).toBe(200);
    expect((await almSession.get("/api/payroll/catalog")).status).toBe(200);

    // Bloqueo cruzado: FARM_ADMIN de Venecia no puede editar ni eliminar almacenista de Tábano
    expect((await farmAdminVenecia.put(`/api/admin/almacenistas/${encodeURIComponent(almTabanoId)}`).send({
      name: "Intruso",
      username: "alm_tabano",
      farm: "Venecia"
    })).status).toBe(403);
    expect((await farmAdminVenecia.delete(`/api/admin/almacenistas/${encodeURIComponent(almTabanoId)}`)).status).toBe(403);

    // ADMIN no puede mover un almacenista hacia una finca ya ocupada -> 409
    expect((await admin.put(`/api/admin/almacenistas/${encodeURIComponent(almTabanoId)}`).send({
      name: "Almacenista Tábano",
      username: "alm_tabano",
      farm: "Venecia"
    })).status).toBe(409);

    // PUT válido cambia nombre y contraseña, revocando la sesión previa
    const updatedAlm = await farmAdminTabano.put(`/api/admin/almacenistas/${encodeURIComponent(almTabanoId)}`).send({
      name: "Almacenista Tábano Editado",
      username: "alm_tabano",
      password: "AlmacenistaNew2026!",
      farm: "Tábano"
    });
    expect(updatedAlm.status).toBe(200);
    expect(updatedAlm.body.almacenista.name).toBe("Almacenista Tábano Editado");
    expect((await almSession.get("/api/payroll/catalog")).status).toBe(401);

    // Re-login con nueva contraseña
    expect((await almSession.post("/api/auth/login").send({
      username: "alm_tabano", password: "AlmacenistaNew2026!"
    })).status).toBe(200);

    // DELETE elimina almacenista, revoca su sesión y libera la finca; 404 si no existe
    expect((await farmAdminTabano.delete(`/api/admin/almacenistas/${encodeURIComponent(almTabanoId)}`)).status).toBe(200);
    expect((await almSession.get("/api/payroll/catalog")).status).toBe(401);
    expect((await admin.delete(`/api/admin/almacenistas/${encodeURIComponent(almTabanoId)}`)).status).toBe(404);
    expect(almVeneciaId).toBeTruthy();
  }, 30_000);

  test("Almacenista crea y elimina labores de su finca con validaciones, permisos y borrado lógico en reportes históricos", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const farmAdminTabano = sameOriginAgent(application.server);
    expect((await farmAdminTabano.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);

    const coordTabano = sameOriginAgent(application.server);
    expect((await coordTabano.post("/api/auth/login").send({
      username: "tabano", password: "TabanoPass2026!"
    })).status).toBe(200);

    // Crear almacenistas independientes de Tábano y Venecia
    await createAlmacenista(farmAdminTabano, {
      name: "Almacenista Labores Tábano",
      username: "alm_labores_tabano",
      password: "AlmacenistaLab2026!",
      farm: "Tábano"
    });
    await createAlmacenista(admin, {
      name: "Almacenista Venecia",
      username: "alm_venecia",
      password: "AlmacenistaPass2026!",
      farm: "Venecia"
    });

    const almTabano = await loginAs("alm_labores_tabano", "AlmacenistaLab2026!");
    const almVenecia = await loginAs("alm_venecia", "AlmacenistaPass2026!");

    // 1. Control de permisos por rol y aislamiento por finca
    const samplePayload = {
      code: "poda_sanitaria",
      name: "Poda sanitaria",
      unit: "Hora",
      coordinatorType: "Campo",
      process: "Cultivo / campo",
      externalCode: "501",
      unitValue: 3500,
      surchargePct: 10
    };
    expect((await coordTabano.post("/api/payroll/labors").send(samplePayload)).status).toBe(403);
    expect((await farmAdminTabano.post("/api/payroll/labors").send(samplePayload)).status).toBe(403);
    expect((await admin.post("/api/payroll/labors").send(samplePayload)).status).toBe(403);
    expect((await coordTabano.delete("/api/payroll/labors/desmache")).status).toBe(403);
    expect((await farmAdminTabano.delete("/api/payroll/labors/desmache")).status).toBe(403);
    expect((await admin.delete("/api/payroll/labors/desmache")).status).toBe(403);

    // Intento de crear o eliminar en otra finca -> 403
    expect((await almTabano.post("/api/payroll/labors").send({
      ...samplePayload,
      farm: "Venecia"
    })).status).toBe(403);
    expect((await almTabano.delete("/api/payroll/labors/desmache?farm=Venecia")).status).toBe(403);

    // 2. Validaciones de campos obligatorios y tarifas opcionales
    expect((await almTabano.post("/api/payroll/labors").send({
      code: "",
      name: "Sin código",
      unit: "Hora",
      coordinatorType: "Campo"
    })).status).toBe(400);
    expect((await almTabano.post("/api/payroll/labors").send({
      code: "sin_nombre",
      name: "",
      unit: "Hora",
      coordinatorType: "Campo"
    })).status).toBe(400);
    expect((await almTabano.post("/api/payroll/labors").send({
      code: "unidad_mala",
      name: "Unidad inválida",
      unit: "Tonelada",
      coordinatorType: "Campo"
    })).status).toBe(400);
    expect((await almTabano.post("/api/payroll/labors").send({
      code: "tarifa_neg",
      name: "Tarifa negativa",
      unit: "Hora",
      coordinatorType: "Campo",
      unitValue: -100
    })).status).toBe(400);
    const overflowCreateRes = await almTabano.post("/api/payroll/labors").send({
      code: "tarifa_overflow",
      name: "Tarifa desbordada",
      unit: "Hora",
      coordinatorType: "Campo",
      unitValue: 100000000
    });
    expect(overflowCreateRes.status).toBe(400);
    expect(overflowCreateRes.body.error).toMatch(/valor por unidad/i);
    const overflowUpsertRes = await almTabano.put("/api/payroll/labors/desmache").send({
      externalCode: "17",
      unitValue: 100000000,
      surchargePct: 0
    });
    expect(overflowUpsertRes.status).toBe(400);
    expect(overflowUpsertRes.body.error).toMatch(/valor por unidad/i);
    expect((await almTabano.post("/api/payroll/labors").send({
      code: "recargo_alto",
      name: "Recargo excedido",
      unit: "Hora",
      coordinatorType: "Campo",
      surchargePct: 600
    })).status).toBe(400);

    // 3. Crear labor válida y rechazar duplicado (case-insensitive y código global)
    const createRes = await almTabano.post("/api/payroll/labors").send(samplePayload);
    expect(createRes.status).toBe(201);
    expect(createRes.body.labor).toMatchObject({
      id: "poda_sanitaria",
      name: "Poda sanitaria",
      unit: "Hora",
      coordinatorType: "Campo",
      farm: "Tábano",
      externalCode: "501",
      unitValue: 3500,
      surchargePct: 10
    });

    // Duplicado exacto / mayúsculas -> 409
    expect((await almTabano.post("/api/payroll/labors").send({
      ...samplePayload,
      code: "PODA_SANITARIA"
    })).status).toBe(409);
    // Duplicado contra labor global activa -> 409
    expect((await almTabano.post("/api/payroll/labors").send({
      ...samplePayload,
      code: "desmache"
    })).status).toBe(409);

    // Visible solo en Tábano, no en Venecia
    const tabanoCat1 = await almTabano.get("/api/payroll/catalog");
    expect(tabanoCat1.status).toBe(200);
    expect(tabanoCat1.body.labors.some((l) => l.id === "poda_sanitaria")).toBe(true);
    const veneciaCat1 = await almVenecia.get("/api/payroll/catalog");
    expect(veneciaCat1.status).toBe(200);
    expect(veneciaCat1.body.labors.some((l) => l.id === "poda_sanitaria")).toBe(false);

    // 4. Eliminar labor exclusiva SIN reportes -> borrado definitivo
    const deleteUnused = await almTabano.delete("/api/payroll/labors/poda_sanitaria");
    expect(deleteUnused.status).toBe(200);
    expect(deleteUnused.body.deleted).toBe(true);
    expect(deleteUnused.body.deactivated).toBe(false);
    const dbUnused = await pool.query(
      "SELECT 1 FROM labors WHERE farm = 'Tábano' AND LOWER(code) = 'poda_sanitaria'"
    );
    expect(dbUnused.rowCount).toBe(0);
    expect((await almTabano.delete("/api/payroll/labors/poda_sanitaria")).status).toBe(404);

    // 5. Crear labor usada en jornada activa (EN_JORNADA) -> bloqueo 409
    expect((await almTabano.post("/api/payroll/labors").send({
      code: "deshoje_especial",
      name: "Deshoje especial",
      unit: "Hectárea",
      coordinatorType: "Campo",
      externalCode: "602",
      unitValue: 4000,
      surchargePct: 0
    })).status).toBe(201);

    const activeDate = "2026-12-03";
    const activeHours = Math.min(8, getMaxDailyHours(activeDate));
    expect((await coordTabano.post("/api/reports").send({
      id: "rep-alm-labor-lock",
      date: activeDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "deshoje_especial",
        location: "Lote 2",
        quantity: 0,
        unit: "Hectárea",
        hours: null,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    })).status).toBe(200);
    expect((await coordTabano.post("/api/reports/rep-alm-labor-lock/pass-list").send()).status).toBe(200);

    // Mientras esté EN_JORNADA debe bloquear con 409
    const blockedDelete = await almTabano.delete("/api/payroll/labors/deshoje_especial");
    expect(blockedDelete.status).toBe(409);

    // Cerrar y enviar reporte -> ahora es histórico (ENVIADO)
    expect((await coordTabano.post("/api/reports").send({
      id: "rep-alm-labor-lock",
      date: activeDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "EN_JORNADA",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "deshoje_especial",
        location: "Lote 2",
        quantity: 3,
        unit: "Hectárea",
        hours: activeHours,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    })).status).toBe(200);
    expect((await coordTabano.post("/api/reports/rep-alm-labor-lock/send").send()).status).toBe(200);

    // 6. Eliminar labor con reportes históricos -> borrado lógico (is_active = FALSE) preservando historial
    const softDeleteRes = await almTabano.delete("/api/payroll/labors/deshoje_especial");
    expect(softDeleteRes.status).toBe(200);
    expect(softDeleteRes.body.deactivated).toBe(true);
    expect(softDeleteRes.body.deleted).toBe(false);
    expect(softDeleteRes.body.associatedReportsCount).toBe(1);

    // Ya no aparece en el catálogo activo ni permite editar tarifas (404)
    const tabanoCatAfter = await almTabano.get("/api/payroll/catalog");
    expect(tabanoCatAfter.body.labors.some((l) => l.id === "deshoje_especial")).toBe(false);
    expect((await almTabano.put("/api/payroll/labors/deshoje_especial").send({
      externalCode: "602",
      unitValue: 4500,
      surchargePct: 0
    })).status).toBe(404);

    // Pero el reporte histórico y el consolidado siguen resolviendo su nombre y tarifa (3 * 4000 = 12000)
    const histDetail = await almTabano.get("/api/payroll/reports/rep-alm-labor-lock");
    expect(histDetail.status).toBe(200);
    expect(histDetail.body.labors.some((l) => l.id === "deshoje_especial" && l.name === "Deshoje especial")).toBe(true);
    const histConsolidated = await almTabano.get(`/api/payroll/consolidated?startDate=${activeDate}&endDate=${activeDate}`);
    expect(histConsolidated.status).toBe(200);
    expect(histConsolidated.body.summary.totalAmount).toBe(12000);
    expect(histConsolidated.body.labors[0].laborName).toBe("Deshoje especial");

    // 7. Eliminar una labor global en Tábano la desactiva solo en Tábano y deja Venecia intacta
    const deleteGlobalRes = await almTabano.delete("/api/payroll/labors/repique");
    expect(deleteGlobalRes.status).toBe(200);
    expect(deleteGlobalRes.body.deactivated).toBe(true);
    const tabanoCatNoRepique = await almTabano.get("/api/payroll/catalog");
    expect(tabanoCatNoRepique.body.labors.some((l) => l.id === "repique")).toBe(false);
    const veneciaCatHasRepique = await almVenecia.get("/api/payroll/catalog");
    expect(veneciaCatHasRepique.body.labors.some((l) => l.id === "repique")).toBe(true);
  }, 30_000);

  test("Almacenista edita completamente labores propias y globales con aislamiento por finca, guardado parcial y protección de jornada activa", async () => {
    const admin = await loginAs("admin", "AdminPassword2026!");
    const coordTabano = await loginAs("tabano", "TabanoPass2026!");

    await createAlmacenista(admin, {
      name: "Almacenista Edición Tábano",
      username: "alm_edit_tabano",
      password: "AlmacenistaEdit2026!",
      farm: "Tábano"
    });
    await createAlmacenista(admin, {
      name: "Almacenista Edición Venecia",
      username: "alm_edit_venecia",
      password: "AlmacenistaEdit2026!",
      farm: "Venecia"
    });

    const almTabano = await loginAs("alm_edit_tabano", "AlmacenistaEdit2026!");
    const almVenecia = await loginAs("alm_edit_venecia", "AlmacenistaEdit2026!");

    // 1. Crear una labor propia en Tábano y editar todos sus campos (Campo -> Empacadora -> Ambas/null)
    const createRes = await almTabano.post("/api/payroll/labors").send({
      code: "poda_editable",
      name: "Poda editable",
      unit: "Hora",
      coordinatorType: "Campo",
      process: "Cultivo / campo",
      externalCode: "701",
      unitValue: 2800,
      surchargePct: 5
    });
    expect(createRes.status).toBe(201);

    const editEmpRes = await almTabano.put("/api/payroll/labors/poda_editable").send({
      name: "Poda en empacadora",
      unit: "Caja",
      coordinatorType: "Empacadora",
      process: "Empacadora",
      externalCode: "702",
      unitValue: 3400,
      surchargePct: 12.5
    });
    expect(editEmpRes.status).toBe(200);
    expect(editEmpRes.body.labor).toMatchObject({
      id: "poda_editable",
      name: "Poda en empacadora",
      unit: "Caja",
      coordinatorType: "Empacadora",
      process: "Empacadora",
      farm: "Tábano",
      isCustom: true,
      externalCode: "702",
      unitValue: 3400,
      surchargePct: 12.5
    });

    const editAmbasRes = await almTabano.put("/api/payroll/labors/poda_editable").send({
      name: "Poda transversal",
      unit: "Jornal",
      coordinatorType: "AMBAS",
      process: "Mantenimiento",
      externalCode: "703",
      unitValue: 4500,
      surchargePct: 0
    });
    expect(editAmbasRes.status).toBe(200);
    expect(editAmbasRes.body.labor).toMatchObject({
      id: "poda_editable",
      name: "Poda transversal",
      unit: "Jornal",
      coordinatorType: null,
      process: "Mantenimiento",
      farm: "Tábano",
      isCustom: true,
      externalCode: "703",
      unitValue: 4500,
      surchargePct: 0
    });

    // 2. Guardado parcial en línea conserva name, unit, coordinatorType y process
    const partialSaveRes = await almTabano.put("/api/payroll/labors/poda_editable").send({
      externalCode: "704",
      unitValue: 4900,
      surchargePct: 15
    });
    expect(partialSaveRes.status).toBe(200);
    expect(partialSaveRes.body.labor).toMatchObject({
      id: "poda_editable",
      name: "Poda transversal",
      unit: "Jornal",
      coordinatorType: null,
      process: "Mantenimiento",
      farm: "Tábano",
      isCustom: true,
      externalCode: "704",
      unitValue: 4900,
      surchargePct: 15
    });

    // 3. Editar una labor global en Tábano crea override solo en Tábano sin alterar la fila global ni Venecia
    const globalBeforeRes = await pool.query(
      "SELECT name, unit, process, coordinator_type FROM labors WHERE farm IS NULL AND LOWER(code) = 'repique'"
    );
    expect(globalBeforeRes.rowCount).toBe(1);
    const originalGlobal = globalBeforeRes.rows[0];

    const overrideGlobalRes = await almTabano.put("/api/payroll/labors/repique").send({
      name: "Repique personalizado Tábano",
      unit: "Hora",
      coordinatorType: null,
      process: "Manejo especial",
      externalCode: "991",
      unitValue: 5200,
      surchargePct: 20
    });
    expect(overrideGlobalRes.status).toBe(200);
    expect(overrideGlobalRes.body.labor).toMatchObject({
      id: "repique",
      name: "Repique personalizado Tábano",
      unit: "Hora",
      coordinatorType: null,
      process: "Manejo especial",
      farm: "Tábano",
      isCustom: true,
      externalCode: "991",
      unitValue: 5200,
      surchargePct: 20
    });

    const globalAfterRes = await pool.query(
      "SELECT name, unit, process, coordinator_type FROM labors WHERE farm IS NULL AND LOWER(code) = 'repique'"
    );
    expect(globalAfterRes.rows[0]).toEqual(originalGlobal);

    const veneciaCat = await almVenecia.get("/api/payroll/catalog");
    const veneciaRepique = veneciaCat.body.labors.find((l) => l.id === "repique");
    expect(veneciaRepique).toMatchObject({
      id: "repique",
      name: originalGlobal.name,
      unit: originalGlobal.unit,
      process: originalGlobal.process,
      coordinatorType: originalGlobal.coordinator_type,
      isCustom: false
    });

    // 4. Bloqueo 403 si intenta enviar otra finca en body o query
    const crossFarmBodyRes = await almTabano.put("/api/payroll/labors/desmache").send({
      farm: "Venecia",
      name: "Desmache intruso",
      unit: "Hectárea",
      coordinatorType: "Campo",
      process: "Cultivo / campo"
    });
    expect(crossFarmBodyRes.status).toBe(403);

    const crossFarmQueryRes = await almTabano.put("/api/payroll/labors/desmache?farm=Venecia").send({
      externalCode: "17",
      unitValue: 2000,
      surchargePct: 0
    });
    expect(crossFarmQueryRes.status).toBe(403);

    // 5. Bloqueo 400 si intenta asignar Embolse fuera de Campo (por código o por nombre)
    const embolseEmpRes = await almTabano.put("/api/payroll/labors/embolse").send({
      name: "Embolse",
      unit: "Mata",
      coordinatorType: "Empacadora",
      process: "Cultivo / campo"
    });
    expect(embolseEmpRes.status).toBe(400);
    expect(embolseEmpRes.body.error).toMatch(/embolse/i);

    const renameToEmbolseAmbasRes = await almTabano.put("/api/payroll/labors/poda_editable").send({
      name: "Embolse",
      unit: "Mata",
      coordinatorType: null,
      process: "Cultivo / campo"
    });
    expect(renameToEmbolseAmbasRes.status).toBe(400);
    expect(renameToEmbolseAmbasRes.body.error).toMatch(/embolse/i);

    // 6. Bloqueo 409 al cambiar unidad o sección de una labor en uso en jornada EN_JORNADA de su finca
    const activeDate = "2026-12-04";
    expect((await coordTabano.post("/api/reports").send({
      id: "rep-alm-edit-lock",
      date: activeDate,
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
    })).status).toBe(200);
    expect((await coordTabano.post("/api/reports/rep-alm-edit-lock/pass-list").send()).status).toBe(200);

    const changeUnitBlocked = await almTabano.put("/api/payroll/labors/desmache").send({
      name: "Desmache",
      unit: "Hora",
      coordinatorType: "Campo",
      process: "Cultivo / campo"
    });
    expect(changeUnitBlocked.status).toBe(409);
    expect(changeUnitBlocked.body.error).toBe(
      "No se puede cambiar la unidad o sección de una labor en uso en una jornada activa."
    );

    const changeSectionBlocked = await almTabano.put("/api/payroll/labors/desmache").send({
      name: "Desmache",
      unit: "Hectárea",
      coordinatorType: "Empacadora",
      process: "Cultivo / campo"
    });
    expect(changeSectionBlocked.status).toBe(409);
    expect(changeSectionBlocked.body.error).toBe(
      "No se puede cambiar la unidad o sección de una labor en uso en una jornada activa."
    );

    // Pero SÍ permite editar nombre, proceso, código externo y tarifas conservando unidad y sección
    const editSafeFieldsInWorkday = await almTabano.put("/api/payroll/labors/desmache").send({
      name: "Desmache ajustado en jornada",
      unit: "Hectárea",
      coordinatorType: "Campo",
      process: "Labores de campo",
      externalCode: "17-A",
      unitValue: 2600,
      surchargePct: 8
    });
    expect(editSafeFieldsInWorkday.status).toBe(200);
    expect(editSafeFieldsInWorkday.body.labor).toMatchObject({
      id: "desmache",
      name: "Desmache ajustado en jornada",
      unit: "Hectárea",
      coordinatorType: "Campo",
      process: "Labores de campo",
      externalCode: "17-A",
      unitValue: 2600,
      surchargePct: 8
    });
  }, 30_000);

  test("exportación unificada del día (GET /api/payroll/reports/export-day) exige Campo + Empacadora y aísla por finca y rol", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const farmAdminTabano = sameOriginAgent(application.server);
    expect((await farmAdminTabano.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);

    const coordCampo = sameOriginAgent(application.server);
    expect((await coordCampo.post("/api/auth/login").send({
      username: "tabano", password: "TabanoPass2026!"
    })).status).toBe(200);

    // Crear almacenistas independientes de Tábano y Venecia
    await createAlmacenista(farmAdminTabano, {
      name: "Almacenista Labores Tábano",
      username: "alm_labores_tabano",
      password: "AlmacenistaLab2026!",
      farm: "Tábano"
    });
    await createAlmacenista(admin, {
      name: "Almacenista Venecia",
      username: "alm_venecia",
      password: "AlmacenistaPass2026!",
      farm: "Venecia"
    });

    const almTabano = await loginAs("alm_labores_tabano", "AlmacenistaLab2026!");
    const almVenecia = await loginAs("alm_venecia", "AlmacenistaPass2026!");

    // Crear coordinador de Empacadora en Tábano y segundo operativo para pruebas del día
    const worker2Res = await farmAdminTabano.post("/api/admin/workers").send({
      code: "124",
      name: "Operativo Empacadora Tábano",
      farm: "Tábano"
    });
    expect(worker2Res.status).toBe(201);

    const empCoordRes = await farmAdminTabano.post("/api/admin/coordinators").send({
      name: "Coordinador Empacadora Tábano",
      username: "tabano_emp_day",
      password: "TabanoEmpPass2026!",
      type: "Empacadora",
      farms: ["Tábano"],
      workers: [
        { farm: "Tábano", code: "123" },
        { farm: "Tábano", code: "124" }
      ]
    });
    expect(empCoordRes.status).toBe(201);

    const coordEmp = sameOriginAgent(application.server);
    expect((await coordEmp.post("/api/auth/login").send({
      username: "tabano_emp_day", password: "TabanoEmpPass2026!"
    })).status).toBe(200);

    // 1. Control de rol (403 para otros roles)
    expect((await coordCampo.get("/api/payroll/reports/export-day?date=2026-12-10")).status).toBe(403);
    expect((await farmAdminTabano.get("/api/payroll/reports/export-day?date=2026-12-10")).status).toBe(403);
    expect((await admin.get("/api/payroll/reports/export-day?date=2026-12-10")).status).toBe(403);

    // 2. Validación de fecha (400) y día sin reportes ENVIADO (404)
    expect((await almTabano.get("/api/payroll/reports/export-day")).status).toBe(400);
    expect((await almTabano.get("/api/payroll/reports/export-day?date=2026-02-30")).status).toBe(400);
    expect((await almTabano.get("/api/payroll/reports/export-day?date=fecha-mala")).status).toBe(400);
    expect((await almTabano.get("/api/payroll/reports/export-day?date=2026-12-29")).status).toBe(404);

    // 3. Día con solo Campo cerrado (Empacadora aún en BORRADOR) -> bloqueado con 409 indicando Empacadora
    const dayDate = "2026-12-10";
    const dayHours = Math.min(4, getMaxDailyHours(dayDate));
    expect((await coordCampo.post("/api/reports").send({
      id: "rep-day-campo-1",
      date: dayDate,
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
    })).status).toBe(200);
    expect((await coordCampo.post("/api/reports/rep-day-campo-1/pass-list").send()).status).toBe(200);
    expect((await coordCampo.post("/api/reports").send({
      id: "rep-day-campo-1",
      date: dayDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "EN_JORNADA",
      details: [{
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "desmache",
        location: "Lote 1",
        quantity: 4,
        unit: "Hectárea",
        hours: dayHours,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: "Cierre campo"
      }]
    })).status).toBe(200);
    expect((await coordCampo.post("/api/reports/rep-day-campo-1/send").send()).status).toBe(200);

    // Empacadora todavía en BORRADOR no habilita el Excel del día
    expect((await coordEmp.post("/api/reports").send({
      id: "rep-day-emp-1",
      date: dayDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      status: "BORRADOR",
      details: [
        {
          workerCode: "123",
          workerName: "Operativo Tábano",
          laborId: "empaque",
          location: "Empacadora",
          quantity: 0,
          unit: "Caja",
          hours: null,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        },
        {
          workerCode: "124",
          workerName: "Operativo Empacadora Tábano",
          laborId: "empaque",
          location: "Empacadora",
          quantity: 0,
          unit: "Caja",
          hours: null,
          attendance: "AUSENTE",
          novelty: "AUSENCIA",
          observation: "No asistió"
        }
      ]
    })).status).toBe(200);

    const missingEmpRes = await almTabano.get(`/api/payroll/reports/export-day?date=${dayDate}`);
    expect(missingEmpRes.status).toBe(409);
    expect(missingEmpRes.body.error).toMatch(/Empacadora/i);

    const listBeforeEmp = await almTabano.get(`/api/payroll/reports?startDate=${dayDate}&endDate=${dayDate}`);
    expect(listBeforeEmp.status).toBe(200);
    expect(listBeforeEmp.body.daySections[dayDate]).toEqual(["Campo"]);

    // 4. Día con solo Empacadora cerrada -> bloqueado con 409 indicando Campo
    const empOnlyDate = "2026-12-11";
    expect((await coordEmp.post("/api/reports").send({
      id: "rep-day-emp-only",
      date: empOnlyDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      status: "BORRADOR",
      details: [{
        workerCode: "124",
        workerName: "Operativo Empacadora Tábano",
        laborId: "empaque",
        location: "Empacadora",
        quantity: 0,
        unit: "Caja",
        hours: null,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    })).status).toBe(200);
    expect((await coordEmp.post("/api/reports/rep-day-emp-only/pass-list").send()).status).toBe(200);
    expect((await coordEmp.post("/api/reports").send({
      id: "rep-day-emp-only",
      date: empOnlyDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      status: "EN_JORNADA",
      details: [{
        workerCode: "124",
        workerName: "Operativo Empacadora Tábano",
        laborId: "empaque",
        location: "Empacadora",
        quantity: 10,
        unit: "Caja",
        hours: dayHours,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    })).status).toBe(200);
    expect((await coordEmp.post("/api/reports/rep-day-emp-only/send").send()).status).toBe(200);

    const missingCampoRes = await almTabano.get(`/api/payroll/reports/export-day?date=${empOnlyDate}`);
    expect(missingCampoRes.status).toBe(409);
    expect(missingCampoRes.body.error).toMatch(/Campo/i);

    // 5. Completar cierre de Empacadora en dayDate y ajustar tarifa en el reporte de Campo
    expect((await coordEmp.post("/api/reports/rep-day-emp-1/pass-list").send()).status).toBe(200);
    expect((await coordEmp.post("/api/reports").send({
      id: "rep-day-emp-1",
      date: dayDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      status: "EN_JORNADA",
      details: [
        {
          workerCode: "123",
          workerName: "Operativo Tábano",
          laborId: "empaque",
          location: "Empacadora",
          quantity: 15,
          unit: "Caja",
          hours: dayHours,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "Cierre empacadora"
        },
        {
          workerCode: "124",
          workerName: "Operativo Empacadora Tábano",
          laborId: "empaque",
          location: "Empacadora",
          quantity: 0,
          unit: "Caja",
          hours: 0,
          attendance: "AUSENTE",
          novelty: "AUSENCIA",
          observation: "No asistió"
        }
      ]
    })).status).toBe(200);
    expect((await coordEmp.post("/api/reports/rep-day-emp-1/send").send()).status).toBe(200);

    // Ajuste del Almacenista sobre el reporte de Campo antes de exportar el día
    const campoDetail = await almTabano.get("/api/payroll/reports/rep-day-campo-1");
    expect(campoDetail.status).toBe(200);
    const campoRowId = campoDetail.body.report.details[0].id;
    expect((await almTabano.put("/api/payroll/reports/rep-day-campo-1").send({
      periodCode: "2026121",
      payrollStatus: "REVISADO",
      details: [{
        id: campoRowId,
        quantity: 6,
        hours: dayHours,
        novelty: "NINGUNA",
        externalLaborCode: "EXT-DAY-17",
        unitValue: 3100,
        surchargePct: 15,
        observation: "Ajustado almacenista"
      }]
    })).status).toBe(200);

    // Incluso filtrando por una sola sección, daySections reporta ambas secciones cerradas
    const filteredList = await almTabano.get(`/api/payroll/reports?startDate=${dayDate}&endDate=${dayDate}&coordinatorType=Campo`);
    expect(filteredList.status).toBe(200);
    expect(filteredList.body.daySections[dayDate]).toEqual(["Campo", "Empacadora"]);

    // Descargar Excel unificado del día
    const exportDayRes = await almTabano
      .get(`/api/payroll/reports/export-day?date=${dayDate}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(exportDayRes.status).toBe(200);
    expect(exportDayRes.headers["content-disposition"]).toContain(`RDT_Tabano_${dayDate}.xlsx`);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exportDayRes.body);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      "RDT",
      "Lista_Trabaja",
      "Lista_Labores",
      "Fincas",
      "Archivo",
      "Usuarios",
      "BD",
      "Analisis",
      "Control Horas -- Areas",
      "Detalle Labor"
    ]);
    const rdt = wb.getWorksheet("RDT");
    expect(rdt.getCell("M6").value.result).toBe("Campo + Empacadora");
    expect(rdt.getCell("D6").value).toBe("2026121");
    expect(rdt.getCell("A11").value).toEqual({ formula: "COUNT(A12:A69)", result: 3 });
    // Fila 12: Campo con ajustes del Almacenista
    expect(rdt.getCell("C12").value).toBe("123");
    expect(rdt.getCell("J12").value).toBe("EXT-DAY-17");
    expect(rdt.getCell("L12").value.result).toBe(6);
    expect(rdt.getCell("M12").value).toBe(3100);
    expect(rdt.getCell("N12").value).toBe(15);
    // Fila 13: Empacadora presente (mismo operario 123 preservado), filas 14..18 en blanco, fila 19: operario 124 AUSENTE
    expect(rdt.getCell("C13").value).toBe("123");
    expect(rdt.getCell("L13").value.result).toBe(15);
    for (let blankRow = 14; blankRow <= 18; blankRow += 1) {
      expect(rdt.getCell(blankRow, 3).value).toBeNull();
    }
    expect(rdt.getCell("C19").value).toBe("124");
    expect(rdt.getCell("BB19").value).toBe("Ausente");

    // 6. Aislamiento por finca: Almacenista de Venecia no puede exportar los reportes de Tábano (404)
    expect((await almVenecia.get(`/api/payroll/reports/export-day?date=${dayDate}`)).status).toBe(404);

    // 7. Compatibilidad intacta: exportación individual sigue funcionando
    const singleExportRes = await almTabano.get("/api/payroll/reports/rep-day-campo-1/export");
    expect(singleExportRes.status).toBe(200);
  }, 30_000);

  test("serializa concurrencia simultánea con Promise.all entre envío de reporte y cierre de período", async () => {
    const admin = await loginAs("admin", "AdminPassword2026!");
    await createAlmacenista(admin, {
      name: "Almacenista Concurrencia",
      username: "alm_conc",
      password: "AlmacenistaConc2026!",
      farm: "Tábano"
    });

    const coord = await loginAs("tabano", "TabanoPass2026!");
    const alm = await loginAs("alm_conc", "AlmacenistaConc2026!");

    const reportDate = "2026-11-25";
    const reportHours = Math.min(8, getMaxDailyHours(reportDate));
    const reportId = "rep-concurrent-send-vs-close";

    // Dejar reporte listo en EN_JORNADA con horas válidas
    expect((await coord.post("/api/reports").send({
      id: reportId,
      date: reportDate,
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
    })).status).toBe(200);
    expect((await coord.post(`/api/reports/${reportId}/pass-list`).send()).status).toBe(200);
    expect((await coord.post("/api/reports").send({
      id: reportId,
      date: reportDate,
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
        hours: reportHours,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }]
    })).status).toBe(200);

    // Crear período ABIERTO que cubre reportDate
    const periodRes = await alm.post("/api/payroll/periods").send({
      periodCode: "202611C",
      startDate: "2026-11-16",
      endDate: "2026-11-30"
    });
    expect(periodRes.status).toBe(201);
    const periodId = periodRes.body.period.id;

    // Disparar envío y cierre de período en paralelo
    const [sendRes, closeRes] = await Promise.all([
      coord.post(`/api/reports/${reportId}/send`).send(),
      alm.patch(`/api/payroll/periods/${encodeURIComponent(periodId)}`).send({ status: "CERRADO" })
    ]);

    expect(closeRes.status).toBe(200);
    expect(closeRes.body.period.status).toBe("CERRADO");
    expect([200, 409]).toContain(sendRes.status);

    const dbRow = await pool.query(
      "SELECT status, payroll_status, period_code FROM reports WHERE id = $1",
      [reportId]
    );
    expect(dbRow.rowCount).toBe(1);

    if (sendRes.status === 200) {
      // Si el envío ganó el lock, el cierre posterior debió liquidarlo y asignarle el período
      expect(dbRow.rows[0]).toEqual({
        status: "ENVIADO",
        payroll_status: "LIQUIDADO",
        period_code: "202611C"
      });
    } else {
      // Si el cierre ganó el lock, el envío debió rechazarse con 409 sin alterar el estado
      expect(sendRes.body.error).toMatch(/período cerrado/i);
      expect(dbRow.rows[0].status).toBe("EN_JORNADA");
    }

    // Concurrencia simultánea de creación con el mismo (farm, date, coordinatorType) -> exactamente 1x 200 y 1x 409
    const dupDate = "2026-12-18";
    const [dupA, dupB] = await Promise.all([
      coord.post("/api/reports").send({
        id: "rep-concurrent-dup-a",
        date: dupDate,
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
          attendance: "PENDIENTE",
          novelty: "NINGUNA",
          observation: ""
        }]
      }),
      coord.post("/api/reports").send({
        id: "rep-concurrent-dup-b",
        date: dupDate,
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
      })
    ]);
    expect([dupA.status, dupB.status].sort()).toEqual([200, 409]);
  }, 30_000);

  test("revisión en Nómina conserva 0 h en labores adicionales de un operario presente, rechaza todas en 0 h y liquida unidades normalmente", async () => {
    const admin = await loginAs("admin", "AdminPassword2026!");
    await createAlmacenista(admin, {
      name: "Almacenista Cero Horas",
      username: "alm_zero_hrs",
      password: "AlmacenistaZero2026!",
      farm: "Tábano"
    });
    const coord = await loginAs("tabano", "TabanoPass2026!");
    const alm = await loginAs("alm_zero_hrs", "AlmacenistaZero2026!");

    const reportId = "rep-payroll-zero-hours";
    const reportDate = "2026-11-17"; // Martes -> tope 9 h
    const baseDetails = [
      {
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
      },
      {
        workerCode: "123",
        workerName: "Operativo Tábano",
        laborId: "fertilizante",
        location: "Lote 2",
        quantity: 0,
        unit: "Bulto",
        hours: null,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      }
    ];
    expect((await coord.post("/api/reports").send({
      id: reportId,
      date: reportDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: baseDetails
    })).status).toBe(200);
    expect((await coord.post(`/api/reports/${reportId}/pass-list`).send()).status).toBe(200);
    expect((await coord.post("/api/reports").send({
      id: reportId,
      date: reportDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "EN_JORNADA",
      details: [
        { ...baseDetails[0], quantity: 5, hours: 8 },
        { ...baseDetails[1], quantity: 10, hours: 0 }
      ]
    })).status).toBe(200);
    expect((await coord.post(`/api/reports/${reportId}/send`).send()).status).toBe(200);

    const detailRes = await alm.get(`/api/payroll/reports/${reportId}`);
    expect(detailRes.status).toBe(200);
    const [d1, d2] = detailRes.body.report.details;
    expect(d1.hours).toBe(8);
    expect(d2.hours).toBe(0);

    // Al revisar en Nómina, dejar ambas tareas del operario en 0 h se rechaza con 400
    const rejectAllZero = await alm.put(`/api/payroll/reports/${reportId}`).send({
      periodCode: "2026112",
      payrollStatus: "REVISADO",
      details: [
        { id: d1.id, quantity: 5, hours: 0, novelty: "NINGUNA", externalLaborCode: "17", unitValue: 2000, surchargePct: 0 },
        { id: d2.id, quantity: 10, hours: 0, novelty: "NINGUNA", externalLaborCode: "20", unitValue: 1500, surchargePct: 0 }
      ]
    });
    expect(rejectAllZero.status).toBe(400);
    expect(rejectAllZero.body.error).toBe(
      "Cada trabajador presente debe registrar horas mayores a 0 en al menos una tarea antes de cerrar la jornada."
    );

    // Mantener 8 h en la primera y 0 h en la segunda persiste 0 numérico y liquida ambas labores
    const okUpdate = await alm.put(`/api/payroll/reports/${reportId}`).send({
      periodCode: "2026112",
      payrollStatus: "REVISADO",
      details: [
        { id: d1.id, quantity: 5, hours: 8, novelty: "NINGUNA", externalLaborCode: "17", unitValue: 2000, surchargePct: 0 },
        { id: d2.id, quantity: 12, hours: 0, novelty: "NINGUNA", externalLaborCode: "20", unitValue: 1500, surchargePct: 0 }
      ]
    });
    expect(okUpdate.status).toBe(200);
    expect(okUpdate.body.report.details[0]).toMatchObject({ quantity: 5, hours: 8 });
    expect(okUpdate.body.report.details[1]).toMatchObject({ quantity: 12, hours: 0 });

    const consRes = await alm.get(`/api/payroll/consolidated?startDate=${reportDate}&endDate=${reportDate}`);
    expect(consRes.status).toBe(200);
    expect(consRes.body.summary).toMatchObject({
      totalHours: 8,
      totalUnits: 17,
      totalAmount: 28000
    });
    expect(consRes.body.workers[0]).toMatchObject({
      workerCode: "123",
      daysWorked: 1,
      totalHours: 8,
      totalUnits: 17,
      totalAmount: 28000
    });
  }, 30_000);
});
