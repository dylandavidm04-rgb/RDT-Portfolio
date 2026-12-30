"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { FARMS: VALID_FARMS, LABORS, NOVELTY_LABOR_IDS } = require("../../assets/js/domain-catalog");
const { hashPassword } = require("../auth/passwords");
const { loadLaborRates } = require("../domain/labors");

function loadWorkers(options = {}, rootDir = path.resolve(__dirname, "../..")) {
  function validate(workers, farm) {
    if (!Array.isArray(workers) || workers.some((worker) => (
      !worker || typeof worker.code !== "string" || !worker.code.trim()
        || typeof worker.name !== "string" || !worker.name.trim()
    )) || new Set(workers.map((worker) => worker.code.trim())).size !== workers.length) {
      throw new Error(`El padrón de trabajadores de ${farm} tiene un formato inválido.`);
    }
    return workers.map((worker) => ({ code: worker.code.trim(), name: worker.name.trim() }));
  }

  let workerData;
  if (Array.isArray(options.workers)) {
    workerData = { "Tábano": options.workers };
  } else if (options.veneciaWorkers) {
    workerData = { "Tábano": [], Venecia: options.veneciaWorkers };
  } else {
    const explicitWorkersPath = options.workersPath || process.env.RDT_WORKERS_PATH;
    const workersPath = explicitWorkersPath || path.join(rootDir, "data", "workers.json");
    if (!fs.existsSync(workersPath)) {
      if (explicitWorkersPath) {
        throw new Error(`No se encontró el padrón de trabajadores (${workersPath}). Ejecuta npm run import:workers.`);
      }
      return new Map();
    }

    try {
      workerData = JSON.parse(fs.readFileSync(workersPath, "utf8").replace(/^\uFEFF/, ""));
    } catch (error) {
      throw new Error(`No se pudo leer el padrón de trabajadores (${workersPath}).`, { cause: error });
    }
  }
  if (Array.isArray(workerData)) workerData = { "Tábano": workerData };
  if (!workerData || typeof workerData !== "object" || Array.isArray(workerData)) {
    throw new Error("El archivo de padrones debe contener listas separadas por finca.");
  }
  const tabanoWorkers = workerData["Tábano"];
  const veneciaWorkers = workerData.Venecia || options.veneciaWorkers || [];
  const taiwanWorkers = options.taiwanWorkers ?? workerData.Taiwan ?? [];
  const gairaWorkers = options.gairaWorkers ?? workerData.Gaira ?? [];
  if (!Array.isArray(tabanoWorkers) || tabanoWorkers.length === 0) {
    throw new Error("El padrón importado de Tábano está vacío.");
  }
  const rosters = new Map([
    ["Tábano", validate(tabanoWorkers, "Tábano")],
    ["Taiwan", validate(taiwanWorkers, "Taiwan")],
    ["Venecia", validate(veneciaWorkers, "Venecia")]
  ]);
  if (Array.isArray(gairaWorkers) && gairaWorkers.length > 0) {
    rosters.set("Gaira", validate(gairaWorkers, "Gaira"));
  }
  return rosters;
}

const TEST_DEFAULT_PASSWORD = "PilotoRDT2026!";

function resolveSeedPassword(explicitValue, passwordEnv, options = {}) {
  const raw = explicitValue || process.env[passwordEnv];
  if (typeof raw === "string" && raw.trim()) return raw;
  const allowDefault = process.env.NODE_ENV === "test"
    || (options.allowDefaultPasswords === true && process.env.NODE_ENV !== "production");
  if (allowDefault) return TEST_DEFAULT_PASSWORD;
  const envHint = process.env.NODE_ENV === "production" ? " en producción" : "";
  throw new Error(`Configura ${passwordEnv} antes de iniciar${envHint}.`);
}

