# Resumen del Proyecto — RDT Digital

**Fecha de corte:** 28 de diciembre de 2026  
**Proyecto:** `rdt-digital` v1.0.0 — Reportes Diarios de Trabajo y pre-liquidación de nómina para fincas agrícolas (semilla inicial: **Taiwan**, **Tábano** y **Venecia** — sociedades **Agrotes** y **Agrogaira**, extensible mediante catálogo dinámico de fincas).

---

## 1. ¿Qué es RDT Digital?

**RDT Digital** es una aplicación web (con soporte offline tipo PWA) diseñada para digitalizar la captura, seguimiento, control administrativo y exportación a Excel de los **Reportes Diarios de Trabajo (RDT)** agrícolas en fincas bananeras/agroindustriales.

Reemplaza el flujo manual en papel y hojas de cálculo por un ciclo operativo estructurado en tres etapas para coordinadores de **Campo** y **Empacadora**, complementado con un módulo de **Administración** (global y por finca) y un módulo de **Nómina** operado por el **Almacenista** de cada finca:

1. **Prereparto (`BORRADOR`)**: el día anterior, el coordinador programa la jornada asignando trabajadores, labores y lotes/secciones (de forma manual o mediante **dictado por voz**).
2. **Reparto / Pase de lista (`EN_JORNADA`)**: el día de la labor, se confirma la asistencia (`PRESENTE` / `AUSENTE` con novedad) antes de iniciar; al iniciar la jornada se expanden automáticamente las tareas multilote y se bloquea la asistencia, permitiendo reasignaciones o tareas adicionales.
3. **Cierre y envío (`ENVIADO`)**: se registran cantidades realizadas y horas trabajadas (respetando el tope diario de **9 horas**, o **7 horas los miércoles** por trabajador) y se cierra el reporte para nómina, quedando bloqueado para el coordinador y listo para revisión/liquidación y exportación a **Excel (`.xlsx`)**.
4. **Revisión y consolidación de Nómina (`PENDIENTE → REVISADO → LIQUIDADO`)**: el **Almacenista** de la finca revisa los RDT enviados, aplica códigos externos, tarifas y recargos, cierra períodos de pago y descarga libros consolidados de nómina.

---

## 2. Arquitectura y Stack Tecnológico

La aplicación funciona **sin frameworks externos ni bundlers**, priorizando simplicidad operativa y rendimiento:

- **Backend**: Node.js ≥ 24 con servidor HTTP nativo (`node:http`), arquitectura modular en `src/` (`server.js` actúa como ensamblador de 185 líneas, incluyendo `/healthz`, timeouts HTTP/SQL, validación de `Origin` y `Content-Type: application/json`, cierre ordenado y manejadores de errores fatales).
- **Base de datos**: PostgreSQL ≥ 14 mediante `pg` (`Pool` con `RDT_DB_POOL_SIZE` `10` por defecto en código y `20` en `.env.example`, `idleTimeoutMillis: 30s` y `statement_timeout: 15s`) y transacciones explícitas con `withTransaction`. Inicialización y migraciones idempotentes automáticas al arrancar, claves foráneas reales hacia `farms(name) ON UPDATE CASCADE`, columnas tarifarias `NUMERIC(12, 4)`, serialización `pg_advisory_xact_lock` y trigger anti-solapamiento de períodos de nómina.
- **Dominio compartido (UMD)**: `assets/js/domain-catalog.js` y `assets/js/domain-lots.js` son la fuente única de verdad para la semilla base de fincas, sociedades, **316 labores base** (`225` Campo y `91` Empacadora, `308` con código SAP; tarifas base `unitValue` cargadas en servidor desde `data/labor-rates.json` sin exponerse en código ni navegador), unidades, novedades, topes diarios de horas y expansión de lotes, consumidos por Node, navegador y exportación Excel (complementados en tiempo de ejecución por las fincas y labores dinámicas de PostgreSQL y sincronizables mediante `npm run sync:labors`).
- **Frontend**: HTML5 (`index.html`), CSS modular (`tokens.css`, `layout.css`, `coordinator.css`, `admin.css`) y **ES Modules nativos** en `assets/js/` con diseño Mobile-First tanto para Coordinadores como para Almacenista (`<= 760px`).
- **Offline / PWA**: `service-worker.js` (`rdt-app-shell-v11`) + `assets/js/offline-store.js` para caché local de sesión (limpiada al cerrar sesión), catálogos, reportes con `serverUpdatedAt` separado, cola de sincronización al recuperar conectividad y aislamiento encadenado de operaciones rechazadas (`failed_ops`) para no bloquear el resto de reportes.
- **Exportación Excel**: `excel-export.js` con `exceljs` para el libro corporativo diario de **10 hojas** (`RDT`, `Lista_Trabaja`, `Lista_Labores`, `Fincas`, `Archivo`, `Usuarios`, `BD`, `Analisis`, `Control Horas -- Areas`, `Detalle Labor`, con 50 filas manuales editables, 9 bloques de lotes en `BD`, agrupación por código de trabajador y ausentes separados tras **5 filas con el mismo diseño visual de tabla y fórmulas protegidas listas para edición manual**), la exportación diaria combinada de Campo + Empacadora y el libro consolidado por período en streaming (`RDT Consolidado`, `Nómina Trabajadores`, `Resumen Labores`, máx. 93 días), con sanitización anti-inyección de fórmulas.
- **Automatización operativa**: `scripts/automate-rdt-flow.js` (`npm run automate:flow`) en Playwright para ejecutar y poblar de forma configurable el ciclo completo `Prereparto → Reparto → Cierre`, respetando exclusividad de personal entre Campo y Empacadora.

