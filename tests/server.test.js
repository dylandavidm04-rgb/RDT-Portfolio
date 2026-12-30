"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { after, before, test } = require("node:test");
const ExcelJS = require("exceljs");
const { Pool } = require("pg");
const { createServer, initializeDatabase } = require("../server");

let application;
let baseUrl;
let adminPool;
let testPool;
let testSchema;
const testDatabaseUrl = process.env.RDT_TEST_DATABASE_URL;
if (!testDatabaseUrl && String(process.env.CI || "").toLowerCase() === "true") {
  throw new Error("RDT_TEST_DATABASE_URL es obligatoria cuando CI=true para ejecutar pruebas de integración.");
}

before(async () => {
  if (!testDatabaseUrl) return;
  adminPool = new Pool({ connectionString: testDatabaseUrl });
  await adminPool.query("SELECT 1");
  testSchema = `rdt_test_${crypto.randomBytes(8).toString("hex")}`;
  await adminPool.query(`CREATE SCHEMA "${testSchema}"`);
  testPool = new Pool({
    connectionString: testDatabaseUrl,
    options: `-c search_path=${testSchema}`
  });
  application = await createServer({
    pool: testPool,
    taiwanPassword: "TaiwanPass2026!",
    tabanoPassword: "TabanoPass2026!",
    veneciaPassword: "VeneciaPass2026!",
    workers: [
      { code: "123", name: "Trabajador de prueba" },
      { code: "456", name: "Trabajadora de reemplazo" }
    ],
    taiwanWorkers: [],
    veneciaWorkers: [{ code: "789", name: "Trabajador de Venecia" }]
  });
  await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${application.server.address().port}`;
});

after(async () => {
  if (application) {
    await new Promise((resolve, reject) => {
      application.server.close((error) => error ? reject(error) : resolve());
      application.server.closeIdleConnections?.();
      application.server.closeAllConnections?.();
    });
    await application.close();
  }
  if (adminPool) {
    await adminPool.query(`DROP SCHEMA "${testSchema}" CASCADE`);
    await adminPool.end();
  }
});

function integrationTest(name, fn) {
  test(name, { skip: !testDatabaseUrl && "Define RDT_TEST_DATABASE_URL para ejecutar las pruebas PostgreSQL." }, fn);
}

test("GET /healthz responde 200 cuando PostgreSQL está disponible y 503 cuando falla", async () => {
  let dbHealthy = true;
  const fakePool = {
    query: async (sql) => {
      if (!dbHealthy && String(sql).trim().toUpperCase() === "SELECT 1") {
        throw new Error("Conexión a PostgreSQL perdida");
      }
      return { rows: [] };
    },
    connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
    end: async () => {}
  };
  const healthApp = await createServer({
    pool: fakePool,
    workers: [{ code: "123", name: "Trabajador de prueba" }],
    coordinators: []
  });
  await new Promise((resolve) => healthApp.server.listen(0, "127.0.0.1", resolve));
  const healthUrl = `http://127.0.0.1:${healthApp.server.address().port}`;
  try {
    const okRes = await fetch(`${healthUrl}/healthz`);
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { ok: true });

    dbHealthy = false;
    const failRes = await fetch(`${healthUrl}/healthz`);
    assert.equal(failRes.status, 503);
    assert.deepEqual(await failRes.json(), { ok: false });
  } finally {
    await new Promise((resolve, reject) => {
      healthApp.server.close((error) => error ? reject(error) : resolve());
      healthApp.server.closeIdleConnections?.();
      healthApp.server.closeAllConnections?.();
    });
    await healthApp.close();
  }
});

async function request(path, { cookie, ...options } = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = { ...(options.headers || {}) };
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "origin" || key.toLowerCase() === "referer")) {
      headers.Origin = baseUrl;
    }
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
  }
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json")
    ? await response.json()
    : contentType.includes("spreadsheetml")
      ? Buffer.from(await response.arrayBuffer())
      : await response.text();
  return { response, body, cookie: response.headers.get("set-cookie")?.split(";")[0] || cookie };
}

async function login(username, password) {
  return request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
}