function defaultCoordinatorSeeds(options) {
  return [
    {
      id: "coordinator-taiwan",
      username: process.env.RDT_TAIWAN_USERNAME || "taiwan",
      name: "Coordinador Taiwan",
      farm: "Taiwan",
      type: "Campo",
      passwordEnv: "RDT_TAIWAN_PASSWORD",
      password: resolveSeedPassword(options.taiwanPassword, "RDT_TAIWAN_PASSWORD", options)
    },
    {
      id: "coordinator-tabano",
      username: process.env.RDT_TABANO_USERNAME || "tabano",
      name: "Coordinador Tábano",
      farm: "Tábano",
      type: "Campo",
      passwordEnv: "RDT_TABANO_PASSWORD",
      password: resolveSeedPassword(options.tabanoPassword, "RDT_TABANO_PASSWORD", options)
    },
    {
      id: "coordinator-venecia",
      username: process.env.RDT_VENECIA_USERNAME || "venecia",
      name: "Coordinador Venecia",
      farm: "Venecia",
      type: "Campo",
      passwordEnv: "RDT_VENECIA_PASSWORD",
      password: resolveSeedPassword(options.veneciaPassword, "RDT_VENECIA_PASSWORD", options)
    },
    {
      id: "coordinator-taiwan-empacadora",
      username: process.env.RDT_TAIWAN_EMPACADORA_USERNAME || "taiwan_empacadora",
      name: "Coordinador Empacadora Taiwan",
      farm: "Taiwan",
      type: "Empacadora",
      passwordEnv: "RDT_TAIWAN_EMPACADORA_PASSWORD",
      password: resolveSeedPassword(options.taiwanEmpacadoraPassword, "RDT_TAIWAN_EMPACADORA_PASSWORD", options)
    },
    {
      id: "coordinator-tabano-empacadora",
      username: process.env.RDT_TABANO_EMPACADORA_USERNAME || "tabano_empacadora",
      name: "Coordinador Empacadora Tábano",
      farm: "Tábano",
      type: "Empacadora",
      passwordEnv: "RDT_TABANO_EMPACADORA_PASSWORD",
      password: resolveSeedPassword(options.tabanoEmpacadoraPassword, "RDT_TABANO_EMPACADORA_PASSWORD", options)
    },
    {
      id: "coordinator-venecia-empacadora",
      username: process.env.RDT_VENECIA_EMPACADORA_USERNAME || "venecia_empacadora",
      name: "Coordinador Empacadora Venecia",
      farm: "Venecia",
      type: "Empacadora",
      passwordEnv: "RDT_VENECIA_EMPACADORA_PASSWORD",
      password: resolveSeedPassword(options.veneciaEmpacadoraPassword, "RDT_VENECIA_EMPACADORA_PASSWORD", options)
    }
  ];
}

function defaultFarmAdminSeeds(options) {
  return [
    {
      id: "admin-taiwan",
      username: process.env.RDT_ADMIN_TAIWAN_USERNAME || "admin_taiwan",
      name: "Administrativo Taiwan",
      farm: "Taiwan",
      passwordEnv: "RDT_ADMIN_TAIWAN_PASSWORD",
      explicitPassword: Boolean(options.adminTaiwanPassword || process.env.RDT_ADMIN_TAIWAN_PASSWORD),
      password: resolveSeedPassword(options.adminTaiwanPassword, "RDT_ADMIN_TAIWAN_PASSWORD", options)
    },
    {
      id: "admin-tabano",
      username: process.env.RDT_ADMIN_TABANO_USERNAME || "admin_tabano",
      name: "Administrativo Tábano",
      farm: "Tábano",
      passwordEnv: "RDT_ADMIN_TABANO_PASSWORD",
      explicitPassword: Boolean(options.adminTabanoPassword || process.env.RDT_ADMIN_TABANO_PASSWORD),
      password: resolveSeedPassword(options.adminTabanoPassword, "RDT_ADMIN_TABANO_PASSWORD", options)
    },
    {
      id: "admin-venecia",
      username: process.env.RDT_ADMIN_VENECIA_USERNAME || "admin_venecia",
      name: "Administrativo Venecia",
      farm: "Venecia",
      passwordEnv: "RDT_ADMIN_VENECIA_PASSWORD",
      explicitPassword: Boolean(options.adminVeneciaPassword || process.env.RDT_ADMIN_VENECIA_PASSWORD),
      password: resolveSeedPassword(options.adminVeneciaPassword, "RDT_ADMIN_VENECIA_PASSWORD", options)
    }
  ];
}

const LABOR_SEED_KEY = "seed_labors_v4";

