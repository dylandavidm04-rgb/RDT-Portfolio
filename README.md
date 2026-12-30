# RDT Digital — Gaira, Tábano, Taiwan & Venecia

Aplicación de captura de Reportes Diarios de Trabajo para las fincas Taiwan, Tábano y Venecia. Incluye una API HTTP modular en Node.js, autenticación con roles por finca y generales, persistencia asíncrona en PostgreSQL, cola de respaldo offline en el navegador y exportación a Excel.

Los logotipos activos en el acceso y la navegación de `index.html` son `assets/img/logo-agrotes.avif` y `assets/img/logo-agrogaira.webp`.

## Requisitos

- Node.js 24 o posterior.
- PostgreSQL 14 o posterior.
- npm, incluido con Node.js.

## Preparar PostgreSQL y ejecutar

Para que el inicio diario solo requiera `npm start`, configura el archivo local `.env` una sola vez. `npm start` carga ese archivo automáticamente con Node.js 24 o posterior:

```powershell
npm install
Copy-Item .env.example .env
notepad .env
```

En `.env`, cambia la contraseña de ejemplo de `RDT_DATABASE_URL` por la del rol PostgreSQL y asigna contraseñas propias para los coordinadores. Para habilitar la cuenta Administrador, define también `RDT_ADMIN_PASSWORD` con una clave privada de al menos 12 caracteres. No hay contraseña predeterminada de administrador. No compartas ni subas `.env`: está excluido por `.gitignore`. Las variables definidas directamente en Windows tienen prioridad sobre los valores del archivo.

La base de datos y el rol PostgreSQL deben existir antes del primer inicio. Si aún no existen, créalos una sola vez desde pgAdmin o con `psql` como administrador:

```sql
CREATE ROLE rdt_app LOGIN PASSWORD 'una-clave-larga-y-unica';
CREATE DATABASE rdt_digital OWNER rdt_app;
```

Usa esos datos en `RDT_DATABASE_URL`. Al arrancar, RDT crea/actualiza las tablas e inserta los coordinadores iniciales. No instala ni inicia el servicio PostgreSQL. En Windows, puedes configurarlo para iniciarse con el equipo (el nombre puede variar y requiere PowerShell como administrador):

```powershell
Get-Service *postgres*
Set-Service postgresql-x64-18 -StartupType Automatic
Start-Service postgresql-x64-18
```

Si PostgreSQL está detenido o la URL/credenciales son incorrectas, `npm start` informará el error de conexión.

Una vez configurado el entorno, el inicio habitual desde la carpeta del proyecto es:

```powershell
npm start
```

Como alternativa a `.env`, puedes definir `RDT_DATABASE_URL` temporalmente en PowerShell. Esta variable solo estará disponible en esa terminal:

```powershell
$env:RDT_DATABASE_URL = "postgresql://rdt_app:TU_CLAVE@127.0.0.1:5432/rdt_digital"
npm start
```

Reemplaza la clave, el puerto y el host con los de tu instalación. Para no definirlos en cada inicio, usa el archivo `.env` descrito arriba.

La importación con `npm run import:workers` requiere Microsoft Excel instalado y el archivo `docs\docsR\JUEVES 20 SEM 34 (1).xls`. Lee solo los trabajadores activos de Tábano y Venecia de la hoja `Lista_Trabaja` y escribe listas separadas por finca en `data\workers.json` (archivo que también admite padrones adicionales por finca, como `Taiwan` o `Gaira`). Ese archivo queda fuera del directorio público y solo se entrega a coordinadores autenticados de la finca correspondiente; no se versiona porque contiene datos personales. Si actualizas el Excel, vuelve a ejecutar la importación y reinicia el servidor (`RDT_SYNC_SEED_ON_START=true` si deseas resincronizar cuadrillas existentes). Los trabajadores de una finca no se comparten con las otras; en despliegues nuevos sin `data\workers.json` o para fincas dinámicas nuevas, da de alta los operativos y asígnalos a la cuadrilla desde el panel de Administración.

Si necesitas sincronizar manualmente el catálogo global de labores (**316 labores**, de las cuales **308** incluyen código externo SAP, cargando sus tarifas base `unitValue` desde el archivo local privado `data/labor-rates.json` si existe) en PostgreSQL sin reiniciar con `RDT_SYNC_SEED_ON_START=true`, ejecuta:

```powershell
npm run sync:labors
# Para forzar la resincronización completa:
npm run sync:labors -- --force
```

Abre <http://127.0.0.1:3000>. No abras `index.html` directamente: la aplicación usa cookies y solicitudes a la API servida por Node.