function draft(id, date, farm = "Tábano") {
  return {
    id,
    date,
    farm,
    company: farm === "Taiwan" ? "Agrogaira" : "Agrotes",
    section: "A",
    status: "BORRADOR",
    details: [{
      workerCode: "123",
      workerName: "Trabajador de prueba",
      laborId: "desmache",
      location: "Lote 1",
      quantity: "2.5",
      unit: "Hectárea",
      hours: "",
      novelty: "NINGUNA",
      attendance: "PENDIENTE",
      observation: ""
    }]
  };
}

integrationTest("autentica contra PostgreSQL y protege los reportes", async () => {
  const rejected = await login("tabano", "incorrecta");
  assert.equal(rejected.response.status, 401);

  const signedIn = await login("tabano", "TabanoPass2026!");
  assert.equal(signedIn.response.status, 200);
  assert.equal(signedIn.body.user.farm, "Tábano");
  assert.match(signedIn.cookie, /^rdt_session=[a-f0-9]{64}$/);

  const session = await request("/api/auth/session", { cookie: signedIn.cookie });
  assert.equal(session.response.status, 200);
  assert.equal(session.body.user.username, "tabano");

  const unauthorized = await request("/api/reports");
  assert.equal(unauthorized.response.status, 401);
  const anonymousSession = await request("/api/auth/session");
  assert.equal(anonymousSession.response.status, 200);
  assert.equal(anonymousSession.body.user, null);
  const privateDataFile = await request("/data/workers.json");
  assert.equal(privateDataFile.response.status, 404);

  const privateWorkers = await request("/api/workers");
  assert.equal(privateWorkers.response.status, 401);
  const workers = await request("/api/workers", { cookie: signedIn.cookie });
  assert.equal(workers.response.status, 200);
  assert.deepEqual(workers.body.workers, [
    { code: "123", name: "Trabajador de prueba" },
    { code: "456", name: "Trabajadora de reemplazo" }
  ]);
});

test("sirve logos AVIF y WebP", async () => {
  const fakePool = {
    query: async () => ({ rows: [] }),
    connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
    end: async () => {}
  };
  const staticApplication = await createServer({
    pool: fakePool,
    workers: [{ code: "123", name: "Trabajador de prueba" }],
    coordinators: []
  });
  await new Promise((resolve) => staticApplication.server.listen(0, "127.0.0.1", resolve));
  const staticUrl = `http://127.0.0.1:${staticApplication.server.address().port}`;
  try {
    const privateSource = await fetch(`${staticUrl}/img/logo agrotes.avif`);
    assert.equal(privateSource.status, 404);

    const previousLogo = await fetch(`${staticUrl}/assets/img/logo-agrotes.avif`);
    assert.equal(previousLogo.status, 200);
    assert.equal(previousLogo.headers.get("content-type"), "image/avif");

    const agrogairaLogo = await fetch(`${staticUrl}/assets/img/logo-agrogaira.webp?v=2`);
    assert.equal(agrogairaLogo.status, 200);
    assert.equal(agrogairaLogo.headers.get("content-type"), "image/webp");
    assert.equal(agrogairaLogo.headers.get("x-content-type-options"), "nosniff");
    const webpSignature = Buffer.from(await agrogairaLogo.arrayBuffer()).subarray(0, 12);
    assert.equal(webpSignature.toString("ascii", 0, 4), "RIFF");
    assert.equal(webpSignature.toString("ascii", 8, 12), "WEBP");

    const indexRes = await fetch(`${staticUrl}/`);
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get("cache-control"), "no-cache");
    assert.equal(indexRes.headers.get("x-frame-options"), "DENY");
    assert.match(indexRes.headers.get("content-security-policy") || "", /default-src 'self'/);
    const indexHtml = await indexRes.text();
    assert.match(indexHtml, /<section class="view-panel hidden" id="capture-view">/);
    assert.equal((indexHtml.match(/id="admin-farm-admin-form"/g) || []).length, 1);
    assert.match(indexHtml, /id="offline-indicator"/);

    for (const cssPath of ["/assets/css/tokens.css", "/assets/css/layout.css", "/assets/css/coordinator.css", "/assets/css/admin.css"]) {
      const stylesRes = await fetch(`${staticUrl}${cssPath}`);
      assert.equal(stylesRes.status, 200);
      assert.equal(stylesRes.headers.get("cache-control"), "no-cache");
    }

    const serviceWorker = await fetch(`${staticUrl}/service-worker.js`);
    assert.equal(serviceWorker.status, 200);
    assert.equal(serviceWorker.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal(serviceWorker.headers.get("cache-control"), "no-cache");
    const serviceWorkerBody = await serviceWorker.text();
    assert.match(serviceWorkerBody, /rdt-app-shell-v15/);
    assert.match(serviceWorkerBody, /\/assets\/js\/labor-search\.js/);

    const laborSearchRes = await fetch(`${staticUrl}/assets/js/labor-search.js`);
    assert.equal(laborSearchRes.status, 200);
    assert.equal(laborSearchRes.headers.get("cache-control"), "no-cache");

    const offlineStoreRes = await fetch(`${staticUrl}/assets/js/offline-store.js`);
    assert.equal(offlineStoreRes.status, 200);
    assert.equal(offlineStoreRes.headers.get("cache-control"), "no-cache");

    const voiceParserRes = await fetch(`${staticUrl}/assets/js/voice-parser.js`);
    assert.equal(voiceParserRes.status, 200);
    assert.equal(voiceParserRes.headers.get("cache-control"), "no-cache");

    const adminSubmoduleRes = await fetch(`${staticUrl}/assets/js/views/admin/shared.js`);
    assert.equal(adminSubmoduleRes.status, 200);
    assert.equal(adminSubmoduleRes.headers.get("cache-control"), "no-cache");
  } finally {
    await new Promise((resolve, reject) => {
      staticApplication.server.close((error) => error ? reject(error) : resolve());
      staticApplication.server.closeIdleConnections?.();
      staticApplication.server.closeAllConnections?.();
    });
    await staticApplication.close();
  }
});