async function syncLaborsCatalog(client, options = {}) {
  const { forceResync = false } = options;
  if (LABORS.length === 0) return { synced: 0 };
  const ratesMap = loadLaborRates(options);
  const existingLaborsRes = await client.query("SELECT 1 FROM labors WHERE farm IS NULL LIMIT 1");
  const conflictAction = (forceResync || existingLaborsRes.rowCount === 0)
    ? `DO UPDATE
      SET name = EXCLUDED.name, unit = EXCLUDED.unit, process = EXCLUDED.process,
          coordinator_type = EXCLUDED.coordinator_type,
          external_code = CASE WHEN EXCLUDED.external_code <> '' THEN EXCLUDED.external_code ELSE labors.external_code END,
          unit_value = CASE WHEN EXCLUDED.unit_value IS NOT NULL THEN EXCLUDED.unit_value ELSE labors.unit_value END,
          is_active = TRUE`
    : `DO UPDATE
      SET external_code = CASE WHEN labors.external_code = '' AND EXCLUDED.external_code <> '' THEN EXCLUDED.external_code ELSE labors.external_code END,
          unit_value = CASE WHEN labors.unit_value IS NULL AND EXCLUDED.unit_value IS NOT NULL THEN EXCLUDED.unit_value ELSE labors.unit_value END`;
  await client.query(`
    INSERT INTO labors (code, name, unit, process, coordinator_type, farm, is_active, external_code, unit_value)
    SELECT code, name, unit, process, coordinator_type, NULL, TRUE, external_code, unit_value
    FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::numeric[])
      AS t(code, name, unit, process, coordinator_type, external_code, unit_value)
    ON CONFLICT ((COALESCE(farm, '__GLOBAL__')), LOWER(code)) ${conflictAction}
  `, [
    LABORS.map((labor) => labor.id),
    LABORS.map((labor) => labor.name),
    LABORS.map((labor) => labor.unit),
    LABORS.map((labor) => labor.process),
    LABORS.map((labor) => labor.coordinatorType || null),
    LABORS.map((labor) => labor.sapCode || ""),
    LABORS.map((labor) => {
      const rate = ratesMap.has(labor.id) ? ratesMap.get(labor.id) : labor.unitValue;
      return Number.isFinite(rate) ? rate : null;
    })
  ]);
  await client.query("DELETE FROM labors WHERE farm IS NULL AND LOWER(code) = 'deschante'");
  await client.query(`
    UPDATE labors
       SET coordinator_type = 'Campo'
     WHERE (LOWER(code) = 'embolse' OR LOWER(TRIM(name)) = 'embolse')
       AND coordinator_type IS DISTINCT FROM 'Campo'
  `);
  if (Array.isArray(NOVELTY_LABOR_IDS) && NOVELTY_LABOR_IDS.length > 0) {
    await client.query(`
      UPDATE labors
         SET coordinator_type = NULL
       WHERE farm IS NULL
         AND LOWER(code) = ANY($1::text[])
         AND coordinator_type IS NOT NULL
    `, [NOVELTY_LABOR_IDS]);
  }
  await client.query(
    "INSERT INTO app_metadata (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [LABOR_SEED_KEY, new Date().toISOString()]
  );
  return { synced: LABORS.length };
}