---

## 3. ¿Qué se ha hecho en el proyecto?

### A. Núcleo Operativo y Flujo de Coordinadores
- **Máquina de estados estricta**: `BORRADOR → EN_JORNADA → ENVIADO`, con validación de transiciones, concurrencia optimista (`expectedUpdatedAt`) en jornadas activas, bloqueo `409` al enviar si la fecha pertenece a un período de nómina `CERRADO` y bloqueo definitivo tras el envío.
- **Soporte para dos secciones**: coordinadores de **Campo** y de **Empacadora**, con catálogos de labores filtrados por sección y reglas específicas (p. ej., ubicación `"Empacadora"` no mezclable con lotes de campo; labor `Embolse` restringida a Campo).
- **Validaciones de negocio centralizadas** (`src/domain/validations.js`):
  - Unicidad de reporte por `(farm, date, coordinator_type, user_id)`, permitiendo múltiples coordinadores de una misma finca y sección en una misma fecha.
  - Tope diario máximo de **9 horas** (**7 horas los miércoles**, `getMaxDailyHours`) por trabajador sumando todas sus tareas del día.
  - Coherencia entre asistencia (`PRESENTE`/`AUSENTE`/`PENDIENTE`) y novedades (`AUSENCIA`, `INCAPACIDAD`, `PERMISO`, `TARDE`).
  - Restricción estricta de cuadrilla asignada por coordinador (`enforceWorkerCodes: true`) con normalización del nombre del operativo desde el padrón autorizado del servidor.
  - Expansión automática de hasta **9 lotes** por tarea para compatibilidad con el formato RDT.
- **Combobox buscable y dictado por voz en Prereparto** (`assets/js/combobox.js`, `voice-parser.js` y `voice-controller.js`): escritura con autocompletado y filtrado insensible a mayúsculas/tildes para **Labor** y **Operario** (con navegación por teclado, lista desplegable y sincronización con `<select>`), complementado con reconocimiento de voz en navegadores compatibles.
- **Historial paginado**: carga siempre todos los `BORRADOR` y `EN_JORNADA` activos más ventanas paginadas del historial `ENVIADO`.

### B. Autenticación, Roles y Seguridad
- **Cuatro niveles de acceso** verificados en servidor:
  - `COORDINATOR`: opera únicamente sus reportes, su sección y sus fincas/cuadrillas autorizadas.
  - `ALMACENISTA`: responsable de nómina 1:1 por finca; revisa y liquida reportes `ENVIADO`, configura tarifas/códigos externos, administra períodos de pago y exporta consolidados de su finca.
  - `FARM_ADMIN`: administrativo 1:1 por finca (`admin_taiwan`, `admin_tabano`, `admin_venecia`), restringido a su finca (incluyendo la gestión del `ALMACENISTA` de su finca) y protegido contra edición de coordinadores multi-finca (`409`).
  - `ADMIN`: administrador global sobre todas las fincas y único facultado para gestionar **Fincas** y cuentas `FARM_ADMIN`.
