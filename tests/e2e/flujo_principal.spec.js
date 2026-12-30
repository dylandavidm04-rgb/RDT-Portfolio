"use strict";

const crypto = require("node:crypto");
const { test, expect } = require("@playwright/test");
const { Pool } = require("pg");

const credentials = {
  taiwan: {
    username: process.env.RDT_E2E_TAIWAN_USERNAME || "taiwan",
    password: process.env.RDT_E2E_TAIWAN_PASSWORD || "E2ETaiwanPass2026!"
  },
  tabano: {
    username: process.env.RDT_E2E_TABANO_USERNAME || "tabano",
    password: process.env.RDT_E2E_TABANO_PASSWORD || "E2ETabanoPass2026!"
  },
  venecia: {
    username: process.env.RDT_E2E_VENECIA_USERNAME || "venecia",
    password: process.env.RDT_E2E_VENECIA_PASSWORD || "E2EVeneciaPass2026!"
  }
};

function tomorrowDateString() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

async function prepareTomorrowDate(farms = ["Tábano", "Taiwan", "Venecia"]) {
  const date = tomorrowDateString();
  const pool = new Pool({ connectionString: process.env.RDT_E2E_DATABASE_URL });
  try {
    await pool.query(
      "DELETE FROM reports WHERE date = $1 AND farm = ANY($2::text[])",
      [date, farms]
    );
  } finally {
    await pool.end();
  }
  return date;
}

async function login(page, account = credentials.tabano) {
  await page.goto("/");
  const loginForm = page.locator("#login-form");
  await loginForm.getByLabel("Usuario").fill(account.username);
  await loginForm.getByLabel("Contraseña", { exact: true }).fill(account.password);
  await loginForm.getByRole("button", { name: /Iniciar sesión/ }).click();
  await expect(page.locator("#app-shell")).toBeVisible();
  await expect(page.locator("#home-view")).toBeVisible();
}

