# Arquitectura técnica y modelo de datos — RDT Digital

Documento para desarrolladores y mantenedores. Complementa el [README](../../README.md) y la especificación de la API en [openapi.yaml](./openapi.yaml).

## 1. Visión general

- **Backend:** Node.js ≥ 24, servidor HTTP nativo (`node:http`), sin framework externo. Punto de entrada en [server.js](../../server.js) con arquitectura modular en `src/` (rutas HTTP, servicios, base de datos, autenticación y dominio).
- **Base de datos:** PostgreSQL ≥ 14 mediante `pg` (`Pool`) y helper transaccional [`withTransaction`](../../src/db/transaction.js).
- **Frontend:** HTML + CSS modular ([tokens.css](../../assets/css/tokens.css), [layout.css](../../assets/css/layout.css), [coordinator.css](../../assets/css/coordinator.css), [admin.css](../../assets/css/admin.css)) + ES Modules en `assets/js/`, con soporte offline mediante [service-worker.js](../../service-worker.js) y [offline-store.js](../../assets/js/offline-store.js).
- **Dominio compartido (UMD):** catálogo y reglas de lotes compartidos entre navegador y servidor en [domain-catalog.js](../../assets/js/domain-catalog.js) y [domain-lots.js](../../assets/js/domain-lots.js); validaciones de servidor en [validations.js](../../src/domain/validations.js).
- **Excel:** generación del libro corporativo diario de **10 hojas** (`RDT`, `Lista_Trabaja`, `Lista_Labores`, `Fincas`, `Archivo`, `Usuarios`, `BD`, `Analisis`, `Control Horas -- Areas`, `Detalle Labor`, individual o diario combinado `Campo + Empacadora`) y del libro consolidado de nómina por período en streaming (`RDT Consolidado`, `Nómina Trabajadores`, `Resumen Labores`, hasta 93 días) con `exceljs` en [excel-export.js](../../excel-export.js).
- **Automatización y pruebas:** Jest + Supertest (unit/API), `node --test` (integración PostgreSQL), Playwright (E2E) y script de flujo operativo [automate-rdt-flow.js](../../scripts/automate-rdt-flow.js).

```mermaid
flowchart LR
    Browser["Navegador<br/>index.html + assets/js (ESM) + service-worker.js"] -- "JSON + cookie rdt_session" --> Server["server.js + src/http/"]
    Server --> Routes["src/routes/ (auth, reports, payroll, admin/)"]
    Routes --> Services["src/services/ (farms, reports, labors, payroll, admin/)"]
    Services --> Domain["src/domain/ + assets/js/domain-*.js"]
    Services --> Excel["excel-export.js (exceljs)"]
    Services -- "pg Pool / withTransaction" --> PG[("PostgreSQL")]
    Boot["src/db/seed.js"] -- "lectura al arrancar" --> Workers[("data/workers.json")]
    Import["scripts/import-workers.ps1"] -- "Excel local → JSON" --> Workers
```

## 2. Estructura del repositorio