- **Seguridad aplicada**:
  - Contraseñas con hash `scrypt` + sal aleatoria de 16 bytes y comparación segura (`timingSafeEqual`).
  - Sesiones con token de 32 bytes (almacenado como SHA-256 en PostgreSQL), duración de 8 horas, cookies `HttpOnly` + `SameSite=Strict` (+ `Secure` en producción, TLS directo o detrás de proxy HTTPS confiable) y revocación automática al cambiar contraseñas.
  - Protección contra fuerza bruta en login en doble nivel (`10` fallos en `15 min` por `IP + usuario` y `40` por `IP` → `429`, claves seguras para IPv6), con soporte de `TRUST_PROXY` (`false`, `true` o número exacto de saltos de proxy confiables).
  - Anti-CSRF estricto (`Sec-Fetch-Site: cross-site` bloqueado y `Origin`/`Referer` del mismo origen obligatorio en solicitudes mutantes), validación obligatoria `Content-Type: application/json` (`415`), servidor de estáticos asíncrono con verificación `realpath` contra symlinks/path traversal, `Content-Security-Policy` endurecida (`frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`), `X-Frame-Options: DENY` y `X-Content-Type-Options: nosniff`.
  - Exigencia de contraseñas propias (12–128 caracteres) en todo entorno distinto de `NODE_ENV=test` (la clave de prueba solo se habilita en `test`).

### C. Módulo de Administración, Fincas Dinámicas y Dashboard Analítico
- **CRUD completo** (backend en `src/routes/admin/` + `src/services/admin/` + `src/services/farms.js`, y frontend en `assets/js/views/admin/`):
  - **Fincas dinámicas** (solo `ADMIN` para crear/editar/eliminar): alta y configuración de nuevas fincas con su sociedad, código externo y código de documento, eliminando las restricciones fijas del esquema.
  - **Administrativos de finca** (`FARM_ADMIN`, relación 1:1 por finca, solo `ADMIN`).
  - **Almacenistas de nómina** (`ALMACENISTA`, relación 1:1 por finca, gestionables por `ADMIN` y `FARM_ADMIN`).
  - **Coordinadores** (fincas autorizadas, sección, cambio de contraseña, asignación de cuadrillas y eliminación segura preservando reportes históricos con `ON DELETE SET NULL`).
  - **Operativos / padrón** de trabajadores por finca.
  - **Catálogo dinámico de labores** (globales con posibilidad de personalización o desactivación por finca, protegiendo cambios de unidad/sección si hay jornadas activas).
- **Dashboard interactivo con gráficos SVG** (`assets/js/views/admin-dashboard.js`, `admin-charts.js` y `src/services/admin/dashboard.js`):
  - KPIs de trabajadores, coordinadores, labores, tasa de cierre y asistencia promedio.
  - Filtros por finca, estado, sección y ventana temporal (**7, 14 o 30 días**).
  - Gráficos SVG interactivos con tooltips: sparkline de asistencia, evolución diaria, dona de estados, top de labores y comparativo por finca o coordinador.
  - Listado de últimos reportes filtrables (hasta 200, por defecto 50) con vista de detalle (`GET /api/admin/reports/:id`), descarga directa a Excel y endpoint transaccional de reasignación de coordinador en reportes no enviados (`POST /api/admin/reports/:id/reassign-coordinator`).