test("recorre asignación, asistencia, cierre, persistencia, Excel y aislamiento", async ({ page }) => {
  const reportDate = await prepareTomorrowDate(["Tábano", "Venecia"]);
  const isWednesday = new Date(`${reportDate}T00:00:00Z`).getUTCDay() === 3;
  const firstTaskHours = isWednesday ? "5.5" : "7.5";
  const formattedDate = new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(new Date(`${reportDate}T00:00:00`));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "R.D.T" })).toBeVisible();
  const loginForm = page.locator("#login-form");
  await loginForm.getByLabel("Usuario").fill(credentials.tabano.username);
  await loginForm.getByLabel("Contraseña", { exact: true }).fill("contraseña-incorrecta");
  await loginForm.getByRole("button", { name: /Iniciar sesión/ }).click();
  await expect(page.getByRole("alert")).toContainText("Usuario o contraseña incorrectos.");

  await loginForm.getByLabel("Contraseña", { exact: true }).fill(credentials.tabano.password);
  await loginForm.getByRole("button", { name: /Iniciar sesión/ }).click();
  await expect(page.locator("#app-shell")).toBeVisible();
  await expect(page.locator("#sidebar-user-farm")).toHaveText("Tábano");
  await expect(page.locator("#home-user-type")).toHaveText("Campo");
  await expect(page.locator("#home-user-farm")).toHaveText("Tábano");
  await page.locator("#home-prereparto").click();
  await expect(page.locator("#prereparto-panel")).toBeVisible();
  await expect(page.locator(".capture-legacy-card")).toHaveCount(0);
  await expect(page.locator("#detail-rows")).toHaveCount(0);
  await expect(page.locator("#pre-title")).toContainText("PREREPARTO");
  await expect(page.locator("#pre-worker")).toBeVisible();
  await expect(page.locator("#pre-labor")).toBeVisible();
  await expect(page.locator("#pre-lote")).toBeVisible();

  await page.getByRole("button", { name: /Guardar asignación/ }).click();
  await expect(page.locator("#toast")).toContainText("Agrega al menos una asignación antes de guardar.");

  await page.locator("#pre-worker").selectOption("123");
  await page.locator("#pre-labor").selectOption("desmache");
  await page.locator("#pre-lote").fill("Lote E2E 1");
  await page.getByRole("button", { name: /Siguiente/ }).click();

  await page.locator("#pre-worker").selectOption("456");
  await page.locator("#pre-labor").selectOption("fertilizante");
  await page.locator("#pre-lote").fill("Lote E2E 2");
  await page.getByRole("button", { name: /Siguiente/ }).click();

  await page.locator("#pre-worker").selectOption("123");
  await page.locator("#pre-labor").selectOption("desmache");
  await page.locator("#pre-lote").fill("Lote Temporal");
  await page.getByRole("button", { name: /Siguiente/ }).click();

  await expect(page.locator("#pre-list .accordion-card")).toHaveCount(2);
  await expect(page.locator("#pre-list .pre-worker-box")).toHaveCount(3);
  await expect(page.locator("#pre-count-badge")).toHaveText("2 operarios");
  const tempBox = page.locator("#pre-list .pre-worker-box").filter({ hasText: "Lote Temporal" });
  await tempBox.locator(".pre-remove-btn").click();

  await expect(page.locator("#pre-list .accordion-card")).toHaveCount(2);
  await expect(page.locator("#pre-list .pre-worker-box")).toHaveCount(2);
  await expect(page.locator("#pre-count-badge")).toHaveText("2 operarios");
  await expect(page.locator("#pre-list .accordion-card").filter({ hasText: "Desmache" })).toContainText("Trabajador E2E Uno");
  await expect(page.locator("#pre-list .accordion-card").filter({ hasText: "Desmache" })).toContainText("Lote E2E 1");
  await expect(page.locator("#pre-list .accordion-card").filter({ hasText: "Aplicación de fertilizante" })).toContainText("Trabajadora E2E Dos");
  await expect(page.locator("#pre-list .accordion-card").filter({ hasText: "Aplicación de fertilizante" })).toContainText("Lote E2E 2");

  // Cambiar de ventana/vista antes de guardar no debe borrar los operarios ya agregados
  await page.locator('#main-nav [data-view="home"]').click();
  await expect(page.locator("#home-view")).toBeVisible();
  await page.locator("#home-prereparto").click();
  await expect(page.locator("#prereparto-panel")).toBeVisible();
  await expect(page.locator("#pre-list .accordion-card")).toHaveCount(2);
  await expect(page.locator("#pre-list .pre-worker-box")).toHaveCount(2);

  await page.locator('#main-nav [data-view="history"]').click();
  await expect(page.locator("#history-view")).toBeVisible();
  await page.locator('#main-nav [data-view="capture"]').click();
  await expect(page.locator("#prereparto-panel")).toBeVisible();
  await expect(page.locator("#pre-list .accordion-card")).toHaveCount(2);
  await expect(page.locator("#pre-list .pre-worker-box")).toHaveCount(2);
  await expect(page.locator("#pre-list .accordion-card").filter({ hasText: "Desmache" })).toContainText("Trabajador E2E Uno");
  await expect(page.locator("#pre-list .accordion-card").filter({ hasText: "Aplicación de fertilizante" })).toContainText("Lote E2E 2");

  await page.getByRole("button", { name: /Guardar asignación/ }).click();
  await expect(page.locator("#toast")).toContainText(
    "Asignación guardada. Estará disponible en la fecha programada."
  );
  await expect(page.locator("#home-view")).toBeVisible();
  await expect(page.locator("#home-pre-badge")).toHaveText(/\d+ programadas?/);
  await page.locator('#main-nav [data-view="capture"]').click();
  await expect(page.locator("#prereparto-panel")).toBeVisible();
  await expect(page.locator("#pre-list .accordion-card")).toHaveCount(0);
  await page.locator('#main-nav [data-view="home"]').click();
  await page.locator("#home-reparto").click();
  await expect(page.locator("#planning-view")).toBeVisible();
  const plannedRow = page.locator("#planning-rows .job-card").filter({ hasText: formattedDate });
  await expect(plannedRow).toContainText("Programado");

  await page.locator('#main-nav [data-view="history"]').click();
  await expect(page.locator("#history-view")).toBeVisible();
  const historyRow = page.locator("#history-rows .job-card").filter({ hasText: formattedDate });
  await expect(historyRow).toContainText("Tábano");
  await expect(historyRow).toContainText("Programado");

  await page.locator('#main-nav [data-view="planning"]').click();
  await plannedRow.getByRole("button", { name: "Iniciar jornada" }).click();
  await expect(page.locator("#rep-title")).toContainText("REPARTO");
  await expect(page.getByRole("button", { name: "Confirmar asistencia" })).toBeVisible();
  await expect(page.locator("#send-report")).toBeHidden();
  const firstRepCard = page.locator("#reparto-list .reparto-card").nth(0);
  const secondRepCard = page.locator("#reparto-list .reparto-card").nth(1);
  const presentButton = firstRepCard.locator('[data-rep-attendance="PRESENTE"]');
  await expect(presentButton).toBeVisible();
  expect(await presentButton.evaluate((button) => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: "Confirmar asistencia" }).click();
  await expect(page.locator("#toast")).toContainText(
    "Confirma la asistencia de todos los trabajadores antes de iniciar la jornada."
  );
  await secondRepCard.locator('[data-rep-attendance="AUSENTE"]').click();
  await expect(page.locator("#rep-present")).toHaveText("0");
  await expect(page.locator("#rep-absent")).toHaveText("1");
  await expect(secondRepCard.locator(".rep-novelty-select")).toHaveValue("AUSENCIA");
  await expect(secondRepCard.locator(".rep-absent-note")).toBeVisible();
  await secondRepCard.getByRole("button", { name: "Reasignar operativo" }).click();
  await expect(page.locator("#reassign-dialog")).toBeVisible();
  await expect(page.locator('#reassign-worker-select option[value="456"]')).toHaveCount(0);
  await page.locator("#reassign-worker-select").selectOption("123");
  await page.getByRole("button", { name: "Reasignar", exact: true }).click();
  await expect(page.locator("#reparto-list .reparto-card")).toHaveCount(3);
  const thirdRepCard = page.locator("#reparto-list .reparto-card").nth(2);
  await expect(firstRepCard).toHaveClass(/present/);
  await expect(secondRepCard).toContainText("Trabajadora E2E Dos");
  await expect(secondRepCard.locator(".rep-badge.is-reassigned")).toHaveText("Reasignada a Trabajador E2E Uno");
  await expect(secondRepCard.locator(".btn-reassign-full")).toBeHidden();
  await expect(thirdRepCard).toContainText("Trabajador E2E Uno");
  await expect(thirdRepCard.locator(".rep-badge")).toHaveText("Suple a Trabajadora E2E Dos");
  await expect(page.locator("#rep-present")).toHaveText("2");
  await expect(page.locator("#rep-absent")).toHaveText("1");
  await expect(firstRepCard).toContainText("Desmache");
  await expect(firstRepCard).toContainText("Lote E2E 1");
  await expect(secondRepCard).toContainText("Aplicación de fertilizante");
  await expect(secondRepCard).toContainText("Lote E2E 2");
  await expect(secondRepCard.locator(".rep-novelty-select")).toHaveValue("AUSENCIA");
  await expect(thirdRepCard).toHaveClass(/present/);
  await expect(thirdRepCard).toContainText("Aplicación de fertilizante");
  await expect(thirdRepCard).toContainText("Lote E2E 2");

  const [savedDraftResponse] = await Promise.all([
    page.waitForResponse((res) => (
      res.url().endsWith("/api/reports") && res.request().method() === "POST"
    )),
    page.getByRole("button", { name: "Confirmar asistencia" }).click()
  ]);
  expect(savedDraftResponse.status()).toBe(200);
  const savedDraftPayload = await savedDraftResponse.json();
  expect(savedDraftPayload.report.details).toHaveLength(3);
  expect(savedDraftPayload.report.details).toEqual([
    expect.objectContaining({
      workerCode: "123",
      laborId: "desmache",
      location: "Lote E2E 1",
      attendance: "PRESENTE",
      novelty: "NINGUNA"
    }),
    expect.objectContaining({
      workerCode: "456",
      laborId: "fertilizante",
      location: "Lote E2E 2",
      quantity: 0,
      hours: 0,
      attendance: "AUSENTE",
      novelty: "AUSENCIA",
      observation: "Tarea reasignada a Trabajador E2E Uno (123)."
    }),
    expect.objectContaining({
      workerCode: "123",
      laborId: "fertilizante",
      location: "Lote E2E 2",
      quantity: 0,
      hours: null,
      attendance: "PRESENTE",
      novelty: "NINGUNA",
      observation: "Reasignada de Trabajadora E2E Dos (456)."
    })
  ]);
  await expect(page.locator("#home-view")).toBeVisible();
  await expect(page.locator("#home-cie-badge")).toHaveText(/\d+\/\d+ tareas completas/);
  await page.locator("#home-cierre").click();
  const activeRow = page.locator("#planning-rows .job-card").filter({ hasText: formattedDate });
  await activeRow.getByRole("button", { name: "Continuar jornada" }).click();
  await expect(page.locator("#cie-title")).toHaveText("CIERRE");

  await expect(page.locator("#reparto-panel")).toBeHidden();
  await expect(page.locator("#cierre-list .accordion-card")).toHaveCount(2);
  await expect(page.locator("#cierre-list .cierre-worker-box")).toHaveCount(3);
  await expect(page.getByRole("button", { name: /Agregar ayudante/i })).toHaveCount(0);
  const absentCierreBox = page.locator("#cierre-list .cierre-worker-box.is-absent");
  await expect(absentCierreBox).toHaveCount(1);
  await expect(absentCierreBox.locator(".cierre-absent-badge")).toHaveText("Ausente · Ausencia");
  await expect(absentCierreBox.locator('[data-cie-field="quantity"]')).toBeDisabled();
  await expect(absentCierreBox.locator('[data-cie-field="hours"]')).toBeDisabled();

  const desmacheAccordion = page.locator("#cierre-list .accordion-card").filter({ hasText: "Desmache" });
  const fertilizanteAccordion = page.locator("#cierre-list .accordion-card").filter({ hasText: "Aplicación de fertilizante" });
  const desmacheBody = desmacheAccordion.locator(".accordion-body");
  await expect(desmacheBody).toHaveClass(/open/);
  await desmacheAccordion.locator(".accordion-head").click();
  await expect(desmacheBody).not.toHaveClass(/open/);
  await desmacheAccordion.locator(".accordion-head").click();
  await expect(desmacheBody).toHaveClass(/open/);

  const firstWorkerBox = desmacheAccordion.locator(".cierre-worker-box").first();
  const replacementBox = fertilizanteAccordion.locator(".cierre-worker-box").filter({ hasText: "Trabajador E2E Uno" });
  const quantity = firstWorkerBox.locator('[data-cie-field="quantity"]');
  const hours = firstWorkerBox.locator('[data-cie-field="hours"]');

  await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
  await expect(page.locator("#send-dialog")).toBeHidden();
  await expect(page.locator("#toast")).toContainText(
    "Completa la cantidad o rendimiento de cada tarea antes de enviar."
  );
  await expect(quantity).toBeFocused();
  await quantity.fill("3.5");
  await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
  await expect(page.locator("#toast")).toContainText(
    "Completa la cantidad o rendimiento de cada tarea antes de enviar."
  );
  const replacementQuantity = replacementBox.locator('[data-cie-field="quantity"]');
  await expect(replacementQuantity).toBeFocused();
  await replacementQuantity.fill("12");
  await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
  await expect(page.locator("#toast")).toContainText(
    "Completa las horas trabajadas de cada tarea antes de cerrar la jornada."
  );
  await expect(hours).toBeFocused();
  await hours.fill(firstTaskHours);
  await expect(firstWorkerBox.locator("[data-cie-status-badge]")).toContainText("Registrado");
  await expect(page.locator("#cie-progress-count")).toContainText("1 de 2 tareas registradas");
  await page.locator("#save-cierre-progress").click();
  await expect(page.locator("#toast")).toContainText("Avance guardado (1/2 tareas registradas)");

  await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
  await expect(replacementBox.locator('[data-cie-field="hours"]')).toBeFocused();
  await replacementBox.locator('[data-cie-field="hours"]').fill("1.5");
  await expect(page.locator("#cie-progress-count")).toContainText("2 de 2 tareas registradas");

  await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
  await expect(page.locator("#send-dialog")).toBeVisible();
  await page.locator("#confirm-send").click();
  await expect(page.locator("#cie-status-pill")).toHaveText("Enviado a nómina");
  await expect(page.locator("#send-report")).toBeHidden();
  await expect(page.locator("#save-cierre-progress")).toBeHidden();

  await page.reload();
  await expect(page.locator("#app-shell")).toBeVisible();
  await expect(page.locator("#home-view")).toBeVisible();
  await page.locator('#main-nav [data-view="history"]').click();
  await expect(page.locator("#history-view")).toBeVisible();
  const sentRow = page.locator("#history-rows .job-card").filter({ hasText: formattedDate });
  await expect(sentRow).toContainText("Enviado a nómina");
  await sentRow.getByRole("button", { name: "Ver" }).click();
  await expect(page.locator("#cie-status-pill")).toHaveText("Enviado a nómina");
  const persistedPayload = await page.evaluate(async () => {
    const response = await fetch("/api/reports", { credentials: "same-origin" });
    return response.json();
  });
  const persistedReport = persistedPayload.reports.find((item) => item.date === reportDate);
  expect(persistedReport).toBeDefined();
  expect(persistedReport.details).toHaveLength(3);
  expect(Object.keys(persistedReport.details[0])).toEqual(expect.arrayContaining([
    "workerCode", "workerName", "laborId", "location", "quantity",
    "unit", "hours", "attendance", "novelty", "observation"
  ]));
  expect(persistedReport.details).toEqual([
    expect.objectContaining({
      workerCode: "123",
      laborId: "desmache",
      location: "Lote E2E 1",
      quantity: 3.5,
      unit: "Hectárea",
      hours: Number(firstTaskHours),
      attendance: "PRESENTE",
      novelty: "NINGUNA"
    }),
    expect.objectContaining({
      workerCode: "456",
      laborId: "fertilizante",
      location: "Lote E2E 2",
      quantity: 0,
      unit: "Bulto",
      hours: 0,
      attendance: "AUSENTE",
      novelty: "AUSENCIA",
      observation: "Tarea reasignada a Trabajador E2E Uno (123)."
    }),
    expect.objectContaining({
      workerCode: "123",
      laborId: "fertilizante",
      location: "Lote E2E 2",
      quantity: 12,
      unit: "Bulto",
      hours: 1.5,
      attendance: "PRESENTE",
      novelty: "NINGUNA",
      observation: "Reasignada de Trabajadora E2E Dos (456)."
    })
  ]);
  await expect(firstWorkerBox.locator('[data-cie-field="quantity"]')).toHaveValue("3.5");
  await expect(firstWorkerBox.locator('[data-cie-field="quantity"]')).toBeDisabled();
  await expect(firstWorkerBox.locator('[data-cie-field="hours"]')).toHaveValue(firstTaskHours);
  await expect(firstWorkerBox.locator('[data-cie-field="hours"]')).toBeDisabled();
  await fertilizanteAccordion.locator(".accordion-head").click();
  await expect(fertilizanteAccordion.locator(".cierre-worker-box.is-absent .cierre-absent-badge")).toHaveText("Ausente · Ausencia");
  await expect(replacementBox.locator('[data-cie-field="quantity"]')).toHaveValue("12");
  await expect(replacementBox.locator('[data-cie-field="hours"]')).toHaveValue("1.5");
  await expect(replacementBox.locator('[data-cie-field="hours"]')).toBeDisabled();
  await page.locator("#cie-back").click();
  const downloadPromise = page.waitForEvent("download");
  await sentRow.getByRole("button", { name: /Exportar el reporte/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`RDT_Tabano_${reportDate.replaceAll("-", "")}.xlsx`);

  await page.locator("#logout-button").click();
  await expect(page.locator("#login-view")).toBeVisible();
  await login(page, credentials.venecia);
  await expect(page.locator("#sidebar-user-farm")).toHaveText("Venecia");
  await page.locator('#main-nav [data-view="history"]').click();
  await expect(page.locator("#history-rows")).not.toContainText(formattedDate);
  await page.locator('#main-nav [data-view="capture"]').click();
  await expect(page.locator("#prereparto-panel")).toBeVisible();
  await expect(page.locator('#pre-worker option:not([value=""])')).toHaveCount(1);
  await expect(page.locator('#pre-worker option:not([value=""])').first()).toHaveAttribute("value", "V01");
  await expect(page.locator('#pre-worker option[value="123"]')).toHaveCount(0);
  await expect(page.locator("#worker-options option")).toHaveCount(1);
  await expect(page.locator("#worker-options option").first()).toHaveAttribute("value", "V01");
  await expect(page.locator("#worker-options option[value='123']")).toHaveCount(0);
});