| Ruta | Contenido |
| --- | --- |
| `server.js` | Ensamblador del servidor HTTP (185 líneas), pool PG con `idleTimeoutMillis: 30s` / `statement_timeout: 15s`, `GET /healthz`, validación `Origin` + `Content-Type: application/json`, timeouts HTTP (`30s`/`15s`/`65s`), cierre limpio, manejadores fatales y export `{ createServer, initializeDatabase }` |
| `excel-export.js` | Construcción del libro corporativo de 10 hojas (`buildRdtWorkbook`, `buildDailyRdtWorkbook`), consolidado por período en streaming (`streamConsolidatedPayrollWorkbook`, `buildConsolidatedPayrollWorkbook`) y sanitización anti-fórmulas (`sanitizeExcelText`) |
| `src/auth/` | Hash `scrypt` (`passwords.js`) y sesiones `rdt_session` + rate limiting IPv6-safe con `TRUST_PROXY` (`sessions.js`) |
| `src/db/` | Esquema/migraciones idempotentes con FKs a `farms`, `NUMERIC(12, 4)` y trigger anti-solapamiento (`schema.js`), semillas (`seed.js`) y helper `withTransaction` (`transaction.js`) |
| `src/http/` | Helpers JSON/errores/anti-CSRF `Origin`+`Referer`+`Sec-Fetch-Site`/`Content-Type: application/json` (`helpers.js`) y servidor de estáticos asíncrono con `realpath` + streaming + CSP (`static.js`) |
| `src/domain/` | Reglas puras de reporte y validación de horas/asistencia (`validations.js`) y utilidades de labores (`labors.js`) |
| `src/routes/` | Rutas HTTP de `auth.js`, `reports.js`, `payroll.js` (`/api/payroll/*`) y subrutas `admin/` (`index.js`, `dashboard.js`, `farms.js`, `farm-admins.js`, `almacenistas.js`, `coordinators.js`, `workers.js`, `labors.js`) |
| `src/services/` | Lógica de negocio y consultas SQL (`farms.js`, `reports.js`, `labors.js`, `payroll.js` y servicios `admin/`) |
| `index.html`, `service-worker.js` | Shell HTML principal y caché offline (`rdt-app-shell-v11`, 37 activos) |
| `assets/css/` | Hojas modulares en orden de cascada (`tokens.css`, `layout.css`, `coordinator.css`, `admin.css`) |
| `assets/js/` | Cliente ES Modules (`main.js`, `api-client.js`, `combobox.js`, `report-controller.js`, `offline-store.js`, `voice-*`, `state.js`, `views/` incluyendo `payroll.js` y `views/admin/` incluyendo `farms.js` y `almacenistas.js`), además de `domain-catalog.js` y `domain-lots.js` |
| `data/workers.json` | Padrones iniciales por finca (datos personales, no versionado ni público) |
| `data/labor-rates.json` | Tarifas base iniciales por labor (`unitValue`, privadas y no versionadas) |
| `scripts/` | `import-workers.ps1`, `sync-labors-catalog.js`, `automate-rdt-flow.js` |
| `tests/` | `unit/` (`validations`, `excel-export`, `security`, `voice`, `offline-store`, `offline-sync`), `api/` (`reports-api`, `admin-api`, `farms-api`, `payroll-api`), `server.test.js` (10 pruebas) y `e2e/` (`flujo_principal.spec.js`, `flujos_avanzados.spec.js`, `roles_y_nomina.spec.js`) |
| `docs/` | Insumos de negocio y documentación técnica (`docs/Docs/`) |

## 3. Arranque del servidor

[`createServer()`](../../server.js) realiza, en orden:

1. Carga de los padrones (`loadWorkers` en [src/db/seed.js](../../src/db/seed.js)) desde `options.workers*`, `RDT_WORKERS_PATH` o `data/workers.json` y de las tarifas base opcionales (`loadLaborRates` en [src/domain/labors.js](../../src/domain/labors.js)) desde `options.laborRates*`, `RDT_LABOR_RATES_PATH` o `data/labor-rates.json` (si no se indicaron rutas explícitas y los archivos no existen, devuelven un `Map` vacío; si `workers.json` existe, valida que Tábano no esté vacío y sin códigos duplicados, y admite también `Venecia`, `Taiwan` y opcionalmente `Gaira`).
2. Creación del `Pool` de PostgreSQL (`RDT_DB_POOL_SIZE` por defecto `10` en `server.js` y predefinido en `20` en `.env.example`, `connectionTimeoutMillis: 5000`, `idleTimeoutMillis: 30000`, `statement_timeout: 15000`, con listener `pool.on("error")`) y verificación con `SELECT 1`.
3. `initializeDatabase` ([src/db/schema.js](../../src/db/schema.js)): crea o migra tablas, claves foráneas reales hacia `farms(name) ON UPDATE CASCADE`, columnas `NUMERIC(12, 4)`, defaults de timestamp ISO 8601 UTC, índices de rendimiento, `CHECK` constraints, clave foránea `reports.user_id` (`ON DELETE SET NULL`), trigger anti-solapamiento `rdt_payroll_periods_no_overlap_trg` y backfill de `external_code`/`unit_value` dentro de una transacción (idempotente).
4. `seedInitialData` ([src/db/seed.js](../../src/db/seed.js)): siembra padrones de trabajadores por finca y catálogo global de **316 labores** (`LABOR_SEED_KEY = "seed_labors_v3"`, re-sincronizable con `RDT_SYNC_SEED_ON_START=true`), aprovisiona coordinadores (`COORDINATOR`), administrativos de finca (`FARM_ADMIN`) y opcionalmente el Administrador general (`ADMIN`) si `RDT_ADMIN_PASSWORD` está definida. Las contraseñas deben tener **12–128 caracteres** y la clave de prueba `PilotoRDT2026!` **solo se admite en `NODE_ENV=test`** (en cualquier otro entorno las variables `RDT_*_PASSWORD` son obligatorias). Sobrescribir credenciales de `ADMIN`/`FARM_ADMIN` y revocar sus sesiones requiere `RDT_SYNC_SEED_ON_START=true`.
5. Registra el servicio de sesiones (`createSessionService`), el manejador estático asíncrono (`createStaticHandler`), el chequeo de salud `GET /healthz`, los guardas `validateOrigin` + `validateJsonContentType` y los timeouts HTTP (`requestTimeout: 30s`, `headersTimeout: 15s`, `keepAliveTimeout: 65s`); en ejecución directa escucha en `HOST:PORT` con cierre ordenado en `SIGINT`/`SIGTERM` (temporizador forzado de 5 s) y captura de `unhandledRejection`/`uncaughtException`.

