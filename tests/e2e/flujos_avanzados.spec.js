"use strict";

const { test, expect } = require("@playwright/test");
const { Pool } = require("pg");
const { hashPassword } = require("../../src/auth/passwords");

const TABANO_CREDS = {
  username: process.env.RDT_E2E_TABANO_USERNAME || "tabano",
  password: process.env.RDT_E2E_TABANO_PASSWORD || "E2ETabanoPass2026!"
};
const TABANO_EMP_CREDS = {
  username: "tabano_empacadora",
  password: process.env.RDT_PILOT_PASSWORD || "PilotoRDT2026!"
};
const VENECIA_CREDS = {
  username: process.env.RDT_E2E_VENECIA_USERNAME || "venecia",
  password: process.env.RDT_E2E_VENECIA_PASSWORD || "E2EVeneciaPass2026!"
};
const MULTI_COORD_CREDS = {
  id: "e2e-multi-coord",
  username: "e2e_multi_coord",
  password: "MultiCoordE2E2026!"
};

const DATES = {
  empacadora: "2098-06-10",
  wednesday: "2098-06-11",
  concurrency: "2098-06-12",
  offline: "2098-06-13"
};

async function loginAs(page, creds) {
  await page.goto("/");
  const loginForm = page.locator("#login-form");
  await loginForm.getByLabel("Usuario").fill(creds.username);
  await loginForm.getByLabel("Contraseña", { exact: true }).fill(creds.password);
  await loginForm.getByRole("button", { name: /Iniciar sesión/ }).click();
  await expect(page.locator("#app-shell")).toBeVisible();
  await expect(page.locator("#home-view")).toBeVisible();
}

async function cleanupArtifacts(pool) {
  await pool.query(
    "DELETE FROM reports WHERE date = ANY($1::text[]) OR id LIKE 'e2e-hist-page-%'",
    [Object.values(DATES)]
  );
  await pool.query("DELETE FROM users WHERE id = $1", [MULTI_COORD_CREDS.id]);
}