integrationTest("mantiene Taiwan separado de Tábano y no comparte su padrón", async () => {
  const taiwan = await login("taiwan", "TaiwanPass2026!");
  assert.equal(taiwan.response.status, 200);
  assert.equal(taiwan.body.user.farm, "Taiwan");

  const taiwanWorkers = await request("/api/workers", { cookie: taiwan.cookie });
  assert.equal(taiwanWorkers.response.status, 200);
  assert.deepEqual(taiwanWorkers.body.workers, []);

  const reportsBefore = await request("/api/reports", { cookie: taiwan.cookie });
  assert.deepEqual(reportsBefore.body.reports, []);

  const wrongFarm = await request("/api/reports", {
    method: "POST",
    cookie: taiwan.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft("taiwan-wrong-farm", "2026-10-07", "Tábano"))
  });
  assert.equal(wrongFarm.response.status, 403);

  const taiwanForeignWorker = await request("/api/reports", {
    method: "POST",
    cookie: taiwan.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft("taiwan-foreign-worker", "2026-10-07", "Taiwan"))
  });
  assert.equal(taiwanForeignWorker.response.status, 400);

  const taiwanReport = await request("/api/reports", {
    method: "POST",
    cookie: taiwan.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...draft("taiwan-report", "2026-10-07", "Taiwan"), details: [] })
  });
  assert.equal(taiwanReport.response.status, 200);
  assert.equal(taiwanReport.body.report.farm, "Taiwan");
  assert.equal(taiwanReport.body.report.company, "Agrogaira");

  const taiwanWrongCompany = await request("/api/reports", {
    method: "POST",
    cookie: taiwan.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...draft("taiwan-wrong-company", "2026-10-08", "Taiwan"), company: "Agrotes", details: [] })
  });
  assert.equal(taiwanWrongCompany.response.status, 400);

  const tabano = await login("tabano", "TabanoPass2026!");
  const tabanoWorkers = await request("/api/workers", { cookie: tabano.cookie });
  assert.deepEqual(tabanoWorkers.body.workers, [
    { code: "123", name: "Trabajador de prueba" },
    { code: "456", name: "Trabajadora de reemplazo" }
  ]);
  const tabanoReports = await request("/api/reports", { cookie: tabano.cookie });
  assert.deepEqual(tabanoReports.body.reports, []);

  const tabanoWrongCompany = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...draft("tabano-wrong-company", "2026-10-08"), company: "Agrogaira" })
  });
  assert.equal(tabanoWrongCompany.response.status, 400);

  const venecia = await login("venecia", "VeneciaPass2026!");
  assert.equal(venecia.response.status, 200);
  assert.equal(venecia.body.user.farm, "Venecia");
  const veneciaWorkers = await request("/api/workers", { cookie: venecia.cookie });
  assert.equal(veneciaWorkers.response.status, 200);
  assert.deepEqual(veneciaWorkers.body.workers, [{ code: "789", name: "Trabajador de Venecia" }]);
  const veneciaDraft = draft("venecia-report", "2026-10-07", "Venecia");
  veneciaDraft.details[0].workerCode = "789";
  veneciaDraft.details[0].workerName = "Trabajador de Venecia";
  const veneciaReport = await request("/api/reports", {
    method: "POST",
    cookie: venecia.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(veneciaDraft)
  });
  assert.equal(veneciaReport.response.status, 200);
  assert.equal(veneciaReport.body.report.company, "Agrotes");

  const veneciaWrongCompany = await request("/api/reports", {
    method: "POST",
    cookie: venecia.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...draft("venecia-wrong-company", "2026-10-08", "Venecia"), company: "Agrogaira" })
  });
  assert.equal(veneciaWrongCompany.response.status, 400);
});