## 4. Modelo de datos

*(Ver también la versión visual vectorial en [diagrama-er.md](./diagrama-er.md) y [diagrama-er-rdt.svg](./diagrama-er-rdt.svg)).*

```mermaid
erDiagram
    farms ||--o| farm_settings : "configura (ON UPDATE/DELETE CASCADE)"
    farms ||--o{ users : "asigna (ON UPDATE CASCADE)"
    farms ||--o{ coordinator_farms : "autoriza (ON UPDATE CASCADE)"
    farms ||--o{ workers : "agrupa (ON UPDATE CASCADE)"
    farms ||--o{ labors : "personaliza (ON UPDATE CASCADE)"
    farms ||--o{ reports : "registra (ON UPDATE CASCADE)"
    farms ||--o{ payroll_periods : "liquida (ON UPDATE CASCADE)"
    users ||--o{ sessions : "tiene (ON DELETE CASCADE)"
    users ||--o{ reports : "crea / revisa (ON DELETE SET NULL)"
    users ||--o{ payroll_periods : "crea (ON DELETE SET NULL)"
    users ||--o{ coordinator_farms : "autoriza (ON DELETE CASCADE)"
    users ||--o{ coordinator_workers : "asigna (ON DELETE CASCADE)"
    workers ||--o{ coordinator_workers : "pertenece (ON DELETE CASCADE)"
    reports ||--|{ report_details : "contiene (ON DELETE CASCADE)"

    farms {
        text name PK "único sin distinguir mayúsculas"
        text company
        text external_code "cód. SMSolucion"
        int document_code "default 19"
        boolean is_active
        text created_at
    }
    farm_settings {
        text farm PK
        text external_code
        int document_code "default 19"
        text updated_at
    }
    users {
        text id PK
        text username "único sin distinguir mayúsculas"
        text name
        text farm "nullable · FK a farms(name) ON UPDATE CASCADE"
        text role "COORDINATOR | FARM_ADMIN | ALMACENISTA | ADMIN"
        text coordinator_type "nullable · Campo | Empacadora"
        text password_salt
        text password_hash "scrypt, 64 bytes"
        text created_at
    }
    coordinator_farms {
        text user_id PK,FK
        text farm PK
    }
    workers {
        bigint id PK "identity"
        text farm "UNIQUE con code"
        text code
        text name
        text created_at
    }
    coordinator_workers {
        text user_id PK,FK
        bigint worker_id PK,FK
    }
    labors {
        bigint id PK "identity"
        text code
        text name
        text unit
        text process
        text coordinator_type "nullable · Campo | Empacadora"
        text farm "nullable · scope global o finca"
        boolean is_active "permite ocultar globales por finca"
        text external_code "código externo nómina"
        numeric unit_value "NUMERIC(12,4) nullable · tarifa base"
        numeric surcharge_pct "NUMERIC(12,4) nullable · % recargo base"
        text created_at
    }
    app_metadata {
        text key PK
        text value
    }
    sessions {
        text token_hash PK "SHA-256 del token"
        text user_id FK
        bigint expires_at "epoch ms"
        text created_at
    }
    payroll_periods {
        text id PK
        text farm "UNIQUE con period_code"
        text period_code
        text start_date "AAAA-MM-DD"
        text end_date "AAAA-MM-DD"
        text status "ABIERTO | CERRADO"
        text created_by FK "nullable"
        text created_at
        text closed_at "nullable"
    }
    reports {
        text id PK
        text user_id FK "nullable (ON DELETE SET NULL)"
        text coordinator_name
        text coordinator_type "Campo | Empacadora"
        text date "AAAA-MM-DD"
        text farm
        text company
        text section
        text status "BORRADOR | EN_JORNADA | ENVIADO"
        text period_code
        text payroll_status "PENDIENTE | REVISADO | LIQUIDADO"
        text payroll_reviewed_by FK "nullable (ON DELETE SET NULL)"
        text payroll_reviewed_at "nullable"
        text updated_at
    }
    report_details {
        bigint id PK "identity"
        text report_id FK
        int position "único con report_id"
        text worker_code
        text worker_name
        text labor_id
        text location "lotes separados por coma"
        double quantity "CHECK >= 0"
        text unit
        double hours "nullable"
        text novelty
        text observation
        text attendance "PENDIENTE | PRESENTE | AUSENTE"
        numeric unit_value "NUMERIC(12,4) nullable · tarifa aplicada"
        numeric surcharge_pct "NUMERIC(12,4) nullable · % recargo aplicado"
        text external_labor_code
    }
```