`npm run import:workers` es una preparación aparte, no se ejecuta con cada `npm start`. Hazla una vez si `data\workers.json` aún no existe y repítela únicamente cuando necesites actualizar el padrón desde el Excel.

Para detener RDT Digital, vuelve a la ventana donde ejecutaste `npm start` y presiona **Ctrl+C**. Para iniciar o detener el servicio PostgreSQL en Windows (PowerShell como administrador):

```powershell
Get-Service *postgres*
Start-Service postgresql-x64-18
Stop-Service postgresql-x64-18
```

El nombre del servicio puede variar según la versión instalada. Detener la aplicación no detiene PostgreSQL; son procesos independientes.

Al arrancar, PostgreSQL crea o actualiza las tablas e inserta las cuentas iniciales (`COORDINATOR`, `FARM_ADMIN` y, si se define `RDT_ADMIN_PASSWORD`, `ADMIN`), el catálogo base de labores y los padrones iniciales. Los almacenistas (`ALMACENISTA`, 1 por finca) se crean desde el panel de Administración por el `FARM_ADMIN` o el `ADMIN`.

## Cuentas iniciales y variables de entorno

Al iniciar, se aprovisionan seis coordinadores (`taiwan`, `tabano`, `venecia` en sección `Campo`, y `taiwan_empacadora`, `tabano_empacadora`, `venecia_empacadora` en sección `Empacadora`) y tres administrativos de finca (`admin_taiwan`, `admin_tabano`, `admin_venecia`). Las contraseñas deben definirse en `.env` o en las variables de entorno (de **12 a 128 caracteres**); la clave de prueba `PilotoRDT2026!` únicamente se habilita cuando `NODE_ENV=test`.

Las contraseñas se almacenan con hash `scrypt` y nunca se envían al navegador. En entornos distintos de prueba (`NODE_ENV !== "test"`, incluida producción), el servidor exige contraseñas configuradas para todas las cuentas de coordinadores y administrativos de finca antes de iniciar.

| Usuario predeterminado | Rol | Finca | Sección | Variable de contraseña |
| --- | --- | --- | --- | --- |
| `taiwan` | `COORDINATOR` | Taiwan | `Campo` | `RDT_TAIWAN_PASSWORD` |
| `tabano` | `COORDINATOR` | Tábano | `Campo` | `RDT_TABANO_PASSWORD` |
| `venecia` | `COORDINATOR` | Venecia | `Campo` | `RDT_VENECIA_PASSWORD` |
| `taiwan_empacadora` | `COORDINATOR` | Taiwan | `Empacadora` | `RDT_TAIWAN_EMPACADORA_PASSWORD` |
| `tabano_empacadora` | `COORDINATOR` | Tábano | `Empacadora` | `RDT_TABANO_EMPACADORA_PASSWORD` |
| `venecia_empacadora` | `COORDINATOR` | Venecia | `Empacadora` | `RDT_VENECIA_EMPACADORA_PASSWORD` |
| `admin_taiwan` | `FARM_ADMIN` | Taiwan | Todas | `RDT_ADMIN_TAIWAN_PASSWORD` |
| `admin_tabano` | `FARM_ADMIN` | Tábano | Todas | `RDT_ADMIN_TABANO_PASSWORD` |
| `admin_venecia` | `FARM_ADMIN` | Venecia | Todas | `RDT_ADMIN_VENECIA_PASSWORD` |
| `admin` | `ADMIN` | Global | Todas | `RDT_ADMIN_PASSWORD` |

Las cuentas iniciales solo se insertan si aún no existen. Para sobrescribir las credenciales de `ADMIN` o `FARM_ADMIN` con las definidas en variables de entorno y revocar sus sesiones previas al arrancar, define `RDT_SYNC_SEED_ON_START=true`. *(En `.env.example` también se incluyen variables de ejemplo `RDT_*GAIRA*` para uso con fincas dinámicas adicionales y el script de automatización).*

## Producción

Configura `NODE_ENV=production`, las contraseñas de coordinadores, administrativos de finca y `RDT_ADMIN_PASSWORD` antes del primer inicio. En producción (así como sobre TLS directo o detrás de un proxy confiable con `X-Forwarded-Proto: https`), las cookies de sesión usan el atributo `Secure`, por lo que se debe publicar detrás de HTTPS. El servidor escucha en `127.0.0.1` por defecto; configura `HOST` según el despliegue y limita el acceso al puerto mediante un proxy/firewall.

Variables disponibles:

