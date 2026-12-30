"use strict";

const crypto = require("node:crypto");
const EventEmitter = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { afterEach, beforeEach, describe, expect, test } = require("@jest/globals");
const { request: playwrightRequest } = require("@playwright/test");
const { createServer } = require("../../server");
const {
  fetchOtherCoordinatorAssignedWorkers,
  resolveCredentialsForType
} = require("../../scripts/automate-rdt-flow");
const { hashPassword } = require("../../src/auth/passwords");
const { createSessionService } = require("../../src/auth/sessions");
const { loadLaborRates, seedInitialData, syncLaborsCatalog } = require("../../src/db/seed");
const { LABORS } = require("../../src/domain/labors");
const { validateJsonContentType, validateOrigin } = require("../../src/http/helpers");
const { createStaticHandler } = require("../../src/http/static");
const { handleAuthRoutes } = require("../../src/routes/auth");

function createMockResponse() {
  const headers = {};
  let body = "";
  const emitter = new EventEmitter();
  const response = Object.assign(emitter, {
    statusCode: null,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[name.toLowerCase()];
    },
    writeHead(status, extraHeaders = {}) {
      response.statusCode = status;
      response.headersSent = true;
      for (const [k, v] of Object.entries(extraHeaders)) {
        headers[k.toLowerCase()] = v;
      }
    },
    write(chunk) {
      body += chunk.toString("utf8");
    },
    end(chunk = "") {
      if (chunk) body += chunk.toString("utf8");
      response.writableEnded = true;
      emitter.emit("finish");
      emitter.emit("close");
    },
    destroy() {
      response.destroyed = true;
      emitter.emit("close");
    },
    getHeaders() {
      return headers;
    },
    getBody() {
      return body;
    }
  });
  return response;
}

describe("static handler - Path Traversal en Windows y limpieza de stream", () => {
  const tempDirs = [];

  function makeRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rdt-static-sec-"));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, "assets", "js"), { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>ok</title>");
    fs.writeFileSync(path.join(dir, "assets", "js", "app.js"), "console.log('ok');");
    fs.writeFileSync(path.join(dir, "secret.js"), "SECRET");
    return dir;
  }

  afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length) {
      fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
  });

  test.each([
    ["backslash literal en request.url", "/assets\\js\\app.js", "/assets/js/app.js"],
    ["%5c minúscula", "/assets/%5c../secret.js", "/assets/%5c../secret.js"],
    ["%5C mayúscula", "/assets/%5C../secret.js", "/assets/%5C../secret.js"],
    ["doble codificación %255c", "/assets/js/%255capp.js", "/assets/js/%255capp.js"],
    ["secuencia ..", "/assets/js/../app.js", "/assets/js/../app.js"],
    ["secuencia %2e%2e", "/assets/js/%2e%2e/secret.js", "/assets/js/%2e%2e/secret.js"],
    ["segmento oculto que inicia con punto", "/assets/js/.hidden.js", "/assets/js/.hidden.js"],
    ["archivo raíz que inicia con punto", "/.env", "/.env"],
    ["byte nulo %00", "/assets/js/app.js%00.png", "/assets/js/app.js%00.png"]
  ])("rechaza %s con HTTP 400", async (_label, rawUrl, pathname) => {
    const root = makeRoot();
    const serveStatic = createStaticHandler(root);
    const res = createMockResponse();
    await serveStatic({ method: "GET", url: rawUrl }, res, { pathname });
    expect(res.statusCode).toBe(400);
  });

  test("rechaza enlaces simbólicos dentro de /assets/ que apunten fuera de assets/", async () => {
    const root = makeRoot();
    const linkPath = path.join(root, "assets", "js", "escape.js");
    const targetPath = path.join(root, "secret.js");
    try {
      fs.symlinkSync(targetPath, linkPath, "file");
    } catch (error) {
      if (error.code === "EPERM") {
        // Windows sin privilegios desymlink/Developer Mode: simular realpath fuera de assets/.
        jest.spyOn(fs.promises, "stat").mockResolvedValue({ isFile: () => true });
        const realPathImpl = fs.promises.realpath.bind(fs.promises);
        jest.spyOn(fs.promises, "realpath").mockImplementation(async (target) => {
          if (path.resolve(target) === path.resolve(linkPath)) {
            return path.resolve(targetPath);
          }
          return realPathImpl(target);
        });
      } else {
        throw error;
      }
    }

    const serveStatic = createStaticHandler(root);
    const res = createMockResponse();
    await serveStatic({ method: "GET", url: "/assets/js/escape.js" }, res, { pathname: "/assets/js/escape.js" });
    expect(res.statusCode).toBe(404);
  });

  test("maneja errores en createReadStream antes de enviar cabeceras y destruye el stream", async () => {
    const root = makeRoot();
    const fakeStream = new EventEmitter();
    fakeStream.destroyed = false;
    fakeStream.destroy = jest.fn(() => {
      fakeStream.destroyed = true;
    });
    fakeStream.pipe = jest.fn();
    jest.spyOn(fs, "createReadStream").mockReturnValue(fakeStream);

    const serveStatic = createStaticHandler(root);
    const res = createMockResponse();
    await serveStatic({ method: "GET", url: "/assets/js/app.js" }, res, { pathname: "/assets/js/app.js" });

    fakeStream.emit("error", Object.assign(new Error("EIO"), { code: "EIO" }));
    expect(res.statusCode).toBe(500);
    expect(fakeStream.destroy).toHaveBeenCalledTimes(1);
    expect(fakeStream.pipe).not.toHaveBeenCalled();
  });

  test("sirve archivos públicos válidos con GET y HEAD", async () => {
    const root = makeRoot();
    const serveStatic = createStaticHandler(root);

    const headRes = createMockResponse();
    await serveStatic({ method: "HEAD", url: "/assets/js/app.js" }, headRes, { pathname: "/assets/js/app.js" });
    expect(headRes.statusCode).toBe(200);
    expect(headRes.getBody()).toBe("");
    expect(headRes.getHeader("content-type")).toBe("text/javascript; charset=utf-8");

    const getRes = createMockResponse();
    await serveStatic({ method: "GET", url: "/assets/js/app.js" }, getRes, { pathname: "/assets/js/app.js" });
    await new Promise((resolve) => getRes.once("finish", resolve));
    expect(getRes.statusCode).toBe(200);
    expect(getRes.getBody()).toBe("console.log('ok');");
  });
});