### Restricciones e índices

| Objeto | Detalle |
| --- | --- |
| `farms` | `PRIMARY KEY (name)` e índice único `farms_name_lower_idx` sobre `LOWER(name)` (siembra inicial: `Taiwan`, `Tábano`, `Venecia`); referenciada vía `FOREIGN KEY (farm) REFERENCES farms(name) ON UPDATE CASCADE` por `users`, `farm_settings` (también `ON DELETE CASCADE`), `coordinator_farms`, `workers`, `labors`, `reports` y `payroll_periods` |
| `farm_settings` | `PRIMARY KEY (farm)` + FK a `farms(name)`; sincronizado con `farms.external_code` y `farms.document_code` |
| `users` | `CHECK` de `role` (`COORDINATOR`, `FARM_ADMIN`, `ALMACENISTA`, `ADMIN`), `coordinator_type` (`Campo`, `Empacadora`), obligatoriedad de `farm` para `FARM_ADMIN`/`ALMACENISTA`, obligatoriedad de `coordinator_type` para `COORDINATOR` y `NULL` para otros roles; índice `users_role_farm_idx (role, farm)` |
| `users_username_lower_idx` | Índice único sobre `LOWER(username)` |
| `users_farm_admin_unique_farm_idx` | Índice único parcial sobre `(farm)` `WHERE role = 'FARM_ADMIN'` (relación 1:1 finca-administrativo) |
| `users_almacenista_unique_farm_idx` | Índice único parcial sobre `(farm)` `WHERE role = 'ALMACENISTA'` (relación 1:1 finca-almacenista) |
| `coordinator_farms` | `PRIMARY KEY (user_id, farm)` e índice `coordinator_farms_farm_idx (farm, user_id)` |
| `workers` | `UNIQUE (farm, code)` |
| `coordinator_workers` | `PRIMARY KEY (user_id, worker_id)` e índice `coordinator_workers_worker_idx (worker_id)` |
| `labors` | Índice único `labors_farm_code_lower_idx` sobre `((COALESCE(farm, '__GLOBAL__')), LOWER(code))`; `unit_value`/`surcharge_pct` en `NUMERIC(12, 4)` con `CHECK` (`unit_value >= 0`, `surcharge_pct` en `[0, 500]`) |
| `sessions` | Índices `sessions_expiry_idx (expires_at)` y `sessions_user_id_idx (user_id)` |
| `payroll_periods` | `UNIQUE (farm, period_code)`, `CHECK` de `status`, formato ISO `YYYY-MM-DD` y `start_date <= end_date`; trigger `rdt_payroll_periods_no_overlap_trg` (`ERRCODE '23P01'`) contra rangos solapados por finca; índices `payroll_periods_farm_dates_idx (farm, start_date DESC)` y `payroll_periods_farm_status_dates_idx (farm, status, start_date, end_date)` |
| `reports` | Constraint `reports_farm_date_type_key` = `UNIQUE (farm, date, coordinator_type, user_id)`; `CHECK` de formato ISO en `date`, `status` y `payroll_status` (`PENDIENTE`, `REVISADO`, `LIQUIDADO`); índices `reports_user_date_idx (user_id, date DESC)`, `reports_farm_date_updated_idx (farm, date DESC, updated_at DESC)`, `reports_farm_status_date_idx (farm, status, date DESC)`, `reports_user_status_date_idx (user_id, status, date DESC, updated_at DESC)` y parcial `reports_payroll_idx (farm, payroll_status, date DESC) WHERE status = 'ENVIADO'` |
| `report_details` | `UNIQUE (report_id, position)`; `CHECK` de `quantity >= 0`, `hours` en `[0, 24]`, `novelty`, `attendance` y tarifas `NUMERIC(12, 4)` (`unit_value >= 0`, `surcharge_pct` en `[0, 500]`); índices `report_details_labor_lower_idx (LOWER(labor_id))` y `report_details_worker_code_idx (worker_code)` |
| `CHECK` y defaults | El arranque normaliza defaults de timestamp a ISO 8601 UTC, elimina restricciones fijas heredadas de `farm` y garantiza todas las FKs, `CHECK` constraints, índices y trigger vigentes |

