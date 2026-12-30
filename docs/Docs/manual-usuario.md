# Manual de usuario — RDT Digital

Guía operativa para **coordinadores** (`Campo` y `Empacadora`), **almacenistas de nómina**, **administrativos de finca** y **administradores generales** de las fincas **Taiwan, Tábano y Venecia** (Agrotes y Agrogaira).

## 1. ¿Qué es RDT Digital?

Aplicación web para programar y registrar el **Reporte Diario de Trabajo (RDT)**: qué trabajador realizó cada labor, en qué lotes o sección, su asistencia, cuánto rindió y cuántas horas trabajó. Al finalizar la jornada el reporte se cierra y se exporta a Excel para nómina, quedando bloqueado contra cambios posteriores.

Los permisos dependen del rol de la cuenta:

- **Coordinador (`Campo` o `Empacadora`):** crea y cierra reportes únicamente para sus fincas autorizadas y su sección, con la cuadrilla asignada. Cada coordinador puede registrar un RDT por día para su finca y sección (`Campo` o `Empacadora`).
- **Administrativo de Finca:** visualiza el **Dashboard** y administra coordinadores, operativos, labores y el **Almacenista** (1 por finca) únicamente de su finca asignada.
- **Almacenista de Nómina (`ALMACENISTA`, 1 por finca):** revisa y corrige los reportes `ENVIADO` de su finca, diligencia tarifas, recargos y códigos externos (finca y labores), gestiona períodos de pago y genera consolidados de nómina en pantalla y Excel.
- **Administrador General:** accede a todas las fincas, filtra por finca y administra también el catálogo dinámico de **Fincas** y las cuentas de **Administrativos de Finca** (una por finca).

## 2. Ingreso al sistema y navegación

1. Abre en el navegador la dirección configurada por tu administrador (por ejemplo `http://127.0.0.1:3000`). No abras `index.html` directamente como archivo local.
2. Ingresa tu **Usuario** y **Contraseña** y pulsa **Iniciar sesión →**.
3. La sesión permanece activa durante **8 horas**; luego deberás iniciar sesión nuevamente.
4. Para salir en cualquier momento, pulsa **Salir** en la barra lateral.

| Finca | Sociedad (se asigna automáticamente) |
| --- | --- |
| Tábano | Agrotes |
| Venecia | Agrotes |
| Taiwan | Agrogaira |

> [!NOTE]
> Si olvidas tu contraseña, solicítala a un administrador: este puede asignar una nueva clave desde el módulo **Administración**, lo que cerrará automáticamente las sesiones anteriores de esa cuenta.

### Menú principal

- **Inicio:** resumen rápido con tarjetas de acceso a **Prereparto**, **Reparto**, **Cierre** e **Historial**.
- **Prereparto:** programación de asignaciones para una jornada (`BORRADOR`).
- **Reparto:** lista de **Jornada de hoy** para confirmar asistencia e iniciar el día de trabajo.
- **Cierre:** captura de cantidades reales, horas trabajadas y cierre definitivo (`EN_JORNADA`).
- **Historial:** consulta de reportes guardados o enviados y descarga a **Excel**.
- **Nómina** *(visible solo para `ALMACENISTA`)*: revisión/liquidación de reportes `ENVIADO`, configuración de tarifas y códigos externos, cierre de períodos de pago y exportación consolidada.
- **Administración** *(visible solo para `FARM_ADMIN` y `ADMIN`)*: Dashboard, Coordinadores, Operativos, Labores, Almacenista y *(solo `ADMIN`)* Fincas y Administrativos.

En el pie de página, el indicador **Sincronizado con el servidor** muestra el estado de conexión. Si pierdes señal en campo mientras trabajas, los cambios se guardan localmente y se sincronizan al recuperar conexión. Si el servidor rechaza alguna operación puntual al reconectar (por ejemplo, por conflicto de edición), ese reporte se separa en **errores de sincronización** para revisarlo sin bloquear la sincronización de los demás reportes.

## 3. Ciclo diario de trabajo (Coordinadores)

```mermaid
flowchart LR
    A["Prereparto<br/>Programar labores (BORRADOR)"] --> B["Reparto / Jornada de hoy<br/>Confirmar asistencia e iniciar"]
    B --> C["Cierre<br/>Registrar cantidad y horas (EN_JORNADA)"]
    C --> D["Cerrar jornada y enviar (ENVIADO)"]
    D --> E["Historial / Excel"]
```