describe("sessions - rate limit IPv6, clearLoginAttempts, TRUST_PROXY y cookie Secure", () => {
  const originalTrustProxy = process.env.TRUST_PROXY;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = originalTrustProxy;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  test("aísla direcciones IPv6 con el mismo prefijo sin usar split(':')", () => {
    delete process.env.TRUST_PROXY;
    const sessions = createSessionService({ query: jest.fn() }, { maxLoginAttempts: 2 });

    const reqA = { headers: {}, socket: { remoteAddress: "2001:db8::1" } };
    const reqB = { headers: {}, socket: { remoteAddress: "2001:db8::2" } };

    for (let i = 0; i < 8; i += 1) {
      sessions.recordFailedLoginAttempt(sessions.getLoginAttemptKey(reqA, `user${i}`));
    }

    expect(sessions.isLoginRateLimited(sessions.getLoginAttemptKey(reqA, "otro"))).toBe(true);
    expect(sessions.isLoginRateLimited(sessions.getLoginAttemptKey(reqB, "otro"))).toBe(false);
  });

  test("clearLoginAttempts no borra el contador global por IP", () => {
    delete process.env.TRUST_PROXY;
    const sessions = createSessionService({ query: jest.fn() }, { maxLoginAttempts: 1 });

    const req = { headers: {}, socket: { remoteAddress: "::1" } };
    const aliceKey = sessions.getLoginAttemptKey(req, "alice");
    const bobKey = sessions.getLoginAttemptKey(req, "bob");
    const carolKey = sessions.getLoginAttemptKey(req, "carol");
    const daveKey = sessions.getLoginAttemptKey(req, "dave");

    sessions.recordFailedLoginAttempt(aliceKey);
    sessions.recordFailedLoginAttempt(bobKey);
    sessions.recordFailedLoginAttempt(carolKey);
    sessions.clearLoginAttempts(aliceKey);

    expect(sessions.isLoginRateLimited(aliceKey)).toBe(false);
    // El 4.º fallo acumulado desde ::1 alcanza maxLoginAttempts * 4 = 4
    sessions.recordFailedLoginAttempt(daveKey);
    expect(sessions.isLoginRateLimited(aliceKey)).toBe(true);
    expect(sessions.isLoginRateLimited(sessions.getLoginAttemptKey(req, "eve"))).toBe(true);
  });

  test("resuelve X-Forwarded-For desde la derecha según TRUST_PROXY", () => {
    const sessions = createSessionService({ query: jest.fn() });
    const req = {
      headers: { "x-forwarded-for": "198.51.100.99, 2001:db8:abcd::42, 10.0.0.5" },
      socket: { remoteAddress: "127.0.0.1" }
    };

    delete process.env.TRUST_PROXY;
    expect(sessions.getClientIp(req)).toBe("127.0.0.1");

    process.env.TRUST_PROXY = "true";
    expect(sessions.getClientIp(req)).toBe("10.0.0.5");

    process.env.TRUST_PROXY = "2";
    expect(sessions.getClientIp(req)).toBe("2001:db8:abcd::42");
  });

  test("activa flag Secure cuando TRUST_PROXY=true y x-forwarded-proto==='https'", () => {
    process.env.NODE_ENV = "test";
    const sessions = createSessionService({ query: jest.fn() });

    process.env.TRUST_PROXY = "true";
    const resHttps = createMockResponse();
    sessions.setSessionCookie(resHttps, "a".repeat(64), {
      headers: { "x-forwarded-proto": "https" },
      socket: { encrypted: false }
    });
    expect(resHttps.getHeader("set-cookie")).toMatch(/; Secure$/);

    const resHttp = createMockResponse();
    sessions.setSessionCookie(resHttp, "a".repeat(64), {
      headers: { "x-forwarded-proto": "http" },
      socket: { encrypted: false }
    });
    expect(resHttp.getHeader("set-cookie")).not.toMatch(/; Secure/);

    process.env.TRUST_PROXY = "false";
    const resUntrusted = createMockResponse();
    sessions.setSessionCookie(resUntrusted, "a".repeat(64), {
      headers: { "x-forwarded-proto": "https" },
      socket: { encrypted: false }
    });
    expect(resUntrusted.getHeader("set-cookie")).not.toMatch(/; Secure/);
  });
});

