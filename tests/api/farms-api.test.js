"use strict";

const crypto = require("node:crypto");
const { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } = require("@jest/globals");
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

integration("gestión dinámica de fincas por Administrador General", () => {
  beforeAll(async () => {
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query("SELECT 1");
  }, 30_000);

  beforeEach(async () => {
    schema = `rdt_farms_${crypto.randomBytes(8).toString("hex")}`;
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

  test("ADMIN crea finca nueva, habilita usuarios y reportes en ella, y bloquea eliminación si está en uso", async () => {
    const admin = sameOriginAgent(application.server);
    await admin.post("/api/auth/login").send({ username: "admin", password: "AdminPassword2026!" });

    const farmAdmin = sameOriginAgent(application.server);
    await farmAdmin.post("/api/auth/login").send({ username: "admin_tabano", password: "AdminTabanoPass2026!" });
    expect((await farmAdmin.post("/api/admin/farms").send({ name: "Bloqueada", company: "Agrotes" })).status).toBe(403);

    const created = await admin.post("/api/admin/farms").send({
      name: "La Esperanza",
      company: "Agrotes",
      externalCode: "012",
      documentCode: 19
    });
    expect(created.status).toBe(201);
    expect(created.body.farm.name).toBe("La Esperanza");

    // Duplicado sin distinguir mayúsculas -> 409
    const dup = await admin.post("/api/admin/farms").send({ name: "la esperanza", company: "Agrotes" });
    expect(dup.status).toBe(409);

    // Crear operativo y coordinador en la nueva finca
    const workerRes = await admin.post("/api/admin/workers").send({
      farm: "La Esperanza", code: "LE-01", name: "Operativo Esperanza"
    });
    expect(workerRes.status).toBe(201);

    const coordRes = await admin.post("/api/admin/coordinators").send({
      name: "Coordinador Esperanza",
      username: "coord_esperanza",
      password: "EsperanzaPass2026!",
      type: "Campo",
      farms: ["La Esperanza"],
      workers: [{ farm: "La Esperanza", code: "LE-01" }]
    });
    expect(coordRes.status).toBe(201);

    const coord = sameOriginAgent(application.server);
    await coord.post("/api/auth/login").send({ username: "coord_esperanza", password: "EsperanzaPass2026!" });
    const repRes = await coord.post("/api/reports").send({
      id: "rep-esperanza-1",
      date: "2026-11-20",
      farm: "La Esperanza",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: [{
        workerCode: "LE-01",
        workerName: "Operativo Esperanza",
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
    expect(repRes.status).toBe(200);

    // No se puede eliminar finca en uso -> 409
    expect((await admin.delete("/api/admin/farms/La%20Esperanza")).status).toBe(409);

    // Finca sin uso sí se puede crear y eliminar
    expect((await admin.post("/api/admin/farms").send({ name: "Finca Temporal", company: "Agrogaira" })).status).toBe(201);
    expect((await admin.delete("/api/admin/farms/Finca%20Temporal")).status).toBe(200);
  });

  test("lista, actualiza y valida errores 400, 403 y 404 en gestión de fincas", async () => {
    const admin = sameOriginAgent(application.server);
    expect((await admin.post("/api/auth/login").send({
      username: "admin", password: "AdminPassword2026!"
    })).status).toBe(200);

    const created = await admin.post("/api/admin/farms").send({
      name: "La Esperanza",
      company: "Agrotes",
      externalCode: "012",
      documentCode: 19
    });
    expect(created.status).toBe(201);

    const farmAdmin = sameOriginAgent(application.server);
    expect((await farmAdmin.post("/api/auth/login").send({
      username: "admin_tabano", password: "AdminTabanoPass2026!"
    })).status).toBe(200);

    // GET /api/admin/farms accesible para ADMIN y FARM_ADMIN
    const adminList = await admin.get("/api/admin/farms");
    expect(adminList.status).toBe(200);
    expect(adminList.body.farms.map((f) => f.name)).toEqual(
      expect.arrayContaining(["La Esperanza", "Tábano", "Taiwan", "Venecia"])
    );
    expect((await farmAdmin.get("/api/admin/farms")).status).toBe(200);

    // PUT /api/admin/farms/:name actualiza sociedad y códigos
    const updated = await admin.put("/api/admin/farms/La%20Esperanza").send({
      company: "Agrogaira",
      externalCode: "099",
      documentCode: 25
    });
    expect(updated.status).toBe(200);
    expect(updated.body.farm).toMatchObject({
      name: "La Esperanza",
      company: "Agrogaira",
      externalCode: "099",
      documentCode: 25
    });

    // FARM_ADMIN no puede editar ni eliminar fincas -> 403
    expect((await farmAdmin.put("/api/admin/farms/La%20Esperanza").send({
      company: "Agrotes",
      externalCode: "001",
      documentCode: 19
    })).status).toBe(403);
    expect((await farmAdmin.delete("/api/admin/farms/La%20Esperanza")).status).toBe(403);

    // Validaciones 400 y recursos inexistentes 404
    expect((await admin.post("/api/admin/farms").send({ name: "A", company: "Agrotes" })).status).toBe(400);
    expect((await admin.post("/api/admin/farms").send({ name: "Finca Sin Empresa", company: "" })).status).toBe(400);
    expect((await admin.post("/api/admin/farms").send({ name: "Finca Doc Malo", company: "Agrotes", documentCode: 0 })).status).toBe(400);
    expect((await admin.put("/api/admin/farms/NoExiste").send({ company: "Agrotes" })).status).toBe(404);
    expect((await admin.delete("/api/admin/farms/NoExiste")).status).toBe(404);
  });
});
