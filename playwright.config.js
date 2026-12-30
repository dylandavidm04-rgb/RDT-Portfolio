"use strict";

const path = require("node:path");
const { defineConfig, devices } = require("@playwright/test");

const databaseUrl = process.env.RDT_E2E_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("Define RDT_E2E_DATABASE_URL con una base PostgreSQL exclusiva para E2E.");
}
if ([process.env.RDT_DATABASE_URL, process.env.RDT_TEST_DATABASE_URL].includes(databaseUrl)) {
  throw new Error("RDT_E2E_DATABASE_URL debe ser distinta de las bases de aplicación e integración.");
}

const port = Number(process.env.RDT_E2E_PORT || 3100);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("RDT_E2E_PORT debe ser un número de puerto válido entre 1 y 65535.");
}
const baseURL = `http://127.0.0.1:${port}`;
const e2ePasswords = {
  RDT_TAIWAN_PASSWORD: process.env.RDT_E2E_TAIWAN_PASSWORD || "E2ETaiwanPass2026!",
  RDT_TABANO_PASSWORD: process.env.RDT_E2E_TABANO_PASSWORD || "E2ETabanoPass2026!",
  RDT_VENECIA_PASSWORD: process.env.RDT_E2E_VENECIA_PASSWORD || "E2EVeneciaPass2026!",
  RDT_TAIWAN_EMPACADORA_PASSWORD: process.env.RDT_E2E_TAIWAN_EMPACADORA_PASSWORD || "E2ETaiwanEmp2026!",
  RDT_TABANO_EMPACADORA_PASSWORD: process.env.RDT_E2E_TABANO_EMPACADORA_PASSWORD || "E2ETabanoEmp2026!",
  RDT_VENECIA_EMPACADORA_PASSWORD: process.env.RDT_E2E_VENECIA_EMPACADORA_PASSWORD || "E2EVeneciaEmp2026!",
  RDT_ADMIN_PASSWORD: process.env.RDT_E2E_ADMIN_PASSWORD || "E2EAdminPass2026!",
  RDT_ADMIN_TAIWAN_PASSWORD: process.env.RDT_E2E_ADMIN_TAIWAN_PASSWORD || "E2EAdminTaiwan2026!",
  RDT_ADMIN_TABANO_PASSWORD: process.env.RDT_E2E_ADMIN_TABANO_PASSWORD || "E2EAdminTabano2026!",
  RDT_ADMIN_VENECIA_PASSWORD: process.env.RDT_E2E_ADMIN_VENECIA_PASSWORD || "E2EAdminVenecia2026!"
};

module.exports = defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.js",
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    }
  ],
  webServer: {
    command: "node server.js",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      RDT_DATABASE_URL: databaseUrl,
      RDT_WORKERS_PATH: path.join(__dirname, "tests", "e2e", "fixtures", "workers.json"),
      RDT_TAIWAN_USERNAME: process.env.RDT_E2E_TAIWAN_USERNAME || "taiwan",
      RDT_TABANO_USERNAME: process.env.RDT_E2E_TABANO_USERNAME || "tabano",
      RDT_VENECIA_USERNAME: process.env.RDT_E2E_VENECIA_USERNAME || "venecia",
      RDT_TAIWAN_EMPACADORA_USERNAME: process.env.RDT_E2E_TAIWAN_EMPACADORA_USERNAME || "taiwan_empacadora",
      RDT_TABANO_EMPACADORA_USERNAME: process.env.RDT_E2E_TABANO_EMPACADORA_USERNAME || "tabano_empacadora",
      RDT_VENECIA_EMPACADORA_USERNAME: process.env.RDT_E2E_VENECIA_EMPACADORA_USERNAME || "venecia_empacadora",
      RDT_ADMIN_USERNAME: process.env.RDT_E2E_ADMIN_USERNAME || "admin",
      RDT_ADMIN_TAIWAN_USERNAME: process.env.RDT_E2E_ADMIN_TAIWAN_USERNAME || "admin_taiwan",
      RDT_ADMIN_TABANO_USERNAME: process.env.RDT_E2E_ADMIN_TABANO_USERNAME || "admin_tabano",
      RDT_ADMIN_VENECIA_USERNAME: process.env.RDT_E2E_ADMIN_VENECIA_USERNAME || "admin_venecia",
      ...e2ePasswords
    }
  }
});
