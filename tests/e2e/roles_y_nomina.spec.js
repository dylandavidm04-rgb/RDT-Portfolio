"use strict";

const { test, expect } = require("@playwright/test");
const { Pool } = require("pg");
const { hashPassword } = require("../../src/auth/passwords");

const ADMIN_CREDS = {
  username: process.env.RDT_E2E_ADMIN_USERNAME || "admin",
  password: process.env.RDT_E2E_ADMIN_PASSWORD || "E2EAdminPass2026!"
};
const FARM_ADMIN_TABANO_CREDS = {
  username: process.env.RDT_E2E_ADMIN_TABANO_USERNAME || "admin_tabano",
  password: process.env.RDT_E2E_ADMIN_TABANO_PASSWORD || "E2EAdminTabano2026!"
};
const ALMACENISTA_CREDS = {
  username: "alm_e2e_tabano",
  password: "AlmacenistaE2E2026!"
};

const TEST_REPORT_ID = "rep-e2e-alm-1";
const TEST_REPORT_DATE = "2025-01-14";
const TEST_PERIOD_CODE = "2025011";
const TEST_WORKER_CODE = "E2E-ADM-99";

async function cleanupE2EPayrollArtifacts(pool) {
  await pool.query("DELETE FROM reports WHERE id = $1 OR (farm = 'Tábano' AND date = $2)", [TEST_REPORT_ID, TEST_REPORT_DATE]);
  await pool.query("DELETE FROM payroll_periods WHERE farm = 'Tábano' AND period_code = $1", [TEST_PERIOD_CODE]);
  await pool.query("DELETE FROM users WHERE role = 'ALMACENISTA' AND farm = 'Tábano'");
  await pool.query("DELETE FROM workers WHERE farm = 'Tábano' AND code = $1", [TEST_WORKER_CODE]);
  await pool.query("DELETE FROM labors WHERE farm = 'Tábano' AND LOWER(code) IN ('desmache', 'poda_e2e')");
  await pool.query("DELETE FROM farm_settings WHERE farm = 'Finca E2E'");
  await pool.query("DELETE FROM farms WHERE name = 'Finca E2E'");
}

async function loginAs(page, creds) {
  await page.goto("/");
  const loginForm = page.locator("#login-form");
  await loginForm.getByLabel("Usuario").fill(creds.username);
  await loginForm.getByLabel("Contraseña", { exact: true }).fill(creds.password);
  await loginForm.getByRole("button", { name: /Iniciar sesión/ }).click();
  await expect(page.locator("#app-shell")).toBeVisible();
}