| Variable | Predeterminado | Uso |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Interfaz de red del servidor |
| `PORT` | `3000` | Puerto HTTP |
| `NODE_ENV` | *(vacío)* | Define `production` en despliegue (en `.env.example` viene predefinido como `production`; `test` habilita claves de prueba) |
| `RDT_DATABASE_URL` | Variables `PG*` de libpq | Cadena de conexión PostgreSQL (`postgresql://usuario:clave@localhost:5432/base`) |
| `RDT_DB_POOL_SIZE` | `10` (`20` en `.env.example`) | Máximo de conexiones PostgreSQL de la aplicación (con `idleTimeoutMillis: 30s` y `statement_timeout: 15s`) |
| `RDT_SYNC_SEED_ON_START` | `false` | Si es `true`, resincroniza padrones, catálogo base de labores, cuadrillas iniciales y credenciales de `ADMIN`/`FARM_ADMIN` al arrancar |
| `RDT_TAIWAN_USERNAME` / `RDT_TAIWAN_PASSWORD` | `taiwan` / obligatoria | Credenciales iniciales de Taiwan (`Campo`) |
| `RDT_TABANO_USERNAME` / `RDT_TABANO_PASSWORD` | `tabano` / obligatoria | Credenciales iniciales de Tábano (`Campo`) |
| `RDT_VENECIA_USERNAME` / `RDT_VENECIA_PASSWORD` | `venecia` / obligatoria | Credenciales iniciales de Venecia (`Campo`) |
| `RDT_TAIWAN_EMPACADORA_USERNAME` / `RDT_TAIWAN_EMPACADORA_PASSWORD` | `taiwan_empacadora` / obligatoria | Credenciales iniciales de Taiwan (`Empacadora`) |
| `RDT_TABANO_EMPACADORA_USERNAME` / `RDT_TABANO_EMPACADORA_PASSWORD` | `tabano_empacadora` / obligatoria | Credenciales iniciales de Tábano (`Empacadora`) |
| `RDT_VENECIA_EMPACADORA_USERNAME` / `RDT_VENECIA_EMPACADORA_PASSWORD` | `venecia_empacadora` / obligatoria | Credenciales iniciales de Venecia (`Empacadora`) |
| `RDT_ADMIN_TAIWAN_USERNAME` / `RDT_ADMIN_TAIWAN_PASSWORD` | `admin_taiwan` / obligatoria | Administrativo de finca Taiwan (`FARM_ADMIN`) |
| `RDT_ADMIN_TABANO_USERNAME` / `RDT_ADMIN_TABANO_PASSWORD` | `admin_tabano` / obligatoria | Administrativo de finca Tábano (`FARM_ADMIN`) |
| `RDT_ADMIN_VENECIA_USERNAME` / `RDT_ADMIN_VENECIA_PASSWORD` | `admin_venecia` / obligatoria | Administrativo de finca Venecia (`FARM_ADMIN`) |
| `RDT_ADMIN_USERNAME` / `RDT_ADMIN_PASSWORD` | `admin` / sin cuenta | Aprovisiona el Administrador general (`ADMIN`, contraseña de 12–128 caracteres) |
| `RDT_WORKERS_PATH` | `data/workers.json` | Ruta privada de los padrones de trabajadores (`Tábano`, `Venecia`, opcionalmente `Taiwan`/`Gaira`) |
| `RDT_LABOR_RATES_PATH` | `data/labor-rates.json` | Ruta privada opcional de tarifas base por labor (`{ "<laborId>": valor }`, no versionada en Git) |
| `TRUST_PROXY` | `false` | `false` si está expuesto directo, `true` para 1 proxy inverso o entero positivo con el número exacto de saltos de proxy confiables (`X-Forwarded-For` / `X-Forwarded-Proto`) |

Venecia usa la sociedad Agrotes. La aplicación guarda su información en PostgreSQL; los padrones de trabajadores permanecen en el archivo privado `data\workers.json`.

### Respaldar y restaurar PostgreSQL

Instala las herramientas de línea de comandos de PostgreSQL y usa `pg_dump` para respaldo y `pg_restore` para restaurar un archivo personalizado. Define `PGPASSWORD` temporalmente o configura `.pgpass`/pgpass.conf; evita incluir la contraseña en el historial:

```powershell
$env:PGPASSWORD = "TU_CLAVE"
pg_dump -h 127.0.0.1 -p 5432 -U rdt_app -d rdt_digital -Fc -f "C:\respaldos\rdt_digital.dump"
pg_restore -h 127.0.0.1 -p 5432 -U rdt_app -d rdt_digital --clean --if-exists "C:\respaldos\rdt_digital.dump"
Remove-Item Env:PGPASSWORD
```

Prueba la restauración en una base aparte antes de depender de ella. `--clean` elimina objetos existentes en la base destino, por lo que solo debe usarse cuando realmente quieras reemplazar esa base.