> [!NOTE]
> Fechas y marcas de tiempo se guardan como `TEXT` (ISO 8601).

## 5. Reglas de negocio

### 5.1 Fincas dinámicas, sociedades y padrones

El catálogo de fincas vive en la tabla `farms` (gestionable por `ADMIN` mediante `/api/admin/farms`), eliminando la restricción a un listado fijo. Al arrancar se siembran tres fincas base:

| Finca | Sociedad | Cód. externo | Padrón inicial |
| --- | --- | --- | --- |
| Tábano | Agrotes | `008` | Sí (`workers.json`) y editable en Admin |
| Venecia | Agrotes | `007` | Sí (`workers.json`) y editable en Admin |
| Taiwan | Agrogaira | *(configurable)* | Admitido en `workers.json` y editable en Admin (si el padrón está vacío, crear operativos y asignarlos a cuadrilla antes de reportar) |

Las nuevas fincas creadas desde Administración se integran automáticamente en el selector de fincas, validaciones de reportes, asignación de coordinadores, administrativos (`FARM_ADMIN`) y almacenistas (`ALMACENISTA`). No se permite eliminar una finca si tiene usuarios, operativos, reportes o períodos asociados.

### 5.2 Máquina de estados

```mermaid
stateDiagram-v2
    [*] --> BORRADOR: POST /api/reports
    BORRADOR --> EN_JORNADA: POST .../pass-list
    EN_JORNADA --> ENVIADO: POST .../send
    BORRADOR --> [*]: DELETE
    ENVIADO --> [*]: bloqueado
```

- Solo se permiten las transiciones `BORRADOR → EN_JORNADA → ENVIADO` (`assertStatusTransition`, error `409` en caso contrario).
- `POST /api/reports` exige que el estado coincida con el existente. En `EN_JORNADA`, verifica concurrencia optimista mediante `expectedUpdatedAt` (`409` si cambió en otra sesión), impide cambiar finca/fecha/sociedad o modificar asistencias ya confirmadas y rechaza tareas en `PENDIENTE`.
- `pass-list` exige al menos una tarea, ninguna asistencia `PENDIENTE`, divide tareas multilote en filas individuales (`expandDetailsByLot`, máx. 500 filas resultantes) y **reinicia** `quantity = 0` y `hours = NULL`.
- `send` serializa la operación por finca con `pg_advisory_xact_lock(hashtext(farm))`, bloquea con `409` si la fecha del reporte cae dentro de un período de nómina `CERRADO`, y exige tareas, ninguna asistencia `PENDIENTE` y horas (`> 0` y `<= getMaxDailyHours(date)`) en toda tarea `PRESENTE`.
- Un reporte `ENVIADO` es inmutable desde la aplicación; solo se puede eliminar un `BORRADOR`.
- `ADMIN` y `FARM_ADMIN` pueden reasignar un reporte en `BORRADOR` o `EN_JORNADA` a otro coordinador de la misma finca y sección mediante `POST /api/admin/reports/:id/reassign-coordinator` (actualiza `user_id`/`coordinator_name` y agrega automáticamente los operativos del reporte a la cuadrilla del coordinador destino).

### 5.3 Catálogo dinámico de labores y unidades

El catálogo base reside en [domain-catalog.js](../../assets/js/domain-catalog.js) (**316 labores**: `225` de `Campo` y `91` de `Empacadora`, `308` con `sapCode` y tarifa base `unitValue` precargados en 8 procesos) y se siembra en `labors` con `farm = NULL` (clave `seed_labors_v3`, resincronizable con `npm run sync:labors` o `RDT_SYNC_SEED_ON_START=true`). Las unidades válidas (`Hora, Jornal, Caja, Mata, Racimo, Bulto, Metro, Hectárea`) se validan tanto al crear/editar labores en Administración/Nómina como en cada reporte.