test.describe("flujos de Administrador General, Administrativo de Finca y Almacenista", () => {
  test.describe.configure({ timeout: 120_000 });
  let pool;

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.RDT_E2E_DATABASE_URL });
    await cleanupE2EPayrollArtifacts(pool);

    const adminCreds = await hashPassword(ADMIN_CREDS.password);
    await pool.query(
      "UPDATE users SET password_salt = $1, password_hash = $2 WHERE LOWER(username) = LOWER($3) AND role = 'ADMIN'",
      [adminCreds.salt, adminCreds.hash, ADMIN_CREDS.username]
    );
    const faCreds = await hashPassword(FARM_ADMIN_TABANO_CREDS.password);
    await pool.query(
      "UPDATE users SET password_salt = $1, password_hash = $2 WHERE LOWER(username) = LOWER($3) AND role = 'FARM_ADMIN'",
      [faCreds.salt, faCreds.hash, FARM_ADMIN_TABANO_CREDS.username]
    );
  });

  test.afterAll(async () => {
    if (pool) {
      await cleanupE2EPayrollArtifacts(pool);
      await pool.end();
    }
  });

  test("Administrador General gestiona operativos y visualiza todas las fincas", async ({ page }) => {
    await loginAs(page, ADMIN_CREDS);
    await expect(page.locator("#admin-view")).toBeVisible();
    await expect(page.locator("#admin-title")).toHaveText("Administración General");
    await expect(page.locator("#admin-farm-filter")).toBeVisible();
    await expect(page.locator("#admin-tab-farm-admins")).toBeVisible();
    await expect(page.locator("#admin-tab-almacenistas")).toBeVisible();
    await expect(page.locator("#admin-tab-farms")).toBeVisible();

    await page.locator("#admin-tab-farms").click();
    await page.locator('[data-admin-create="farm"]').click();
    const farmForm = page.locator("#admin-farm-form");
    await expect(farmForm).toBeVisible();
    await farmForm.locator('[name="name"]').fill("Finca E2E");
    await farmForm.locator('[name="company"]').fill("Agrotes");
    await farmForm.locator('[name="externalCode"]').fill("099");
    await page.locator("#admin-farm-submit").click();

    const farmCard = page.locator("#admin-farms-list .admin-list-card").filter({ hasText: "Finca E2E" });
    await expect(farmCard).toBeVisible();
    await expect(page.locator('#admin-farm-filter option[value="Finca E2E"]')).toHaveCount(1);

    page.once("dialog", (dialog) => dialog.accept());
    await farmCard.locator('[data-admin-delete="farm"]').click();
    await expect(page.locator("#admin-farms-list .admin-list-card").filter({ hasText: "Finca E2E" })).toHaveCount(0);

    await page.locator('[data-admin-tab="workers"]').click();
    await page.locator('[data-admin-create="worker"]').click();
    const workerForm = page.locator('#admin-worker-form');
    await expect(workerForm).toBeVisible();
    await workerForm.locator('[name="farm"]').selectOption("Tábano");
    await workerForm.locator('[name="code"]').fill(TEST_WORKER_CODE);
    await workerForm.locator('[name="name"]').fill("Operativo E2E Admin");
    await workerForm.getByRole("button", { name: "Guardar" }).click();

    const workerCard = page.locator("#admin-workers-list .admin-list-card").filter({ hasText: TEST_WORKER_CODE });
    await expect(workerCard).toBeVisible();
    await expect(workerCard).toContainText("Operativo E2E Admin");

    page.once("dialog", (dialog) => dialog.accept());
    await workerCard.locator('[data-admin-delete="worker"]').click();
    await expect(page.locator("#admin-workers-list .admin-list-card").filter({ hasText: TEST_WORKER_CODE })).toHaveCount(0);

    // Verificar búsqueda unificada de labores en Administración por código, ceros a la izquierda y multi-token sin tildes
    await page.locator('[data-admin-tab="labors"]').click();
    const adminLaborSearch = page.locator('[data-admin-search="labors"]');
    await expect(adminLaborSearch).toHaveAttribute("placeholder", "Buscar por código, nombre, unidad o proceso...");

    await adminLaborSearch.fill("17");
    const firstAdminLabor17 = page.locator("#admin-labors-list .admin-list-card").first();
    await expect(firstAdminLabor17).toContainText("Desmache");
    await expect(firstAdminLabor17).toContainText("Cód. 17 · ID desmache · Hectárea");

    await adminLaborSearch.fill("017");
    await expect(page.locator("#admin-labors-list .admin-list-card").first()).toContainText("Desmache");

    await adminLaborSearch.fill("20 bulto");
    await expect(page.locator("#admin-labors-list .admin-list-card")).toHaveCount(1);
    await expect(page.locator("#admin-labors-list .admin-list-card").first()).toContainText("Aplicación de fertilizante");
    await expect(page.locator("#admin-labors-list .admin-list-card").first()).toContainText("Cód. 20");

    await adminLaborSearch.fill("aplicacion fert");
    await expect(page.locator("#admin-labors-list .admin-list-card").first()).toContainText("Aplicación de fertilizante");

    await adminLaborSearch.fill("0445");
    const adminVacCard = page.locator("#admin-labors-list .admin-list-card").first();
    await expect(adminVacCard).toContainText("Vacaciones");
    await expect(adminVacCard).toContainText("Cód. 445 · ID vacaciones · Jornal");
    await expect(adminVacCard).toContainText("Ambas secciones");

    await adminLaborSearch.fill("460 incap");
    await expect(page.locator("#admin-labors-list .admin-list-card").first()).toContainText("Incap. x enfermedad gral > a 2 días");
    await adminLaborSearch.fill("");

    // Verificar ver/ocultar contraseña al crear Administrativo y Coordinador
    for (const { tab, create, inputId } of [
      { tab: "#admin-tab-farm-admins", create: '[data-admin-create="farm-admin"]', inputId: "admin-farm-admin-password" },
      { tab: '[data-admin-tab="coordinators"]', create: '[data-admin-create="coordinator"]', inputId: "admin-coordinator-password" }
    ]) {
      await page.locator(tab).click();
      await page.locator(create).click();
      const pwInput = page.locator(`#${inputId}`);
      const toggleBtn = page.locator(`[data-password-toggle="${inputId}"]`);
      await expect(pwInput).toHaveAttribute("type", "password");
      await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
      await pwInput.fill("ClaveTemporal2026!");
      await toggleBtn.click();
      await expect(pwInput).toHaveAttribute("type", "text");
      await expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
      await expect(toggleBtn).toHaveAttribute("aria-label", "Ocultar contraseña");
      await toggleBtn.click();
      await expect(pwInput).toHaveAttribute("type", "password");
      await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
      await toggleBtn.click();
      await expect(pwInput).toHaveAttribute("type", "text");
      await page.locator("#admin-dialog [data-admin-close]").first().click();
      await page.locator(create).click();
      await expect(pwInput).toHaveAttribute("type", "password");
      await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
      await page.locator("#admin-dialog [data-admin-close]").first().click();
    }

    await page.locator("#logout-button").click();
    await expect(page.locator("#login-view")).toBeVisible();
  });

  test("Administrativo de Finca gestiona el Almacenista único y el Almacenista liquida nómina y consolidado", async ({ page }) => {
    // 1. Administrativo de Finca (Tábano) crea y edita su único Almacenista
    await loginAs(page, FARM_ADMIN_TABANO_CREDS);
    await expect(page.locator("#admin-view")).toBeVisible();
    await expect(page.locator("#admin-title")).toHaveText("Panel de Finca · Tábano");
    await expect(page.locator("#admin-farm-filter-wrap")).toBeHidden();
    await expect(page.locator("#admin-tab-farm-admins")).toBeHidden();
    await expect(page.locator("#admin-tab-almacenistas")).toBeVisible();

    await page.locator("#admin-tab-almacenistas").click();
    await expect(page.locator("#admin-almacenistas-status")).toContainText("Disponible");

    await page.locator('[data-admin-create="almacenista"]').click();
    const almForm = page.locator("#admin-almacenista-form");
    await expect(almForm).toBeVisible();
    await almForm.locator('[name="name"]').fill("Almacenista E2E Tábano");
    await almForm.locator('[name="username"]').fill(ALMACENISTA_CREDS.username);
    const almPasswordInput = almForm.locator('[name="password"]');
    const almPasswordToggle = page.locator('[data-password-toggle="admin-almacenista-password"]');
    await expect(almPasswordInput).toHaveAttribute("type", "password");
    await almPasswordInput.fill(ALMACENISTA_CREDS.password);
    await almPasswordToggle.click();
    await expect(almPasswordInput).toHaveAttribute("type", "text");
    await expect(almPasswordToggle).toHaveAttribute("aria-pressed", "true");
    await expect(almPasswordToggle).toHaveAttribute("aria-label", "Ocultar contraseña");
    await almPasswordToggle.click();
    await expect(almPasswordInput).toHaveAttribute("type", "password");
    await expect(almPasswordToggle).toHaveAttribute("aria-pressed", "false");
    await page.locator("#admin-almacenista-submit").click();

    const almCard = page.locator("#admin-almacenistas-list .admin-list-card").filter({ hasText: ALMACENISTA_CREDS.username });
    await expect(almCard).toBeVisible();
    await expect(page.locator("#admin-almacenistas-status")).toContainText(`@${ALMACENISTA_CREDS.username}`);

    // Verificar unicidad 1 por finca en el diálogo
    await page.locator('[data-admin-create="almacenista"]').click();
    await expect(page.locator("#admin-almacenista-submit")).toBeDisabled();
    await expect(almForm.locator(".admin-form-error")).toContainText("ya tiene un almacenista asignado");
    await page.locator('#admin-dialog [data-admin-close]').first().click();

    // Editar almacenista
    await almCard.locator('[data-admin-edit="almacenista"]').click();
    await almForm.locator('[name="name"]').fill("Almacenista E2E Tábano Editado");
    await page.locator("#admin-almacenista-submit").click();
    await expect(almCard).toContainText("Almacenista E2E Tábano Editado");

    await page.locator("#logout-button").click();
    await expect(page.locator("#login-view")).toBeVisible();

    // 2. Insertar un reporte ENVIADO de Tábano para que el Almacenista lo liquide
    await pool.query(`
      INSERT INTO reports (id, user_id, coordinator_name, coordinator_type, date, farm, company, section, status, updated_at)
      VALUES ($1, NULL, 'Coordinador Tábano', 'Campo', $2, 'Tábano', 'Agrotes', 'Campo', 'ENVIADO', $3)
    `, [TEST_REPORT_ID, TEST_REPORT_DATE, new Date().toISOString()]);
    await pool.query(`
      INSERT INTO report_details (report_id, position, worker_code, worker_name, labor_id, location, quantity, unit, hours, novelty, observation, attendance)
      VALUES ($1, 0, '123', 'Trabajador E2E Uno', 'desmache', 'Lote 1', 4, 'Hectárea', 8, 'NINGUNA', '', 'PRESENTE')
    `, [TEST_REPORT_ID]);

    // Verificar modal de detalle de reporte desde el Dashboard de FARM_ADMIN
    await loginAs(page, FARM_ADMIN_TABANO_CREDS);
    const dashRow = page.locator("#dash-recent-reports .dash-report-row").filter({ hasText: "14/01/2025" });
    await expect(dashRow).toBeVisible();
    await dashRow.locator(`[data-dash-view="${TEST_REPORT_ID}"]`).click();
    const adminReportDialog = page.locator("#admin-report-dialog").first();
    await expect(adminReportDialog).toBeVisible();
    await expect(adminReportDialog).toContainText("Trabajador E2E Uno");
    await expect(adminReportDialog).toContainText("8 h");
    await adminReportDialog.locator("[data-admin-close], button", { hasText: /Cerrar/ }).first().click();
    await expect(adminReportDialog).toBeHidden();
    await page.locator("#logout-button").click();
    await expect(page.locator("#login-view")).toBeVisible();

    // 3. Almacenista inicia sesión, configura tarifas, revisa el RDT y genera consolidado Excel
    await loginAs(page, ALMACENISTA_CREDS);
    await expect(page.locator("#payroll-view")).toBeVisible();
    await expect(page.locator("#payroll-title")).toHaveText("Almacenista · Tábano");

    // Configurar tarifa de labor (sin botón "Guardar finca" en Tarifas y Códigos)
    await page.locator('[data-payroll-tab="catalog"]').click();
    await expect(page.locator('[data-payroll-panel="catalog"]').getByRole("button", { name: "Guardar finca" })).toHaveCount(0);

    // Verificar búsqueda unificada en Tarifas y Códigos por código exacto, ceros a la izquierda y multi-token sin tildes
    const payrollCatalogSearch = page.locator("#payroll-catalog-search");
    await payrollCatalogSearch.fill("17");
    await expect(page.locator("#payroll-catalog-tbody tr").first()).toHaveAttribute("data-payroll-labor-row", "desmache");

    await payrollCatalogSearch.fill("017");
    await expect(page.locator("#payroll-catalog-tbody tr").first()).toHaveAttribute("data-payroll-labor-row", "desmache");

    await payrollCatalogSearch.fill("20 bulto");
    await expect(page.locator("#payroll-catalog-tbody tr")).toHaveCount(1);
    await expect(page.locator("#payroll-catalog-tbody tr").first()).toHaveAttribute("data-payroll-labor-row", "fertilizante");

    await payrollCatalogSearch.fill("aplicacion fert");
    await expect(page.locator("#payroll-catalog-tbody tr").first()).toHaveAttribute("data-payroll-labor-row", "fertilizante");

    await payrollCatalogSearch.fill("0445");
    const payrollVacRow = page.locator("#payroll-catalog-tbody tr").first();
    await expect(payrollVacRow).toHaveAttribute("data-payroll-labor-row", "vacaciones");
    await expect(payrollVacRow).toContainText("Ambas");

    await payrollCatalogSearch.fill("460 incap");
    await expect(page.locator("#payroll-catalog-tbody tr").first()).toHaveAttribute("data-payroll-labor-row", "incap-enfermedad-gral-mayor-2-dias");
    await payrollCatalogSearch.fill("");

    const desmacheRow = page.locator('[data-payroll-labor-row="desmache"]');
    await desmacheRow.locator('[data-labor-field="externalCode"]').fill("17");
    await desmacheRow.locator('[data-labor-field="unitValue"]').fill("2500");
    await desmacheRow.locator('[data-labor-field="surchargePct"]').fill("10");
    await desmacheRow.locator('[data-payroll-save-labor="desmache"]').click();
    await expect(page.locator("#toast")).toContainText("Tarifa y código guardados.");

    // Crear y eliminar labor desde Tarifas y Códigos (validando campos obligatorios, duplicados y modal de confirmación)
    await page.locator("#payroll-create-labor-btn").click();
    const laborDialog = page.locator("#payroll-labor-dialog");
    await expect(laborDialog).toBeVisible();
    await page.locator("#payroll-labor-submit").click();
    await expect(page.locator("#payroll-labor-error")).toContainText("obligatorio");

    await page.locator("#payroll-labor-code").fill("desmache");
    await page.locator("#payroll-labor-name").fill("Duplicada");
    await page.locator("#payroll-labor-unit").selectOption("Hora");
    await page.locator("#payroll-labor-section").selectOption("Campo");
    await page.locator("#payroll-labor-submit").click();
    await expect(page.locator("#payroll-labor-error")).toContainText("ya está registrado");

    await page.locator("#payroll-labor-code").fill("poda_e2e");
    await page.locator("#payroll-labor-name").fill("Poda E2E");
    await page.locator("#payroll-labor-unit").selectOption("Hora");
    await page.locator("#payroll-labor-section").selectOption("Campo");
    await page.locator("#payroll-labor-ext-code").fill("555");
    await page.locator("#payroll-labor-unit-value").fill("3200");
    await page.locator("#payroll-labor-surcharge").fill("15");
    await page.locator("#payroll-labor-submit").click();
    await expect(laborDialog).toBeHidden();
    await expect(page.locator("#toast")).toContainText("Labor creada");

    const customLaborRow = page.locator('[data-payroll-labor-row="poda_e2e"]');
    await expect(customLaborRow).toBeVisible();
    await expect(customLaborRow.locator('[data-labor-field="externalCode"]')).toHaveValue("555");
    await expect(customLaborRow.locator('[data-labor-field="unitValue"]')).toHaveValue("3200");

    // Editar labor desde el modal reutilizable manteniendo el filtro de búsqueda activo
    await payrollCatalogSearch.fill("poda_e2e");
    await customLaborRow.locator('[data-payroll-edit-labor="poda_e2e"]').click();
    await expect(laborDialog).toBeVisible();
    await expect(page.locator("#payroll-labor-dialog-step")).toHaveText("TARIFAS Y CÓDIGOS · EDITAR LABOR");
    await expect(page.locator("#payroll-labor-dialog-title")).toHaveText("Editar labor");
    await expect(page.locator("#payroll-labor-code")).toHaveValue("poda_e2e");
    await expect(page.locator("#payroll-labor-code")).toHaveAttribute("readonly", "");
    await expect(page.locator("#payroll-labor-submit")).toHaveText("Guardar cambios");

    await page.locator("#payroll-labor-name").fill("Poda E2E Editada");
    await page.locator("#payroll-labor-unit").selectOption("Jornal");
    await page.locator("#payroll-labor-section").selectOption("AMBAS");
    await page.locator("#payroll-labor-process").fill("Mantenimiento");
    await page.locator("#payroll-labor-ext-code").fill("556");
    await page.locator("#payroll-labor-unit-value").fill("4100");
    await page.locator("#payroll-labor-surcharge").fill("20");
    await page.locator("#payroll-labor-submit").click();
    await expect(laborDialog).toBeHidden();
    await expect(page.locator("#toast")).toContainText("Labor actualizada en el catálogo de la finca.");
    await expect(payrollCatalogSearch).toHaveValue("poda_e2e");

    await expect(customLaborRow).toContainText("Poda E2E Editada");
    await expect(customLaborRow).toContainText("poda_e2e · Ambas · Jornal · Mantenimiento");
    await expect(customLaborRow.locator('[data-labor-field="externalCode"]')).toHaveValue("556");
    await expect(customLaborRow.locator('[data-labor-field="unitValue"]')).toHaveValue("4100");
    await expect(customLaborRow.locator('[data-labor-field="surchargePct"]')).toHaveValue("20");
    await payrollCatalogSearch.fill("");

    // Modal de confirmación de eliminación: cancelar conserva, confirmar elimina
    await customLaborRow.locator('[data-payroll-delete-labor="poda_e2e"]').click();
    const deleteDialog = page.locator("#payroll-delete-labor-dialog");
    await expect(deleteDialog).toBeVisible();
    await expect(page.locator("#payroll-delete-labor-summary")).toContainText("Poda E2E Editada");
    await deleteDialog.locator("[data-payroll-delete-close]").last().click();
    await expect(deleteDialog).toBeHidden();
    await expect(customLaborRow).toBeVisible();

    await customLaborRow.locator('[data-payroll-delete-labor="poda_e2e"]').click();
    await expect(deleteDialog).toBeVisible();
    await page.locator("#payroll-delete-labor-confirm").click();
    await expect(deleteDialog).toBeHidden();
    await expect(page.locator('[data-payroll-labor-row="poda_e2e"]')).toHaveCount(0);

    // Revisar y ajustar reporte enviado (verificando filtro por número de semana)
    await page.locator('[data-payroll-tab="reports"]').click();
    await page.locator("#payroll-filter-year").selectOption("2025");
    await page.locator("#payroll-filter-week").selectOption("3");
    await expect(page.locator("#payroll-filter-start")).toHaveValue("2025-01-13");
    await expect(page.locator("#payroll-filter-end")).toHaveValue("2025-01-19");
    const reportCard = page.locator("#payroll-reports-list .admin-list-card").filter({ hasText: TEST_REPORT_DATE });
    await expect(reportCard).toBeVisible();
    await reportCard.locator(`[data-payroll-review="${TEST_REPORT_ID}"]`).click();

    const payrollDialog = page.locator("#payroll-report-dialog");
    await expect(payrollDialog).toBeVisible();
    await page.locator("#payroll-dialog-period-code").fill(TEST_PERIOD_CODE);
    await page.locator("#payroll-dialog-status").selectOption("REVISADO");
    const detailRow = page.locator("#payroll-dialog-details-tbody tr").first();
    await detailRow.locator('[data-field="quantity"]').fill("5");
    await detailRow.locator('[data-field="hours"]').fill("8");
    await payrollDialog.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(payrollDialog).toBeHidden();
    await expect(reportCard).toContainText("REVISADO");
    await expect(reportCard).toContainText(`Período: ${TEST_PERIOD_CODE}`);

    // Crear período, cerrarlo, previsualizar consolidado (desplegable + carga automática) y descargar Excel
    await page.locator('[data-payroll-tab="consolidated"]').click();
    const currentYearStr = String(new Date().getFullYear());
    await expect(page.locator("#payroll-period-year")).toHaveValue(currentYearStr);
    await expect(page.locator("#payroll-period-week")).toHaveValue("");

    // Selección por año y semana ISO autocompleta Fecha Inicio y Fecha Fin
    await page.locator("#payroll-period-year").selectOption("2026");
    await page.locator("#payroll-period-week").selectOption("3");
    await expect(page.locator("#payroll-period-start")).toHaveValue("2026-01-12");
    await expect(page.locator("#payroll-period-end")).toHaveValue("2026-01-18");

    // Cambiar el año con semana seleccionada recalcula el rango de la misma semana
    await page.locator("#payroll-period-year").selectOption("2025");
    await expect(page.locator("#payroll-period-week")).toHaveValue("3");
    await expect(page.locator("#payroll-period-start")).toHaveValue("2025-01-13");
    await expect(page.locator("#payroll-period-end")).toHaveValue("2025-01-19");

    // Modificar fechas manualmente limpia la selección de semana para permitir rango personalizado
    await page.locator("#payroll-period-code").fill(TEST_PERIOD_CODE);
    await page.locator("#payroll-period-start").fill("2025-01-01");
    await expect(page.locator("#payroll-period-week")).toHaveValue("");
    await page.locator("#payroll-period-end").fill("2025-01-31");
    await page.locator('#payroll-period-form button[type="submit"]').click();
    await expect(page.locator("#toast")).toContainText("Período creado.");
    await expect(page.locator("#payroll-periods-count")).toHaveText("1");
    await expect(page.locator("#payroll-period-year")).toHaveValue(currentYearStr);
    await expect(page.locator("#payroll-period-week")).toHaveValue("");

    const periodCard = page.locator("#payroll-periods-list .admin-list-card").filter({ hasText: TEST_PERIOD_CODE });
    await periodCard.locator("[data-period-close]").click();
    await expect(periodCard).toContainText("CERRADO");

    // Al seleccionar un período en el desplegable, sincroniza fechas y carga automáticamente la vista previa
    await page.locator("#payroll-consolidated-period").selectOption({ index: 1 });
    await expect(page.locator("#payroll-consolidated-start")).toHaveValue("2025-01-01");
    await expect(page.locator("#payroll-consolidated-end")).toHaveValue("2025-01-31");
    await expect(page.locator("#payroll-consolidated-start")).toBeDisabled();
    await expect(page.locator("#payroll-consolidated-end")).toBeDisabled();
    const preview = page.locator("#payroll-consolidated-preview");
    await expect(preview).toContainText(`Período ${TEST_PERIOD_CODE}`);
    await expect(preview).toContainText("CERRADO");
    await expect(preview).toContainText("Resumen por Trabajador");
    await expect(preview).toContainText("Trabajador E2E Uno");
    await expect(preview).toContainText(/13[.,]750/);
    await expect(preview).toContainText("Resumen por Labor");
    await expect(preview).toContainText("Desmache");
    await expect(periodCard).toHaveClass(/is-selected/);

    // Volver a rango libre habilita fechas y limpiar vista previa; luego abrir desde botón del período
    await page.locator("#payroll-consolidated-period").selectOption("");
    await expect(page.locator("#payroll-consolidated-start")).toBeEnabled();
    await expect(page.locator("#payroll-consolidated-end")).toBeEnabled();
    await periodCard.locator("[data-period-preview]").click();
    await expect(preview).toContainText("Trabajador E2E Uno");

    // Desplegable colapsable de períodos creados
    const periodsDropdown = page.locator("#payroll-periods-dropdown");
    await periodsDropdown.locator(".payroll-periods-summary").click();
    await expect(periodsDropdown).not.toHaveAttribute("open", "");
    await periodsDropdown.locator(".payroll-periods-summary").click();
    await expect(periodsDropdown).toHaveAttribute("open", "");

    const downloadPromise = page.waitForEvent("download");
    await page.locator("#payroll-consolidated-export-btn").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`Nomina_Tabano_${TEST_PERIOD_CODE}.xlsx`);
  });
});