### C2. Módulo de Nómina (Almacenista por Finca)
- Implementado en `src/routes/payroll.js`, `src/services/payroll.js` y `assets/js/views/payroll.js` (con interfaz Mobile-First `<= 760px` y modal ampliado de revisión `1360px`):
  - **Revisión y exportación diaria de RDT enviados**: vista agrupada por fecha indicando el cierre de `Campo` y `Empacadora`, exportación diaria combinada (`GET /api/payroll/reports/export-day?date=YYYY-MM-DD`, habilitada cuando ambas secciones están en `ENVIADO`), corrección controlada de cantidades/horas/novedades (con revalidación de topes diarios de horas y bloqueo sobre reportes `LIQUIDADO` o en períodos cerrados) y asignación de período de pago, código externo de labor, valor unitario y % de recargo (`PENDIENTE → REVISADO`).
  - **Tarifas, códigos y labores por finca**: configuración de código externo de finca (SMSolucion), código de documento (`farm_settings`), creación y eliminación/desactivación de labores propias de la finca (`POST /api/payroll/labors`, `DELETE /api/payroll/labors/:code`), y valores/recargos base por labor (`NUMERIC(12, 4)`).
  - **Períodos de pago y consolidados**: creación protegida contra solapamiento (con selectores de **Año y Semana ISO**), desplegable de períodos con vista previa automática (5 KPIs y tablas resumen por trabajador y labor), cierre (`ABIERTO → CERRADO`, exigiendo tarifa en todas las tareas presentes, congelando tarifas/códigos en `report_details` y marcando reportes como `LIQUIDADO`), reapertura (`CERRADO → ABIERTO`) y exportación en streaming del libro consolidado `Nomina_<Finca>_<Periodo>.xlsx` (máx. 93 días) con 3 hojas (`RDT Consolidado`, `Nómina Trabajadores` y `Resumen Labores`).

### D. Persistencia e Importación de Datos
- **Persistencia en PostgreSQL**: esquema relacional completo (`farms`, `farm_settings`, `users`, `sessions`, `coordinator_farms`, `workers`, `coordinator_workers`, `labors`, `app_metadata`, `payroll_periods`, `reports`, `report_details`) con migraciones idempotentes al arranque y respaldos mediante `pg_dump`.
- **Importación de padrones y sincronización de catálogo**: `scripts/import-workers.ps1` extrae los trabajadores activos de Tábano y Venecia desde `docs/docsR/JUEVES 20 SEM 34 (1).xls` hacia `data/workers.json`, y `scripts/sync-labors-catalog.js` (`npm run sync:labors`) sincroniza el catálogo global de **316 labores** (con códigos SAP y tarifas base `unitValue`) en PostgreSQL.

### E. Refactorización Arquitectónica Completa (5 Fases)
Se ejecutó un plan de refactorización en 5 fases transformando el monolito original en una base modular:
1. **Fase 1 (Dominio compartido)**: eliminación de copias duplicadas del catálogo de labores y lógica de lotes creando `domain-catalog.js` y `domain-lots.js`.
2. **Fase 2 (Modularización del backend)**: reducción de `server.js` (~2,430 → 133 líneas) separando `src/auth/`, `src/db/`, `src/http/`, `src/domain/`, `src/routes/` y `src/services/`.
3. **Fase 3 (Eliminación de tabla DOM legada)**: reemplazo de `#detail-rows` oculto por estado JS en memoria (`activeReport` en `assets/js/state.js`) y actualización de pruebas E2E.
4. **Fase 4 (Frontend a ES Modules)**: división del antiguo `app.js` (~4,770 líneas) en módulos cohesivos (`main.js`, `state.js`, `api-client.js`, `report-controller.js`, `voice-controller.js`, `utils.js` y vistas en `views/` y `views/admin/`).
5. **Fase 5 (Escalabilidad y limpieza)**: paginación de historial y división y purga del CSS en 4 hojas (`tokens.css`, `layout.css`, `coordinator.css`, `admin.css`).

### F. Exportación a Excel y Automatización
- **Excel RDT y Nómina (`excel-export.js`)**: genera tanto el libro corporativo diario `.xlsx` de **10 hojas** (`RDT`, `Lista_Trabaja`, `Lista_Labores`, `Fincas`, `Archivo`, `Usuarios`, `BD`, `Analisis`, `Control Horas -- Areas`, `Detalle Labor`, incluyendo el modo diario combinado `Campo + Empacadora` y protección contra inyección de fórmulas) como el libro consolidado por período en streaming (`RDT Consolidado`, `Nómina Trabajadores` y `Resumen Labores`, hasta 93 días).
- **Automatización de flujo (`scripts/automate-rdt-flow.js`)**: utilidad Playwright ejecutable con `npm run automate:flow` para recorrer automáticamente `Prereparto → Reparto → Cierre` con lotes múltiples, exclusividad de personal entre Campo y Empacadora, ausencias y reasignaciones configurables.