test("muestra errores de red y devuelve al acceso si ya no existe la sesión", async ({ page }) => {
  await page.route("**/api/reports", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Servidor temporalmente no disponible." })
      });
      return;
    }
    await route.continue();
  });

  await page.goto("/");
  const loginForm = page.locator("#login-form");
  await loginForm.getByLabel("Usuario").fill(credentials.tabano.username);
  await loginForm.getByLabel("Contraseña", { exact: true }).fill(credentials.tabano.password);
  await loginForm.getByRole("button", { name: /Iniciar sesión/ }).click();
  await expect(page.locator("#toast")).toContainText("Servidor temporalmente no disponible.");

  await page.unroute("**/api/reports");
  const sessionCookie = (await page.context().cookies()).find((cookie) => cookie.name === "rdt_session");
  expect(sessionCookie).toBeDefined();
  const pool = new Pool({ connectionString: process.env.RDT_E2E_DATABASE_URL });
  try {
    const tokenHash = crypto.createHash("sha256").update(sessionCookie.value).digest("hex");
    await pool.query("UPDATE sessions SET expires_at = $1 WHERE token_hash = $2", [Date.now() - 1, tokenHash]);
  } finally {
    await pool.end();
  }
  await page.reload();
  await expect(page.locator("#login-view")).toBeVisible();
  await expect(page.getByRole("heading", { name: "R.D.T" })).toBeVisible();
  await expect(page.locator(".login-intro")).toContainText("Inicia sesión con tu cuenta");
});