integrationTest("crea y lista reportes persistidos y aplica unicidad por finca y fecha", async () => {
  const { cookie } = await login("tabano", "TabanoPass2026!");
  const planned = draft("report-draft-1", "2026-10-07");
  planned.details[0].location = "Lote 1, Lote 2 y Lote 3";
  const saved = await request("/api/reports", {
    method: "POST",
    cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(planned)
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.body.report.details[0].quantity, 2.5);
  assert.equal(saved.body.report.details[0].location, "Lote 1, Lote 2 y Lote 3");
  assert.equal(saved.body.report.coordinatorId, "coordinator-tabano");

  const history = await request("/api/reports", { cookie });
  assert.equal(history.response.status, 200);
  assert.equal(history.body.reports.length, 1);

  const duplicate = await request("/api/reports", {
    method: "POST",
    cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft("report-draft-2", "2026-10-07"))
  });
  assert.equal(duplicate.response.status, 409);

  // El coordinador de Empacadora de la misma finca puede crear su reporte en la misma fecha sin mezclarse
  const emp = await login("tabano_empacadora", "PilotoRDT2026!");
  assert.equal(emp.response.status, 200);
  assert.equal(emp.body.user.coordinatorType, "Empacadora");
  const empLabors = await request("/api/labors", { cookie: emp.cookie });
  assert.ok(empLabors.body.labors.some((l) => l.id === "empaque"));
  assert.ok(!empLabors.body.labors.some((l) => l.id === "desmache"));
  assert.ok(!empLabors.body.labors.some((l) => l.id === "embolse"));
  const empBlockedEmbolse = await request("/api/reports", {
    method: "POST",
    cookie: emp.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...draft("report-emp-embolse", "2026-10-08"),
      section: "Empacadora",
      details: [{
        workerCode: "123",
        workerName: "Trabajador de prueba",
        laborId: "embolse",
        location: "Empacadora",
        quantity: "1",
        unit: "Hectárea",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PENDIENTE",
        observation: ""
      }]
    })
  });
  assert.equal(empBlockedEmbolse.response.status, 400);
  const empDraft = {
    ...draft("report-emp-1", "2026-10-07"),
    section: "Empacadora",
    details: [{
      workerCode: "123",
      workerName: "Trabajador de prueba",
      laborId: "empaque",
      location: "Banda 1",
      quantity: "40",
      unit: "Caja",
      hours: "",
      novelty: "NINGUNA",
      attendance: "PENDIENTE",
      observation: ""
    }]
  };
  const empSaved = await request("/api/reports", {
    method: "POST",
    cookie: emp.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(empDraft)
  });
  assert.equal(empSaved.response.status, 200);
  assert.equal(empSaved.body.report.coordinatorType, "Empacadora");
  assert.equal((await request("/api/reports", { cookie: emp.cookie })).body.reports.length, 1);
  assert.equal((await request("/api/reports", { cookie })).body.reports.length, 1);
});