### G. Calidad, Pruebas Automatizadas y Documentación
- **Pirámide verificada de 229 pruebas automatizadas en 4 niveles**:
  - **Unitarias** (`npm run test:unit` — Jest, **6 suites / 176 pruebas**): validaciones de dominio (`validations.test.js`), exportación Excel de 10 hojas y consolidados (`excel-export.test.js`), seguridad HTTP/CSRF/estáticos/semillas (`security.test.js`), almacenamiento local (`offline-store.test.js`), sincronización offline (`offline-sync.test.js`) y parser de voz (`voice.test.js`).
  - **API** (`npm run test:api` — Jest + Supertest, **4 suites / 27 pruebas** en esquemas aislados): flujos de reportes, concurrencia y paginación (`reports-api.test.js`), aislamiento `ADMIN`/`FARM_ADMIN` (`admin-api.test.js`), fincas dinámicas (`farms-api.test.js`) y nómina/almacenista (`payroll-api.test.js`, con timeout explícito de `30 s` por caso).
  - **Integración PostgreSQL** (`npm run test:integration` — `node --test`, **10 pruebas**): esquema temporal aislado cubriendo `/healthz`, esquema, semillas, atomicidad, estáticos/SW `v11` y Excel (`tests/server.test.js`).
  - **End-to-End** (`npm run test:e2e` — Playwright Chromium, **3 suites / 16 pruebas**): flujo principal del coordinador (`tests/e2e/flujo_principal.spec.js`), flujos avanzados de Empacadora, multifinca, límite de miércoles, concurrencia, offline, voz, historial y combobox buscable en Prereparto (`tests/e2e/flujos_avanzados.spec.js`), y roles administrativos más nómina de almacenista (`tests/e2e/roles_y_nomina.spec.js`).
- **Documentación producida**: `README.md`, `docs/Docs/arquitectura-tecnica.md`, `docs/Docs/manual-usuario.md`, `docs/Docs/openapi.yaml`, `docs/Docs/diagrama-er.md`, `docs/Docs/diagrama-er-rdt.svg`, `docs/Docs/RESUMEN_PROYECTO.md` y `docs/Docs/RDT_Digital_Documentacion1.docx`.

---

## 4. Pendientes y Puntos Abiertos

- **Integración directa vía API con software de nómina externo**: la salida hacia el sistema contable/nómina se entrega actualmente en los archivos Excel `.xlsx` diarios de 10 hojas (`RDT`) y consolidados por período (`Nomina_<Finca>_<Periodo>.xlsx`) generados por el módulo de Nómina.
- **Importación automatizada de padrones**: `scripts/import-workers.ps1` extrae automáticamente los operativos activos de Tábano y Venecia desde el `.xls` de referencia hacia `data/workers.json` (el cual no se versiona por contener datos personales y en local incluye también operativos cargados para Taiwan y Gaira); en despliegues nuevos sin `data/workers.json`, los padrones se cargan desde el módulo de Administración o restaurando un respaldo `pg_dump`.
- **Limpieza opcional de controles UI**:
  - Conectar visualmente `POST /api/admin/reports/:id/reassign-coordinator` en la tabla del Dashboard administrativo y alinear el toggle `+ Operario no registrado` en UI con `enforceWorkerCodes: true` del backend.
- **Despliegue en producción**: requiere elegir plataforma (**Railway** o **Render** sin cambios de código, o adaptación a **Netlify Functions**), usar repositorio privado (o anonimizar marcas/tarifas en `domain-catalog.js`), definir `NODE_ENV=production`, contraseñas seguras en variables de entorno (incluida `RDT_ADMIN_PASSWORD`), proxy inverso con HTTPS y respaldos periódicos con `pg_dump`.