- Cada finca hereda el catálogo global y puede sobrescribir nombre/unidad/sección o crear labores propias (`farm IS NOT NULL`), o desactivar una labor global solo en su finca (`is_active = FALSE`).
- No se permite cambiar la unidad o sección de una labor mientras esté referenciada en un reporte `EN_JORNADA`.
- La labor `Embolse` (`embolse`) está restringida a la sección `Campo`.

### 5.4 Validaciones de `validateReport`

- `id`: `^[\w-]{1,80}$`. `date`: `AAAA-MM-DD` real.
- La finca debe estar dentro de `user.farms`; la sociedad debe corresponder exactamente a la finca (`403` / `400`).
- `section` ≤ 80 caracteres; `details` ≤ **500** líneas; fuera de `BORRADOR` debe haber al menos una.
- Límites de texto por línea: `workerCode` 20, `workerName` 120, `location` 250, `observation` 200.
- Lote `"Empacadora"` (`isEmpacadoraLocation`) permitido solo para coordinadores `Empacadora` y no mezclable con lotes de campo en una misma tarea.
- `quantity ≥ 0`, `hours ≥ 0` y tope diario `getMaxDailyHours(date)`: **9 horas** (`MAX_DAILY_HOURS = 9`) de lunes, martes, jueves, viernes, sábado y domingo, y **7 horas los miércoles** (`MAX_WEDNESDAY_HOURS = 7`), sumando todas las tareas del trabajador en el reporte.
- Novedad `AUSENCIA`/`INCAPACIDAD`/`PERMISO` ⇔ asistencia `AUSENTE`. Coherencia de asistencia entre todas las tareas de un mismo trabajador.
- En `BORRADOR` no se admite `PRESENTE`; en `EN_JORNADA`, un `AUSENTE` requiere `quantity = 0` y horas `0` o `NULL`.
- `enforceWorkerCodes`: siempre activo (`true`) en `POST /api/reports`; valida contra la cuadrilla asignada del coordinador y normaliza `workerName` desde el padrón autorizado del servidor.
- La exportación Excel admite **≤ 9 lotes** por tarea (`splitLots`) y genera el libro corporativo de **10 hojas** (`RDT_SHEET_NAMES`), con **50 filas manuales** preformateadas (`EXTRA_MANUAL_ROWS`), hoja `BD` de 48 columnas (9 bloques de lotes), `Control Horas -- Areas` agrupado por código de trabajador (`VLOOKUP`), separación de ausentes al final de `RDT` tras **5 filas de separación estilizadas** con el mismo diseño de tabla (`row.height = 13.5`, `D:F` combinado, bordes, relleno cian `FFCCFFFF` en `C`/`G`/`J`/`L`) y fórmulas `IF`/`IFERROR` seguras (`populateBlankTemplateRow`), umbral de validación en `AZ` (`> 10` Gaira / `> 20` otras) y sanitización de fórmulas (`sanitizeExcelText`).

### 5.5 Módulo de Nómina (`ALMACENISTA`)