async function seedInitialData(pool, options = {}) {
  const workers = options.workersMap || loadWorkers(options);
  const laborRatesMap = loadLaborRates(options);
  const coordinators = options.coordinators || defaultCoordinatorSeeds(options);
  if (process.env.NODE_ENV === "production") {
    const insecureCoordinator = coordinators.find((coordinator) => coordinator.password === TEST_DEFAULT_PASSWORD);
    if (insecureCoordinator) {
      const passwordVariable = insecureCoordinator.passwordEnv || {
        Taiwan: "RDT_TAIWAN_PASSWORD",
        "Tábano": "RDT_TABANO_PASSWORD",
        Venecia: "RDT_VENECIA_PASSWORD"
      }[insecureCoordinator.farm];
      throw new Error(`Configura ${passwordVariable} antes de iniciar en producción.`);
    }
  }

  const forceResyncSeed = process.env.RDT_SYNC_SEED_ON_START === "true";
  const seedClient = await pool.connect();
  try {
    await seedClient.query("BEGIN");
    const metaResult = await seedClient.query("SELECT key FROM app_metadata");
    const seededKeys = new Set((metaResult.rows || []).map((row) => row.key));

    const existingFarmsRes = await seedClient.query("SELECT name FROM farms");
    const existingFarms = new Set((existingFarmsRes.rows || []).map((row) => row.name));

    for (const [farm, roster] of workers) {
      const farmSeedKey = `seed_workers:${farm}`;
      if (!roster.length) continue;
      if (!existingFarms.has(farm)) continue;
      if (!forceResyncSeed && seededKeys.has(farmSeedKey)) continue;
      const existingFarmWorkers = await seedClient.query(
        "SELECT 1 FROM workers WHERE farm = $1 LIMIT 1",
        [farm]
      );
      if (forceResyncSeed || existingFarmWorkers.rowCount === 0) {
        await seedClient.query(`
          INSERT INTO workers (farm, code, name)
          SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[])
          ON CONFLICT (farm, code) DO UPDATE SET name = EXCLUDED.name
        `, [
          roster.map(() => farm),
          roster.map((worker) => worker.code),
          roster.map((worker) => worker.name)
        ]);
      }
      await seedClient.query(
        "INSERT INTO app_metadata (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
        [farmSeedKey, new Date().toISOString()]
      );
    }

    if (LABORS.length > 0 && (forceResyncSeed || !seededKeys.has(LABOR_SEED_KEY))) {
      await syncLaborsCatalog(seedClient, { forceResync: forceResyncSeed, laborRatesMap });
    }
    await seedClient.query("COMMIT");
  } catch (error) {
    await seedClient.query("ROLLBACK");
    throw error;
  } finally {
    seedClient.release();
  }

  for (const coordinator of coordinators) {
    if (!coordinator.password || coordinator.password.length < 12) {
      throw new Error(`La contraseña inicial de ${coordinator.username} debe tener al menos 12 caracteres.`);
    }
    const farms = coordinator.farms || [coordinator.farm];
    if (!farms.length || farms.some((farm) => !VALID_FARMS.includes(farm))) {
      throw new Error(`Las fincas autorizadas de ${coordinator.username} no son válidas.`);
    }
    const credentials = await hashPassword(coordinator.password);
    const insertedCoord = await pool.query(`
      INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
      VALUES ($1, $2, $3, $4, 'COORDINATOR', $5, $6, $7)
      ON CONFLICT DO NOTHING
      RETURNING id
    `, [
      coordinator.id, coordinator.username, coordinator.name, farms[0], coordinator.type || "Campo",
      credentials.salt, credentials.hash
    ]);
    const wasNewlyCreated = insertedCoord.rowCount === 1;
    const userResult = await pool.query(
      "SELECT id, username, role FROM users WHERE id = $1",
      [coordinator.id]
    );
    const savedCoordinator = userResult.rows[0];
    if (!savedCoordinator || savedCoordinator.role !== "COORDINATOR") {
      throw new Error(`No se pudo aprovisionar el coordinador ${coordinator.username}: el identificador o usuario ya está ocupado.`);
    }
    for (const farm of farms) {
      await pool.query(
        "INSERT INTO coordinator_farms (user_id, farm) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [coordinator.id, farm]
      );
      if (wasNewlyCreated || forceResyncSeed) {
        await pool.query(`
          INSERT INTO coordinator_workers (user_id, worker_id)
          SELECT $1, id FROM workers WHERE farm = $2
          ON CONFLICT DO NOTHING
        `, [coordinator.id, farm]);
      }
    }
  }

  const farmAdmins = options.farmAdmins ?? (
    Array.isArray(options.coordinators) && options.coordinators.length === 0 ? [] : defaultFarmAdminSeeds(options)
  );
  if (process.env.NODE_ENV === "production") {
    const insecureFarmAdmin = farmAdmins.find((admin) => admin.password === TEST_DEFAULT_PASSWORD);
    if (insecureFarmAdmin) {
      throw new Error(`Configura ${insecureFarmAdmin.passwordEnv || "RDT_ADMIN_*_PASSWORD"} antes de iniciar en producción.`);
    }
  }
  for (const farmAdmin of farmAdmins) {
    if (!farmAdmin.username || !/^[a-zA-Z0-9._-]{3,80}$/.test(farmAdmin.username)) {
      throw new Error(`El usuario de administrativo ${farmAdmin.username} no es válido.`);
    }
    if (!farmAdmin.password || farmAdmin.password.length < 12 || farmAdmin.password.length > 128) {
      throw new Error(`La contraseña inicial de ${farmAdmin.username} debe tener entre 12 y 128 caracteres.`);
    }
    if (!VALID_FARMS.includes(farmAdmin.farm)) {
      throw new Error(`La finca asignada a ${farmAdmin.username} no es válida.`);
    }
    const existingFarmAdminRes = await pool.query(
      "SELECT id, username, role, farm FROM users WHERE id = $1 OR (role = 'FARM_ADMIN' AND farm = $2)",
      [farmAdmin.id, farmAdmin.farm]
    );
    const existingById = existingFarmAdminRes.rows.find((row) => row.id === farmAdmin.id);
    const existingByFarm = existingFarmAdminRes.rows.find((row) => row.role === "FARM_ADMIN" && row.farm === farmAdmin.farm);
    if (existingByFarm && existingByFarm.id !== farmAdmin.id) {
      continue;
    }
    const credentials = await hashPassword(farmAdmin.password);
    if (farmAdmin.explicitPassword && forceResyncSeed) {
      await pool.query(`
        INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
        VALUES ($1, $2, $3, $4, 'FARM_ADMIN', NULL, $5, $6)
        ON CONFLICT (id) DO UPDATE SET
          username = EXCLUDED.username, name = EXCLUDED.name, farm = EXCLUDED.farm,
          role = 'FARM_ADMIN', coordinator_type = NULL,
          password_salt = EXCLUDED.password_salt, password_hash = EXCLUDED.password_hash
      `, [
        farmAdmin.id, farmAdmin.username, farmAdmin.name, farmAdmin.farm,
        credentials.salt, credentials.hash
      ]);
      await pool.query("DELETE FROM sessions WHERE user_id = $1", [farmAdmin.id]);
    } else if (!existingById && !existingByFarm) {
      await pool.query(`
        INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
        VALUES ($1, $2, $3, $4, 'FARM_ADMIN', NULL, $5, $6)
        ON CONFLICT DO NOTHING
      `, [
        farmAdmin.id, farmAdmin.username, farmAdmin.name, farmAdmin.farm,
        credentials.salt, credentials.hash
      ]);
    }
    const adminResult = await pool.query(
      "SELECT id, username, role, farm FROM users WHERE id = $1",
      [farmAdmin.id]
    );
    const savedAdmin = adminResult.rows[0];
    if (!savedAdmin || savedAdmin.role !== "FARM_ADMIN" || savedAdmin.farm !== farmAdmin.farm) {
      throw new Error(`No se pudo aprovisionar el administrativo ${farmAdmin.username}: el identificador o usuario ya está ocupado.`);
    }
  }

  const adminPassword = options.adminPassword ?? process.env.RDT_ADMIN_PASSWORD;
  if (adminPassword) {
    const adminUsername = options.adminUsername ?? process.env.RDT_ADMIN_USERNAME ?? "admin";
    if (typeof adminUsername !== "string" || !/^[a-zA-Z0-9._-]{3,80}$/.test(adminUsername)) {
      throw new Error("RDT_ADMIN_USERNAME debe tener de 3 a 80 caracteres alfanuméricos, punto, guion o guion bajo.");
    }
    if (typeof adminPassword !== "string" || adminPassword.length < 12 || adminPassword.length > 128) {
      throw new Error("RDT_ADMIN_PASSWORD debe tener entre 12 y 128 caracteres.");
    }
    const credentials = await hashPassword(adminPassword);
    if (forceResyncSeed) {
      await pool.query(`
        INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
        VALUES ('administrator', $1, 'Administrador', NULL, 'ADMIN', NULL, $2, $3)
        ON CONFLICT (id) DO UPDATE SET
          username = EXCLUDED.username, name = EXCLUDED.name, farm = NULL,
          role = 'ADMIN', coordinator_type = NULL,
          password_salt = EXCLUDED.password_salt, password_hash = EXCLUDED.password_hash
      `, [adminUsername, credentials.salt, credentials.hash]);
      await pool.query("DELETE FROM sessions WHERE user_id = 'administrator'");
    } else {
      await pool.query(`
        INSERT INTO users (id, username, name, farm, role, coordinator_type, password_salt, password_hash)
        VALUES ('administrator', $1, 'Administrador', NULL, 'ADMIN', NULL, $2, $3)
        ON CONFLICT (id) DO NOTHING
      `, [adminUsername, credentials.salt, credentials.hash]);
    }
  }
}

module.exports = {
  LABOR_SEED_KEY,
  loadLaborRates,
  loadWorkers,
  seedInitialData,
  syncLaborsCatalog
};
