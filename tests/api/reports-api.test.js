"use strict";

const crypto = require("node:crypto");
const { afterAll, beforeAll, describe, expect, test } = require("@jest/globals");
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

function sameOriginClient(server, useAgent = true) {
  const client = useAgent ? request.agent(server) : request(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const method of ["post", "put", "patch", "delete"]) {
    const original = client[method].bind(client);
    client[method] = (urlPath) => original(urlPath)
      .set("Origin", origin)
      .set("Content-Type", "application/json");
  }
  return client;
}

integration("integración HTTP/API con PostgreSQL", () => {
  beforeAll(async () => {
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query("SELECT 1");
    schema = `rdt_api_${crypto.randomBytes(8).toString("hex")}`;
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
      workers: [
        { code: "123", name: "Trabajador de prueba" },
        { code: "456", name: "Trabajadora de reemplazo" }
      ],
      taiwanWorkers: [{ code: "T01", name: "Trabajador Taiwan" }],
      veneciaWorkers: [{ code: "V01", name: "Trabajador Venecia" }]
    });
    await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
    api = sameOriginClient(application.server, false);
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
      await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await adminPool.end();
    }
  }, 30_000);

  function report(id, date, farm = "Tábano") {
    return {
      id,
      date,
      farm,
      company: farm === "Taiwan" ? "Agrogaira" : "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [{
        workerCode: farm === "Taiwan" ? "T01" : "123",
        workerName: farm === "Taiwan" ? "Trabajador Taiwan" : "Trabajador de prueba",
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

  async function signedIn(username = "tabano", password = "TabanoPass2026!") {
    const agent = sameOriginClient(application.server, true);
    const response = await agent.post("/api/auth/login").send({ username, password });
    expect(response.status).toBe(200);
    return { agent, response };
  }

  function dateAtOffset(days) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function nonWednesdayDateAtOffset(days) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    if (date.getUTCDay() === 3) {
      date.setUTCDate(date.getUTCDate() + 1);
    }
    return date.toISOString().slice(0, 10);
  }

  function wednesdayDateAtOffset(minDays = 20) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + minDays);
    while (date.getUTCDay() !== 3) {
      date.setUTCDate(date.getUTCDate() + 1);
    }
    return date.toISOString().slice(0, 10);
  }

  test("autentica, crea cookie segura, identifica sesión anónima, cierra sesión y rechaza sesiones expiradas", async () => {
    const invalidLogin = await api.post("/api/auth/login").send({
      username: "tabano",
      password: "incorrecta"
    });
    expect(invalidLogin.status).toBe(401);
    expect(invalidLogin.body.error).toBe("Usuario o contraseña incorrectos.");

    const anonymous = await api.get("/api/auth/session");
    expect(anonymous.status).toBe(200);
    expect(anonymous.body.user).toBeNull();

    const { agent, response: loginResponse } = await signedIn();
    expect(loginResponse.body.user).toMatchObject({ username: "tabano", farm: "Tábano" });
    const setCookie = loginResponse.headers["set-cookie"][0];
    expect(setCookie).toMatch(/^rdt_session=[a-f0-9]{64};/);
    expect(setCookie).toMatch(/httponly/i);
    expect(setCookie).toMatch(/samesite=strict/i);

    const activeSession = await agent.get("/api/auth/session");
    expect(activeSession.body.user.username).toBe("tabano");

    const token = setCookie.match(/^rdt_session=([a-f0-9]{64})/)[1];
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    await pool.query("UPDATE sessions SET expires_at = $1 WHERE token_hash = $2", [Date.now() - 1, tokenHash]);
    const expiredSession = await agent.get("/api/reports");
    expect(expiredSession.status).toBe(401);
    expect(expiredSession.body.error).toBe("Inicia sesión para continuar.");

    const { agent: logoutAgent } = await signedIn();
    const logout = await logoutAgent.post("/api/auth/logout");
    expect(logout.status).toBe(200);
    expect(logout.body).toMatchObject({ ok: true, user: "coordinator-tabano" });
    expect(logout.headers["set-cookie"][0]).toMatch(/max-age=0/i);
    expect((await logoutAgent.get("/api/reports")).status).toBe(401);
  });

  test("protege las rutas privadas y aisla operaciones por coordinador", async () => {
    const privateRoutes = [
      api.get("/api/workers"),
      api.get("/api/reports"),
      api.get("/api/reports/missing-report/export"),
      api.post("/api/reports"),
      api.post("/api/reports/missing-report/pass-list"),
      api.post("/api/reports/missing-report/send"),
      api.delete("/api/reports/missing-report")
    ];
    const privateResponses = await Promise.all(privateRoutes);
    for (const response of privateResponses) expect(response.status).toBe(401);

    const { agent: tabano } = await signedIn();
    const { agent: taiwan } = await signedIn("taiwan", "TaiwanPass2026!");
    const owned = report("api-ownership-report", dateAtOffset(1));
    expect((await tabano.post("/api/reports").send(owned)).status).toBe(200);

    expect((await taiwan.get("/api/reports")).body.reports).toEqual([]);
    expect((await taiwan.get(`/api/reports/${owned.id}/export`)).status).toBe(404);
    expect((await taiwan.post(`/api/reports/${owned.id}/pass-list`)).status).toBe(404);
    expect((await taiwan.post(`/api/reports/${owned.id}/send`)).status).toBe(404);

    const attemptedEdit = {
      ...owned,
      farm: "Taiwan",
      company: "Agrogaira",
      section: "B",
      details: [{
        ...owned.details[0],
        workerCode: "T01",
        workerName: "Trabajador Taiwan"
      }]
    };
    const edit = await taiwan.post("/api/reports").send(attemptedEdit);
    expect(edit.status).toBe(404);
    expect(edit.body.error).toBe("No se encontró el reporte.");
    const stored = await pool.query("SELECT section FROM reports WHERE id = $1", [owned.id]);
    expect(stored.rows[0].section).toBe("A");
  });

  test("crea, lista, actualiza y cierra reportes con validación exclusivamente en servidor", async () => {
    const { agent } = await signedIn();
    const planned = report("api-lifecycle-report", nonWednesdayDateAtOffset(15));
    const created = await agent.post("/api/reports").send(planned);
    expect(created.status).toBe(200);
    expect(created.body.report).toMatchObject({
      id: planned.id,
      status: "BORRADOR",
      company: "Agrotes"
    });
    expect((await agent.get("/api/reports")).body.reports.map((item) => item.id)).toContain(planned.id);

    const invalidPayloads = [
      { ...planned, date: "2026-02-30" },
      { ...planned, farm: "Taiwan" },
      { ...planned, company: "Agrogaira" },
      { ...planned, details: [{ ...planned.details[0], laborId: "labor-desconocida" }] },
      { ...planned, details: [{ ...planned.details[0], unit: "Hora" }] },
      { ...planned, details: [{ ...planned.details[0], quantity: "texto" }] },
      { ...planned, details: [{ ...planned.details[0], quantity: "-1" }] },
      {
        ...planned,
        status: "EN_JORNADA",
        details: [{ ...planned.details[0], attendance: "INVALIDA" }]
      },
      {
        ...planned,
        status: "EN_JORNADA",
        details: [{ ...planned.details[0], attendance: "PRESENTE", hours: "8h" }]
      }
    ];
    for (const invalidPayload of invalidPayloads) {
      const invalid = await agent.post("/api/reports").send(invalidPayload);
      expect(invalid.status).toBe(invalidPayload.farm === "Taiwan" ? 403 : 400);
    }
    expect((await pool.query("SELECT section FROM reports WHERE id = $1", [planned.id])).rows[0].section).toBe("A");

    // Rechaza un operativo no asignado al padrón activo del coordinador
    const manualWorkerDraft = await agent.post("/api/reports").send({
      ...planned,
      id: "api-manual-unregistered-worker",
      date: "2026-10-19",
      details: [{
        ...planned.details[0],
        workerCode: "999",
        workerName: "Operario Nuevo Sin Padrón"
      }]
    });
    expect(manualWorkerDraft.status).toBe(400);
    expect(manualWorkerDraft.body.error).toMatch(/padrón activo/i);

    const duplicate = await agent.post("/api/reports").send({
      ...planned,
      id: "api-lifecycle-duplicate"
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toMatch(/Ya existe un RDT/);

    const pendingStart = await agent.post(`/api/reports/${planned.id}/pass-list`);
    expect(pendingStart.status).toBe(400);
    expect(pendingStart.body.error).toMatch(/Confirma la asistencia.*antes de iniciar/);

    planned.details[0].attendance = "PRESENTE";
    const confirmedAttendance = await agent.post("/api/reports").send(planned);
    expect(confirmedAttendance.status).toBe(200);
    const passed = await agent.post(`/api/reports/${planned.id}/pass-list`);
    expect(passed.status).toBe(200);
    expect(passed.body.report.status).toBe("EN_JORNADA");
    expect(passed.body.report.details[0].attendance).toBe("PRESENTE");

    const active = {
      ...planned,
      status: "EN_JORNADA",
      details: [{
        ...planned.details[0],
        quantity: "3.5",
        hours: "7.5",
        attendance: "PRESENTE"
      }]
    };
    const updated = await agent.post("/api/reports").send(active);
    expect(updated.status).toBe(200);
    expect(updated.body.report.details[0]).toMatchObject({
      quantity: 3.5,
      hours: 7.5,
      attendance: "PRESENTE"
    });
    const changedAttendance = await agent.post("/api/reports").send({
      ...active,
      details: [{ ...active.details[0], attendance: "AUSENTE", novelty: "AUSENCIA", quantity: "0", hours: "0" }]
    });
    expect(changedAttendance.status).toBe(409);
    expect(changedAttendance.body.error).toMatch(/asistencia confirmada.*no se puede modificar/i);
    const sent = await agent.post(`/api/reports/${planned.id}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body.report.status).toBe("ENVIADO");
    expect((await agent.post("/api/reports").send(active)).status).toBe(409);
  });

  test("rechaza JSON malformado, cuerpos excesivos y recursos inexistentes sin efectos parciales", async () => {
    const { agent } = await signedIn();
    const invalidJson = await agent
      .post("/api/reports")
      .set("Content-Type", "application/json")
      .send('{"id":');
    expect(invalidJson.status).toBe(400);

    const oversizedBody = JSON.stringify({ username: "tabano", padding: "x".repeat(1024 * 1024) });
    const oversized = await api
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(oversizedBody);
    expect(oversized.status).toBe(413);

    expect((await agent.get("/api/reports/not-found/export")).status).toBe(404);
    expect((await agent.post("/api/reports/not-found/pass-list")).status).toBe(404);
    expect((await agent.post("/api/reports/not-found/send")).status).toBe(404);
    expect((await agent.delete("/api/reports/not-found")).status).toBe(404);
    const nonexistentCounts = await pool.query(
      "SELECT (SELECT COUNT(*) FROM reports WHERE id = $1) AS reports, (SELECT COUNT(*) FROM report_details WHERE report_id = $1) AS details",
      ["not-found"]
    );
    expect(nonexistentCounts.rows[0]).toEqual({ reports: "0", details: "0" });

    const body = await agent.post("/api/reports").send({
      ...report("api-no-partial-report", dateAtOffset(3)),
      details: [
        report("api-no-partial-report", dateAtOffset(3)).details[0],
        { ...report("api-no-partial-report", dateAtOffset(3)).details[0], workerCode: "" }
      ]
    });
    expect(body.status).toBe(400);
    const partialCounts = await pool.query(
      "SELECT (SELECT COUNT(*) FROM reports WHERE id = $1) AS reports, (SELECT COUNT(*) FROM report_details WHERE report_id = $1) AS details",
      ["api-no-partial-report"]
    );
    expect(partialCounts.rows[0]).toEqual({ reports: "0", details: "0" });
  });

  test("descarga Excel con tipo, nombre y valores correctos", async () => {
    const { agent } = await signedIn();
    const data = report("api-export-report", nonWednesdayDateAtOffset(4));
    data.details[0].hours = "7.5";
    const created = await agent.post("/api/reports").send(data);
    expect(created.status).toBe(200);

    const exported = await agent
      .get(`/api/reports/${data.id}/export`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => callback(null, Buffer.concat(chunks)));
      });
    expect(exported.status).toBe(200);
    expect(exported.headers["content-type"]).toMatch(
      /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/
    );
    expect(exported.headers["content-disposition"]).toBe(
      `attachment; filename="RDT_Tabano_${data.date.replaceAll("-", "")}.xlsx"`
    );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.body);
    const sheet = workbook.getWorksheet("RDT");
    expect(sheet).toBeDefined();
    expect(sheet.getCell("D4").value).toBe("008");
    expect(sheet.getCell("D5").value.result).toBe("Tábano");
    expect(sheet.getCell("C12").value).toBe("123");
    expect(sheet.getCell("D12").value.result).toBe("Trabajador de prueba");
    expect(sheet.getCell("G12").value).toBe(7.5);
    expect(sheet.getCell("L12").value.result).toBe(2.5);
    expect(sheet.getCell("O12").value).toBe("Lote 1");
  });

  test("limita los intentos fallidos consecutivos de inicio de sesión con HTTP 429", async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const failed = await api.post("/api/auth/login").send({
        username: "venecia",
        password: `incorrecta-${attempt}`
      });
      expect(failed.status).toBe(401);
    }

    const blocked = await api.post("/api/auth/login").send({
      username: "venecia",
      password: "VeneciaPass2026!"
    });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("Demasiados intentos de inicio de sesión. Intenta de nuevo más tarde.");

    const otherUser = await api.post("/api/auth/login").send({
      username: "tabano",
      password: "TabanoPass2026!"
    });
    expect(otherUser.status).toBe(200);
  });

  test("permite el lote Empacadora solo al coordinador Empacadora y rechaza al de Campo", async () => {
    const campo = await signedIn("tabano", "TabanoPass2026!");
    const empDate = nonWednesdayDateAtOffset(8);
    const campoRejected = await campo.agent.post("/api/reports").send({
      ...report("api-campo-emp-reject", empDate),
      details: [{
        ...report("api-campo-emp-reject", empDate).details[0],
        location: "Empacadora"
      }]
    });
    expect(campoRejected.status).toBe(400);
    expect(campoRejected.body.error).toBe(
      'Solo los coordinadores de Empacadora pueden asignar "Empacadora" como lote.'
    );

    const empacadora = await signedIn("tabano_empacadora", "PilotoRDT2026!");
    const empReport = {
      id: "api-emp-allowed",
      date: empDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Trabajador de prueba",
        laborId: "empaque",
        location: "Empacadora",
        quantity: "25",
        unit: "Caja",
        hours: "8",
        novelty: "NINGUNA",
        attendance: "PRESENTE",
        observation: ""
      }]
    };
    const empSaved = await empacadora.agent.post("/api/reports").send(empReport);
    expect(empSaved.status).toBe(200);
    expect(empSaved.body.report.details[0].location).toBe("Empacadora");
  });

  test("valida tope diario de 9 horas, concurrencia optimista en EN_JORNADA y Origin inválido", async () => {
    const malformedOrigin = await api
      .post("/api/auth/login")
      .set("Origin", "null")
      .send({ username: "tabano", password: "TabanoPass2026!" });
    expect(malformedOrigin.status).toBe(403);

    const { agent } = await signedIn();
    const base = report("api-cierre-concurrency", nonWednesdayDateAtOffset(12));
    base.details[0].attendance = "PRESENTE";
    expect((await agent.post("/api/reports").send(base)).status).toBe(200);
    const started = await agent.post(`/api/reports/${base.id}/pass-list`);
    expect(started.status).toBe(200);
    const initialUpdatedAt = started.body.report.updatedAt;

    const overNine = await agent.post("/api/reports").send({
      ...base,
      status: "EN_JORNADA",
      expectedUpdatedAt: initialUpdatedAt,
      details: [{ ...base.details[0], quantity: "3", hours: "9.5" }]
    });
    expect(overNine.status).toBe(400);
    expect(overNine.body.error).toMatch(/no pueden superar (7|9) horas diarias/i);

    const firstSave = await agent.post("/api/reports").send({
      ...base,
      status: "EN_JORNADA",
      expectedUpdatedAt: initialUpdatedAt,
      details: [{ ...base.details[0], quantity: "3", hours: "6" }]
    });
    expect(firstSave.status).toBe(200);

    const staleTabSave = await agent.post("/api/reports").send({
      ...base,
      status: "EN_JORNADA",
      expectedUpdatedAt: initialUpdatedAt,
      details: [{ ...base.details[0], quantity: "4", hours: "8" }]
    });
    expect(staleTabSave.status).toBe(409);
    expect(staleTabSave.body.error).toMatch(/modificado en otro dispositivo/i);
  });

  test("en miércoles aplica tope de 7 horas diarias (individual y acumulado) y permite cerrar con 7h", async () => {
    const { agent } = await signedIn();
    const base = report("api-wednesday-7h", wednesdayDateAtOffset(20));
    base.details = [
      { ...base.details[0], location: "Lote 1", attendance: "PRESENTE" },
      { ...base.details[0], location: "Lote 2", attendance: "PRESENTE" }
    ];
    expect((await agent.post("/api/reports").send(base)).status).toBe(200);
    const started = await agent.post(`/api/reports/${base.id}/pass-list`);
    expect(started.status).toBe(200);

    const overSevenSingle = await agent.post("/api/reports").send({
      ...base,
      status: "EN_JORNADA",
      details: [
        { ...base.details[0], quantity: "2", hours: "7.5" },
        { ...base.details[1], quantity: "1", hours: "" }
      ]
    });
    expect(overSevenSingle.status).toBe(400);
    expect(overSevenSingle.body.error).toMatch(/no pueden superar 7 horas diarias/i);

    const overSevenAccumulated = await agent.post("/api/reports").send({
      ...base,
      status: "EN_JORNADA",
      details: [
        { ...base.details[0], quantity: "2", hours: "4" },
        { ...base.details[1], quantity: "2", hours: "4" }
      ]
    });
    expect(overSevenAccumulated.status).toBe(400);
    expect(overSevenAccumulated.body.error).toMatch(/7 horas diarias/i);

    const validSeven = await agent.post("/api/reports").send({
      ...base,
      status: "EN_JORNADA",
      details: [
        { ...base.details[0], quantity: "2", hours: "3.5" },
        { ...base.details[1], quantity: "2", hours: "3.5" }
      ]
    });
    expect(validSeven.status).toBe(200);

    const sent = await agent.post(`/api/reports/${base.id}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body.report.status).toBe("ENVIADO");
  });

  test("pagina reportes ENVIADO manteniendo BORRADOR y EN_JORNADA en la carga inicial", async () => {
    const { agent } = await signedIn("venecia_empacadora", "PilotoRDT2026!");
    const sentIds = [];
    for (let i = 0; i < 3; i += 1) {
      const id = `api-page-sent-${i}`;
      const base = {
        id,
        date: dateAtOffset(50 + i),
        farm: "Venecia",
        company: "Agrotes",
        section: "Empacadora",
        status: "BORRADOR",
        details: [{
          workerCode: "V01",
          workerName: "Trabajador Venecia",
          laborId: "empaque",
          location: "Empacadora",
          quantity: "2",
          unit: "Caja",
          hours: "",
          novelty: "NINGUNA",
          attendance: "PRESENTE",
          observation: ""
        }]
      };
      expect((await agent.post("/api/reports").send(base)).status).toBe(200);
      expect((await agent.post(`/api/reports/${id}/pass-list`)).status).toBe(200);
      expect((await agent.post("/api/reports").send({
        ...base,
        status: "EN_JORNADA",
        details: [{ ...base.details[0], quantity: "2", hours: "5" }]
      })).status).toBe(200);
      expect((await agent.post(`/api/reports/${id}/send`)).status).toBe(200);
      sentIds.push(id);
    }

    const activeDraftId = "api-page-draft";
    expect((await agent.post("/api/reports").send({
      id: activeDraftId,
      date: dateAtOffset(54),
      farm: "Venecia",
      company: "Agrotes",
      section: "Empacadora",
      status: "BORRADOR",
      details: [{
        workerCode: "V01",
        workerName: "Trabajador Venecia",
        laborId: "empaque",
        location: "Empacadora",
        quantity: "0",
        unit: "Caja",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PENDIENTE",
        observation: ""
      }]
    })).status).toBe(200);

    const inProgressId = "api-page-active";
    expect((await agent.post("/api/reports").send({
      id: inProgressId,
      date: dateAtOffset(53),
      farm: "Venecia",
      company: "Agrotes",
      section: "Empacadora",
      status: "BORRADOR",
      details: [{
        workerCode: "V01",
        workerName: "Trabajador Venecia",
        laborId: "empaque",
        location: "Empacadora",
        quantity: "0",
        unit: "Caja",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PRESENTE",
        observation: ""
      }]
    })).status).toBe(200);
    expect((await agent.post(`/api/reports/${inProgressId}/pass-list`)).status).toBe(200);

    const page0 = await agent.get("/api/reports?limit=2&offset=0");
    expect(page0.status).toBe(200);
    expect(page0.body.hasMore).toBe(true);
    const page0Ids = page0.body.reports.map((item) => item.id);
    expect(page0Ids).toContain(activeDraftId);
    expect(page0Ids).toContain(inProgressId);
    const page0Sent = page0.body.reports.filter((item) => item.status === "ENVIADO").map((item) => item.id);
    expect(page0Sent).toEqual([sentIds[2], sentIds[1]]);

    const page1 = await agent.get("/api/reports?limit=2&offset=2");
    expect(page1.status).toBe(200);
    expect(page1.body.hasMore).toBe(false);
    expect(page1.body.reports.map((item) => item.id)).toEqual([sentIds[0]]);
  });

  test("valida tope acumulado de 9 horas, transiciones inválidas, borrado y seguridad HTTP", async () => {
    // Seguridad HTTP: Origin externo, método no permitido en estáticos, rutas inexistentes y límites en login
    const externalOrigin = await api
      .post("/api/auth/login")
      .set("Origin", "https://sitio-externo.example")
      .send({ username: "tabano", password: "TabanoPass2026!" });
    expect(externalOrigin.status).toBe(403);

    expect((await api.post("/")).status).toBe(405);
    expect((await api.delete("/index.html")).status).toBe(405);

    expect((await api.post("/api/auth/login").send({
      username: "u".repeat(81),
      password: "TabanoPass2026!"
    })).status).toBe(401);
    expect((await api.post("/api/auth/login").send({
      username: "tabano",
      password: "p".repeat(129)
    })).status).toBe(401);

    const { agent } = await signedIn("tabano", "TabanoPass2026!");
    const { agent: taiwan } = await signedIn("taiwan", "TaiwanPass2026!");
    expect((await agent.get("/api/ruta-inexistente")).status).toBe(404);

    // Tope acumulado de 9 horas entre dos tareas del mismo operario
    const twoTaskReport = {
      id: "api-accumulated-hours",
      date: nonWednesdayDateAtOffset(70),
      farm: "Tábano",
      company: "Agrotes",
      section: "A",
      status: "BORRADOR",
      details: [
        {
          workerCode: "123",
          workerName: "Trabajador de prueba",
          laborId: "desmache",
          location: "Lote 1",
          quantity: "1",
          unit: "Hectárea",
          hours: "",
          novelty: "NINGUNA",
          attendance: "PRESENTE",
          observation: ""
        },
        {
          workerCode: "123",
          workerName: "Trabajador de prueba",
          laborId: "repique",
          location: "Lote 2",
          quantity: "1",
          unit: "Hora",
          hours: "",
          novelty: "NINGUNA",
          attendance: "PRESENTE",
          observation: ""
        }
      ]
    };
    expect((await agent.post("/api/reports").send(twoTaskReport)).status).toBe(200);
    expect((await agent.post(`/api/reports/${twoTaskReport.id}/pass-list`)).status).toBe(200);

    // pass-list repetido sobre EN_JORNADA -> 409
    expect((await agent.post(`/api/reports/${twoTaskReport.id}/pass-list`)).status).toBe(409);

    // Borrar reporte en EN_JORNADA o reporte ajeno -> 404
    expect((await agent.delete(`/api/reports/${twoTaskReport.id}`)).status).toBe(404);
    expect((await taiwan.delete(`/api/reports/${twoTaskReport.id}`)).status).toBe(404);

    // Inconsistencia de asistencia entre dos tareas del mismo operario -> 400
    const mismatchedAttendance = await agent.post("/api/reports").send({
      ...twoTaskReport,
      status: "EN_JORNADA",
      details: [
        { ...twoTaskReport.details[0], quantity: "2", hours: "5", attendance: "PRESENTE" },
        { ...twoTaskReport.details[1], quantity: "0", hours: "0", attendance: "AUSENTE", novelty: "AUSENCIA" }
      ]
    });
    expect(mismatchedAttendance.status).toBe(400);
    expect(mismatchedAttendance.body.error).toMatch(/asistencia debe coincidir/i);

    // Operario AUSENTE con horas > 0 -> 400
    const absentWithHours = await agent.post("/api/reports").send({
      ...twoTaskReport,
      status: "EN_JORNADA",
      details: [
        { ...twoTaskReport.details[0], quantity: "0", hours: "2", attendance: "AUSENTE", novelty: "AUSENCIA" },
        { ...twoTaskReport.details[1], quantity: "0", hours: "0", attendance: "AUSENTE", novelty: "AUSENCIA" }
      ]
    });
    expect(absentWithHours.status).toBe(400);

    // Guardar <= 9 horas por tarea (5 y 4), enviar, y comprobar doble send / delete ENVIADO -> 409
    expect((await agent.post("/api/reports").send({
      ...twoTaskReport,
      status: "EN_JORNADA",
      details: [
        { ...twoTaskReport.details[0], quantity: "2", hours: "5" },
        { ...twoTaskReport.details[1], quantity: "2", hours: "4" }
      ]
    })).status).toBe(200);
    expect((await agent.post(`/api/reports/${twoTaskReport.id}/send`)).status).toBe(200);
    expect((await agent.post(`/api/reports/${twoTaskReport.id}/send`)).status).toBe(409);
    expect((await agent.post(`/api/reports/${twoTaskReport.id}/pass-list`)).status).toBe(409);
    expect((await agent.delete(`/api/reports/${twoTaskReport.id}`)).status).toBe(409);
  });

  test("aplica rate-limit global por IP aunque varíe el usuario o se falsifique X-Forwarded-For y exige autenticación en /api/admin y /api/payroll", async () => {
    const previousTrustProxy = process.env.TRUST_PROXY;
    delete process.env.TRUST_PROXY;
    const rlSchema = `rdt_rl_${crypto.randomBytes(8).toString("hex")}`;
    await adminPool.query(`CREATE SCHEMA "${rlSchema}"`);
    const rlPool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${rlSchema}`
    });
    const rlApp = await createServer({
      pool: rlPool,
      maxLoginAttempts: 2,
      taiwanPassword: "TaiwanPass2026!",
      tabanoPassword: "TabanoPass2026!",
      veneciaPassword: "VeneciaPass2026!",
      adminPassword: "AdminPassword2026!",
      workers: [{ code: "123", name: "Trabajador de prueba" }],
      taiwanWorkers: [],
      veneciaWorkers: []
    });
    await new Promise((resolve) => rlApp.server.listen(0, "127.0.0.1", resolve));
    const rlApi = sameOriginClient(rlApp.server, false);
    try {
      // Rutas privadas de admin y nómina sin sesión -> 401
      const unauthResponses = await Promise.all([
        rlApi.get("/api/admin/dashboard"),
        rlApi.get("/api/admin/workers"),
        rlApi.get("/api/admin/coordinators"),
        rlApi.get("/api/admin/farm-admins"),
        rlApi.get("/api/admin/almacenistas"),
        rlApi.get("/api/admin/farms"),
        rlApi.get("/api/payroll/catalog"),
        rlApi.get("/api/payroll/reports"),
        rlApi.get("/api/payroll/periods"),
        rlApi.get("/api/payroll/consolidated")
      ]);
      for (const res of unauthResponses) {
        expect(res.status).toBe(401);
      }

      // 8 intentos fallidos (maxLoginAttempts=2 * 4 = 8) con usuarios distintos y X-Forwarded-For falso
      for (let i = 0; i < 8; i += 1) {
        const failed = await rlApi
          .post("/api/auth/login")
          .set("X-Forwarded-For", `203.0.113.${i + 1}`)
          .send({ username: `usuario_falso_${i}`, password: "mala" });
        expect(failed.status).toBe(401);
      }

      // Incluso con credenciales válidas y otro X-Forwarded-For, el límite global por IP responde 429
      const blocked = await rlApi
        .post("/api/auth/login")
        .set("X-Forwarded-For", "198.51.100.250")
        .send({ username: "tabano", password: "TabanoPass2026!" });
      expect(blocked.status).toBe(429);
      expect(blocked.body.error).toMatch(/Demasiados intentos/i);
    } finally {
      if (previousTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = previousTrustProxy;
      if (rlApp.server.listening) {
        await new Promise((resolve, reject) => {
          rlApp.server.close((error) => error ? reject(error) : resolve());
          rlApp.server.closeIdleConnections?.();
          rlApp.server.closeAllConnections?.();
        });
      }
      await rlApp.close();
      await adminPool.query(`DROP SCHEMA IF EXISTS "${rlSchema}" CASCADE`);
    }
  }, 30_000);

  test("con padrón vacío permite borrador sin detalles y rechaza códigos no autorizados con 400", async () => {
    const emptySchema = `rdt_empty_${crypto.randomBytes(8).toString("hex")}`;
    await adminPool.query(`CREATE SCHEMA "${emptySchema}"`);
    const emptyPool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${emptySchema}`
    });
    const emptyApp = await createServer({
      pool: emptyPool,
      taiwanPassword: "TaiwanPass2026!",
      tabanoPassword: "TabanoPass2026!",
      veneciaPassword: "VeneciaPass2026!",
      workers: [{ code: "123", name: "Trabajador de prueba" }],
      taiwanWorkers: [],
      veneciaWorkers: []
    });
    await new Promise((resolve) => emptyApp.server.listen(0, "127.0.0.1", resolve));
    try {
      const agent = sameOriginClient(emptyApp.server, true);
      expect((await agent.post("/api/auth/login").send({
        username: "taiwan",
        password: "TaiwanPass2026!"
      })).status).toBe(200);

      const emptyDraft = await agent.post("/api/reports").send({
        id: "api-empty-roster-draft",
        date: nonWednesdayDateAtOffset(10),
        farm: "Taiwan",
        company: "Agrogaira",
        section: "A",
        status: "BORRADOR",
        details: []
      });
      expect(emptyDraft.status).toBe(200);
      expect(emptyDraft.body.report.details).toEqual([]);

      const unauthorizedWorker = await agent.post("/api/reports").send({
        id: "api-empty-roster-unauthorized",
        date: nonWednesdayDateAtOffset(11),
        farm: "Taiwan",
        company: "Agrogaira",
        section: "A",
        status: "BORRADOR",
        details: [{
          workerCode: "NO-ASIGNADO",
          workerName: "Operario sin asignación",
          laborId: "desmache",
          location: "Lote 1",
          quantity: "1",
          unit: "Hectárea",
          hours: "",
          novelty: "NINGUNA",
          attendance: "PENDIENTE",
          observation: ""
        }]
      });
      expect(unauthorizedWorker.status).toBe(400);
      expect(unauthorizedWorker.body.error).toMatch(/padrón activo/i);
    } finally {
      if (emptyApp.server.listening) {
        await new Promise((resolve, reject) => {
          emptyApp.server.close((error) => error ? reject(error) : resolve());
          emptyApp.server.closeIdleConnections?.();
          emptyApp.server.closeAllConnections?.();
        });
      }
      await emptyApp.close();
      await adminPool.query(`DROP SCHEMA IF EXISTS "${emptySchema}" CASCADE`);
    }
  }, 30_000);

  test("GET /api/labors para COORDINATOR devuelve externalCode (incluyendo códigos por finca) sin exponer tarifas sensibles", async () => {
    const { agent: tabano } = await signedIn("tabano", "TabanoPass2026!");
    const { agent: taiwan } = await signedIn("taiwan", "TaiwanPass2026!");

    const initialRes = await tabano.get("/api/labors");
    expect(initialRes.status).toBe(200);
    expect(Array.isArray(initialRes.body.labors)).toBe(true);
    const desmache = initialRes.body.labors.find((item) => item.id === "desmache");
    const fertilizante = initialRes.body.labors.find((item) => item.id === "fertilizante");
    expect(desmache).toMatchObject({ id: "desmache", externalCode: "17" });
    expect(fertilizante).toMatchObject({ id: "fertilizante", externalCode: "20" });
    for (const labor of initialRes.body.labors) {
      expect(typeof labor.externalCode).toBe("string");
      expect(labor).not.toHaveProperty("unitValue");
      expect(labor).not.toHaveProperty("surchargePct");
    }

    await pool.query(`
      INSERT INTO labors (code, name, unit, process, coordinator_type, farm, is_active, external_code, unit_value, surcharge_pct)
      VALUES
        ('desmache', 'Desmache', 'Hectárea', 'Cultivo / campo', 'Campo', 'Tábano', TRUE, '917', 99999, 15),
        ('labor-finca-cod', 'Labor Finca Código', 'Hora', 'Personalizadas', 'Campo', 'Tábano', TRUE, '777', 50000, 12)
    `);
    try {
      const tabanoRes = await tabano.get("/api/labors?farm=T%C3%A1bano");
      expect(tabanoRes.status).toBe(200);
      expect(tabanoRes.body.labors.find((item) => item.id === "desmache")).toMatchObject({
        id: "desmache",
        externalCode: "917"
      });
      expect(tabanoRes.body.labors.find((item) => item.id === "labor-finca-cod")).toMatchObject({
        id: "labor-finca-cod",
        name: "Labor Finca Código",
        externalCode: "777"
      });
      for (const labor of tabanoRes.body.labors) {
        expect(labor).not.toHaveProperty("unitValue");
        expect(labor).not.toHaveProperty("surchargePct");
      }

      const taiwanRes = await taiwan.get("/api/labors?farm=Taiwan");
      expect(taiwanRes.status).toBe(200);
      expect(taiwanRes.body.labors.find((item) => item.id === "desmache")).toMatchObject({
        id: "desmache",
        externalCode: "17"
      });
      expect(taiwanRes.body.labors.find((item) => item.id === "labor-finca-cod")).toBeUndefined();
    } finally {
      await pool.query(
        "DELETE FROM labors WHERE farm = 'Tábano' AND code IN ('desmache', 'labor-finca-cod')"
      );
    }
  });

  test("expone vacaciones (445) e incapacidades (460-462) a Campo y Empacadora en /api/labors y permite registrarlas en /api/reports", async () => {
    const { agent: campo } = await signedIn("tabano", "TabanoPass2026!");
    const { agent: empacadora } = await signedIn("tabano_empacadora", "PilotoRDT2026!");

    for (const agent of [campo, empacadora]) {
      const laborsRes = await agent.get("/api/labors");
      expect(laborsRes.status).toBe(200);
      const list = laborsRes.body.labors;
      for (const [id, code] of [
        ["vacaciones", "445"],
        ["incap-enfermedad-gral-mayor-2-dias", "460"],
        ["dos-primeros-dias-incap-enfermedad-general", "461"],
        ["incap-accidente-trabajo", "462"],
        ["ausencia-no-justificada-anj", "342"],
        ["permiso-remunerado", "386"]
      ]) {
        const found = list.find((item) => item.id === id);
        expect(found).toMatchObject({ id, externalCode: code, coordinatorType: null });
        expect(found).not.toHaveProperty("unitValue");
        expect(found).not.toHaveProperty("surchargePct");
      }
    }

    // Campo guarda, pasa lista y cierra un reporte con Vacaciones (445) e Incapacidad (460)
    const campoDate = nonWednesdayDateAtOffset(85);
    const campoReportId = "api-novelty-campo-445-460";
    const campoPayload = {
      id: campoReportId,
      date: campoDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: [
        {
          workerCode: "123",
          workerName: "Trabajador de prueba",
          laborId: "vacaciones",
          location: "N/A",
          quantity: "0",
          unit: "Jornal",
          hours: "0",
          novelty: "PERMISO",
          attendance: "AUSENTE",
          observation: ""
        },
        {
          workerCode: "456",
          workerName: "Trabajadora de reemplazo",
          laborId: "incap-enfermedad-gral-mayor-2-dias",
          location: "N/A",
          quantity: "0",
          unit: "Jornal",
          hours: "0",
          novelty: "INCAPACIDAD",
          attendance: "AUSENTE",
          observation: ""
        }
      ]
    };
    expect((await campo.post("/api/reports").send(campoPayload)).status).toBe(200);
    const campoStarted = await campo.post(`/api/reports/${campoReportId}/pass-list`);
    expect(campoStarted.status).toBe(200);
    expect(campoStarted.body.report.details[0]).toMatchObject({ laborId: "vacaciones", quantity: 0, hours: 0, attendance: "AUSENTE" });
    expect(campoStarted.body.report.details[1]).toMatchObject({ laborId: "incap-enfermedad-gral-mayor-2-dias", quantity: 0, hours: 0, attendance: "AUSENTE" });
    const campoSent = await campo.post(`/api/reports/${campoReportId}/send`);
    expect(campoSent.status).toBe(200);
    expect(campoSent.body.report.status).toBe("ENVIADO");

    // Empacadora también puede registrar Vacaciones (445)
    const empReportId = "api-novelty-emp-445";
    const empPayload = {
      id: empReportId,
      date: campoDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      status: "BORRADOR",
      details: [
        {
          workerCode: "123",
          workerName: "Trabajador de prueba",
          laborId: "vacaciones",
          location: "N/A",
          quantity: "0",
          unit: "Jornal",
          hours: "0",
          novelty: "PERMISO",
          attendance: "AUSENTE",
          observation: ""
        }
      ]
    };
    expect((await empacadora.post("/api/reports").send(empPayload)).status).toBe(200);
    expect((await empacadora.post(`/api/reports/${empReportId}/pass-list`)).status).toBe(200);
    expect((await empacadora.post(`/api/reports/${empReportId}/send`)).status).toBe(200);
  });

  test("flujo completo BORRADOR → pass-list → EN_JORNADA → send → ENVIADO y exportación Excel para Empacadora sin lote", async () => {
    const { agent: campo } = await signedIn("tabano", "TabanoPass2026!");
    const { agent: empacadora } = await signedIn("tabano_empacadora", "PilotoRDT2026!");
    const testDate = nonWednesdayDateAtOffset(90);

    // Campo sigue rechazando location vacío en labor productiva
    const campoRejected = await campo.post("/api/reports").send({
      id: "api-campo-empty-lot-reject",
      date: testDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Trabajador de prueba",
        laborId: "desmache",
        location: "",
        quantity: "0",
        unit: "Hectárea",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PENDIENTE",
        observation: ""
      }]
    });
    expect(campoRejected.status).toBe(400);

    // Empacadora completa todo el ciclo con location: ""
    const empReportId = "api-emp-empty-lot-lifecycle";
    const draftPayload = {
      id: empReportId,
      date: testDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      status: "BORRADOR",
      details: [{
        workerCode: "123",
        workerName: "Trabajador de prueba",
        laborId: "empaque",
        location: "",
        quantity: "0",
        unit: "Caja",
        hours: "",
        novelty: "NINGUNA",
        attendance: "PRESENTE",
        observation: ""
      }]
    };
    const created = await empacadora.post("/api/reports").send(draftPayload);
    expect(created.status).toBe(200);
    expect(created.body.report.details).toHaveLength(1);
    expect(created.body.report.details[0].location).toBe("");

    const started = await empacadora.post(`/api/reports/${empReportId}/pass-list`);
    expect(started.status).toBe(200);
    expect(started.body.report.status).toBe("EN_JORNADA");
    expect(started.body.report.details).toHaveLength(1);
    expect(started.body.report.details[0]).toMatchObject({
      workerCode: "123",
      laborId: "empaque",
      location: "",
      attendance: "PRESENTE"
    });

    const updated = await empacadora.post("/api/reports").send({
      ...draftPayload,
      status: "EN_JORNADA",
      details: [{
        ...draftPayload.details[0],
        quantity: "16",
        hours: "8"
      }]
    });
    expect(updated.status).toBe(200);
    expect(updated.body.report.details[0]).toMatchObject({
      location: "",
      quantity: 16,
      hours: 8
    });

    const sent = await empacadora.post(`/api/reports/${empReportId}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body.report.status).toBe("ENVIADO");
    expect(sent.body.report.details[0].location).toBe("");

    const exported = await empacadora
      .get(`/api/reports/${empReportId}/export`)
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
    expect(sheet.getCell("C12").value).toBe("123");
    expect(sheet.getCell("G12").value).toBe(8);
    expect(sheet.getCell("L12").value).toBe(16);
    expect(sheet.getCell("O12").value).toBeNull();
    expect(sheet.getCell("P12").value).toBeNull();
    expect(sheet.getCell("AZ12").value.result).toBe("OK");
  });

  test("permite guardar EN_JORNADA y enviar (/send) un reporte con 8 h y 0 h en dos labores del mismo operario, rechazando si ambas quedan en 0 h", async () => {
    const { agent } = await signedIn("tabano", "TabanoPass2026!");
    const reportId = "api-multi-task-zero-hours";
    const testDate = nonWednesdayDateAtOffset(95);
    const draftPayload = {
      id: reportId,
      date: testDate,
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      status: "BORRADOR",
      details: [
        {
          workerCode: "123",
          workerName: "Trabajador de prueba",
          laborId: "desmache",
          location: "Lote 1",
          quantity: "0",
          unit: "Hectárea",
          hours: "",
          novelty: "NINGUNA",
          attendance: "PRESENTE",
          observation: ""
        },
        {
          workerCode: "123",
          workerName: "Trabajador de prueba",
          laborId: "fertilizante",
          location: "Lote 2",
          quantity: "0",
          unit: "Bulto",
          hours: "",
          novelty: "NINGUNA",
          attendance: "PRESENTE",
          observation: ""
        }
      ]
    };

    expect((await agent.post("/api/reports").send(draftPayload)).status).toBe(200);
    expect((await agent.post(`/api/reports/${reportId}/pass-list`)).status).toBe(200);

    // 1. Ambas tareas en 0 h: se permite guardar avance EN_JORNADA como 0 numérico, pero /send se rechaza con 400
    const allZeroSave = await agent.post("/api/reports").send({
      ...draftPayload,
      status: "EN_JORNADA",
      details: [
        { ...draftPayload.details[0], quantity: "4", hours: "0" },
        { ...draftPayload.details[1], quantity: "10", hours: "0" }
      ]
    });
    expect(allZeroSave.status).toBe(200);
    expect(allZeroSave.body.report.details[0].hours).toBe(0);
    expect(allZeroSave.body.report.details[1].hours).toBe(0);

    const allZeroSend = await agent.post(`/api/reports/${reportId}/send`);
    expect(allZeroSend.status).toBe(400);
    expect(allZeroSend.body.error).toBe(
      "Cada trabajador presente debe registrar horas mayores a 0 en al menos una tarea antes de cerrar la jornada."
    );

    // 2. Una tarea en 8 h y la segunda vacía (""): sigue rechazándose /send por horas faltantes
    const oneEmptySave = await agent.post("/api/reports").send({
      ...draftPayload,
      status: "EN_JORNADA",
      details: [
        { ...draftPayload.details[0], quantity: "4", hours: "8" },
        { ...draftPayload.details[1], quantity: "10", hours: "" }
      ]
    });
    expect(oneEmptySave.status).toBe(200);
    expect(oneEmptySave.body.report.details[1].hours).toBeNull();

    const oneEmptySend = await agent.post(`/api/reports/${reportId}/send`);
    expect(oneEmptySend.status).toBe(400);
    expect(oneEmptySend.body.error).toBe(
      "Registra las horas trabajadas de cada tarea antes de cerrar la jornada."
    );

    // 3. Una tarea en 8 h y la segunda explícitamente en 0 h: guarda 0 numérico y permite /send
    const validZeroSave = await agent.post("/api/reports").send({
      ...draftPayload,
      status: "EN_JORNADA",
      details: [
        { ...draftPayload.details[0], quantity: "4", hours: "8" },
        { ...draftPayload.details[1], quantity: "10", hours: "0" }
      ]
    });
    expect(validZeroSave.status).toBe(200);
    expect(validZeroSave.body.report.details[0]).toMatchObject({ quantity: 4, hours: 8 });
    expect(validZeroSave.body.report.details[1]).toMatchObject({ quantity: 10, hours: 0 });

    const validSend = await agent.post(`/api/reports/${reportId}/send`);
    expect(validSend.status).toBe(200);
    expect(validSend.body.report.status).toBe("ENVIADO");
    expect(validSend.body.report.details[0].hours).toBe(8);
    expect(validSend.body.report.details[1].hours).toBe(0);

    const dbRows = await pool.query(
      "SELECT labor_id, quantity, hours FROM report_details WHERE report_id = $1 ORDER BY position",
      [reportId]
    );
    expect(dbRows.rows).toEqual([
      { labor_id: "desmache", quantity: 4, hours: 8 },
      { labor_id: "fertilizante", quantity: 10, hours: 0 }
    ]);
  });
});