| Estado | Significado | ¿Se puede editar? |
| --- | --- | --- |
| `BORRADOR` | Programación guardada en Prereparto | Sí, y se puede eliminar |
| `EN_JORNADA` | Jornada iniciada tras confirmar asistencia | Sí (cantidades, horas, nuevas tareas o reasignación), no se puede eliminar |
| `ENVIADO` | Jornada cerrada y enviada a nómina | **No** para coordinadores (solo lectura y exportación Excel; revisable por el `ALMACENISTA` en Nómina antes del cierre de período) |

### 3.1 Prereparto (programación)

Abre **Prereparto** desde el menú o la tarjeta **PREREPARTO**.

1. Si tu usuario tiene acceso a varias fincas, elige primero la **Finca** en el selector superior.
2. Revisa la fecha propuesta (por defecto el día siguiente). Solo puede existir **un RDT por coordinador, finca, sección y fecha**.
3. Escribe para buscar o despliega (`▾`) y selecciona la **Labor** y el **Operativo** de tu cuadrilla asignada:
   - Ambos campos permiten **escribir y autocompletar** sin distinguir mayúsculas ni tildes (por nombre, unidad o código de operario), navegar con teclado (`↑`/`↓`/`Enter`/`Esc`) y limpiar rápidamente con `×`.
   - Todo operativo asignado a un reporte debe estar registrado en el padrón de la finca y asignado a tu cuadrilla desde **Administración** (si no aparece en la lista, solicítalo al administrativo de tu finca).
4. Escribe el **Lote** (o varios separados por coma, punto y coma o salto de línea; **máximo 9 lotes por tarea**).
   - El lote `"Empacadora"` está disponible únicamente para coordinadores de la sección **Empacadora** y no puede mezclarse con lotes de campo en la misma tarea.
5. Pulsa **Siguiente →** para agregar la fila a **Labores asignadas** (opcionalmente puedes usar el botón **Voz** en navegadores compatibles para dictar la labor, los operativos y decir `"siguiente"`).
6. Cuando termines de cargar las asignaciones, pulsa **Guardar asignación →**. En esta etapa aún **no** se capturan cantidades ni horas.

### 3.2 Reparto (confirmación de asistencia)

Abre **Reparto** (vista **JORNADA DE HOY**):

1. Toca la jornada programada para abrirla en el panel de **REPARTO DE HOY**.
2. Confirma la asistencia de cada trabajador como **Presente** o **Ausente** y selecciona su **Novedad** si aplica (`Ninguna`, `Llegada tarde`, `Ausencia`, `Incapacidad`, `Permiso`):
   - Toda novedad de ausencia (`Ausencia`, `Incapacidad`, `Permiso`) exige asistencia `Ausente`, y viceversa.
   - La asistencia debe coincidir en todas las tareas asignadas al mismo trabajador.
3. Si requieres ajustar asignaciones, puedes reasignar o agregar tareas antes o durante la jornada.
4. Pulsa **Iniciar jornada →**. El sistema exige que la jornada tenga al menos una tarea y no queden trabajadores con asistencia pendiente.

> [!IMPORTANT]
> Al pulsar **Iniciar jornada →**, las tareas con varios lotes se dividen en filas individuales por lote, la asistencia confirmada queda bloqueada y la cantidad/horas se reinician (`0` y vacío) para registrar el rendimiento real del día.

### 3.3 Cierre (rendimiento, horas y envío)

Abre **Cierre** (o continúa tras iniciar la jornada):

1. Para cada tarea de un trabajador **Presente**, ingresa:
   - **Cantidad realizada** (`>= 0`, en la unidad fija de la labor).
   - **Horas trabajadas** (`> 0`). El total acumulado por trabajador en el reporte **no puede superar 9 horas diarias** (**7 horas los miércoles**).
   - **Observación** opcional (máximo 200 caracteres).
   *(Las tareas de trabajadores **Ausentes** mantienen cantidad `0` y horas `0` o vacías).*
2. Pulsa **Guardar avance** para guardar sin cerrar todavía la jornada.
3. Al concluir el turno, pulsa **Cerrar jornada y enviar →** y confirma en el diálogo **¿Cerrar la jornada y enviar el reporte?**.

El envío se bloquea si falta alguna hora en trabajadores presentes, si queda asistencia pendiente, si el reporte no tiene tareas o si la fecha de la jornada pertenece a un **período de nómina cerrado** (`CERRADO`). Una vez enviado, pasa a estado `ENVIADO` y queda bloqueado.

### 3.4 Historial y exportación a Excel