## API

Todas las rutas de API usan JSON (o descarga `.xlsx` en `/export` y `/export-day`) y requieren sesión, excepto `GET /healthz`, `/api/auth/login` y `/api/auth/session`. Las solicitudes mutantes (`POST`, `PUT`, `PATCH`, `DELETE`) exigen `Content-Type: application/json` (`415` si no coincide) y cabecera `Origin` o `Referer` del mismo origen (`403` en caso contrario):

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/healthz` | Verifica disponibilidad del servidor y conexión a PostgreSQL (`200` / `503`) |
| `POST` | `/api/auth/login` | Valida usuario y contraseña (con límite de intentos por `IP + usuario` e `IP`); crea una sesión HTTP-only |
| `GET` | `/api/auth/session` | Devuelve el usuario activo, su rol y sus fincas autorizadas, o `null` |
| `POST` | `/api/auth/logout` | Revoca la sesión |
| `GET` | `/api/farms` | Devuelve el catálogo de fincas activas, sociedades y códigos configurados |
| `GET` | `/api/workers?farm=...` | Devuelve solo operativos asignados al coordinador para una finca autorizada |
| `GET` | `/api/labors?farm=...` | Devuelve el catálogo efectivo de labores activas según finca y sección |
| `GET` | `/api/reports?limit=&offset=` | Lista borradores y jornadas activas en la primera página más historial paginado (`ENVIADO`) |
| `GET` | `/api/reports/:id/export` | Descarga el reporte propio en Excel corporativo de 10 hojas (`RDT`, `Lista_Trabaja`, `Lista_Labores`, `Fincas`, `Archivo`, `Usuarios`, `BD`, `Analisis`, `Control Horas -- Areas`, `Detalle Labor`) |
| `POST` | `/api/reports` | Crea una asignación o guarda cambios de una jornada activa (con `expectedUpdatedAt`) |
| `POST` | `/api/reports/:id/pass-list` | Inicia la jornada, expande lotes múltiples y reinicia cantidad/horas |
| `POST` | `/api/reports/:id/send` | Cierra y envía a nómina una jornada con asistencia confirmada y horas registradas (`409` si la fecha cae en un período `CERRADO`) |
| `DELETE` | `/api/reports/:id` | Elimina un borrador propio |
| `GET` | `/api/admin/dashboard` | Métricas por finca/global, series para gráficos y últimos reportes filtrables (`limit` 1–200, por defecto 50) (`ADMIN` / `FARM_ADMIN`) |
| `GET` | `/api/admin/reports/:id` | Consulta el detalle completo de un reporte autorizado (`ADMIN` / `FARM_ADMIN`) |
| `GET` | `/api/admin/reports/:id/export` | Exporta cualquier reporte autorizado a Excel (`ADMIN` / `FARM_ADMIN`) |
| `POST` | `/api/admin/reports/:id/reassign-coordinator` | Reasigna un reporte (`BORRADOR` o `EN_JORNADA`) a otro coordinador de la misma finca y sección (`ADMIN` / `FARM_ADMIN`) |
| `GET/POST/PUT/DELETE` | `/api/admin/farms`, `/api/admin/farms/:name` | Gestión CRUD de fincas dinámicas, sociedades y códigos (`GET`: `ADMIN`/`FARM_ADMIN`; mutaciones: `ADMIN`) |
| `GET/POST/PUT/DELETE` | `/api/admin/farm-admins`, `/api/admin/farm-admins/:id` | Gestión CRUD 1:1 de administrativos por finca (`ADMIN`) |
| `GET/POST/PUT/DELETE` | `/api/admin/almacenistas`, `/api/admin/almacenistas/:id` | Gestión CRUD 1:1 de almacenistas de nómina por finca (`ADMIN` / `FARM_ADMIN`) |
| `GET/POST/PUT/DELETE` | `/api/admin/coordinators`, `/api/admin/coordinators/:id` | Gestión CRUD de coordinadores, fincas, contraseñas y cuadrillas (`ADMIN` / `FARM_ADMIN`) |
| `GET/POST/PUT/DELETE` | `/api/admin/workers`, `/api/admin/workers/:farm/:code` | Gestión CRUD de operativos por finca (`ADMIN` / `FARM_ADMIN`) |
| `GET/POST/PUT/DELETE` | `/api/admin/labors`, `/api/admin/labors/:code` | Gestión CRUD de labores y unidades globales o por finca (`ADMIN` / `FARM_ADMIN`) |
| `GET/PUT` | `/api/payroll/reports`, `/api/payroll/reports/:id` | Lista (incluyendo `daySections`) y revisa/ajusta reportes `ENVIADO` de la finca con tarifas y recargos (`ALMACENISTA`; bloqueado si ya está `LIQUIDADO` o en período cerrado) |
| `GET` | `/api/payroll/reports/export-day?date=YYYY-MM-DD` | Exporta el libro Excel corporativo diario combinado de `Campo` y `Empacadora` (`RDT_<Finca>_<YYYY-MM-DD>.xlsx`; exige ambas secciones en estado `ENVIADO`) (`ALMACENISTA`) |
| `GET` | `/api/payroll/reports/:id/export` | Exporta un reporte individual revisado a Excel corporativo de 10 hojas (`ALMACENISTA`) |
| `GET/PUT/POST/DELETE` | `/api/payroll/catalog`, `/api/payroll/farm-settings`, `/api/payroll/labors`, `/api/payroll/labors/:code` | Consulta, crea, edita completamente (nombre, unidad, sección, proceso, tarifas y código externo) o en línea (tarifas/código) y elimina/desactiva labores del catálogo de la finca, además de configurar parámetros de finca (`ALMACENISTA`) |
| `GET/POST/PATCH/DELETE` | `/api/payroll/periods`, `/api/payroll/periods/:id` | Gestión sin solapamiento, cierre con congelación de tarifas (`ABIERTO → CERRADO`) y reapertura de períodos de pago por finca (`ALMACENISTA`) |
| `GET` | `/api/payroll/consolidated`, `/api/payroll/consolidated/export` | Resumen consolidado por período y exportación Excel por streaming de 3 hojas (`Nomina_<Finca>_<Periodo>.xlsx`, máx. 93 días) (`ALMACENISTA`) |

La vista de Administración se habilita para roles `ADMIN` y `FARM_ADMIN` verificados en el servidor. Un `ADMIN` opera a nivel global sobre todas las fincas y gestiona tanto el catálogo dinámico de **Fincas** como los administrativos de finca (`FARM_ADMIN`), mientras que cada `FARM_ADMIN` queda restringido a su finca asignada. Ambos pueden gestionar coordinadores, operativos, labores y el **Almacenista** (`ALMACENISTA`, 1 por finca). El módulo soporta creación, edición, cambio de contraseña (con revocación automática de sesiones) y eliminación protegida ante jornadas activas o reportes existentes.

La vista de **Nómina** se habilita exclusivamente para el rol `ALMACENISTA`, restringido a su finca asignada, permitiendo revisar reportes `ENVIADO`, configurar códigos y tarifas de finca/labores, administrar períodos de pago y generar libros consolidados de nómina.

El backend comprueba campos, catálogo de fincas y labores por sección (`Campo`/`Empacadora`), pertenencia obligatoria a la cuadrilla activa (normalizando el nombre del operativo desde el padrón del servidor), tope diario de **9 horas** (**7 horas los miércoles**), unicidad por `(farm, date, coordinator_type, user_id)`, concurrencia optimista en `EN_JORNADA` y transiciones de estado. Los reportes enviados quedan bloqueados para coordinadores y solo pueden ser revisados/liquidados desde el módulo de Nómina por el `ALMACENISTA` de la finca mientras su período permanezca abierto.

## Asignación, reparto y rendimiento

1. El día anterior, en **Asignar labores**, crea el reparto para la fecha siguiente: una fila por trabajador, labor y lotes/áreas/sección. Repite trabajadores si tienen varias labores y repite labores si se asignan a varias personas. La fecha se propone para mañana. En las fincas con padrón, busca por código o nombre; el otro dato se completa al elegir el trabajador.
2. Guarda la asignación. En esta etapa no se captura rendimiento: cantidad y horas se registran después, al terminar el trabajo.
3. El día programado, abre **Jornada de hoy** y selecciona la asignación. Antes de iniciar, revisa el reparto y confirma la asistencia de cada trabajador; no se puede iniciar si queda alguien pendiente. Una vez iniciada la jornada, la asistencia queda bloqueada y no se puede cambiar; si hace falta, reasigna labores o añade otras tareas.
4. Al cierre, cada tarea muestra el código y nombre del trabajador; despliega **Ver detalles** para consultar o registrar labor, lote/sección, rendimiento, unidad, horas, asistencia y observación. Registra la cantidad realizada y el tiempo trabajado en horas. No se puede cerrar una tarea presente sin completar ambos datos.
5. Cierra y envía el reporte a nómina. La asistencia debe estar confirmada y, una vez enviado, el reporte queda bloqueado.
6. En **Historial**, pulsa **Excel** junto al reporte que quieras descargar. El archivo incluye el libro corporativo de **10 hojas** (`RDT`, `Lista_Trabaja`, `Lista_Labores`, `Fincas`, `Archivo`, `Usuarios`, `BD`, `Analisis`, `Control Horas -- Areas` y `Detalle Labor`) basado en el formato de referencia.

Los borradores creados antes de este flujo también deben pasar a lista antes del envío. Para guardar reportes en cualquier finca (incluida Taiwan), los operativos deben estar registrados en el padrón de la finca y asignados a la cuadrilla del coordinador desde **Administración**.

## Base de datos

PostgreSQL crea y migra automáticamente las tablas `farms` (catálogo dinámico de fincas con sociedad y códigos, referenciada mediante claves foráneas `ON UPDATE CASCADE`), `farm_settings` (configuración externa y de documento por finca), `users` (`COORDINATOR`, `FARM_ADMIN`, `ALMACENISTA`, `ADMIN` con unicidad 1:1 de `FARM_ADMIN` y `ALMACENISTA` por finca), `sessions`, `coordinator_farms`, `workers`, `coordinator_workers`, `labors` (catálogo global de **316 labores** con códigos externos y tarifas base `NUMERIC(12, 4)` + personalizaciones por finca), `app_metadata`, `payroll_periods` (períodos de pago abiertos/cerrados por finca protegidos contra solapamiento mediante trigger `rdt_payroll_periods_no_overlap_trg`), `reports` (con unicidad por `(farm, date, coordinator_type, user_id)` y seguimiento de `payroll_status`) y `report_details` (con campos `NUMERIC(12, 4)` de tarifa, recargo y código externo de labor congelados al cerrar el período). Todas las marcas de tiempo por defecto se generan en formato ISO 8601 UTC y las operaciones de guardado, transición de jornada, liquidación de nómina y CRUD administrativo usan transacciones explícitas.

La base debe estar respaldada periódicamente con `pg_dump`.

## Incluye y pendientes

- Asignación de labores el día anterior (`BORRADOR`), pase de lista y reparto (`EN_JORNADA`), cierre con rendimiento/horas, historial paginado y envío con bloqueo (`ENVIADO`).
- Dashboard analítico y administración CRUD completa de **fincas dinámicas**, `FARM_ADMIN`, `ALMACENISTA`, coordinadores, operativos y labores para `ADMIN` y `FARM_ADMIN`.
- Módulo de **Nómina** para `ALMACENISTA` (1 por finca): revisión/ajuste de RDT enviados agrupados por día, exportación diaria combinada de Campo + Empacadora (**Excel del día**), gestión de labores propias de la finca y tarifas/recargos/códigos externos, gestión sin solapamiento y cierre/reapertura de períodos de pago (con congelación de tarifas y selector de semanas ISO) y exportación consolidada en Excel por streaming (`RDT Consolidado`, `Nómina Trabajadores`, `Resumen Labores`, hasta 93 días).
- Sincronización del catálogo global de **316 labores** (`225` Campo, `91` Empacadora, `308` con código SAP y tarifa base `unitValue`, semilla `seed_labors_v3`) mediante `npm run sync:labors` (`scripts/sync-labors-catalog.js`).
- Reasignación administrativa de coordinador en reportes `BORRADOR` o `EN_JORNADA` vía API (`POST /api/admin/reports/:id/reassign-coordinator` para `ADMIN` y `FARM_ADMIN`).
- Endpoint de salud `GET /healthz`, timeouts HTTP/SQL (`statement_timeout: 15s`), cierre ordenado y manejadores de errores fatales en `server.js`.
- Modo offline en el navegador mediante `service-worker.js` (`rdt-app-shell-v15`) + `offline-store.js` (caché local de sesión/catálogos/reportes, cola de sincronización al recuperar conexión y aislamiento de operaciones rechazadas en `failed_ops` sin bloquear el resto de reportes).
- Combobox buscable en **Prereparto** (`assets/js/combobox.js`) para escribir, filtrar y autocompletar **Labor** y **Operario** (por nombre, unidad o código, sin distinción de mayúsculas ni tildes, con navegación por teclado, botón desplegable `▾` y botón limpiar `×`), sincronizado con el dictado por voz opcional en navegador compatible.
- Script de automatización de flujo en Playwright (`npm run automate:flow` → `scripts/automate-rdt-flow.js`) para poblar o validar Prereparto, Reparto (incluyendo multilote, exclusividad de personal entre Campo y Empacadora, ausencias y reasignaciones) y Cierre de forma secuencial.
- La unidad se asigna según la labor seleccionada y no se puede modificar mientras haya una labor elegida.
- La sociedad se asigna según la finca configurada en el catálogo de fincas y no se puede modificar manualmente en el reporte: Tábano y Venecia usan Agrotes; Taiwan usa Agrogaira.
- Sesiones de ocho horas, cookies `HttpOnly` y `SameSite=Strict` (`Secure` en producción/TLS/proxy HTTPS), anti-CSRF estricto (`Origin`/`Referer` + `Sec-Fetch-Site`), validación `Content-Type: application/json`, permisos por finca y límite diario de **9 horas** por trabajador (**7 horas los miércoles**).
- Exportación a Excel corporativo de **10 hojas** (`RDT`, `Lista_Trabaja`, `Lista_Labores`, `Fincas`, `Archivo`, `Usuarios`, `BD`, `Analisis`, `Control Horas -- Areas`, `Detalle Labor`) distribuyendo hasta nueve lotes por tarea, agrupando ausentes al final tras **5 filas de separación con el mismo diseño de tabla y fórmulas listas para edición manual** (más 50 filas manuales finales) y protegiendo contra inyección de fórmulas, además del libro consolidado por período por streaming.
- La integración directa vía API con el software externo de nómina sigue pendiente (el intercambio actual es mediante los libros Excel diarios y consolidados).

## Automatización de flujo (Playwright)

Para poblar datos de prueba o ejecutar el ciclo completo de un coordinador (`Prereparto → Reparto → Cierre`) de forma automatizada contra un servidor local en ejecución (`npm start`):

```powershell
npm run automate:flow
```

El script `scripts/automate-rdt-flow.js` permite configurar finca (`Gaira`, `Tábano`, `Taiwan`, `Venecia`, etc.), sección (`Campo` o `Empacadora`), credenciales opcionales, fechas, distribución multilote, exclusividad y rotación de personal entre Campo y Empacadora, simulación de ausencias/reasignaciones y modo de revisión manual (`autoGuardar: false`) directamente en su objeto `config` o mediante variables de entorno (`RDT_BASE_URL`, `RDT_AUTO_FARM`, `RDT_AUTO_COORDINATOR_TYPE`, `RDT_AUTO_USERNAME`, `RDT_AUTO_PASSWORD`, `RDT_AUTO_FECHA_BASE`, `RDT_AUTO_FECHA_JORNADA`, `RDT_AUTO_GUARDAR`, `RDT_AUTO_RESPETAR_EXCLUSIVIDAD`, `RDT_AUTO_PROPORCION_EMPACADORA`, `RDT_AUTO_VARIACION_PROPORCION`, `RDT_AUTO_ROTAR_PERSONAL`, `RDT_AUTO_OTHER_USERNAME`, `RDT_AUTO_OTHER_PASSWORD`, `RDT_AUTO_HEADLESS`, `RDT_AUTO_SLOWMO`).

## Pruebas

Ejecuta las pruebas unitarias con Jest mediante `npm run test:unit`; no requieren PostgreSQL (**6 suites, 176 pruebas**). Cubren reglas de dominio y validación (`tests/unit/validations.test.js`), exportación Excel diaria/consolidada de 10 hojas (`tests/unit/excel-export.test.js`), seguridad HTTP/estáticos/CSRF/rate-limit/semillas (`tests/unit/security.test.js`), almacenamiento local offline (`tests/unit/offline-store.test.js`), sincronización y drenaje de cola offline (`tests/unit/offline-sync.test.js`) y parser de dictado por voz (`tests/unit/voice.test.js`).

Ejecuta las pruebas HTTP/API con Jest y Supertest mediante `npm run test:api` (**4 suites, 27 pruebas**). Verifican flujos de reportes, paginación y concurrencia (`tests/api/reports-api.test.js`), administración/aislamiento de `ADMIN` y `FARM_ADMIN` (`tests/api/admin-api.test.js`), gestión de fincas dinámicas (`tests/api/farms-api.test.js`) y módulo completo de nómina/almacenista (`tests/api/payroll-api.test.js`). Cargan `.env` automáticamente si existe, requieren `RDT_TEST_DATABASE_URL` y aíslan cada prueba en su propio esquema PostgreSQL temporal.

### Configurar Playwright para interfaz y E2E

Playwright ya está agregado como dependencia de desarrollo. Después de `npm install`, instala Chromium una sola vez:

```powershell
npx.cmd playwright install chromium
```

El proyecto E2E inicia automáticamente el servidor en `http://127.0.0.1:3100` (puerto personalizable mediante `RDT_E2E_PORT`) y requiere una base PostgreSQL **exclusiva para E2E**, distinta de producción y de la base de integración (Playwright rechaza iniciar si coincide con `RDT_DATABASE_URL` o `RDT_TEST_DATABASE_URL`). En PowerShell:

