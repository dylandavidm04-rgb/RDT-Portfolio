# Diagrama Entidad-Relación (ER) — RDT Digital

Esquema PostgreSQL (`public`, 12 tablas) definido en [schema.js](../../src/db/schema.js).

## Diagrama visual (SVG)

![Diagrama ER — RDT Digital](./diagrama-er-rdt.svg)

## Diagrama Mermaid

```mermaid
erDiagram
    farms ||--o| farm_settings : "farm"
    farms ||--o{ users : "farm"
    farms ||--o{ coordinator_farms : "farm"
    farms ||--o{ workers : "farm"
    farms ||--o{ labors : "farm"
    farms ||--o{ reports : "farm"
    farms ||--o{ payroll_periods : "farm"

    users ||--o{ sessions : "user_id"
    users ||--o{ coordinator_farms : "user_id"
    users ||--o{ coordinator_workers : "user_id"
    users ||--o{ reports : "user_id"
    users ||--o{ reports : "payroll_reviewed_by"
    users ||--o{ payroll_periods : "created_by"

    workers ||--o{ coordinator_workers : "worker_id"
    reports ||--o{ report_details : "report_id"

    farms {
        text name PK
        text company
        text external_code
        integer document_code
        boolean is_active
        text created_at
    }

    farm_settings {
        text farm PK,FK
        text external_code
        integer document_code
        text updated_at
    }

    users {
        text id PK
        text username UK
        text name
        text farm FK
        text role
        text coordinator_type
        text password_salt
        text password_hash
        text created_at
    }

    sessions {
        text token_hash PK
        text user_id FK
        bigint expires_at
        text created_at
    }

    coordinator_farms {
        text user_id PK,FK
        text farm PK,FK
    }

    workers {
        bigint id PK
        text farm FK
        text code
        text name
        text created_at
    }

    coordinator_workers {
        text user_id PK,FK
        bigint worker_id PK,FK
    }

    labors {
        bigint id PK
        text code
        text name
        text unit
        text process
        text coordinator_type
        text farm FK
        boolean is_active
        text external_code
        numeric unit_value
        numeric surcharge_pct
        text created_at
    }

    reports {
        text id PK
        text user_id FK
        text farm FK
        text coordinator_name
        text coordinator_type
        text date
        text company
        text section
        text status
        text period_code
        text payroll_status
        text payroll_reviewed_by FK
        text payroll_reviewed_at
        text updated_at
    }

    report_details {
        bigint id PK
        text report_id FK
        integer position
        text worker_code
        text worker_name
        text labor_id
        text location
        float8 quantity
        text unit
        float8 hours
        text novelty
        text observation
        text attendance
        numeric unit_value
        numeric surcharge_pct
        text external_labor_code
    }

    payroll_periods {
        text id PK
        text farm FK
        text period_code
        text start_date
        text end_date
        text status
        text created_by FK
        text created_at
        text closed_at
    }

    app_metadata {
        text key PK
        text value
    }
```

## Resumen de tablas

| Tabla | Rol en el sistema | Relaciones principales |
| --- | --- | --- |
| `farms` | Catálogo maestro de fincas y sociedad | Referenciada por 7 tablas (`ON UPDATE CASCADE`) |
| `farm_settings` | Parámetros externos por finca (1:1) | `farm` -> `farms.name` (`ON DELETE CASCADE`) |
| `users` | Cuentas (`COORDINATOR`, `FARM_ADMIN`, `ALMACENISTA`, `ADMIN`) | `farm` -> `farms.name` |
| `sessions` | Sesiones activas por hash SHA-256 | `user_id` -> `users.id` (`ON DELETE CASCADE`) |
| `coordinator_farms` | Asignación M:N de coordinadores a fincas | `user_id` -> `users.id`, `farm` -> `farms.name` |
| `workers` | Padrón de operativos por finca | `farm` -> `farms.name` |
| `coordinator_workers` | Operativos asignados a cada coordinador | `user_id` -> `users.id`, `worker_id` -> `workers.id` |
| `labors` | Catálogo global (`farm IS NULL`) y personalizado por finca | `farm` -> `farms.name` |
| `reports` | Cabecera diaria del RDT y estado de nómina | `farm` -> `farms.name`, `user_id` / `payroll_reviewed_by` -> `users.id` (`ON DELETE SET NULL`) |
| `report_details` | Líneas de tareas y fotografía histórica de tarifas | `report_id` -> `reports.id` (`ON DELETE CASCADE`) |
| `payroll_periods` | Períodos de liquidación con trigger anti-solapamiento | `farm` -> `farms.name`, `created_by` -> `users.id` (`ON DELETE SET NULL`) |
| `app_metadata` | Metadatos internos de seed e inicialización | Independiente |

## Integridad, bloqueos e índices clave

- **Claves foráneas hacia `farms(name)` (`ON UPDATE CASCADE`):** activas en `farm_settings` (además `ON DELETE CASCADE`), `users`, `coordinator_farms`, `workers`, `labors`, `reports` y `payroll_periods`.
- **Precisión financiera y `CHECK` constraints:** `unit_value` y `surcharge_pct` en `NUMERIC(12, 4)` (`unit_value >= 0`, `surcharge_pct` en `[0, 500]`); coherencia obligatoria de `role`, `farm` y `coordinator_type` en `users`; fechas ISO `YYYY-MM-DD` y `start_date <= end_date` en `payroll_periods`; estados válidos en `reports` y `report_details`.
- **Control de concurrencia y no solapamiento:** trigger `rdt_payroll_periods_no_overlap_trg` con `pg_advisory_xact_lock(hashtext(NEW.farm))` (`ERRCODE '23P01'` → HTTP `409`), más serialización transaccional por finca en envío de reportes (`POST /api/reports/:id/send`), edición de nómina y cierre/reapertura de períodos.
- **Índices principales:** unicidad insensible a mayúsculas en `farms` y `users`, unicidad parcial 1:1 por finca para `FARM_ADMIN` y `ALMACENISTA`, `UNIQUE (farm, date, coordinator_type, user_id)` en `reports`, e índices operativos `users_role_farm_idx`, `sessions_expiry_idx`, `sessions_user_id_idx`, `payroll_periods_farm_dates_idx`, `payroll_periods_farm_status_dates_idx`, `reports_user_date_idx`, `reports_farm_date_updated_idx`, `reports_farm_status_date_idx`, `reports_user_status_date_idx`, `reports_payroll_idx`, `report_details_labor_lower_idx` y `report_details_worker_code_idx`.