integrationTest("inicializa PostgreSQL de forma idempotente y aplica esquema y unicidad", async () => {
  const schema = `rdt_schema_${crypto.randomBytes(8).toString("hex")}`;
  await adminPool.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({
    connectionString: testDatabaseUrl,
    options: `-c search_path=${schema}`
  });
  try {
    await initializeDatabase(pool);
    await initializeDatabase(pool);

    const columns = await pool.query(`
      SELECT table_name, column_name, column_default, is_nullable
      FROM information_schema.columns
      WHERE table_schema = $1 AND table_name IN ('users', 'labors', 'sessions', 'reports', 'report_details')
    `, [schema]);
    const columnSet = new Set(columns.rows.map((column) => `${column.table_name}.${column.column_name}`));
    for (const column of [
      "users.password_hash", "users.coordinator_type", "labors.coordinator_type",
      "labors.farm", "labors.is_active",
      "sessions.expires_at", "reports.farm", "reports.coordinator_type", "reports.status",
      "report_details.attendance", "report_details.hours"
    ]) {
      assert.ok(columnSet.has(column), `Falta la columna ${column}.`);
    }
    assert.equal(
      columns.rows.find((column) => column.table_name === "report_details" && column.column_name === "attendance").column_default,
      "'PENDIENTE'::text"
    );

    const constraints = await pool.query(`
      SELECT table_name, constraint_type, constraint_name
      FROM information_schema.table_constraints
      WHERE table_schema = $1
    `, [schema]);
    const constraintNames = new Set(constraints.rows.map((constraint) => constraint.constraint_name));
    for (const name of [
      "reports_farm_date_type_key", "reports_user_id_fkey",
      "report_details_report_id_fkey", "rdt_reports_status_check",
      "rdt_reports_payroll_status_check", "rdt_reports_coordinator_type_check",
      "rdt_report_details_attendance_check", "report_details_quantity_check",
      "rdt_users_farm_admin_farm_check", "rdt_users_almacenista_farm_check"
    ]) {
      assert.ok(constraintNames.has(name), `Falta la restricción ${name}.`);
    }

    await assert.rejects(
      pool.query(`
        INSERT INTO users (id, username, name, farm, role, password_salt, password_hash)
        VALUES ('invalid-farm-admin', 'invalid_fa', 'Sin Finca', NULL, 'FARM_ADMIN', 'salt', 'hash')
      `),
      { code: "23514" }
    );

    const farmAdminIndexes = await pool.query(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = $1 AND tablename = 'users' AND indexname = 'users_farm_admin_unique_farm_idx'
    `, [schema]);
    assert.equal(farmAdminIndexes.rowCount, 1, "Falta el índice único 1 a 1 users_farm_admin_unique_farm_idx.");

    await pool.query(`
      INSERT INTO users (id, username, name, farm, role, password_salt, password_hash)
      VALUES ('fa-venecia-1', 'fa_ven_1', 'Admin Venecia 1', 'Venecia', 'FARM_ADMIN', 'salt', 'hash')
    `);
    await assert.rejects(
      pool.query(`
        INSERT INTO users (id, username, name, farm, role, password_salt, password_hash)
        VALUES ('fa-venecia-2', 'fa_ven_2', 'Admin Venecia 2', 'Venecia', 'FARM_ADMIN', 'salt', 'hash')
      `),
      { code: "23505" }
    );
    await pool.query("DELETE FROM users WHERE id = 'fa-venecia-1'");

    await pool.query(`
      INSERT INTO users (id, username, name, farm, coordinator_type, password_salt, password_hash)
      VALUES
        ('tabano-user', 'tabano', 'Coordinador Tábano', 'Tábano', 'Campo', 'salt', 'hash'),
        ('tabano-emp-user', 'tabano_empacadora', 'Coordinador Empacadora Tábano', 'Tábano', 'Empacadora', 'salt', 'hash'),
        ('taiwan-user', 'taiwan', 'Coordinador Taiwan', 'Taiwan', 'Campo', 'salt', 'hash')
    `);
    const defaultsReport = await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, date, farm, status, updated_at)
      VALUES ('tabano-report', 'tabano-user', 'Coordinador Tábano', '2026-11-01', 'Tábano', 'BORRADOR', 'now')
      RETURNING company, section, coordinator_type
    `);
    assert.deepEqual(defaultsReport.rows[0], { company: "", section: "", coordinator_type: "Campo" });
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, section, status, updated_at)
      VALUES ('tabano-emp-report', 'tabano-emp-user', 'Coordinador Empacadora Tábano', 'Empacadora', '2026-11-01', 'Tábano', 'Empacadora', 'BORRADOR', 'now')
    `);
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, date, farm, status, updated_at)
      VALUES ('taiwan-report', 'taiwan-user', 'Coordinador Taiwan', '2026-11-01', 'Taiwan', 'BORRADOR', 'now')
    `);
    const defaultsDetail = await pool.query(`
      INSERT INTO report_details
        (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, novelty)
      VALUES ('tabano-report', 0, '123', 'Trabajador', 'desmache', 'Lote 1', 1, 'Hectárea', 'NINGUNA')
      RETURNING attendance, observation
    `);
    assert.deepEqual(defaultsDetail.rows[0], { attendance: "PENDIENTE", observation: "" });

    await assert.rejects(
      pool.query(`
        INSERT INTO reports (id, user_id, coordinator_name, date, farm, status, updated_at)
        VALUES ('duplicate-report', 'tabano-user', 'Coordinador Tábano', '2026-11-01', 'Tábano', 'BORRADOR', 'now')
      `),
      { code: "23505" }
    );
    await assert.rejects(
      pool.query(`
        INSERT INTO reports (id, user_id, coordinator_name, date, farm, status, updated_at)
        VALUES ('invalid-status', 'tabano-user', 'Coordinador Tábano', '2026-11-02', 'Tábano', 'INVALIDO', 'now')
      `),
      { code: "23514" }
    );
    await assert.rejects(
      pool.query(`
        INSERT INTO report_details
          (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, novelty, attendance)
        VALUES ('tabano-report', 1, '123', 'Trabajador', 'desmache', 'Lote 1', 1, 'Hectárea', 'NINGUNA', 'INVALIDA')
      `),
      { code: "23514" }
    );
    await assert.rejects(
      pool.query(`
        INSERT INTO report_details
          (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, novelty)
        VALUES ('tabano-report', 1, '123', 'Trabajador', 'desmache', 'Lote 1', -1, 'Hectárea', 'NINGUNA')
      `),
      { code: "23514" }
    );
    await assert.rejects(
      pool.query(`
        INSERT INTO reports (id, user_id, coordinator_name, date, farm, status, updated_at)
        VALUES ('orphan-report', 'missing-user', 'Nadie', '2026-11-03', 'Tábano', 'BORRADOR', 'now')
      `),
      { code: "23503" }
    );
  } finally {
    await pool.end();
    await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
  }
});