describe("rotación de sesión en /api/auth/login", () => {
  test("revoca la cookie de sesión previa antes de crear una nueva", async () => {
    const credentials = await hashPassword("ClaveSegura2026!");
    const oldToken = "1".repeat(64);
    const oldTokenHash = crypto.createHash("sha256").update(oldToken).digest("hex");
    const callOrder = [];

    const pool = {
      query: jest.fn(async (sql, params) => {
        if (sql.includes("SELECT * FROM users")) {
          return {
            rows: [{
              id: "user-1",
              username: "tabano",
              password_salt: credentials.salt,
              password_hash: credentials.hash
            }]
          };
        }
        if (sql.includes("DELETE FROM sessions WHERE token_hash")) {
          callOrder.push({ action: "delete-old", hash: params[0] });
          return { rowCount: 1 };
        }
        if (sql.includes("INSERT INTO sessions")) {
          callOrder.push({ action: "insert-new", hash: params[0] });
          return { rowCount: 1 };
        }
        if (sql.includes("DELETE FROM sessions WHERE expires_at")) {
          return { rowCount: 0 };
        }
        if (sql.includes("FROM users u WHERE u.id")) {
          return { rows: [{ id: "user-1", username: "tabano", role: "COORDINATOR", farm: "Tábano", farms: ["Tábano"] }] };
        }
        return { rows: [] };
      })
    };

    const sessions = createSessionService(pool);
    const payload = JSON.stringify({ username: "tabano", password: "ClaveSegura2026!" });
    async function* bodyStream() {
      yield Buffer.from(payload);
    }
    const request = Object.assign(bodyStream(), {
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "content-type": "application/json",
        cookie: `rdt_session=${oldToken}`
      },
      socket: { remoteAddress: "127.0.0.1" }
    });
    const response = createMockResponse();

    const handled = await handleAuthRoutes(request, response, new URL("http://127.0.0.1:3000/api/auth/login"), pool, sessions);
    expect(handled).toBe(true);
    expect(response.statusCode).toBe(200);
    expect(callOrder.length).toBe(2);
    expect(callOrder[0]).toEqual({ action: "delete-old", hash: oldTokenHash });
    expect(callOrder[1].action).toBe("insert-new");
    expect(callOrder[1].hash).not.toBe(oldTokenHash);
    expect(response.getHeader("set-cookie")).not.toContain(oldToken);
  });
});