- Cada finca admite un único usuario `ALMACENISTA` (`users_almacenista_unique_farm_idx`), gestionado por `ADMIN` o el `FARM_ADMIN` de esa finca.
- El almacenista opera únicamente sobre los reportes en estado `ENVIADO` de su finca (`src/services/payroll.js`), con estados de nómina `PENDIENTE → REVISADO → LIQUIDADO`.
- Al revisar un reporte (`PUT /api/payroll/reports/:id`), utiliza bloqueo transaccional `pg_advisory_xact_lock` + `FOR UPDATE`, permite ajustar cantidades, horas o novedades (revalidando horas diarias y asistencia con `assertWorkerHoursAndAttendance` + `assertCanSend`), asignar `periodCode` y definir por detalle `externalLaborCode`, `unitValue` y `surchargePct` (heredados del catálogo de tarifas de la finca si no se sobrescriben). Rechaza con `409` reportes en estado `LIQUIDADO` o cuya fecha pertenezca a un período `CERRADO`.
- `GET /api/payroll/reports/export-day?date=YYYY-MM-DD` genera el libro corporativo diario combinado `RDT_<Finca>_<YYYY-MM-DD>.xlsx` (`buildDailyRdtWorkbook`) unificando `Campo` y `Empacadora`; exige que **ambas secciones** estén en estado `ENVIADO` para esa finca y fecha (`409` si falta alguna, `404` si no hay reportes).
- El almacenista también puede crear labores personalizadas de su finca (`POST /api/payroll/labors`) y eliminar o desactivar labores del catálogo de su finca (`DELETE /api/payroll/labors/:code`, desactivando si es global o tiene reportes asociados y bloqueando si está en uso en `EN_JORNADA`).
- Los períodos de pago (`payroll_periods`) impiden rangos solapados en la misma finca (en servicio y vía trigger `23P01` → `409`) y transicionan entre `ABIERTO` y `CERRADO` mediante `PATCH /api/payroll/periods/:id` con `pg_advisory_xact_lock`. Al cerrarse, exige tarifa asignada en toda tarea `PRESENTE` (`409` si faltan tarifas), **congela** (`snapshot`) `unit_value`, `surcharge_pct` y `external_labor_code` en `report_details` y marca los reportes `ENVIADO` del rango como `LIQUIDADO`. Al reabrir (`CERRADO → ABIERTO`), los reportes `LIQUIDADO` del rango vuelven a `REVISADO`.
- `GET /api/payroll/consolidated/export` valida un rango máximo de **93 días** (`MAX_CONSOLIDATED_EXPORT_DAYS = 93`, `400` si se excede) y transmite `Nomina_<Finca>_<Periodo>.xlsx` mediante streaming (`streamConsolidatedPayrollWorkbook`) con 3 hojas: `RDT Consolidado`, `Nómina Trabajadores` y `Resumen Labores`.

## 6. Seguridad