```powershell
$env:RDT_E2E_DATABASE_URL = "postgresql://rdt_e2e:TU_CLAVE@127.0.0.1:5432/rdt_e2e"
npm run test:e2e
```

Primero crea la base y un rol exclusivo para pruebas, con permisos para crear tablas, por ejemplo desde pgAdmin o `psql`:

```sql
CREATE ROLE rdt_e2e LOGIN PASSWORD 'usa-una-clave-unica';
CREATE DATABASE rdt_e2e OWNER rdt_e2e;
```

En una base nueva, el servidor crea los usuarios iniciales de `Campo` y `Empacadora` (`tabano`, `taiwan`, `venecia`, `tabano_empacadora`, `taiwan_empacadora`, `venecia_empacadora`, `admin_tabano`, `admin_taiwan`, `admin_venecia` y `admin`); el flujo usa contraseñas E2E de desarrollo definidas por Playwright (`RDT_E2E_*_PASSWORD`). El padrón de prueba está en `tests/e2e/fixtures/workers.json`, no lee los datos reales del Excel.

La suite E2E (**3 suites, 16 pruebas**) cubre:
- `tests/e2e/flujo_principal.spec.js`: asignación, controles requeridos, unidades por labor, conservación de filas, jornada, bloqueo de cierre incompleto, persistencia al recargar, descarga de Excel, errores de red, sesión expirada, teclado, viewport móvil e aislamiento entre fincas.
- `tests/e2e/flujos_avanzados.spec.js`: coordinador de Empacadora, coordinador multifinca con recarga de padrón, límite de 7 horas los miércoles, concurrencia optimista, cola offline, dictado por voz, historial paginado y combobox buscable de Labor/Operario en Prereparto.
- `tests/e2e/roles_y_nomina.spec.js`: flujos de **Administrador General** (gestión de operativos y filtros por finca), **Administrativo de Finca** (creación/edición y unicidad 1 por finca del **Almacenista**) y **Almacenista** (gestión de labores propias, configuración de tarifas/códigos, revisión de RDT enviado, creación de períodos por semana ISO, cierre de período, exportación diaria y descarga del Excel consolidado).