integrationTest("revierte de forma atómica el guardado si falla una tarea", async () => {
  const tabano = await login("tabano", "TabanoPass2026!");
  const triggerName = `fail_detail_${crypto.randomBytes(4).toString("hex")}`;
  await testPool.query(`
    CREATE FUNCTION ${triggerName}() RETURNS trigger AS $$
    BEGIN
      IF NEW.worker_code = '456' THEN
        RAISE EXCEPTION 'fallo de tarea inducido por prueba';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `);
  await testPool.query(`
    CREATE TRIGGER ${triggerName}
    BEFORE INSERT ON report_details
    FOR EACH ROW EXECUTE FUNCTION ${triggerName}()
  `);
  try {
    const invalidAtomicReport = draft("atomic-failure-report", "2026-11-04");
    invalidAtomicReport.details.push({
      ...invalidAtomicReport.details[0],
      workerCode: "456",
      workerName: "Trabajadora de reemplazo"
    });
    const failed = await request("/api/reports", {
      method: "POST",
      cookie: tabano.cookie,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(invalidAtomicReport)
    });
    assert.equal(failed.response.status, 500);
    const reportCount = await testPool.query(
      "SELECT COUNT(*) FROM reports WHERE id = $1",
      ["atomic-failure-report"]
    );
    const detailCount = await testPool.query(
      "SELECT COUNT(*) FROM report_details WHERE report_id = $1",
      ["atomic-failure-report"]
    );
    assert.equal(Number(reportCount.rows[0].count), 0);
    assert.equal(Number(detailCount.rows[0].count), 0);
  } finally {
    await testPool.query(`DROP TRIGGER ${triggerName} ON report_details`);
    await testPool.query(`DROP FUNCTION ${triggerName}()`);
  }
});