| Aspecto | Implementación |
| --- | --- |
| Contraseñas | `scrypt` con sal aleatoria de 16 bytes; comparación con `timingSafeEqual` y verificación contra hash ficticio si el usuario no existe |
| Protección brute-force | Límite de intentos de login en memoria en doble nivel (`10` fallos en `15 min` por `IP + usuario` y `40` por `IP`, tope de 5,000 claves, claves JSON IPv6-safe, respuesta `429`) con soporte de `TRUST_PROXY` (`false`, `true` = 1 hop o entero positivo `N` hops, validando `X-Forwarded-For` con `net.isIP()`) en [sessions.js](../../src/auth/sessions.js). Un login exitoso limpia únicamente el contador `(IP, usuario)` sin reiniciar el límite global de la IP |
| Sesiones | Token aleatorio de 32 bytes; en PostgreSQL se guarda su SHA-256. Duración: 8 h; purga automática de vencidas al iniciar sesión |
| Cookie | `rdt_session`, `HttpOnly`, `SameSite=Strict`, `Secure` en producción, sobre TLS directo o detrás de proxy confiable con `X-Forwarded-Proto: https` |
| Autorización | `COORDINATOR` opera sobre sus `user_id` y `coordinator_farms`; `ALMACENISTA` opera `/api/payroll/*` solo sobre su finca; `FARM_ADMIN` queda restringido a su finca asignada (incluido su `ALMACENISTA`); `ADMIN` accede a todas las fincas y gestiona `farms` y `FARM_ADMIN` |
| CSRF y Content-Type | `validateOrigin` bloquea `Sec-Fetch-Site: cross-site` en cualquier método y exige `Origin` o `Referer` del mismo origen en toda solicitud mutante (`403`); `validateJsonContentType` exige `Content-Type: application/json` en toda mutación a `/api/*` (`415`) |
| Archivos estáticos | Servidor asíncrono con streaming en [static.js](../../src/http/static.js): lista blanca (`index.html`, `service-worker.js`, `assets/css/*.css`, `assets/js/**/*.js`, `assets/img/*.{avif,png,webp}`), bloqueo de traversal/segmentos ocultos y verificación `realpath` contra escapes por enlaces simbólicos |
| Cabeceras HTTP | `Content-Security-Policy` en `index.html` (incluye `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`), `Cache-Control: no-store` en API / `no-cache` en app shell, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` |
| Errores | Errores con `status` explícito (`httpError`) devuelven su mensaje controlado; errores 5xx devuelven mensaje genérico y se registran en consola |

> [!WARNING]
> La credencial de prueba (`PilotoRDT2026!`) solo se permite en `NODE_ENV=test`. En cualquier otro entorno el servidor rechaza iniciar sin contraseñas configuradas en variables de entorno.

## 7. Operación

### 7.1 Variables de entorno

Ver la tabla completa en el [README](../../README.md#producción). Las principales son `RDT_DATABASE_URL`, `HOST`, `PORT`, `NODE_ENV`, `RDT_DB_POOL_SIZE`, `RDT_SYNC_SEED_ON_START`, `RDT_WORKERS_PATH`, `TRUST_PROXY` y `RDT_*_PASSWORD`.

### 7.2 Padrones de trabajadores, catálogo y automatización

- `npm run import:workers` ejecuta [scripts/import-workers.ps1](../../scripts/import-workers.ps1), leyendo la hoja `Lista_Trabaja` de `docs/docsR/JUEVES 20 SEM 34 (1).xls` para generar `data/workers.json` fuera de la carpeta pública.
- `npm run sync:labors` ejecuta [scripts/sync-labors-catalog.js](../../scripts/sync-labors-catalog.js) para sincronizar las **316 labores** del catálogo global de `domain-catalog.js` (con códigos SAP y tarifas base `unitValue`) en PostgreSQL (acepta `--force`).
- `npm run automate:flow` ejecuta [scripts/automate-rdt-flow.js](../../scripts/automate-rdt-flow.js) en Playwright para diligenciar secuencialmente `Prereparto → Reparto → Cierre` contra un servidor en ejecución (`npm start`), con exclusividad y rotación de personal entre Campo y Empacadora.

### 7.3 Respaldos

- Respaldo PostgreSQL: `pg_dump -Fc`; restauración: `pg_restore --clean --if-exists` (validar primero en una base aparte).

### 7.4 Producción

- Definir `NODE_ENV=production` y contraseñas propias para todos los roles antes del primer arranque.
- Publicar detrás de proxy **HTTPS** (la cookie usa `Secure`) y restringir acceso directo al puerto Node.

## 8. Pruebas

| Comando | Alcance | Requiere |
| --- | --- | --- |
| `npm run test:unit` | 6 suites / 176 pruebas: `validations.test.js`, `excel-export.test.js`, `security.test.js`, `offline-store.test.js`, `offline-sync.test.js`, `voice.test.js` | Nada |
| `npm run test:api` | 4 suites / 27 pruebas: `reports-api.test.js`, `admin-api.test.js`, `farms-api.test.js`, `payroll-api.test.js` (Supertest; esquemas aislados por prueba) | `RDT_TEST_DATABASE_URL` |
| `npm run test:integration` | 10 pruebas: `/healthz`, esquema, semillas, atomicidad, estáticos/SW `v11`, Excel (`tests/server.test.js`) | `RDT_TEST_DATABASE_URL` |
| `npm test` | Ejecuta `test:unit`, `test:api` y `test:integration` (213 pruebas) | `RDT_TEST_DATABASE_URL` |
| `npm run test:e2e` | 3 suites / 16 pruebas en Playwright Chromium (`127.0.0.1:3100`, configurable con `RDT_E2E_PORT`): `flujo_principal.spec.js`, `flujos_avanzados.spec.js`, `roles_y_nomina.spec.js` | `RDT_E2E_DATABASE_URL` (base exclusiva) |

Las suites con `RDT_TEST_DATABASE_URL` crean y eliminan esquemas temporales aislados en cada ejecución; nunca deben apuntar a la base de producción. Con `CI=true`, tanto las suites API como `tests/server.test.js` exigen `RDT_TEST_DATABASE_URL` y fallan si no está definida.

## 9. Limitaciones conocidas

- Sin integración directa vía API con el software externo de nómina (la salida hacia nómina se entrega en los libros Excel `.xlsx` corporativos de 10 hojas diario `RDT` y consolidado por período `Nomina_<Finca>_<Periodo>.xlsx`).
- `scripts/import-workers.ps1` solo extrae automáticamente Tábano y Venecia desde el `.xls` histórico (requiere Microsoft Excel en Windows); para otras fincas o despliegues sin `data/workers.json`, los operativos se registran y asignan a las cuadrillas desde Administración.
- Los reportes en estado `ENVIADO` son inmutables para los coordinadores; únicamente el `ALMACENISTA` de la finca puede revisarlos y liquidarlos desde el módulo de Nómina mientras el período correspondiente permanezca `ABIERTO` (o tras reabrirlo).