describe("helpers y middleware HTTP - CSRF (Origin/Referer/Sec-Fetch-Site) y Content-Type", () => {
  test("validateOrigin exige Origin o Referer mismo-origen y rechaza Sec-Fetch-Site cross-site", () => {
    expect(validateOrigin({
      method: "POST",
      headers: { host: "127.0.0.1:3000" }
    })).toBe(false);

    expect(validateOrigin({
      method: "POST",
      headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }
    })).toBe(true);

    expect(validateOrigin({
      method: "POST",
      headers: { host: "127.0.0.1:3000", referer: "http://127.0.0.1:3000/login" }
    })).toBe(true);

    expect(validateOrigin({
      method: "POST",
      headers: { host: "127.0.0.1:3000", origin: "https://evil.example" }
    })).toBe(false);

    expect(validateOrigin({
      method: "POST",
      headers: { host: "127.0.0.1:3000", referer: "https://evil.example/form" }
    })).toBe(false);

    expect(validateOrigin({
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "sec-fetch-site": "cross-site"
      }
    })).toBe(false);

    expect(validateOrigin({
      method: "GET",
      headers: { host: "127.0.0.1:3000", "sec-fetch-site": "cross-site" }
    })).toBe(false);
  });

  test("validateJsonContentType exige application/json en mutaciones", () => {
    expect(validateJsonContentType({ method: "GET", headers: {} })).toBe(true);
    expect(validateJsonContentType({ method: "POST", headers: {} })).toBe(false);
    expect(validateJsonContentType({ method: "POST", headers: { "content-type": "text/plain" } })).toBe(false);
    expect(validateJsonContentType({ method: "DELETE", headers: { "content-type": "application/x-www-form-urlencoded" } })).toBe(false);
    expect(validateJsonContentType({ method: "POST", headers: { "content-type": "application/json" } })).toBe(true);
    expect(validateJsonContentType({ method: "PATCH", headers: { "content-type": "application/json; charset=utf-8" } })).toBe(true);
  });

  test("server.js responde 403 sin Origin/Referer y 415 sin Content-Type JSON en mutaciones", async () => {
    const fakePool = {
      query: async () => ({ rows: [] }),
      connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
      end: async () => {}
    };
    const app = await createServer({
      pool: fakePool,
      workers: [{ code: "123", name: "Prueba" }],
      coordinators: []
    });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    try {
      const noOrigin = await fetch(`${url}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "x", password: "y" })
      });
      expect(noOrigin.status).toBe(403);

      const badContentType = await fetch(`${url}/api/auth/login`, {
        method: "POST",
        headers: { Origin: url, "Content-Type": "text/plain" },
        body: "{}"
      });
      expect(badContentType.status).toBe(415);

      const crossSite = await fetch(`${url}/api/auth/session`, {
        method: "GET",
        headers: { "Sec-Fetch-Site": "cross-site" }
      });
      expect(crossSite.status).toBe(403);
    } finally {
      await new Promise((resolve, reject) => {
        app.server.close((error) => error ? reject(error) : resolve());
        app.server.closeIdleConnections?.();
        app.server.closeAllConnections?.();
      });
      await app.close();
    }
  });
});

describe("seed y automatización - eliminación de fallback PilotoRDT2026! y cabecera Origin", () => {
  const passwordEnvKeys = [
    "RDT_TAIWAN_PASSWORD",
    "RDT_TABANO_PASSWORD",
    "RDT_VENECIA_PASSWORD",
    "RDT_TAIWAN_EMPACADORA_PASSWORD",
    "RDT_TABANO_EMPACADORA_PASSWORD",
    "RDT_VENECIA_EMPACADORA_PASSWORD",
    "RDT_ADMIN_TAIWAN_PASSWORD",
    "RDT_ADMIN_TABANO_PASSWORD",
    "RDT_ADMIN_VENECIA_PASSWORD"
  ];
  let savedEnv;

  function createSeedStubPool() {
    const users = new Map();
    const query = async (sql, params = []) => {
      if (sql.includes("INSERT INTO users")) {
        const [id, username, name, farm] = params;
        const role = sql.includes("'FARM_ADMIN'") ? "FARM_ADMIN" : "COORDINATOR";
        if (!users.has(id)) {
          users.set(id, { id, username, name, farm, role });
          return { rowCount: 1, rows: [{ id }] };
        }
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("SELECT id, username, role, farm FROM users")) {
        const row = users.get(params[0]);
        return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
      }
      if (sql.includes("SELECT id, username, role FROM users")) {
        const row = users.get(params[0]);
        return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
      }
      return { rowCount: 0, rows: [] };
    };
    return {
      query,
      connect: async () => ({ query, release() {} }),
      end: async () => {}
    };
  }

  beforeEach(() => {
    savedEnv = { NODE_ENV: process.env.NODE_ENV };
    for (const key of passwordEnvKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("seedInitialData exige RDT_*_PASSWORD fuera de NODE_ENV=test", async () => {
    process.env.NODE_ENV = "development";
    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map()
    })).rejects.toThrow("RDT_TAIWAN_PASSWORD");

    delete process.env.NODE_ENV;
    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map()
    })).rejects.toThrow("RDT_TAIWAN_PASSWORD");

    process.env.NODE_ENV = "production";
    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map()
    })).rejects.toThrow("RDT_TAIWAN_PASSWORD");
  });

  test("seedInitialData exige RDT_ADMIN_*_PASSWORD en producción y desarrollo", async () => {
    process.env.NODE_ENV = "production";
    process.env.RDT_TAIWAN_PASSWORD = "TaiwanSecure2026!";
    process.env.RDT_TABANO_PASSWORD = "TabanoSecure2026!";
    process.env.RDT_VENECIA_PASSWORD = "VeneciaSecure2026!";
    process.env.RDT_TAIWAN_EMPACADORA_PASSWORD = "TaiwanEmpSecure2026!";
    process.env.RDT_TABANO_EMPACADORA_PASSWORD = "TabanoEmpSecure2026!";
    process.env.RDT_VENECIA_EMPACADORA_PASSWORD = "VeneciaEmpSecure2026!";

    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map()
    })).rejects.toThrow("RDT_ADMIN_TAIWAN_PASSWORD");

    process.env.NODE_ENV = "development";
    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map()
    })).rejects.toThrow("RDT_ADMIN_TAIWAN_PASSWORD");
  });

  test("seedInitialData rechaza allowDefaultPasswords y PilotoRDT2026! en producción", async () => {
    process.env.NODE_ENV = "production";
    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map(),
      allowDefaultPasswords: true
    })).rejects.toThrow("RDT_TAIWAN_PASSWORD");

    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map(),
      taiwanPassword: "PilotoRDT2026!",
      tabanoPassword: "TabanoSecure2026!",
      veneciaPassword: "VeneciaSecure2026!",
      taiwanEmpacadoraPassword: "TaiwanEmpSecure2026!",
      tabanoEmpacadoraPassword: "TabanoEmpSecure2026!",
      veneciaEmpacadoraPassword: "VeneciaEmpSecure2026!",
      adminTaiwanPassword: "AdminTaiwanSecure2026!",
      adminTabanoPassword: "AdminTabanoSecure2026!",
      adminVeneciaPassword: "AdminVeneciaSecure2026!"
    })).rejects.toThrow("RDT_TAIWAN_PASSWORD");
  });

  test("seedInitialData permite fallback solo en NODE_ENV=test o con allowDefaultPasswords fuera de producción", async () => {
    process.env.NODE_ENV = "test";
    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map()
    })).resolves.toBeUndefined();

    process.env.NODE_ENV = "development";
    await expect(seedInitialData(createSeedStubPool(), {
      workersMap: new Map(),
      allowDefaultPasswords: true
    })).resolves.toBeUndefined();
  });

  test("resolveCredentialsForType lanza error claro si falta la variable de entorno de contraseña", () => {
    expect(() => resolveCredentialsForType({ finca: "Tábano" }, "Campo"))
      .toThrow("RDT_TABANO_PASSWORD");
    expect(() => resolveCredentialsForType({ finca: "Venecia" }, "Empacadora"))
      .toThrow("RDT_VENECIA_EMPACADORA_PASSWORD");

    process.env.RDT_TABANO_PASSWORD = "CustomSecurePassword1!";
    expect(resolveCredentialsForType({ finca: "Tábano" }, "Campo")).toEqual({
      username: "tabano",
      password: "CustomSecurePassword1!"
    });
  });

  test("fetchOtherCoordinatorAssignedWorkers envía cabecera Origin mismo-origen en newContext", async () => {
    process.env.RDT_VENECIA_PASSWORD = "VeneciaFieldPassword1!";
    const fakeApiContext = {
      post: jest.fn(async () => ({ ok: () => true, status: () => 200, json: async () => ({}) })),
      get: jest.fn(async () => ({
        ok: () => true,
        status: () => 200,
        json: async () => ({ reports: [], hasMore: false })
      })),
      dispose: jest.fn(async () => {})
    };
    const newContextSpy = jest.spyOn(playwrightRequest, "newContext").mockResolvedValue(fakeApiContext);

    const result = await fetchOtherCoordinatorAssignedWorkers({
      baseUrl: "http://127.0.0.1:3000/subpath",
      finca: "Venecia",
      tipoCoordinador: "Empacadora",
      asignacionPersonal: { respetarExclusividad: true }
    }, "2026-12-22");

    expect(newContextSpy).toHaveBeenCalledWith({
      baseURL: "http://127.0.0.1:3000/subpath",
      extraHTTPHeaders: { Origin: "http://127.0.0.1:3000" }
    });
    expect(fakeApiContext.post).toHaveBeenCalledWith("/api/auth/login", {
      data: { username: "venecia", password: "VeneciaFieldPassword1!" }
    });
    expect(fakeApiContext.dispose).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
  });
});

describe("aislamiento de tarifas privadas en data/labor-rates.json", () => {
  test("domain-catalog.js no expone unitValue en activos públicos del navegador", () => {
    expect(LABORS.length).toBeGreaterThan(0);
    expect(LABORS.some((labor) => Object.prototype.hasOwnProperty.call(labor, "unitValue"))).toBe(false);
  });

  test("loadLaborRates carga tarifas privadas opcionales y valida rutas/valores explícitos", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rdt-rates-"));
    const savedRatesEnv = process.env.RDT_LABOR_RATES_PATH;
    delete process.env.RDT_LABOR_RATES_PATH;
    try {
      expect(loadLaborRates({}, tmpRoot).size).toBe(0);

      expect(() => loadLaborRates({ laborRatesPath: path.join(tmpRoot, "missing.json") }, tmpRoot))
        .toThrow("No se encontró el archivo de tarifas de labores");

      const validFile = path.join(tmpRoot, "rates.json");
      fs.writeFileSync(validFile, "\uFEFF" + JSON.stringify({ desmache: 12000.5, calibracion: 0 }), "utf8");
      const loaded = loadLaborRates({ laborRatesPath: validFile }, tmpRoot);
      expect(loaded.get("desmache")).toBe(12000.5);
      expect(loaded.get("calibracion")).toBe(0);

      expect(() => loadLaborRates({ laborRates: { desmache: -5 } }, tmpRoot))
        .toThrow("Tarifa inválida");
      expect(() => loadLaborRates({ laborRates: { desmache: 100_000_000 } }, tmpRoot))
        .toThrow("Tarifa inválida");

      let capturedRatesParam = null;
      const stubClient = {
        query: async (sql, params = []) => {
          if (sql.includes("INSERT INTO labors")) {
            capturedRatesParam = params[6];
          }
          return { rowCount: 0, rows: [] };
        }
      };
      await syncLaborsCatalog(stubClient, { laborRatesMap: loaded, forceResync: true });
      const desmacheIdx = LABORS.findIndex((labor) => labor.id === "desmache");
      const embolseIdx = LABORS.findIndex((labor) => labor.id === "embolse");
      expect(capturedRatesParam[desmacheIdx]).toBe(12000.5);
      expect(capturedRatesParam[embolseIdx]).toBeNull();
    } finally {
      if (savedRatesEnv !== undefined) process.env.RDT_LABOR_RATES_PATH = savedRatesEnv;
      else delete process.env.RDT_LABOR_RATES_PATH;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