En **Historial** verás primero los borradores y jornadas en curso seguidos de los reportes enviados (usa **Cargar reportes anteriores** si necesitas cargar páginas más antiguas).

Pulsa **Excel** en cualquier reporte para descargar `RDT_<Finca>_<AAAAMMDD>.xlsx` con el libro corporativo completo de **10 hojas** (`RDT`, `Lista_Trabaja`, `Lista_Labores`, `Fincas`, `Archivo`, `Usuarios`, `BD`, `Analisis`, `Control Horas -- Areas` y `Detalle Labor`) listo para revisión de nómina. Si una tarea tenía varios lotes (hasta 9), cada lote se distribuye en sus columnas correspondientes, los trabajadores ausentes se agrupan al final de la hoja `RDT` separados por **5 filas con el mismo diseño de tabla y fórmulas activas** y el libro incluye además 50 filas editables al final.

> [!NOTE]
> Las labores base del catálogo ya incluyen códigos externos SAP y tarifas de referencia cuando aplican; cualquier labor personalizada o tarifa especial que aún no tenga valor configurado puede completarse desde el módulo de **Nómina** antes de cerrar el período.

## 4. Módulo de Administración (`FARM_ADMIN` y `ADMIN`)

Disponible en la barra lateral para cuentas administrativas:

- **Dashboard:** consulta totales de operativos, coordinadores, labores, tasa de cierre y asistencia promedio con gráficos interactivos (ventana de 7, 14 o 30 días), filtra los últimos reportes por estado/sección (y por finca si eres `ADMIN`), consulta su detalle y descarga cualquier reporte en **Excel**.
- **Coordinadores:** crea, edita o elimina coordinadores, define su sección (`Campo`/`Empacadora`), fincas autorizadas, cuadrilla de operativos a cargo y restablece su contraseña. *(Un coordinador multifinca solo puede ser editado o eliminado por el Administrador general).*
- **Operativos:** agrega, edita (código/nombre sincronizados automáticamente en reportes abiertos) o elimina trabajadores del padrón de la finca siempre que no estén programados en un prereparto pendiente (`BORRADOR`) ni tengan tareas en una jornada activa (`EN_JORNADA`).
- **Labores:** crea, edita u oculta labores personalizadas por finca (o globales siendo `ADMIN`). No se puede cambiar la unidad o sección de una labor mientras esté en uso en una jornada activa.
- **Almacenista:** crea, edita o elimina la cuenta `ALMACENISTA` de nómina manteniendo la regla de **un almacenista por finca**.
- **Fincas** *(solo `ADMIN`)*: registra nuevas fincas dinámicas o edita su sociedad, código externo (SMSolucion) y código de documento. No se permite eliminar una finca si tiene usuarios, operativos, reportes o períodos asociados.
- **Administrativos** *(solo `ADMIN`)*: gestiona las cuentas `FARM_ADMIN` manteniendo la regla de **un administrativo por finca**.

## 5. Módulo de Nómina (Almacenista por finca)

Cada finca admite un único usuario con rol **Almacenista** (`ALMACENISTA`), creado desde la pestaña **Almacenista** del panel de Administración por el **Administrativo de Finca** (o el **Administrador General**). Al iniciar sesión (en escritorio o móvil `<= 760px`), el almacenista accede directamente a su vista de **Nómina** con tres pestañas:

1. **Reportes RDT:** lista los reportes en estado `ENVIADO` de su finca agrupados por fecha (filtrables en un panel colapsable por año/semana ISO, rango de fechas, sección y estado de nómina `PENDIENTE` / `REVISADO` / `LIQUIDADO`), mostrando chips de cumplimiento para **Campo** y **Empacadora**.
   - Cuando **ambas secciones (`Campo` y `Empacadora`)** estén en estado `ENVIADO` para un día, se habilita el botón **Excel del día** para descargar el libro corporativo diario unificado (`RDT_<Finca>_<AAAA-MM-DD>.xlsx`).
   - Desde **Revisar / Liquidar** puede corregir cantidades, horas (respetando el tope diario de 9 h / 7 h miércoles) o novedades y diligenciar el **Período de Pago**, **Código Labor**, **Valor Unidad** y **% Recargo** mientras el reporte no esté `LIQUIDADO` ni pertenezca a un período cerrado, además de exportar el reporte individual a Excel.
