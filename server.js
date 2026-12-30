"use strict";

const http = require("node:http");
const { Pool } = require("pg");
const { createSessionService } = require("./src/auth/sessions");
const { initializeDatabase } = require("./src/db/schema");
const { loadLaborRates, loadWorkers, seedInitialData } = require("./src/db/seed");
const { json, validateJsonContentType, validateOrigin } = require("./src/http/helpers");
const { createStaticHandler } = require("./src/http/static");
const { handleAdminRoutes } = require("./src/routes/admin");
const { handleAuthRoutes } = require("./src/routes/auth");
const { handlePayrollRoutes } = require("./src/routes/payroll");
const { handleReportRoutes } = require("./src/routes/reports");

async function createServer(options = {}) {
  const workersMap = loadWorkers(options, __dirname);
  const laborRatesMap = loadLaborRates(options, __dirname);
  const pool = options.pool || new Pool({
    connectionString: options.databaseUrl || process.env.RDT_DATABASE_URL,
    max: Number(process.env.RDT_DB_POOL_SIZE || 10),
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 15_000
  });
  if (typeof pool.on === "function") {
    pool.on("error", (error) => {
      console.error("Error inesperado en el pool de PostgreSQL:", error);
    });
  }
  try {
    await pool.query("SELECT 1");
    await initializeDatabase(pool, { ...options, laborRatesMap });
  } catch (error) {
    await pool.end();
    throw new Error("No se pudo conectar o preparar PostgreSQL. Revisa RDT_DATABASE_URL y que el servicio esté iniciado.", { cause: error });
  }

  await seedInitialData(pool, { ...options, workersMap, laborRatesMap });

  const sessions = createSessionService(pool, options);
  const serveStatic = createStaticHandler(__dirname);

  async function handleApi(request, response, url) {
    if (!validateOrigin(request)) {
      return json(response, 403, { error: "Origen de solicitud no permitido." });
    }
    if (!validateJsonContentType(request)) {
      return json(response, 415, { error: "Content-Type debe ser application/json." });
    }
    if (await handleAuthRoutes(request, response, url, pool, sessions)) {
      return undefined;
    }
    const user = await sessions.requestUser(request);
    if (!user) {
      return json(response, 401, { error: "Inicia sesión para continuar." });
    }
    if (url.pathname.startsWith("/api/admin/")) {
      return handleAdminRoutes(request, response, url, user, pool);
    }
    if (url.pathname.startsWith("/api/payroll/")) {
      return handlePayrollRoutes(request, response, url, user, pool);
    }
    return handleReportRoutes(request, response, url, user, pool);
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
      if (url.pathname === "/healthz" && request.method === "GET") {
        try {
          await pool.query("SELECT 1");
          return json(response, 200, { ok: true });
        } catch {
          return json(response, 503, { ok: false });
        }
      }
      if (url.pathname.startsWith("/api/")) await handleApi(request, response, url);
      else if (["GET", "HEAD"].includes(request.method)) await serveStatic(request, response, url);
      else json(response, 405, { error: "Método HTTP no permitido." });
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      json(response, error.status || 500, {
        error: error.status ? error.message : "Ocurrió un error interno al procesar la solicitud."
      });
      if (!error.status) console.error("Error de API:", error);
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 65_000;

  return {
    server,
    async close() {
      await pool.end();
    }
  };
}

if (require.main === module) {
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 3000);
  let application;
  let stopping = false;

  async function stopServer() {
    if (stopping) return;
    stopping = true;
    if (!application) return;
    if (application.server.listening) {
      await new Promise((resolve, reject) => {
        const forceCloseTimer = setTimeout(() => {
          application.server.closeAllConnections?.();
        }, 5_000);
        forceCloseTimer.unref?.();
        application.server.close((error) => {
          clearTimeout(forceCloseTimer);
          if (error) reject(error);
          else resolve();
        });
        application.server.closeIdleConnections?.();
      });
    }
    await application.close();
    console.log("Servidor detenido; conexiones PostgreSQL cerradas.");
  }

  createServer()
    .then((createdApplication) => {
      application = createdApplication;
      if (stopping) {
        application.close().catch((error) => console.error("No se pudo cerrar PostgreSQL:", error.message));
        return;
      }
      application.server.listen(port, host, () => {
        console.log(`RDT Digital disponible en http://${host}:${port}`);
        console.log(`Base de datos PostgreSQL: ${process.env.RDT_DATABASE_URL?.replace(/:[^:@/]+@/, ":***@") || "configurada por variables PG* del entorno"}`);
      });
      application.server.once("error", (error) => {
        console.error("No se pudo iniciar el servidor HTTP:", error.message);
        process.exitCode = 1;
        stopServer().catch((closeError) => console.error("No se pudo cerrar PostgreSQL:", closeError.message));
      });
    })
    .catch((error) => {
      console.error("No se pudo iniciar RDT Digital:", error.message);
      if (error.cause) console.error("Detalle de PostgreSQL:", error.cause.message);
      process.exitCode = 1;
    });

  function handleFatal(label, error) {
    console.error(`${label}:`, error);
    process.exitCode = 1;
    stopServer()
      .catch((closeError) => {
        console.error("Error durante el cierre:", closeError.message);
      })
      .finally(() => {
        process.exit(1);
      });
  }

  process.once("SIGINT", () => {
    stopServer().catch((error) => {
      console.error("Error durante el cierre:", error.message);
      process.exitCode = 1;
    });
  });
  process.once("SIGTERM", () => {
    stopServer().catch((error) => {
      console.error("Error durante el cierre:", error.message);
      process.exitCode = 1;
    });
  });
  process.once("unhandledRejection", (reason) => {
    handleFatal("Promesa rechazada sin manejar", reason);
  });
  process.once("uncaughtException", (error) => {
    handleFatal("Excepción no capturada", error);
  });
}

module.exports = { createServer, initializeDatabase };