test.describe("flujos avanzados de coordinador, concurrencia, offline, voz e historial", () => {
  let pool;

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.RDT_E2E_DATABASE_URL });
    await cleanupArtifacts(pool);
  });

  test.afterAll(async () => {
    if (pool) {
      await cleanupArtifacts(pool);
      await pool.end();
    }
  });

  test("coordinador Empacadora restringe labores de Campo y permite lote Empacadora", async ({ page }) => {
    await loginAs(page, TABANO_EMP_CREDS);
    await expect(page.locator("#home-user-type")).toHaveText("Empacadora");
    await page.locator("#home-prereparto").click();
    await expect(page.locator("#prereparto-panel")).toBeVisible();
    await expect(page.locator("#pre-subtitle")).toContainText("Empacadora");

    await expect(page.locator('#pre-labor option[value="empaque"]')).toHaveCount(1);
    await expect(page.locator('#pre-labor option[value="embolse"]')).toHaveCount(0);
    await expect(page.locator('#pre-labor option[value="desmache"]')).toHaveCount(0);

    await page.locator("#pre-worker").selectOption("123");
    await page.locator("#pre-labor").selectOption("empaque");
    await page.locator("#pre-lote").fill("Empacadora");
    await page.getByRole("button", { name: /Siguiente/ }).click();

    await expect(page.locator("#pre-list .accordion-card")).toContainText("Empaque");
    await expect(page.locator("#pre-list .accordion-card")).toContainText("Empacadora");
  });

  test("coordinador multi-finca cambia entre Tábano y Venecia recargando su padrón", async ({ page }) => {
    const { salt, hash } = await hashPassword(MULTI_COORD_CREDS.password);
    await pool.query(`
      INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
      VALUES ($1, $2, 'Coord Multi E2E', 'Tábano', 'COORDINATOR', 'Campo', $3, $4)
    `, [MULTI_COORD_CREDS.id, MULTI_COORD_CREDS.username, salt, hash]);
    await pool.query(`
      INSERT INTO coordinator_farms (user_id, farm)
      VALUES ($1, 'Tábano'), ($1, 'Venecia')
      ON CONFLICT DO NOTHING
    `, [MULTI_COORD_CREDS.id]);
    await pool.query(`
      INSERT INTO coordinator_workers (user_id, worker_id)
      SELECT $1, id FROM workers
      WHERE (farm = 'Tábano' AND code = '123') OR (farm = 'Venecia' AND code = 'V01')
      ON CONFLICT DO NOTHING
    `, [MULTI_COORD_CREDS.id]);

    await loginAs(page, MULTI_COORD_CREDS);
    await page.locator("#home-prereparto").click();
    await expect(page.locator("#pre-farm-chip")).toBeVisible();
    await expect(page.locator("#pre-farm-select")).toHaveValue("Tábano");
    await expect(page.locator('#pre-worker option[value="123"]')).toHaveCount(1);
    await expect(page.locator('#pre-worker option[value="V01"]')).toHaveCount(0);

    await page.locator("#pre-farm-select").selectOption("Venecia");
    await expect(page.locator('#pre-worker option[value="V01"]')).toHaveCount(1);
    await expect(page.locator('#pre-worker option[value="123"]')).toHaveCount(0);
  });

  test("valida tope de 9 horas y detecta conflicto de concurrencia optimista entre dos pestañas", async ({ context, page }) => {
    const reportId = "e2e-cierre-concurrency";
    const tabanoRes = await pool.query("SELECT id, name FROM users WHERE LOWER(username) = LOWER($1)", [TABANO_CREDS.username]);
    const tabanoUser = tabanoRes.rows[0];
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, company, section, status, updated_at)
      VALUES ($1, $2, $3, 'Campo', $4, 'Tábano', 'Agrotes', 'Campo', 'EN_JORNADA', $5)
    `, [reportId, tabanoUser.id, tabanoUser.name, DATES.concurrency, new Date().toISOString()]);
    await pool.query(`
      INSERT INTO report_details (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, hours, novelty, observation, attendance)
      VALUES ($1, 0, '123', 'Trabajador E2E Uno', 'desmache', 'Lote 1', 0, 'Hectárea', NULL, 'NINGUNA', '', 'PRESENTE')
    `, [reportId]);

    await loginAs(page, TABANO_CREDS);
    await page.locator("#home-cierre").click();
    const activeCard1 = page.locator("#planning-rows .job-card").filter({ hasText: "12/06/2098" });
    await activeCard1.getByRole("button", { name: "Continuar jornada" }).click();
    await expect(page.locator("#cie-title")).toHaveText("CIERRE");

    // Abrir segunda pestaña compartiendo sesión antes de que la primera guarde
    const page2 = await context.newPage();
    await page2.goto("/");
    await expect(page2.locator("#home-view")).toBeVisible();
    await page2.locator("#home-cierre").click();
    const activeCard2 = page2.locator("#planning-rows .job-card").filter({ hasText: "12/06/2098" });
    await activeCard2.getByRole("button", { name: "Continuar jornada" }).click();
    await expect(page2.locator("#cie-title")).toHaveText("CIERRE");

    // Validar rechazo de > 9 horas en UI
    const box1 = page.locator("#cierre-list .cierre-worker-box").first();
    await box1.locator('[data-cie-field="quantity"]').fill("3");
    await box1.locator('[data-cie-field="hours"]').fill("9.5");
    await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
    await expect(page.locator("#toast")).toContainText(/no pueden superar 9 horas diarias/i);

    // Guardar avance válido en pestaña 1
    await box1.locator('[data-cie-field="hours"]').fill("6");
    await page.locator("#save-cierre-progress").click();
    await expect(page.locator("#toast")).toContainText("Avance guardado");

    // Pestaña 2 intenta guardar con updatedAt obsoleto -> conflicto
    const box2 = page2.locator("#cierre-list .cierre-worker-box").first();
    await box2.locator('[data-cie-field="quantity"]').fill("4");
    await box2.locator('[data-cie-field="hours"]').fill("7");
    await page2.locator("#save-cierre-progress").click();
    await expect(page2.locator("#toast")).toContainText(/modificado en otro dispositivo/i);
    await page2.close();
  });

  test("aplica tope de 7 horas diarias en jornadas de miércoles en Cierre", async ({ page }) => {
    const reportId = "e2e-cierre-wednesday-7h";
    const tabanoRes = await pool.query("SELECT id, name FROM users WHERE LOWER(username) = LOWER($1)", [TABANO_CREDS.username]);
    const tabanoUser = tabanoRes.rows[0];
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, company, section, status, updated_at)
      VALUES ($1, $2, $3, 'Campo', $4, 'Tábano', 'Agrotes', 'Campo', 'EN_JORNADA', $5)
    `, [reportId, tabanoUser.id, tabanoUser.name, DATES.wednesday, new Date().toISOString()]);
    await pool.query(`
      INSERT INTO report_details (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, hours, novelty, observation, attendance)
      VALUES ($1, 0, '123', 'Trabajador E2E Uno', 'desmache', 'Lote 1', 0, 'Hectárea', NULL, 'NINGUNA', '', 'PRESENTE')
    `, [reportId]);

    await loginAs(page, TABANO_CREDS);
    await page.locator("#home-cierre").click();
    const wedCard = page.locator("#planning-rows .job-card").filter({ hasText: "11/06/2098" });
    await wedCard.getByRole("button", { name: "Continuar jornada" }).click();
    await expect(page.locator("#cie-title")).toHaveText("CIERRE");

    const box = page.locator("#cierre-list .cierre-worker-box").first();
    await expect(box).toContainText("Horas (máx. 7)");
    await box.locator('[data-cie-field="quantity"]').fill("2");
    await box.locator('[data-cie-field="hours"]').fill("7.5");
    await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
    await expect(page.locator("#toast")).toContainText(/no pueden superar 7 horas diarias/i);

    await box.locator('[data-cie-field="hours"]').fill("7");
    await page.locator("#save-cierre-progress").click();
    await expect(page.locator("#toast")).toContainText("Avance guardado");
  });

  test("Cierre rechaza horas en 0 al enviar y horas acumuladas por trabajador sobre el tope diario", async ({ page }) => {
    const reportId = "e2e-cierre-accumulated-hours";
    const tabanoRes = await pool.query("SELECT id, name FROM users WHERE LOWER(username) = LOWER($1)", [TABANO_CREDS.username]);
    const tabanoUser = tabanoRes.rows[0];
    // 2098-06-11 es miércoles (tope 7 h)
    await pool.query("DELETE FROM reports WHERE id = $1 OR (farm = 'Tábano' AND date = '2098-06-18' AND coordinator_type = 'Campo')", [reportId]);
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, company, section, status, updated_at)
      VALUES ($1, $2, $3, 'Campo', '2098-06-18', 'Tábano', 'Agrotes', 'Campo', 'EN_JORNADA', $4)
    `, [reportId, tabanoUser.id, tabanoUser.name, new Date().toISOString()]);
    await pool.query(`
      INSERT INTO report_details (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, hours, novelty, observation, attendance)
      VALUES
        ($1, 0, '123', 'Trabajador E2E Uno', 'desmache', 'Lote 1', 0, 'Hectárea', NULL, 'NINGUNA', '', 'PRESENTE'),
        ($1, 1, '123', 'Trabajador E2E Uno', 'desmache', 'Lote 2', 0, 'Hectárea', NULL, 'NINGUNA', '', 'PRESENTE')
    `, [reportId]);

    try {
      await loginAs(page, TABANO_CREDS);
      await page.locator("#home-cierre").click();
      const card = page.locator("#planning-rows .job-card").filter({ hasText: "18/06/2098" });
      await card.getByRole("button", { name: "Continuar jornada" }).click();
      await expect(page.locator("#cie-title")).toHaveText("CIERRE");

      const lotEntries = page.locator("#cierre-list .cierre-lot-entry");
      await expect(lotEntries).toHaveCount(2);
      const lot1Qty = lotEntries.nth(0).locator('[data-cie-field="quantity"]');
      const lot1Hrs = lotEntries.nth(0).locator('[data-cie-field="hours"]');
      const lot2Qty = lotEntries.nth(1).locator('[data-cie-field="quantity"]');
      const lot2Hrs = lotEntries.nth(1).locator('[data-cie-field="hours"]');

      // 1) Todas las tareas presentes de un operario en 0 h: debe impedir abrir #send-dialog y enfocar el campo
      await lot1Qty.fill("2");
      await lot1Hrs.fill("0");
      await lot2Qty.fill("2");
      await lot2Hrs.fill("0");
      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeHidden();
      await expect(page.locator("#toast")).toContainText(/mayores a 0/i);
      await expect(lot1Hrs).toBeFocused();

      // 1b) Una tarea en 0 h y otra en 3 h (> 0): sí permite abrir #send-dialog y marca ambas como registradas
      await lot2Hrs.fill("3");
      await expect(page.locator("#cie-progress-count")).toContainText("2 de 2 tareas registradas");
      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeVisible();
      await page.locator("#cancel-send").click();

      // 2) Horas acumuladas 4 + 4 = 8 > 7 (miércoles): bloquea #save-cierre-progress y #send-report
      await lot1Hrs.fill("4");
      await lot2Hrs.fill("4");
      await page.locator("#save-cierre-progress").click();
      await expect(page.locator("#toast")).toContainText(/horas acumuladas.*7 horas diarias/i);
      await expect(lot2Hrs).toBeFocused();

      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeHidden();
      await expect(page.locator("#toast")).toContainText(/horas acumuladas.*7 horas diarias/i);
      await expect(lot2Hrs).toBeFocused();

      // 3) Suma válida 4 + 3 = 7: permite abrir el diálogo de envío
      await lot2Hrs.fill("3");
      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeVisible();
      await page.locator("#cancel-send").click();
    } finally {
      await pool.query("DELETE FROM reports WHERE id = $1", [reportId]);
    }
  });

  test("guarda prereparto sin conexión y sincroniza automáticamente al volver internet", async ({ context, page }) => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1", [tomorrowStr]);

    await loginAs(page, TABANO_CREDS);
    await page.locator("#home-prereparto").click();
    await expect(page.locator("#prereparto-panel")).toBeVisible();

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator("#offline-indicator")).toContainText(/Sin conexión/i);

    await page.locator("#pre-worker").selectOption("123");
    await page.locator("#pre-labor").selectOption("desmache");
    await page.locator("#pre-lote").fill("Lote Offline E2E");
    await page.getByRole("button", { name: /Siguiente/ }).click();

    await page.getByRole("button", { name: /Guardar asignación/ }).click();
    await expect(page.locator("#toast")).toContainText("Asignación guardada");
    await expect(page.locator("#offline-indicator")).toContainText(/pendiente/i);

    const syncPromise = page.waitForResponse((res) => (
      res.url().endsWith("/api/reports") && res.request().method() === "POST" && res.status() === 200
    ));
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await syncPromise;

    await page.locator('#main-nav [data-view="history"]').click();
    await expect(page.locator("#history-rows .job-card").first()).toBeVisible();
  });

  test("dictado por voz en Prereparto autocompleta y agrega tarjetas con 'siguiente'", async ({ page }) => {
    await page.addInitScript(() => {
      window.__e2eVoiceStopped = false;
      class MockSpeechRecognition {
        constructor() {
          this.lang = "es-CO";
          this.continuous = false;
          this.interimResults = false;
        }
        start() {
          setTimeout(() => {
            if (typeof this.onresult === "function") {
              this.onresult({
                resultIndex: 0,
                results: [{
                  isFinal: true,
                  0: { transcript: "Desmache código 123 lote 4 siguiente" }
                }]
              });
            }
          }, 50);
        }
        stop() {
          window.__e2eVoiceStopped = true;
          if (typeof this.onend === "function") this.onend();
        }
      }
      window.SpeechRecognition = MockSpeechRecognition;
      window.webkitSpeechRecognition = MockSpeechRecognition;
    });

    await loginAs(page, TABANO_CREDS);
    await page.locator("#home-prereparto").click();
    await expect(page.locator("#pre-voice-btn")).toBeVisible();

    await page.locator("#pre-voice-btn").click();
    const card = page.locator("#pre-list .accordion-card").filter({ hasText: "Desmache" });
    await expect(card).toContainText("Trabajador E2E Uno");
    await expect(card).toContainText("Lote 4");

    await page.locator('#main-nav [data-view="home"]').click();
    expect(await page.evaluate(() => window.__e2eVoiceStopped)).toBe(true);
  });

  test("pagina el historial cuando existen más de 60 reportes enviados", async ({ page }) => {
    const veneciaRes = await pool.query("SELECT id, name FROM users WHERE LOWER(username) = LOWER($1)", [VENECIA_CREDS.username]);
    const veneciaUser = veneciaRes.rows[0];
    const baseDate = new Date("2097-01-01T00:00:00Z");
    const ids = [];
    const dates = [];
    for (let i = 0; i < 62; i += 1) {
      const d = new Date(baseDate.getTime());
      d.setUTCDate(baseDate.getUTCDate() + i);
      ids.push(`e2e-hist-page-${i}`);
      dates.push(d.toISOString().slice(0, 10));
    }
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, company, section, status, updated_at)
      SELECT id, $1, $2, 'Campo', d, 'Venecia', 'Agrotes', 'Campo', 'ENVIADO', '2097-04-01T00:00:00.000Z'
      FROM UNNEST($3::text[], $4::text[]) AS t(id, d)
    `, [veneciaUser.id, veneciaUser.name, ids, dates]);

    await loginAs(page, VENECIA_CREDS);
    await page.locator('#main-nav [data-view="history"]').click();
    await expect(page.locator("#history-view")).toBeVisible();
    await expect(page.locator("#history-rows .job-card")).toHaveCount(60);
    await expect(page.locator("#history-load-more-wrap")).toBeVisible();

    await page.locator("#history-load-more").click();
    await expect(page.locator("#history-rows .job-card")).toHaveCount(62);
    await expect(page.locator("#history-load-more-wrap")).toBeHidden();
  });

  test("permite escribir y filtrar labor y operario en Prereparto con autocompletado y teclado", async ({ page }) => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1", [tomorrowStr]);

    try {
      await loginAs(page, TABANO_CREDS);
      await page.locator("#home-prereparto").click();
      await expect(page.locator("#prereparto-panel")).toBeVisible();

      const laborInput = page.locator("#pre-labor-input");
      const workerInput = page.locator("#pre-worker-input");
      const loteInput = page.locator("#pre-lote");

      await expect(laborInput).toHaveAttribute("placeholder", "Escribe código o nombre de labor, o selecciona...");

      // 1. Escribir código numérico exacto "17" -> Desmache queda primero sobre prefijos (ej. 170) y se selecciona con Enter
      await laborInput.fill("17");
      await expect(page.locator("#pre-labor-listbox")).toBeVisible();
      const firstMatch17 = page.locator("#pre-labor-listbox .pre-combobox-option").first();
      await expect(firstMatch17).toContainText("Desmache");
      await expect(firstMatch17).toContainText("Cód. 17 · Hectárea");
      await laborInput.press("Enter");
      await expect(page.locator("#pre-labor")).toHaveValue("desmache");
      await expect(laborInput).toHaveValue("17 — Desmache (Hectárea)");

      // 1b. Tolerancia a ceros a la izquierda ("017") resuelve igualmente a Desmache en primer lugar
      await laborInput.fill("017");
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option").first()).toContainText("Desmache");
      await laborInput.press("Enter");
      await expect(page.locator("#pre-labor")).toHaveValue("desmache");

      // 2. Escribir código numérico "20" + Enter -> selecciona Aplicación de fertilizante (y multi-token "20 bulto")
      await laborInput.fill("20 bulto");
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option")).toHaveCount(1);
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option").first()).toContainText("Aplicación de fertilizante");
      await laborInput.fill("20");
      await expect(page.locator("#pre-labor-listbox")).toBeVisible();
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option").first()).toContainText("Aplicación de fertilizante");
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option").first()).toContainText("Cód. 20 · Bulto");
      await laborInput.press("Enter");
      await expect(page.locator("#pre-labor")).toHaveValue("fertilizante");
      await expect(laborInput).toHaveValue("20 — Aplicación de fertilizante (Bulto)");

      // 3. Escribir código de operario y seleccionar con Enter
      await workerInput.fill("123");
      await expect(page.locator("#pre-worker-listbox .pre-combobox-option")).toHaveCount(1);
      await workerInput.press("Enter");
      await expect(page.locator("#pre-worker")).toHaveValue("123");
      await expect(workerInput).toHaveValue(/123 — Trabajador E2E Uno/);

      await loteInput.fill("Lote Combo 1");
      await page.getByRole("button", { name: /Siguiente/ }).click();

      const fertCard = page.locator("#pre-list .accordion-card").filter({ hasText: "Aplicación de fertilizante" });
      await expect(fertCard).toContainText("Cód. 20");
      await expect(fertCard).toContainText("Trabajador E2E Uno");
      await expect(fertCard).toContainText("Lote Combo 1");
      await expect(laborInput).toHaveValue("");
      await expect(workerInput).toHaveValue("");

      // 4. Escribir labor sin tildes y elegir de la lista filtrada
      await laborInput.fill("aplicacion fert");
      await expect(page.locator("#pre-labor-listbox")).toBeVisible();
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option")).toHaveCount(1);
      await page.locator("#pre-labor-listbox .pre-combobox-option").first().click();
      await expect(page.locator("#pre-labor")).toHaveValue("fertilizante");
      await expect(laborInput).toHaveValue(/20 — Aplicación de fertilizante/);

      // 5. Escribir código exacto "17" y nombre único de operario -> resolver automáticamente al pulsar Siguiente
      await laborInput.fill("17");
      await workerInput.fill("Trabajadora E2E Dos");
      await loteInput.fill("Lote Combo 2");
      await page.getByRole("button", { name: /Siguiente/ }).click();

      const desmacheCard = page.locator("#pre-list .accordion-card").filter({ hasText: "Desmache" });
      await expect(desmacheCard).toContainText("Cód. 17");
      await expect(desmacheCard).toContainText("Trabajadora E2E Dos");
      await expect(desmacheCard).toContainText("Lote Combo 2");

      // 6. Botón desplegable muestra toda la lista y botón limpiar vacía el campo
      await page.locator("#pre-labor-toggle").click();
      await expect(page.locator("#pre-labor-listbox")).toBeVisible();
      expect(await page.locator("#pre-labor-listbox .pre-combobox-option").count()).toBeGreaterThan(2);
      await page.locator("#pre-labor-listbox .pre-combobox-option").first().click();
      await expect(page.locator("#pre-labor-clear")).toBeVisible();
      await page.locator("#pre-labor-clear").click();
      await expect(laborInput).toHaveValue("");
      await expect(page.locator("#pre-labor")).toHaveValue("");

      // 7. Texto sin coincidencias muestra mensaje claro al intentar agregar
      await laborInput.fill("labor inexistente xyz");
      await expect(page.locator("#pre-labor-listbox .pre-combobox-empty")).toBeVisible();
      await page.getByRole("button", { name: /Siguiente/ }).click();
      await expect(page.locator("#toast")).toContainText("No se encontró esa labor en el catálogo");

      // 8. Guardar la asignación con las labores seleccionadas por código
      await page.locator("#pre-labor-clear").click();
      const savePromise = page.waitForResponse((res) => (
        res.url().endsWith("/api/reports") && res.request().method() === "POST" && res.status() === 200
      ));
      await page.getByRole("button", { name: /Guardar asignación/ }).click();
      await savePromise;
      await expect(page.locator("#toast")).toContainText("Asignación guardada");
    } finally {
      await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1", [tomorrowStr]);
    }
  });

  test("asigna Vacaciones (445) sin lote en Prereparto y cambia ausente en Reparto a Incapacidad (460) reasignando su labor productiva original", async ({ page }) => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    const formattedTomorrow = `${String(tomorrow.getDate()).padStart(2, "0")}/${String(tomorrow.getMonth() + 1).padStart(2, "0")}/${tomorrow.getFullYear()}`;
    const suplenteCode = "789";

    await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1", [tomorrowStr]);
    const workerRes = await pool.query(`
      INSERT INTO workers (farm, code, name)
      VALUES ('Tábano', $1, 'Operativo Suplente E2E')
      ON CONFLICT (farm, code) DO UPDATE SET name = EXCLUDED.name
      RETURNING id
    `, [suplenteCode]);
    const suplenteWorkerId = workerRes.rows[0].id;
    const tabanoUserRes = await pool.query("SELECT id FROM users WHERE LOWER(username) = LOWER($1)", [TABANO_CREDS.username]);
    await pool.query(
      "INSERT INTO coordinator_workers (user_id, worker_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [tabanoUserRes.rows[0].id, suplenteWorkerId]
    );

    try {
      await loginAs(page, TABANO_CREDS);
      await page.locator("#home-prereparto").click();
      await expect(page.locator("#prereparto-panel")).toBeVisible();

      const laborInput = page.locator("#pre-labor-input");
      const workerInput = page.locator("#pre-worker-input");
      const loteInput = page.locator("#pre-lote");

      // 1. Asignar 445 — Vacaciones por código SIN ingresar lote manual (autocompleta N/A y pre-marca Ausente)
      await laborInput.fill("445");
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option").first()).toContainText("Vacaciones");
      await expect(page.locator("#pre-labor-listbox .pre-combobox-option").first()).toContainText("Cód. 445 · Jornal");
      await laborInput.press("Enter");
      await expect(page.locator("#pre-labor")).toHaveValue("vacaciones");
      await expect(page.locator('label[for="pre-lote"]')).toHaveText("Lote (opcional)");

      await workerInput.fill("456");
      await workerInput.press("Enter");
      await page.getByRole("button", { name: /Siguiente/ }).click();

      const vacCard = page.locator("#pre-list .accordion-card").filter({ hasText: "Vacaciones" });
      await expect(vacCard).toContainText("Cód. 445");
      await expect(vacCard).toContainText("Trabajadora E2E Dos");
      await expect(vacCard).toContainText("N/A");
      await expect(vacCard).toContainText("Ausente (Permiso)");

      // 2. Asignar 17 — Desmache en Lote 04 al operario 123 y guardar Prereparto
      await laborInput.fill("17");
      await laborInput.press("Enter");
      await workerInput.fill("123");
      await workerInput.press("Enter");
      await loteInput.fill("Lote 04");
      await page.getByRole("button", { name: /Siguiente/ }).click();

      const saveDraftPromise = page.waitForResponse((res) => (
        res.url().endsWith("/api/reports") && res.request().method() === "POST" && res.status() === 200
      ));
      await page.getByRole("button", { name: /Guardar asignación/ }).click();
      await saveDraftPromise;
      await expect(page.locator("#home-view")).toBeVisible();

      // 3. Abrir Reparto: 456 ya viene pre-marcada AUSENTE en Vacaciones (445) sin botón reasignar
      await page.locator("#home-reparto").click();
      const planCard = page.locator("#planning-rows .job-card").filter({ hasText: formattedTomorrow });
      await planCard.getByRole("button", { name: /Confirmar asistencia|Iniciar jornada|Abrir/i }).click();
      await expect(page.locator("#reparto-panel")).toBeVisible();

      const vacRepCard = page.locator("#reparto-list .reparto-card").filter({ hasText: "Trabajadora E2E Dos" });
      await expect(vacRepCard).toHaveClass(/absent/);
      await expect(vacRepCard).toContainText("Vacaciones (Cód. 445)");
      await expect(vacRepCard.locator(".rep-novelty-select")).toHaveValue("PERMISO");
      await expect(vacRepCard.locator(".rep-absence-labor-input")).toHaveValue("445 — Vacaciones (Jornal)");
      await expect(vacRepCard.locator(".btn-reassign-full")).toHaveCount(0);

      // 4. Marcar operario 123 (Desmache en Lote 04) como AUSENTE y asignarle 460 — Incapacidad
      const worker123Card = page.locator("#reparto-list .reparto-card").filter({ hasText: "Trabajador E2E Uno · 123" });
      await worker123Card.locator('[data-rep-attendance="AUSENTE"]').click();
      const absInput = worker123Card.locator(".rep-absence-labor-input");
      await absInput.fill("460");
      await absInput.press("Enter");
      await expect(worker123Card).toContainText("Incap. x enfermedad gral > a 2 días (Cód. 460)");
      await expect(worker123Card.locator(".rep-novelty-select")).toHaveValue("INCAPACIDAD");

      // 5. Verificar que volver a Presente restaura automáticamente Desmache (Cód. 17)
      await worker123Card.locator('[data-rep-attendance="PRESENTE"]').click();
      await expect(worker123Card).toContainText("Desmache (Cód. 17)");

      // 6. Volver a Ausente -> 460 y Reasignar al suplente 789: el suplente hereda Desmache (Cód. 17) y Lote 04
      await worker123Card.locator('[data-rep-attendance="AUSENTE"]').click();
      await worker123Card.locator(".rep-absence-labor-input").fill("460");
      await worker123Card.locator(".rep-absence-labor-input").press("Enter");
      await expect(worker123Card).toContainText("Incap. x enfermedad gral > a 2 días (Cód. 460)");

      await worker123Card.locator(".btn-reassign-full").click();
      await expect(page.locator("#reassign-dialog")).toBeVisible();
      await expect(page.locator("#reassign-subtitle")).toContainText("Desmache");
      await expect(page.locator("#reassign-subtitle")).toContainText("Lote 04");
      await page.locator("#reassign-worker-select").selectOption(suplenteCode);
      await page.getByRole("button", { name: "Reasignar", exact: true }).click();

      const suplenteCard = page.locator("#reparto-list .reparto-card").filter({ hasText: "Operativo Suplente E2E · 789" });
      await expect(suplenteCard).toHaveClass(/present/);
      await expect(suplenteCard).toContainText("Desmache (Cód. 17)");
      await expect(suplenteCard).toContainText("Lote 04");
      await expect(worker123Card).toContainText("Incap. x enfermedad gral > a 2 días (Cód. 460)");

      // 7. Confirmar asistencia -> pasar a Cierre -> completar solo al suplente y cerrar jornada sin bloqueo por ausentes
      await page.getByRole("button", { name: "Confirmar asistencia" }).click();
      await expect(page.locator("#home-view")).toBeVisible();
      await page.locator("#home-cierre").click();
      const cierrePlanCard = page.locator("#planning-rows .job-card").filter({ hasText: formattedTomorrow });
      await cierrePlanCard.getByRole("button", { name: "Continuar jornada" }).click();
      await expect(page.locator("#cie-title")).toHaveText("CIERRE");

      // Expandir acordeón de Desmache si estuviera cerrado y diligenciar solo el suplente
      const desmacheAcc = page.locator("#cierre-list .accordion-card").filter({ hasText: "Desmache" });
      if (!(await desmacheAcc.locator(".accordion-body").evaluate((el) => el.classList.contains("open")))) {
        await desmacheAcc.locator(".accordion-head").click();
      }
      const suplenteBox = desmacheAcc.locator(".cierre-worker-box").filter({ hasText: "Operativo Suplente E2E" });
      await suplenteBox.locator('[data-cie-field="quantity"]').fill("3");
      await suplenteBox.locator('[data-cie-field="hours"]').fill("7");

      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeVisible();
      await page.locator("#confirm-send").click();
      await expect(page.locator("#toast")).toContainText("enviado a nómina");
    } finally {
      await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1", [tomorrowStr]);
      await pool.query("DELETE FROM workers WHERE farm = 'Tábano' AND code = $1", [suplenteCode]);
    }
  });

  test("coordinador Empacadora muestra Lote (opcional) desde el inicio y completa Prereparto, Reparto y Cierre sin escribir lote", async ({ page }) => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    const formattedTomorrow = `${String(tomorrow.getDate()).padStart(2, "0")}/${String(tomorrow.getMonth() + 1).padStart(2, "0")}/${tomorrow.getFullYear()}`;
    await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1 AND coordinator_type = 'Empacadora'", [tomorrowStr]);

    try {
      await loginAs(page, TABANO_EMP_CREDS);
      await page.locator("#home-prereparto").click();
      await expect(page.locator("#prereparto-panel")).toBeVisible();

      // Desde el inicio (sin elegir labor), Lote ya es opcional para Empacadora
      await expect(page.locator('label[for="pre-lote"]')).toHaveText("Lote (opcional)");
      await expect(page.locator("#pre-lote")).toHaveAttribute("placeholder", "Opcional (ej. Empacadora o Lote 04)");
      expect(await page.locator("#pre-lote").evaluate((el) => el.required)).toBe(false);

      // Agregar asignación de Empaque sin escribir lote
      await page.locator("#pre-labor").selectOption("empaque");
      await page.locator("#pre-worker").selectOption("123");
      await expect(page.locator("#pre-lote")).toHaveValue("");
      await page.getByRole("button", { name: /Siguiente/ }).click();

      const preCard = page.locator("#pre-list .accordion-card").filter({ hasText: "Empaque" });
      await expect(preCard).toContainText("Trabajador E2E Uno");
      await expect(preCard).toContainText("Sin lote");

      // Guardar Prereparto
      const saveDraftPromise = page.waitForResponse((res) => (
        res.url().endsWith("/api/reports") && res.request().method() === "POST" && res.status() === 200
      ));
      await page.getByRole("button", { name: /Guardar asignación/ }).click();
      const saveDraftRes = await saveDraftPromise;
      const savedDraftBody = await saveDraftRes.json();
      expect(savedDraftBody.report.details[0].location).toBe("");
      await expect(page.locator("#home-view")).toBeVisible();

      // Reparto: sin separador vacío "·", confirmar asistencia y pasar lista
      await page.locator("#home-reparto").click();
      const planCard = page.locator("#planning-rows .job-card").filter({ hasText: formattedTomorrow });
      await planCard.getByRole("button", { name: /Confirmar asistencia|Iniciar jornada|Abrir/i }).click();
      await expect(page.locator("#reparto-panel")).toBeVisible();

      const repCard = page.locator("#reparto-list .reparto-card").filter({ hasText: "Trabajador E2E Uno" });
      await expect(repCard.locator(".worker-sub")).toHaveText("Empaque");
      await repCard.locator('[data-rep-attendance="PRESENTE"]').click();
      await page.getByRole("button", { name: "Confirmar asistencia" }).click();
      await expect(page.locator("#home-view")).toBeVisible();

      // Cierre: muestra etiqueta discreta "Sin lote", permite completar rendimiento y cerrar
      await page.locator("#home-cierre").click();
      const cierreCard = page.locator("#planning-rows .job-card").filter({ hasText: formattedTomorrow });
      await cierreCard.getByRole("button", { name: "Continuar jornada" }).click();
      await expect(page.locator("#cie-title")).toHaveText("CIERRE");

      const cierreBox = page.locator("#cierre-list .cierre-worker-box").filter({ hasText: "Trabajador E2E Uno" });
      await expect(cierreBox.locator(".cierre-worker-location")).toHaveText("Sin lote");
      await cierreBox.locator('[data-cie-field="quantity"]').fill("15");
      await cierreBox.locator('[data-cie-field="hours"]').fill("7");

      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeVisible();
      await page.locator("#confirm-send").click();
      await expect(page.locator("#toast")).toContainText("enviado a nómina");

      const dbRes = await pool.query(`
        SELECT d.location, r.status
          FROM report_details d
          JOIN reports r ON r.id = d.report_id
         WHERE r.farm = 'Tábano' AND r.date = $1 AND r.coordinator_type = 'Empacadora'
      `, [tomorrowStr]);
      expect(dbRes.rows).toHaveLength(1);
      expect(dbRes.rows[0]).toEqual({ location: "", status: "ENVIADO" });
    } finally {
      await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1 AND coordinator_type = 'Empacadora'", [tomorrowStr]);
    }
  });

  test("Cierre permite 0 horas en una segunda labor cuando el operario registra horas > 0 en la primera y rechaza vacío o todo en 0", async ({ page }) => {
    const reportId = "e2e-cierre-multi-labor-zero-hours";
    const reportDate = "2098-06-16"; // Lunes -> tope 9 h
    const tabanoRes = await pool.query("SELECT id, name FROM users WHERE LOWER(username) = LOWER($1)", [TABANO_CREDS.username]);
    const tabanoUser = tabanoRes.rows[0];
    await pool.query(
      "DELETE FROM reports WHERE id = $1 OR (farm = 'Tábano' AND date = $2 AND coordinator_type = 'Campo')",
      [reportId, reportDate]
    );
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, company, section, status, updated_at)
      VALUES ($1, $2, $3, 'Campo', $4, 'Tábano', 'Agrotes', 'Campo', 'EN_JORNADA', $5)
    `, [reportId, tabanoUser.id, tabanoUser.name, reportDate, new Date().toISOString()]);
    await pool.query(`
      INSERT INTO report_details (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, hours, novelty, observation, attendance)
      VALUES
        ($1, 0, '123', 'Trabajador E2E Uno', 'desmache', 'Lote 1', 0, 'Hectárea', NULL, 'NINGUNA', '', 'PRESENTE'),
        ($1, 1, '123', 'Trabajador E2E Uno', 'fertilizante', 'Lote 2', 0, 'Bulto', NULL, 'NINGUNA', '', 'PRESENTE')
    `, [reportId]);

    try {
      await loginAs(page, TABANO_CREDS);
      await page.locator("#home-cierre").click();
      const card = page.locator("#planning-rows .job-card").filter({ hasText: "16/06/2098" });
      await card.getByRole("button", { name: "Continuar jornada" }).click();
      await expect(page.locator("#cie-title")).toHaveText("CIERRE");

      const desmacheAcc = page.locator("#cierre-list .accordion-card").filter({ hasText: "Desmache" });
      const fertAcc = page.locator("#cierre-list .accordion-card").filter({ hasText: "Aplicación de fertilizante" });
      await fertAcc.locator(".accordion-head").click();

      const desmacheBox = desmacheAcc.locator(".cierre-worker-box").first();
      const fertBox = fertAcc.locator(".cierre-worker-box").first();

      // 1. Completar ambas cantidades y 8 h en la primera, dejando la segunda vacía -> sigue pidiendo horas
      await desmacheBox.locator('[data-cie-field="quantity"]').fill("4");
      await desmacheBox.locator('[data-cie-field="hours"]').fill("8");
      await fertBox.locator('[data-cie-field="quantity"]').fill("10");
      await expect(page.locator("#cie-progress-count")).toContainText("1 de 2 tareas registradas");
      await expect(fertBox.locator("[data-cie-status-badge]")).toContainText("En progreso");

      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeHidden();
      await expect(page.locator("#toast")).toContainText("Completa las horas trabajadas de cada tarea antes de cerrar la jornada.");
      await expect(fertBox.locator('[data-cie-field="hours"]')).toBeFocused();

      // 2. Escribir 0 en la segunda labor (con 8 en la primera) -> marca 2 de 2 tareas registradas
      await fertBox.locator('[data-cie-field="hours"]').fill("0");
      await expect(fertBox.locator("[data-cie-status-badge]")).toContainText("Registrado");
      await expect(page.locator("#cie-progress-count")).toContainText("2 de 2 tareas registradas");

      // 2b. Cambiar la primera labor a 0 (ambas en 0) -> recalcula dinámicamente ambas insignias a "En progreso" y rechaza cierre
      await desmacheBox.locator('[data-cie-field="hours"]').fill("0");
      await expect(desmacheBox.locator("[data-cie-status-badge]")).toContainText("En progreso");
      await expect(fertBox.locator("[data-cie-status-badge]")).toContainText("En progreso");
      await expect(page.locator("#cie-progress-count")).toContainText("0 de 2 tareas registradas");
      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeHidden();
      await expect(page.locator("#toast")).toContainText(
        "Cada operario presente debe registrar horas mayores a 0 en al menos una labor antes de cerrar la jornada."
      );
      await expect(desmacheBox.locator('[data-cie-field="hours"]')).toBeFocused();

      // 2c. Restablecer 8 h en la primera labor -> recalcula dinámicamente ambas a "Registrado" (2 de 2)
      await desmacheBox.locator('[data-cie-field="hours"]').fill("8");
      await expect(desmacheBox.locator("[data-cie-status-badge]")).toContainText("Registrado");
      await expect(fertBox.locator("[data-cie-status-badge]")).toContainText("Registrado");
      await expect(page.locator("#cie-progress-count")).toContainText("2 de 2 tareas registradas");

      // 3. Guardar avance, recargar y confirmar que 0 se conserva como "0" (no vacío)
      await page.locator("#save-cierre-progress").click();
      await expect(page.locator("#toast")).toContainText("Avance guardado (2/2 tareas registradas)");

      await page.reload();
      await expect(page.locator("#app-shell")).toBeVisible();
      await page.locator("#home-cierre").click();
      await page.locator("#planning-rows .job-card").filter({ hasText: "16/06/2098" }).getByRole("button", { name: "Continuar jornada" }).click();
      await expect(page.locator("#cie-progress-count")).toContainText("2 de 2 tareas registradas");

      const fertAccReload = page.locator("#cierre-list .accordion-card").filter({ hasText: "Aplicación de fertilizante" });
      await fertAccReload.locator(".accordion-head").click();
      const fertBoxReload = fertAccReload.locator(".cierre-worker-box").first();
      await expect(fertBoxReload.locator('[data-cie-field="hours"]')).toHaveValue("0");
      await expect(fertBoxReload.locator("[data-cie-status-badge]")).toContainText("Registrado");

      // 4. Cerrar y enviar el reporte a nómina
      await page.getByRole("button", { name: "Finalizar y guardar cierre" }).click();
      await expect(page.locator("#send-dialog")).toBeVisible();
      await page.locator("#confirm-send").click();
      await expect(page.locator("#cie-status-pill")).toHaveText("Enviado a nómina");

      const dbRes = await pool.query(
        "SELECT labor_id, quantity, hours FROM report_details WHERE report_id = $1 ORDER BY position",
        [reportId]
      );
      expect(dbRes.rows).toEqual([
        { labor_id: "desmache", quantity: 4, hours: 8 },
        { labor_id: "fertilizante", quantity: 10, hours: 0 }
      ]);
    } finally {
      await pool.query("DELETE FROM reports WHERE id = $1", [reportId]);
    }
  });

  test("permite ingresar varios operarios a la vez por coma y chips en Prereparto y valida códigos inexistentes", async ({ page }) => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1", [tomorrowStr]);

    try {
      await loginAs(page, TABANO_CREDS);
      await page.locator("#home-prereparto").click();
      await expect(page.locator("#prereparto-panel")).toBeVisible();

      const laborInput = page.locator("#pre-labor-input");
      const workerInput = page.locator("#pre-worker-input");
      const chipsContainer = page.locator("#pre-worker-chips");
      const loteInput = page.locator("#pre-lote");

      await expect(workerInput).toHaveAttribute(
        "placeholder",
        "Escribe código o nombre (separa con coma para varios)..."
      );

      // 1. Seleccionar labor 17 — Desmache
      await laborInput.fill("17");
      await laborInput.press("Enter");
      await expect(page.locator("#pre-labor")).toHaveValue("desmache");

      // 2. Escribir varios códigos separados por coma ("123, 456") + Enter -> ambos pasan a chips
      await workerInput.fill("123, 456");
      await expect(chipsContainer.locator(".pre-worker-chip")).toHaveCount(1);
      await expect(chipsContainer.locator('.pre-worker-chip[data-worker-code="123"]')).toContainText("Trabajador E2E Uno");
      await expect(workerInput).toHaveValue("456");
      await workerInput.press("Enter");

      await expect(chipsContainer.locator(".pre-worker-chip")).toHaveCount(2);
      await expect(chipsContainer.locator('.pre-worker-chip[data-worker-code="456"]')).toContainText("Trabajadora E2E Dos");
      await expect(chipsContainer.locator(".pre-worker-chips-count")).toHaveText("2 seleccionados");
      await expect(page.locator("#pre-worker")).toHaveValue("__VOICE_MULTI__");
      await expect(workerInput).toHaveValue("");

      // 3. Quitar un chip con el botón × y volver a agregarlo desde la lista desplegable
      await chipsContainer.locator('button[data-remove-worker="456"]').click();
      await expect(chipsContainer.locator(".pre-worker-chip")).toHaveCount(1);
      await expect(page.locator("#pre-worker")).toHaveValue("123");

      await page.locator("#pre-worker-toggle").click();
      await expect(page.locator("#pre-worker-listbox")).toBeVisible();
      await expect(page.locator('#pre-worker-listbox .pre-combobox-option[data-value="123"]')).toHaveClass(/is-selected/);
      await page.locator('#pre-worker-listbox .pre-combobox-option[data-value="456"]').click();
      await expect(chipsContainer.locator(".pre-worker-chip")).toHaveCount(2);
      await expect(page.locator("#pre-worker")).toHaveValue("__VOICE_MULTI__");

      // 4. Manejo de error cuando un código no existe en el padrón: conserva los chips válidos y deja solo el inválido
      await workerInput.fill("9999");
      await loteInput.fill("Lote Multi 04");
      await page.getByRole("button", { name: /Siguiente/ }).click();
      await expect(page.locator("#toast")).toContainText('No se encontró el operario "9999" en el padrón.');
      await expect(chipsContainer.locator(".pre-worker-chip")).toHaveCount(2);
      await expect(workerInput).toHaveValue("9999");
      await expect(page.locator("#pre-list .accordion-card")).toHaveCount(0);

      // 5. Limpiar el texto inválido y pulsar Siguiente -> agrega ambos operarios bajo Desmache
      await workerInput.fill("");
      await page.getByRole("button", { name: /Siguiente/ }).click();

      await expect(page.locator("#toast")).toContainText("Asignados 2 operativos a Desmache");
      await expect(chipsContainer).toBeHidden();
      await expect(chipsContainer.locator(".pre-worker-chip")).toHaveCount(0);
      await expect(workerInput).toHaveValue("");

      const desmacheCard = page.locator("#pre-list .accordion-card").filter({ hasText: "Desmache" });
      await expect(desmacheCard).toHaveCount(1);
      await expect(desmacheCard.locator(".pre-worker-box")).toHaveCount(2);
      await expect(desmacheCard).toContainText("Trabajador E2E Uno");
      await expect(desmacheCard).toContainText("Trabajadora E2E Dos");
      await expect(desmacheCard).toContainText("Lote Multi 04");

      // 6. Guardar el borrador en el servidor
      const savePromise = page.waitForResponse((res) => (
        res.url().endsWith("/api/reports") && res.request().method() === "POST" && res.status() === 200
      ));
      await page.getByRole("button", { name: /Guardar asignación/ }).click();
      const saveRes = await savePromise;
      const savedBody = await saveRes.json();
      expect(savedBody.report.details).toHaveLength(2);
      expect(savedBody.report.details.map((d) => d.workerCode)).toEqual(["123", "456"]);
      await expect(page.locator("#toast")).toContainText("Asignación guardada");
    } finally {
      await pool.query("DELETE FROM reports WHERE farm = 'Tábano' AND date = $1", [tomorrowStr]);
    }
  });
});