integrationTest("exporta un reporte propio a Excel con estructura RDT y sus lotes", async () => {
  const tabano = await login("tabano", "TabanoPass2026!");
  const report = draft("report-export-1", "2026-10-06");
  report.details[0].location = "Lote 1, L2";
  report.details[0].hours = "7.5";
  report.details.push({
    ...report.details[0],
    workerCode: "456",
    workerName: "Trabajadora de reemplazo"
  });
  const saved = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(report)
  });
  assert.equal(saved.response.status, 200);

  const unauthorized = await request("/api/reports/report-export-1/export");
  assert.equal(unauthorized.response.status, 401);
  const taiwan = await login("taiwan", "TaiwanPass2026!");
  const otherFarm = await request("/api/reports/report-export-1/export", { cookie: taiwan.cookie });
  assert.equal(otherFarm.response.status, 404);
  const exported = await request("/api/reports/report-export-1/export", { cookie: tabano.cookie });
  assert.equal(exported.response.status, 200);
  assert.match(exported.response.headers.get("content-type"), /spreadsheetml\.sheet/);
  assert.equal(exported.response.headers.get("content-disposition"), 'attachment; filename="RDT_Tabano_20261006.xlsx"');

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(exported.body);
  assert.deepEqual(workbook.worksheets.map((ws) => ws.name), [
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
  const sheet = workbook.getWorksheet("RDT");
  assert.ok(sheet);
  assert.equal(sheet.getCell("D4").value, "008");
  assert.equal(sheet.getCell("D5").value.result, "Tábano");
  assert.equal(sheet.getCell("D7").value, 20261006);
  assert.equal(sheet.getCell("M2").value.result, "Agrotes");
  assert.equal(sheet.getCell("C12").value, "123");
  assert.equal(sheet.getCell("D12").value.result, "Trabajador de prueba");
  assert.equal(sheet.getCell("I12").value.result, "008");
  assert.equal(sheet.getCell("J12").value, "17");
  assert.equal(sheet.getCell("K12").value.result, "Desmache");
  assert.equal(sheet.getCell("G12").value, 7.5);
  assert.equal(sheet.getCell("H12").value.result, 7.5);
  assert.equal(sheet.getCell("L12").value, 2.5);
  assert.equal(sheet.getCell("O12").value, "Lote 1");
  assert.equal(sheet.getCell("S12").value, "L2");
  assert.equal(sheet.getCell("BA11").value, "Unidad");
  assert.equal(sheet.getCell("BB12").value, "Por confirmar");
  assert.equal(sheet.getCell("C12").border.left.style, "thin");
  assert.equal(sheet.getCell("C12").border.bottom.style, "thin");
  assert.equal(sheet.getCell("O12").border.left.style, "thin");
  assert.equal(sheet.getCell("C13").fill.fgColor.argb, "FFCCFFFF");
  assert.equal(sheet.getCell("C11").border.right.style, "thin");
  assert.ok(workbook.getWorksheet("BD"));
  assert.ok(workbook.getWorksheet("Analisis"));
  assert.ok(workbook.getWorksheet("Control Horas -- Areas"));
  assert.ok(workbook.getWorksheet("Detalle Labor"));

  const tooManyLots = { ...saved.body.report, details: [{
    ...saved.body.report.details[0],
    location: "L1, L2, L3, L4, L5, L6, L7, L8, L9, L10"
  }] };
  const updated = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(tooManyLots)
  });
  assert.equal(updated.response.status, 200);
  const rejectedExport = await request("/api/reports/report-export-1/export", { cookie: tabano.cookie });
  assert.equal(rejectedExport.response.status, 400);
  assert.match(rejectedExport.body.error, /hasta 9 lotes/);
  const deleted = await request("/api/reports/report-export-1", { method: "DELETE", cookie: tabano.cookie });
  assert.equal(deleted.response.status, 200);
});