Para ver el navegador, usa `npx.cmd playwright test --headed` (asegurando tener `RDT_E2E_DATABASE_URL` cargada en el entorno); para depurar, `npx.cmd playwright test --debug`.

Ejecuta las pruebas de integración PostgreSQL con `npm run test:integration`. Las **diez pruebas** de `tests/server.test.js` cubren:

- Disponibilidad del endpoint de salud `GET /healthz` (`200` con PostgreSQL activo y `503` ante fallo de conexión).
- Conexión y autenticación contra PostgreSQL, acceso protegido a reportes y recursos privados.
- Entrega del logotipo WebP de Agrogaira y alternativa AVIF de Agrotes, además de hojas CSS y módulos ES públicos (`Cache-Control: no-cache`).
- Separación de usuarios, reportes y padrones por finca y validación de la sociedad correspondiente.
- Creación y consulta de reportes persistidos, incluida la unicidad por finca y fecha.
- Inicialización idempotente del esquema, columnas, valores por defecto, claves foráneas, restricciones y aislamiento de unicidad por finca.
- Atomicidad al guardar un reporte cuando falla la inserción de una de sus tareas.
- Exportación a Excel de un reporte propio, con estructura RDT y distribución de lotes.
- Flujo de jornada: pasar de programada a en curso, confirmar asistencia y proteger el envío.
- Separación entre asignación y rendimiento; validación de horas al cerrar labores.

Las pruebas de integración usan un esquema temporal en PostgreSQL. Define una URL de una base de pruebas (el rol debe poder crear y eliminar esquemas) antes de ejecutarlas:

```powershell
$env:RDT_TEST_DATABASE_URL = "postgresql://rdt_test:TU_CLAVE@127.0.0.1:5432/rdt_test"
npm run test:integration
```

`npm test` ejecuta las pruebas unitarias, API e integración (**213 pruebas**; **229 pruebas** sumando las 16 E2E). Las pruebas PostgreSQL crean y eliminan sus esquemas temporales; no se deben apuntar a la base de producción. Si no defines `RDT_TEST_DATABASE_URL` en local, las pruebas API y las diez pruebas de integración PostgreSQL se marcarán como omitidas (con `CI=true`, tanto las suites API como `tests/server.test.js` exigen `RDT_TEST_DATABASE_URL` y fallan de inmediato si no está definida).