test("la interfaz sigue siendo navegable en una resolución móvil y con teclado", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.locator("#home-prereparto").click();
  const prereparto = page.locator("#prereparto-panel");
  await expect(prereparto).toBeVisible();
  await expect(prereparto.locator("#pre-title")).toHaveText("PREREPARTO MAÑANA");
  await expect(prereparto.locator("#pre-subtitle")).toContainText("Fecha de mañana");
  await expect(prereparto.getByLabel("Operativos", { exact: true })).toBeVisible();
  await expect(prereparto.getByLabel("Labor", { exact: true })).toBeVisible();
  await expect(prereparto.getByLabel("Lote", { exact: true })).toBeVisible();

  await page.locator("#pre-worker").selectOption("123");
  await page.locator("#pre-labor").selectOption("desmache");
  await page.locator("#pre-lote").fill("Lote Móvil 1");
  await page.getByRole("button", { name: /Siguiente/ }).click();

  const card = page.locator("#pre-list .accordion-card").first();
  await expect(card).toContainText("Desmache");
  await expect(card).toContainText("Trabajador E2E Uno");
  await expect(card).toContainText("Lote Móvil 1");
  const expandButton = card.locator(".accordion-head");
  await expect(expandButton).toHaveAttribute("aria-expanded", "true");
  await expandButton.click();
  await expect(expandButton).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator(".accordion-body")).not.toHaveClass(/open/);
  await expandButton.click();
  await expect(expandButton).toHaveAttribute("aria-expanded", "true");
  await expect(card.locator(".accordion-body")).toHaveClass(/open/);
  await expect(card.getByRole("button", { name: /Eliminar asignación/ })).toBeVisible();

  await page.locator('#main-nav [data-view="capture"]').focus();
  await page.keyboard.press("Tab");
  await expect(page.locator('#main-nav [data-view="planning"]')).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator('#main-nav [data-view="cierre"]')).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator('#main-nav [data-view="history"]')).toBeFocused();

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#main-nav [data-view="history"]').click();
  await expect(page.getByRole("heading", { name: "HISTORIAL" })).toBeVisible();
  await expect(page.locator("#history-view")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("permite programación en Taiwan con padrón activo, edición de detalle, navegación atrás y borrado de borrador", async ({ page }) => {
  const reportDate = await prepareTomorrowDate(["Taiwan"]);
  const pool = new Pool({ connectionString: process.env.RDT_E2E_DATABASE_URL });
  try {
    await pool.query(`
      INSERT INTO workers (farm, code, name)
      VALUES ('Taiwan', 'T01', 'Trabajador E2E Taiwan')
      ON CONFLICT (farm, code) DO NOTHING
    `);
    await pool.query(`
      INSERT INTO coordinator_workers (user_id, worker_id)
      SELECT u.id, w.id
      FROM users u
      JOIN workers w ON w.farm = 'Taiwan' AND w.code = 'T01'
      WHERE LOWER(u.username) = LOWER($1)
      ON CONFLICT DO NOTHING
    `, [credentials.taiwan.username]);
  } finally {
    await pool.end();
  }
  const formattedDate = new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(new Date(`${reportDate}T00:00:00`));

  await login(page, credentials.taiwan);
  await expect(page.locator("#sidebar-user-farm")).toHaveText("Taiwan");
  await expect(page.locator("#home-user-farm")).toHaveText("Taiwan");

  await page.locator("#home-prereparto").click();
  const prereparto = page.locator("#prereparto-panel");
  await expect(prereparto).toBeVisible();
  await expect(page.locator("#pre-worker-select-field")).toBeVisible();
  await expect(page.locator("#pre-worker-manual-field")).toBeHidden();

  await page.locator("#pre-worker").selectOption("T01");
  await page.locator("#pre-labor").selectOption("embolse");
  await page.locator("#pre-lote").fill("Lote Taiwan 1");
  await page.getByRole("button", { name: /Siguiente/ }).click();

  const card = page.locator("#pre-list .accordion-card").first();
  await expect(card).toContainText("Embolse");
  await expect(card).toContainText("Trabajador E2E Taiwan");
  await expect(card).toContainText("Lote Taiwan 1");
  await expect(card.locator(".pre-extra-note")).toHaveCount(0);

  await page.getByRole("button", { name: /Guardar asignación/ }).click();
  await expect(page.locator("#toast")).toContainText(
    "Asignación guardada. Estará disponible en la fecha programada."
  );
  await expect(page.locator("#home-view")).toBeVisible();

  await page.locator("#home-history").click();
  await expect(page.locator("#history-view")).toBeVisible();
  const draftCard = page.locator("#history-rows .job-card").filter({ hasText: formattedDate });
  await expect(draftCard).toContainText("Taiwan · Agrogaira");
  await expect(draftCard).toContainText("Programado");

  await draftCard.getByRole("button", { name: "Abrir" }).click();
  await expect(prereparto).toBeVisible();
  await expect(page.locator("#pre-list .accordion-card")).toHaveCount(1);
  await expect(page.locator("#pre-list .pre-extra-note")).toHaveCount(0);
  await page.locator("#pre-back").click();
  await expect(page.locator("#history-view")).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await draftCard.getByRole("button", { name: "Borrar" }).click();
  await expect(page.locator("#toast")).toContainText("Borrador eliminado.");
  await expect(page.locator("#history-rows .job-card").filter({ hasText: formattedDate })).toHaveCount(0);
});

test("permite mostrar y ocultar la contraseña en el login y la oculta tras cerrar sesión", async ({ page }) => {
  await page.goto("/");
  const loginForm = page.locator("#login-form");
  const usernameInput = loginForm.getByLabel("Usuario");
  const passwordInput = loginForm.getByLabel("Contraseña", { exact: true });
  const toggleButton = page.locator("#login-password-toggle");

  await expect(passwordInput).toHaveAttribute("type", "password");
  await expect(toggleButton).toBeVisible();
  await expect(toggleButton).toHaveAttribute("aria-pressed", "false");
  await expect(toggleButton).toHaveAttribute("aria-label", "Mostrar contraseña");
  await expect(toggleButton.locator(".icon-eye-open")).toBeVisible();
  await expect(toggleButton.locator(".icon-eye-closed")).toBeHidden();

  await usernameInput.fill(credentials.tabano.username);
  await passwordInput.fill(credentials.tabano.password);

  await toggleButton.click();
  await expect(passwordInput).toHaveAttribute("type", "text");
  await expect(passwordInput).toHaveValue(credentials.tabano.password);
  await expect(passwordInput).toBeFocused();
  await expect(toggleButton).toHaveAttribute("aria-pressed", "true");
  await expect(toggleButton).toHaveAttribute("aria-label", "Ocultar contraseña");
  await expect(toggleButton.locator(".icon-eye-open")).toBeHidden();
  await expect(toggleButton.locator(".icon-eye-closed")).toBeVisible();

  await toggleButton.click();
  await expect(passwordInput).toHaveAttribute("type", "password");
  await expect(toggleButton).toHaveAttribute("aria-pressed", "false");
  await expect(toggleButton).toHaveAttribute("aria-label", "Mostrar contraseña");
  await expect(toggleButton.locator(".icon-eye-open")).toBeVisible();
  await expect(toggleButton.locator(".icon-eye-closed")).toBeHidden();

  await toggleButton.click();
  await expect(passwordInput).toHaveAttribute("type", "text");
  await loginForm.getByRole("button", { name: /Iniciar sesión/ }).click();
  await expect(page.locator("#app-shell")).toBeVisible();

  await page.locator("#logout-button").click();
  await expect(page.locator("#login-view")).toBeVisible();
  await expect(passwordInput).toHaveAttribute("type", "password");
  await expect(passwordInput).toHaveValue("");
  await expect(toggleButton).toHaveAttribute("aria-pressed", "false");
  await expect(toggleButton).toHaveAttribute("aria-label", "Mostrar contraseña");
});