integrationTest("pasa una jornada programada a lista, confirma asistencia y protege el envío", async () => {
  const tabano = await login("tabano", "TabanoPass2026!");
  const wrongFarm = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft("report-wrong-farm", "2026-10-08", "Taiwan"))
  });
  assert.equal(wrongFarm.response.status, 403);

  const planned = draft("report-sent-1", "2026-10-08");
  planned.details[0] = {
    ...planned.details[0],
    quantity: "0",
    novelty: "AUSENCIA",
    attendance: "AUSENTE"
  };
  planned.details.push({
    ...planned.details[0],
    workerCode: "456",
    workerName: "Trabajadora de reemplazo",
    quantity: "2.5",
    novelty: "NINGUNA",
    attendance: "PRESENTE"
  });
  const saved = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(planned)
  });
  assert.equal(saved.response.status, 200);

  const earlySend = await request("/api/reports/report-sent-1/send", {
    method: "POST",
    cookie: tabano.cookie
  });
  assert.equal(earlySend.response.status, 409);

  const started = await request("/api/reports/report-sent-1/pass-list", {
    method: "POST",
    cookie: tabano.cookie
  });
  assert.equal(started.response.status, 200);
  assert.equal(started.body.report.status, "EN_JORNADA");
  assert.equal(started.body.report.details[0].attendance, "AUSENTE");
  assert.equal(started.body.report.details[0].quantity, 0);
  assert.equal(started.body.report.details[0].hours, null);

  const pendingSend = await request("/api/reports/report-sent-1/send", {
    method: "POST",
    cookie: tabano.cookie
  });
  assert.equal(pendingSend.response.status, 400);

  const attendanceUpdate = {
    ...planned,
    status: "EN_JORNADA",
    details: [
      {
        ...planned.details[0],
        quantity: "0",
        novelty: "AUSENCIA",
        attendance: "AUSENTE",
        observation: "Ausencia registrada; tarea reasignada."
      },
      {
        ...planned.details[1],
        quantity: "2.5",
        hours: "7.5",
        attendance: "PRESENTE",
        observation: "Tarea reasignada de 123."
      }
    ]
  };
  const inconsistentAttendance = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...attendanceUpdate,
      details: [
        ...attendanceUpdate.details,
        { ...planned.details[0], attendance: "PRESENTE" }
      ]
    })
  });
  assert.equal(inconsistentAttendance.response.status, 400);

  const updated = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(attendanceUpdate)
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.report.details[0].attendance, "AUSENTE");
  assert.equal(updated.body.report.details[1].workerCode, "456");

  const sent = await request("/api/reports/report-sent-1/send", {
    method: "POST",
    cookie: tabano.cookie
  });
  assert.equal(sent.response.status, 200);
  assert.equal(sent.body.report.status, "ENVIADO");

  const persistedHistory = await request("/api/reports", { cookie: tabano.cookie });
  const persistedReport = persistedHistory.body.reports.find((item) => item.id === "report-sent-1");
  assert.equal(persistedReport.status, "ENVIADO");
  assert.equal(persistedReport.details[0].attendance, "AUSENTE");
  assert.equal(persistedReport.details[1].attendance, "PRESENTE");
  assert.equal(persistedReport.details[1].quantity, 2.5);
  assert.equal(persistedReport.details[1].hours, 7.5);

  const modification = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...attendanceUpdate, section: "B" })
  });
  assert.equal(modification.response.status, 409);

  const tabanoHistory = await request("/api/reports", { cookie: tabano.cookie });
  assert.equal(tabanoHistory.response.status, 200);
  assert.equal(tabanoHistory.body.reports.length, 2);
});

integrationTest("separa la asignación del rendimiento y exige horas al cerrar cualquier labor", async () => {
  const tabano = await login("tabano", "TabanoPass2026!");
  const planned = draft("jornal-hours-report", "2026-10-09");
  planned.details[0].quantity = "2.5";
  planned.details[0].attendance = "PRESENTE";
  const saved = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(planned)
  });
  assert.equal(saved.response.status, 200);

  const passed = await request("/api/reports/jornal-hours-report/pass-list", {
    method: "POST",
    cookie: tabano.cookie
  });
  assert.equal(passed.response.status, 200);
  assert.equal(passed.body.report.details[0].quantity, 0);
  assert.equal(passed.body.report.details[0].hours, null);

  const active = {
    ...planned,
    status: "EN_JORNADA",
    details: planned.details.map((detail) => ({
      ...detail,
      quantity: "2.5",
      attendance: "PRESENTE"
    }))
  };
  const update = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(active)
  });
  assert.equal(update.response.status, 200);

  const missingHours = await request("/api/reports/jornal-hours-report/send", {
    method: "POST",
    cookie: tabano.cookie
  });
  assert.equal(missingHours.response.status, 400);

  active.details[0].hours = "8";
  const recordedHours = await request("/api/reports", {
    method: "POST",
    cookie: tabano.cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(active)
  });
  assert.equal(recordedHours.response.status, 200);
  const sent = await request("/api/reports/jornal-hours-report/send", {
    method: "POST",
    cookie: tabano.cookie
  });
  assert.equal(sent.response.status, 200);
});