2. **Tarifas y Códigos:** permite visualizar los códigos configurados de su finca (**Cód. Finca SMSolucion** y **Código Documento**), crear o eliminar/desactivar labores propias de la finca y definir códigos externos, valor por unidad (incluyendo decimales) y % de recargo base para cada labor.
3. **Consolidados por Período:** permite crear períodos de pago sin solapamiento de fechas (con selectores de **Año y Semana ISO** o rango personalizado), consultarlos desde el desplegable de períodos con **vista previa automática** (5 KPIs y tablas **Resumen por Trabajador** y **Resumen por Labor**), cerrarlos (el sistema valida que todas las tareas presentes tengan tarifa, congela los valores aplicados y marca los reportes `ENVIADO` del rango como `LIQUIDADO`) o reabrirlos (devolviendo los reportes a `REVISADO` si se requiere ajustar algo), y descargar el libro Excel consolidado (`Nomina_<Finca>_<Periodo>.xlsx`, hasta 93 días por exportación) con las hojas `RDT Consolidado`, `Nómina Trabajadores` y `Resumen Labores`.

## 6. Catálogo base de labores y unidades

El catálogo base precargado incluye **316 labores** (`225` de `Campo` y `91` de `Empacadora`, de las cuales `308` ya incluyen código externo SAP y tarifa base `unitValue`) organizadas en **8 procesos** (`Cultivo / campo`, `Calidad`, `Empacadora`, `Fertilización`, `Sanidad`, `Cable vía / infraestructura`, `Apoyo / otros` y `Drenaje`). Tanto el administrador como el almacenista pueden ampliar o adaptar este catálogo por finca desde el sistema. Ejemplos de labores principales:

| Sección | Proceso | Ejemplos de labores (`id`) y unidad |
| --- | --- | --- |
| `Campo` | Cultivo / campo | **Hectárea:** `desmache`, `embolse`, `nutricion-foliar`, `control-malezas`, `amarre-apuntalado` · **Hora:** `repique`, `moko-revision`, `moko-erradicacion` · **Bulto:** `fertilizante` · **Metro:** `drenaje-limpieza` · **Mata:** `guantelete`, `resiembra` |
| `Campo` | Calidad / Fertilización / Sanidad / Drenaje / Cable vía | **Hora:** `calibracion` · **Bulto:** `fert-potasio-con-caciqueo`, `fert-hydran-con-caciqueo` · **Hectárea:** `fumigacion-h-contacto`, `cirugia-sigatoka` · **Racimo:** `embolse-x-bacota`, `amarre-x-bacota` |
| `Empacadora` | Empacadora / Apoyo | **Caja:** `seleccion`, `clasificacion`, `empaque`, `tapa`, `cartonero`, `sello`, `peso`, `m-base`, `armada-cajas-plasticas` · **Hora:** `recepcion-barcadilla`, `aseo-orden`, `mantenimiento-locativo`, `cargue-de-pallet-bodega`, `permiso-remunerado`, `otros`, `porteria` · **Jornal:** `vacaciones`, `dias-de-no-embarque-jornada-especial` |

## 7. Preguntas frecuentes

- **«Ya existe un RDT para esa finca, tipo y fecha. Ábrelo desde el historial.»** Ya creaste el reporte de ese día para tu finca y sección (`Campo` o `Empacadora`); ábrelo desde **Historial** o **Reparto / Jornada de hoy**.
- **«Las horas acumuladas del trabajador … no pueden superar 9 (o 7) horas diarias.»** Revisa la suma de horas asignadas al mismo trabajador entre todas sus tareas del reporte (el tope es **9 horas** de lunes, martes, jueves, viernes, sábado y domingo, y **7 horas los miércoles**).
- **«Este reporte fue modificado en otro dispositivo o pestaña…»** Otra sesión guardó cambios más recientes durante la jornada activa; recarga el reporte antes de volver a guardar para no sobrescribir datos.
- **«No tienes permiso para… / El trabajador no pertenece a tu cuadrilla.»** Verifica que el trabajador esté asignado al coordinador y pertenezca a la finca seleccionada desde **Administración**.
- **«Inicia sesión para continuar.»** Tu sesión de 8 horas expiró o fue revocada tras un cambio de usuario/contraseña; vuelve a iniciar sesión.
- **«La fecha del reporte pertenece al período cerrado … Reábrelo antes de enviar el reporte.»** El Almacenista ya cerró el período de nómina que cubre esa fecha; solicita que lo reabra temporalmente si necesitas enviar ese RDT.
- **Necesito corregir un reporte en estado `ENVIADO`.** Por control operativo, los coordinadores no pueden editar un reporte enviado; solicita la revisión al **Almacenista** de tu finca, quien puede ajustar cantidades, horas o novedades desde el módulo **Nómina** antes de cerrar el período de pago.
