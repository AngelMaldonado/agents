# Entidades y modelo de datos

Fuente de verdad del esquema: las 84 migraciones SQL en [`server/migrations/`](../server/migrations/) (`001_init.sql` a `084_devices.sql`), ejecutadas una sola vez en orden al arrancar `agents-server` (`server/src/db.ts`). Existen **72 tablas activas** en el esquema `public`.

## Qué vive dónde

| Dato                                                                                                                                                                 | Dónde vive                                      | Notas                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------- |
| Personas, agentes, conversaciones/trabajos, corridas, eventos, buzón, entregas, accesos, vault, servicios internos, revisiones, aprendizajes, reparaciones, WhatsApp | Postgres 18, esquema **`public`**               | 72 tablas activas gestionadas por `server/migrations/`                            |
| Workflows durables, pasos, colas (`person:<id>`, `sandboxes`), schedules cron (`agent:<id>:*`), señales `send`/`recv`                                                | La misma base Postgres, esquema **`dbos`**      | DBOS crea y migra sus tablas al arrancar; la app no escribe SQL directo ahí       |
| Sesiones de números propios de WhatsApp (puente Go whatsmeow)                                                                                                        | La misma base Postgres, esquema **`whatsmeow`** | Sólo para números propios (`whatsapp/`); `cuby-whatsapp` vive en `public`         |
| Sesiones de `pi`, `~/work` y perfil de Chrome (`browser/`)                                                                                                           | Volumen Docker por agente (`AgentState`)        | `agents-<instancia>-agent-<id>` montado en `~/state`                              |
| Archivos de entrada/salida y snapshots de navegador                                                                                                                  | Disco del servidor bajo `AGENTS_DATA`           | Postgres guarda rutas en `files`; snapshots en `AGENTS_DATA/snapshots/<run>.json` |
| Último frame y miniatura en vivo por agente                                                                                                                          | Memoria del proceso `agents-server`             | No se persisten los frames intermedios                                            |
| Métricas históricas de CPU, RAM, cola y costo                                                                                                                        | Prometheus / Grafana                            | Scrapeo a `:9464/metrics`                                                         |
| Enlaces firmados de 7 días para webhooks                                                                                                                             | Efímeros (sin tabla)                            | HMAC derivado de `AGENTS_MASTER_KEY` + `run_id` + caducidad                       |

## Convenciones del esquema

- Claves primarias `bigint generated always as identity` (salvo borradores/diseños y jobs que usan `uuid`, o tablas de relación/configuración con clave natural).
- Fechas en `timestamptz`.
- Estados como `text` con restricciones `check` en vez de tipos `enum` de Postgres, para evolucionar estados con migraciones simples.
- Columnas cifradas con sufijo **`_enc`** (AES-GCM con `AGENTS_MASTER_KEY`; perder esa llave vuelve ilegible todo el vault, las keys y los secretos de webhooks).
- Tokens guardados como `sha256` en columnas `bytea` con sufijo **`_hash`**, nunca en claro.
- Integridad entre agente y conversación reforzada con claves foráneas compuestas `(agent_id, conversation_id)` en `runs` y `messages`.

---

## Diagramas de relaciones (ER por dominio)

### 1. Núcleo: personas, agentes, conversaciones/trabajos, corridas y buzón

```mermaid
erDiagram
  people ||--o{ sessions : "entra con"
  people ||--o{ devices : "autoriza dispositivo"
  people ||--o{ invites : "recibe"
  people ||--o{ provider_keys : "tiene"
  people ||--o| proxy_accounts : "usa"
  people ||--o{ pins : "fija"
  people ||--o{ agents : "es duena de"
  people ||--o{ agent_shares : "recibe compartido"
  people ||--o{ agent_aliases : "nombra con alias"
  people ||--o{ agent_transfers : "transfiere o copia"

  agents ||--|| agent_webhooks : "expone"
  agents ||--o{ agent_shares : "se comparte en"
  agents ||--o{ agent_aliases : "tiene alias"
  agents ||--o{ agent_contacts : "escribe a"
  agents ||--o{ conversations : "lleva"
  agents ||--o{ runs : "ejecuta"
  agents ||--o{ messages : "recibe"
  agents ||--o{ webhook_deliveries : "avisa con"

  conversations ||--o{ runs : "agrupa"
  conversations ||--o{ messages : "contiene"
  conversations ||--o{ job_evaluations : "se evalua en"
  conversations ||--o{ flows : "lleva lista de tareas"

  runs ||--o{ messages : "atiende"
  runs ||--o{ run_events : "emite"
  runs ||--o{ files : "produce out"
  runs ||--o{ webhook_deliveries : "origina"
  messages ||--o{ files : "adjunta in"

  flows ||--o{ flow_steps : "tiene tareas"
  flows ||--o{ flow_events : "registra saga"
  flows ||--o{ flow_facts : "acumula hechos"
```

### 2. Accesos, Vault, API Keys, MCP y Servicios internos

```mermaid
erDiagram
  people ||--o{ credentials : "guarda en vault"
  people ||--o{ person_keys : "registra API keys"
  people ||--o{ person_mcp : "registra MCP"
  people ||--o{ internal_services : "define si es dev"

  credentials ||--o{ credential_grants : "se concede en"
  agents ||--o{ credential_grants : "usa login"
  credentials ||--o{ credential_uses : "audita uso"
  agents ||--o{ profile_purges : "purga cookies"

  person_keys ||--o{ person_key_grants : "se concede en"
  agents ||--o{ person_key_grants : "recibe marcador agk"

  person_mcp ||--o{ person_mcp_grants : "se concede en"
  agents ||--o{ person_mcp_grants : "monta MCP"
  agents ||--o{ mcp_sessions : "mantiene OAuth"
  agents ||--o{ mcp_logouts : "cierra OAuth"

  internal_services ||--o{ internal_service_grants : "se concede en"
  agents ||--o{ internal_service_grants : "alcanza via proxy"
  internal_services ||--o{ internal_service_keys : "emite llave SSH"
  agents ||--o{ internal_service_keys : "posee ed25519"

  agents ||--o{ agent_secrets : "legado por resolver"
```

### 3. Asistente, revisiones, aprendizaje (M9), cambios, reparaciones e imágenes

```mermaid
erDiagram
  people ||--o{ assistant_drafts : "prepara borrador"
  agents ||--o{ assistant_drafts : "nace de"
  people ||--o{ agent_designs : "diseno legado"
  agents ||--o{ agent_revisions : "versiona"
  agents ||--o{ harness_tunes : "ajusta harness"
  agents ||--o{ agent_changes : "registra historial"
  agents ||--o{ agent_lessons : "aprende notas y procs"
  conversations ||--o{ agent_lessons : "origina"

  agents ||--o{ agent_diagnoses : "diagnostica"
  agents ||--o{ agent_repairs : "propone reparacion"
  runs ||--o{ agent_repairs : "detecta en"

  people ||--o{ computer_update_jobs : "programa lote"
  computer_update_jobs ||--o{ computer_update_items : "actualiza"
  agents ||--o{ computer_update_items : "se valida en"
  agents ||--o{ sandbox_image_checks : "verifica imagen"
```

### 4. WhatsApp y simulador por chat

```mermaid
erDiagram
  people ||--o{ whatsapp_numbers : "administra"
  people ||--o{ whatsapp_link_codes : "vincula telefono"
  people ||--o{ cuby_whatsapp_usage : "consume cuota"
  people ||--o| whatsapp_group_photos : "foto de grupo"

  whatsapp_numbers ||--o{ whatsapp_phones : "autoriza"
  whatsapp_numbers ||--o{ whatsapp_chats : "rutea"
  whatsapp_numbers ||--o{ whatsapp_agent_phones : "habilita por agente"
  whatsapp_numbers ||--o{ whatsapp_groups : "crea grupo"
  whatsapp_numbers ||--o{ whatsapp_direct_chats : "chat directo"
  whatsapp_numbers ||--o{ whatsapp_supplier_threads : "hilo proveedor"

  agents ||--o{ whatsapp_agent_phones : "atiende"
  agents ||--o{ whatsapp_notices : "notifica"
  agents ||--o{ whatsapp_outbound : "envia"
  agents ||--o{ whatsapp_deferred : "difiere envio"
  agents ||--o{ whatsapp_log : "audita"
  agents ||--o{ whatsapp_sim_on : "activa sim por tel"
  agents ||--o{ whatsapp_sim_chats : "chat simulado"
  agents ||--o{ whatsapp_sim_messages : "mensajes sim"
  agents ||--o{ whatsapp_sim_actors : "actor automatico"
```

---

## Catálogo completo de entidades (72 tablas activas)

### A. Personas, acceso, proveedores y configuración (8)

| Tabla            | Mig.  | Clave / Relaciones                                      | Propósito y columnas clave                                                                                                             |
| ---------------- | ----- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `people`         | `001` | PK `id`; `key` único                                    | Usuarios de Agents (`name`, `key`, `avatar_seed`, `run_quota` 0–60 por defecto 3, `dev` de `076` para servicios internos)              |
| `sessions`       | `001` | PK `token_hash`; FK `person_id`                         | Sesiones web (`agents_session`); guarda `admin_until` cuando el PIN de admin está activo                                               |
| `devices`        | `084` | PK `id`; `token_hash` único; FK `person_id`, `agent_id` | Tokens revocables de dispositivo/puente (`Authorization: Device <token>`, sha256, sin admin, acotables a un `agent_id`, `revoked_at`)  |
| `invites`        | `001` | PK `code_hash`; FK `person_id`                          | Enlaces de acceso de un solo uso con caducidad (`expires_at`, `used_at`)                                                               |
| `provider_keys`  | `001` | PK `(person_id, provider)`                              | API key de OpenAI por persona (`provider = 'openai'` desde `002`, `key_enc`, `last4`)                                                  |
| `proxy_accounts` | `001` | PK `person_id`                                          | CLIProxyAPI propio opcional de una persona (`url`, `key_enc`, `last4`)                                                                 |
| `settings`       | `001` | PK `key`                                                | Configuración global JSONB (catálogo de modelos GPT, tope global de sandboxes ≤ 60, límites por corrida, seguimiento de release `029`) |
| `pins`           | `014` | PK `(person_id, kind, ref_id)`                          | Elementos fijados por cada persona en la barra lateral                                                                                 |

### B. Agentes, compartidos y contactos (6)

| Tabla             | Mig.  | Clave / Relaciones                                                         | Propósito y columnas clave                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------- | ----- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents`          | `001` | PK `id`; FK `person_id`, `whatsapp_number_id`                              | Entidad central del agente: `name`, `role` (contrato), `soul`/`style` (`062`), `ideas` (`064`), `model`, `seed`, `state_ref` (volumen Docker), `config_revision` (`003`), `harness` y `harness_image` (`004`), `inactivity_hours` (`042`), `simulated_payments` (`048`), `simulated_card` (`058`), `whatsapp_enabled` (`067`, default `true`), `whatsapp_notify` (`018`), `notes_watermark` (`078`), `sim_model` (`079`), retiro suave `deleted_at` |
| `agent_webhooks`  | `001` | PK/FK `agent_id`; `in_token` único                                         | Credenciales de entrada (`/hooks/<in_token>`, `in_secret_enc`) y salida (`out_url`, `out_secret_enc`) con fechas de rotación                                                                                                                                                                                                                                                                                                                        |
| `agent_shares`    | `012` | PK `(agent_id, person_id)`                                                 | Personas con las que el dueño comparte el agente (ejecutan tareas en sus propias conversaciones con visibilidad aislada)                                                                                                                                                                                                                                                                                                                            |
| `agent_aliases`   | `028` | PK `(person_id, agent_id)`                                                 | Alias cortos por persona para invocar agentes (p. ej. en WhatsApp o búsqueda)                                                                                                                                                                                                                                                                                                                                                                       |
| `agent_transfers` | `031` | PK `id`; FK `agent_id`, `copy_id`, `from_person`, `to_person`, `by_person` | Bitácora de transferencias de dueño y copias de agentes (`kind`, `detail`, `at`)                                                                                                                                                                                                                                                                                                                                                                    |
| `agent_contacts`  | `067` | PK `id`; FK `agent_id`; único `(agent_id, lower(name))`                    | Directorio de contactos del agente (`name`, `phone`, `note`, `memory_person_id`) a los que puede avisar por `whatsapp_notify`                                                                                                                                                                                                                                                                                                                       |

### C. Conversaciones, Trabajos, corridas, buzón, archivos y entregas (7)

| Tabla                | Mig.  | Clave / Relaciones                                                                                                  | Propósito y columnas clave                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ----- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversations`      | `001` | PK `id`; FK `agent_id`, `person_id`; único parcial `is_default`                                                     | Tabs y **Trabajos** del agente: `pi_session_id`, `title`, `client_key` (UUID idempotente), `is_default` (Principal), `archived_at`, `deleted_at`, `whatsapp_key` (`019`), metadatos de Trabajo (`goal`, `status` `open`/`done`/`closed`, `end_reason`, `summary`, `result`, `closed_at`, `origin`, `rating`, `rating_note`, `042`), snapshot de aprendizajes (`playbook`, `playbook_goal`, `taught`, `061`), `updated_at` (`069`) |
| `runs`               | `001` | PK `id`; FK `(agent_id, conversation_id)`, `person_id`; `workflow_id` único; índice único `runs_one_live_per_agent` | Corridas durables en DBOS: `kind` (`task`/`initialize`/`browser`), `definition` (snapshot inmutable de contrato/modelo/harness/imagen), `priority` (`0` admin / `10` resto), `status`, `state` (personaje), 4 tokens como `*_hash` (`bootstrap`, `session`, `llm`, `proxy`), `container_id`, `answer` (markdown), `cost`, `tokens`, `event_seq`, `end_reason`                                                                     |
| `run_events`         | `001` | PK `(run_id, seq)`                                                                                                  | Flujo ordenado de eventos de una corrida (`text`, `tool`, `tool_end`, `steer`, `follow_up`, `status`, `blocked`, `error`, `system`) usado para deltas y reconexión del Hub WS                                                                                                                                                                                                                                                     |
| `messages`           | `001` | PK `id`; FK `(agent_id, conversation_id)`, `person_id`, `run_id`; único `(agent_id, dedupe_key)`                    | Buzón unificado de entrada (`source`: `web`/`hook`/`cron`/`whatsapp`/`flow`, `sender`, `schedule_name`, `text`, `context`, `dedupe_key`, `routed_as`: `new_run`/`queued_with`/`follow_up`/`unblock`/`queued`/`steer`/`cleared` en `074`, `routed_at`)                                                                                                                                                                             |
| `files`              | `001` | PK `id`; FK `message_id` o `run_id`                                                                                 | Adjuntos de entrada (`direction = 'in'`) y entregables de `~/work/out/` (`direction = 'out'`); guarda `name`, `path` relativo a `AGENTS_DATA`, `mime`, `size`                                                                                                                                                                                                                                                                     |
| `webhook_deliveries` | `001` | PK `id`; FK `agent_id`, `run_id`, `resend_of`                                                                       | Entregas del webhook de salida (`event`, `url`, `payload`, `status` `pending`/`delivered`/`failed`, `attempts`, `last_code`, `last_error`, `next_at`, `workflow_id`)                                                                                                                                                                                                                                                              |
| `job_evaluations`    | `042` | PK `id`; FK `conversation_id`, `agent_id`                                                                           | Evaluación automática al cerrar un trabajo (`status`, `metrics`, `scores`, `overall`, `comment`, `suggestions`, `model`, `tokens`)                                                                                                                                                                                                                                                                                                |

### D. Listas de tareas de un trabajo (4) y encargos históricos (2)

| Tabla                               | Mig.  | Clave / Relaciones                                                                              | Propósito y columnas clave                                                                                                                                                                                   |
| ----------------------------------- | ----- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `flows`                             | `041` | PK `id`; FK `agent_id`, `run_id`, `conversation_id`; único 1 `running` por conversación (`047`) | Lista de tareas de un trabajo (creada por `task_plan` o por el dueño; `recipe` ahora siempre `null` tras `082`): `title`, `status`, `waiting_for`, `waiting_since`, `result`, `summary`, `wakes`, `deadline` |
| `flow_steps`                        | `041` | PK `id`; FK `flow_id`, `delegation_id`                                                          | Tareas individuales de la lista (`key`, `position`, `title`, `kind`: `agent`/`subagent`/`question`/`wait`, `depends`, `spec`, `status` incluyendo `blocked`/`removed` en `047`, `result`, `note`, `until`)   |
| `flow_events`                       | `041` | PK `id`; FK `flow_id`                                                                           | Saga cronológica de todo lo ocurrido sobre la lista de tareas (`step_key`, `kind`, `text`, `data`, `at`)                                                                                                     |
| `flow_facts`                        | `041` | PK `id`; FK `flow_id`                                                                           | Hechos acumulados durante la ejecución de la lista (`source`, `text`, `at`)                                                                                                                                  |
| `delegations` _(histórico)_         | `039` | PK `id`; FK `agent_id`, `run_id`, `conversation_id`, `number_id`, `flow_step_id`                | Encargos delegados por WhatsApp (**retirados en `082`**: las filas activas se cancelaron y el histórico se conserva sólo para consulta)                                                                      |
| `delegation_messages` _(histórico)_ | `039` | PK `id`; FK `delegation_id`                                                                     | Mensajes históricos de encargos retirados en `082`                                                                                                                                                           |

### E. Creación, revisiones, ajustes, aprendizajes, autodiagnóstico e imágenes (12)

| Tabla                      | Mig.  | Clave / Relaciones                                                                                | Propósito y columnas clave                                                                                                                                                                                                                                        |
| -------------------------- | ----- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assistant_drafts`         | `070` | PK `id` (`uuid`); FK `person_id`, `created_agent_id`                                              | Borradores del asistente de 5 pasos (`step`, `prompt`, `problem_statement`, `questions`, `answers`, `contract`, `contract_edited`, `ideas`, `suggestions`, `secrets`/`saved_secrets`, `accesses`, `whatsapp`, `contacts`, `avatar_seed`, `name`)                  |
| `agent_designs` _(legado)_ | `003` | PK `id` (`uuid`); FK `person_id`, `agent_id`, `applied_agent_id`, `init_run_id`                   | Diseñador conversacional y Automejora antiguos (`/api/designs` responde `410`; se conserva para inicializaciones heredadas e historial)                                                                                                                           |
| `agent_revisions`          | `004` | PK `(agent_id, revision)`                                                                         | Historial inmutable de cada definición aprobada del agente (`name`, `role`, `model`, `harness`, `image`)                                                                                                                                                          |
| `harness_tunes`            | `059` | PK `id`; FK `agent_id`, `person_id`                                                               | Solicitudes de ajuste manual del harness desde Avanzado (`base_revision`, `harness`, `summary`, `status`, `error`, `revision`)                                                                                                                                    |
| `agent_changes`            | `065` | PK `id`; FK `agent_id`, `person_id`, `run_id`, `conversation_id`, `undone_by`                     | Historial de autoajustes desde chat (`agents-self`) y ediciones del dueño (`actor` en `066`, `kind`, `summary`, `before`, `after`, `undone_at`) con soporte de Deshacer                                                                                           |
| `agent_lessons`            | `078` | PK `id`; FK `agent_id`, `conversation_id`, `replaced_by`; índice GIN `search`                     | Aprendizajes al estilo Nod (M9): `kind` (`note` \| `procedure`), `title`, `text`, `stated` (Confirmado), `sources` (citas a mensajes del dueño), `helpful`/`harmful`, `owner_edited`, `archived_at`/`archived_reason` («Olvidado»), `search` (`tsvector` español) |
| `agent_diagnoses`          | `037` | FK `agent_id`, `person_id`, `run_id`                                                              | Caché de diagnósticos runtime de «Revisar configuración» (`revision`, `report`, `checked_at`; caduca a los 5 min o al cambiar revisión)                                                                                                                           |
| `agent_repairs`            | `036` | PK `id`; FK `agent_id`, `person_id`, `run_id`, `conversation_id`, `decided_by`, `continuation_id` | Propuestas y decisiones de autodiagnóstico y reparación `#29` (`code`, `revision`, `definition_digest`, `request_id`/`request_digest`, `status`, `reason`, `action`, `before`, `automatic`, `policy`, `result`, `expires_at` 24 h)                                |
| `sandbox_images`           | `032` | PK `image_id`                                                                                     | Registro de imágenes de computadora observadas en Docker (`version`, `pi_version`, `development`, `revision`, `dirty`, `pi_checked_at`)                                                                                                                           |
| `sandbox_image_checks`     | `033` | FK `agent_id`, `person_id`                                                                        | Tokens temporales de validación de imagen por agente (`token`, `expires_at`)                                                                                                                                                                                      |
| `computer_update_jobs`     | `035` | PK `id`; FK `person_id`                                                                           | Lotes durables DBOS para actualizar la imagen de varios agentes (`request_id`, `request_hash`, `target`, `pull_ref`, `status`, `message`)                                                                                                                         |
| `computer_update_items`    | `035` | PK `(job_id, agent_id)`                                                                           | Estado por agente dentro de un lote de actualización (`revision`, `definition_digest`, `status`, `error`, `applied_revision`)                                                                                                                                     |

### F. Accesos, Vault, API Keys, MCP y Servicios internos (14)

| Tabla                      | Mig.  | Clave / Relaciones                                             | Propósito y columnas clave                                                                                                                                                                                  |
| -------------------------- | ----- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `credentials`              | `001` | PK `id`; FK `person_id`; único `(person_id, name)`             | Logins de sitios del Vault por persona (`origin`, `login_url`, `username_enc`, `password_enc`, `totp_enc`)                                                                                                  |
| `credential_grants`        | `001` | PK `(credential_id, agent_id)`                                 | Concesión de un login del Vault a un agente                                                                                                                                                                 |
| `credential_uses`          | `001` | PK `id`; FK `credential_id`, `person_id`, `agent_id`, `run_id` | Auditoría de cada `login` y `purge` de cookies (`action`, `ok`, `detail`, `at`)                                                                                                                             |
| `profile_purges`           | `002` | PK `id`; FK `agent_id`, `person_id`, `run_id`                  | Cola de purgas del perfil de Chrome al revocar un acceso (`origin` específico o `null` para perfil entero)                                                                                                  |
| `person_keys`              | `013` | PK `id`; FK `person_id`                                        | API Keys de la persona (`name`, `value_enc`, `domains`, `expose_real`); sustituidas vía `agents-proxy` si tienen dominios                                                                                   |
| `person_key_grants`        | `013` | PK `(key_id, agent_id)`                                        | Concesión de una API Key a un agente                                                                                                                                                                        |
| `person_mcp`               | `013` | PK `id`; FK `person_id`                                        | Servidores MCP de la persona (`name`, `description`, `transport` `http`/`stdio`, `url`, `command`, `args`, `headers`, `env`, `domains`, `expose_real`, `oauth`)                                             |
| `person_mcp_grants`        | `013` | PK `(mcp_id, agent_id)`                                        | Concesión de un servidor MCP a un agente                                                                                                                                                                    |
| `mcp_sessions`             | `075` | PK `(agent_id, server)`                                        | Registro de servidores MCP donde el agente tiene sesión OAuth iniciada (`signed_at`)                                                                                                                        |
| `mcp_logouts`              | `013` | PK `id`; FK `agent_id`                                         | Cola de cierres de sesión OAuth de MCP a ejecutar en la siguiente corrida tras revocar/borrar                                                                                                               |
| `internal_services`        | `076` | PK `id`; FK `person_id`                                        | Servicios internos definidos por personas con `people.dev = true` (`name`, `description`, `kind` `web`/`tcp`/`ssh`, `host`, `port`, `target`, `ssh_user`, `tech`, `checked_at`, `check_ok`, `check_detail`) |
| `internal_service_grants`  | `076` | PK `(service_id, agent_id)`                                    | Concesión de un servicio interno a un agente (validada en tiempo real por `proxy/egress.py`)                                                                                                                |
| `internal_service_keys`    | `077` | PK `(service_id, agent_id)`                                    | Par de llaves SSH ed25519 generado por la plataforma para un agente específico (`public_key`, `private_key`)                                                                                                |
| `agent_secrets` _(legado)_ | `011` | PK `(agent_id, name)`                                          | Secretos previos a `#24` (`value_enc`); migrados a `person_keys` y retenidos aquí únicamente cuando hubo conflicto de valores distintos entre agentes hasta resolverlo                                      |

### G. WhatsApp y Simulador (19)

| Tabla                       | Mig.  | Clave / Relaciones                                                                        | Propósito y columnas clave                                                                                                                                                 |
| --------------------------- | ----- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whatsapp_numbers`          | `018` | PK `id`; FK `owner_id`                                                                    | Números de WhatsApp disponibles: `cuby-whatsapp` (`provider = 'cuby'`) o números propios whatsmeow (`scope`, `alias`, `jid`, `phone`, `status`, `sleep_minutes`, `groups`) |
| `whatsapp_phones`           | `018` | PK `(number_id, phone)`; FK `person_id`                                                   | Lista blanca/autorizaciones por número (`list`, `label`, `supplier` en `030`, `direct` en `038`)                                                                           |
| `whatsapp_chats`            | `018` | PK `(number_id, phone)`; FK `agent_id`, `conversation_id`                                 | Estado de conversación activa por número y teléfono (`reply_to`, `awake_until`, `poll_id`, `poll_options`, `thread_id`)                                                    |
| `whatsapp_agent_phones`     | `021` | PK `(agent_id, number_id, phone)`                                                         | Habilitación granular por agente/número/teléfono (`enabled`)                                                                                                               |
| `cuby_whatsapp`             | `022` | PK `id` (singleton)                                                                       | Configuración global de la integración `cuby-whatsapp` (`enabled`, `mode`, `live_key`/`test_key`, `daily_per_person`, `shown_phone`, `cursor` de long-polling)             |
| `whatsapp_link_codes`       | `022` | FK `person_id`                                                                            | Códigos de vinculación de teléfono por persona (`phone`, `code`, `expires_at`)                                                                                             |
| `cuby_whatsapp_usage`       | `022` | PK `(person_id, day)`                                                                     | Contador diario de mensajes enviados por persona en `cuby-whatsapp`                                                                                                        |
| `whatsapp_notices`          | `023` | PK `id`; FK `agent_id`, `run_id`, `number_id`                                             | Registro de avisos enviados por WhatsApp para evitar duplicados                                                                                                            |
| `whatsapp_groups`           | `025` | PK `id`; FK `number_id`, `owner_id`, `person_id`, `last_agent_id`, `last_conversation_id` | Grupos de WhatsApp administrados por agente/persona (`ref`, `title`, `status`, `pending`, `photo_at`, `member_out` con `reopen` en `063`)                                  |
| `whatsapp_outbound`         | `025` | FK `number_id`, `group_id`, `agent_id`, `conversation_id`                                 | Registro de mensajes salientes enviados a grupos/chats para correlación de respuestas (`message_id`, `text`, `at`)                                                         |
| `whatsapp_group_photos`     | `026` | PK `owner_id`                                                                             | Imagen JPEG configurada por dueño para los grupos de sus agentes                                                                                                           |
| `whatsapp_supplier_threads` | `030` | PK `id`; FK `number_id`, `agent_id`, `conversation_id`                                    | Hilos de conversación con proveedores externos (`phone`, `thread_id`, `last_at`)                                                                                           |
| `whatsapp_direct_chats`     | `038` | PK `(number_id, phone, agent_id)`                                                         | Chats directos 1:1 con invitados marcados «Invitado directo» (`thread_id`, `notice`, `conversation_id`)                                                                    |
| `whatsapp_deferred`         | `046` | PK `id`; FK `agent_id`, `run_id`                                                          | Envíos de WhatsApp programados/diferidos (`input`, `send_at`, `sent_at`, `result`)                                                                                         |
| `whatsapp_log`              | `057` | PK `id`; FK `agent_id`, `conversation_id`, `delegation_id`                                | Bitácora unificada de mensajes entrantes/salientes de WhatsApp por chat (`chat`, `direction`, `author`, `text`, `files`, `ref`, `backfilled`)                              |
| `whatsapp_sim_on`           | `083` | PK `(agent_id, phone)`                                                                    | Interruptor de simulación **por chat/teléfono** (sin fila = WhatsApp real; reemplaza a `agents.simulated_conversations`)                                                   |
| `whatsapp_sim_chats`        | `050` | PK `(agent_id, chat)`; FK `conversation_id`                                               | Vinculación de cada chat simulado con su conversación                                                                                                                      |
| `whatsapp_sim_messages`     | `050` | PK `id`; FK `agent_id`, `conversation_id`, `delegation_id`                                | Mensajes intercambiados dentro del simulador (`chat`, `direction`, `author`, `actor`, `text`, `files`)                                                                     |
| `whatsapp_sim_actors`       | `051` | PK `(agent_id, chat)`                                                                     | Configuración del contacto simulado automático (`persona`, `goal`, `auto`, `replies`, `max_replies`, `stopped`, `seen_id`, `note`)                                         |

---

## Tablas y columnas retiradas en el historial

| Migración | Qué se eliminó / reemplazó                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `002`     | `runs.result` (reemplazado por `runs.answer` en markdown + `files`); `provider_keys.provider` restringido a `'openai'`                                                                     |
| `018`     | `whatsapp_contacts` y `whatsapp_sessions` iniciales (`009`), reemplazados por `whatsapp_numbers`/`whatsapp_phones`/`whatsapp_chats` y luego `agent_contacts` (`067`)                       |
| `061`     | `memories` y `memory_revisions` (`049`), reemplazados por el banco de `agent_lessons`                                                                                                      |
| `078`     | Reconstrucción limpia de `agent_lessons` (se descartó el banco ACE previo; nuevo modelo Notas citadas + Procedimientos con `notes_watermark`)                                              |
| `080`     | `agents.personality` (los sliders movidos de su centro se migraron a notas confirmadas en `agent_lessons`)                                                                                 |
| `081`     | `agents.goal_mode`, `agent_designs.goal_mode` y columnas de presupuesto/auditoría en `conversations` (`budget_usd`, `budget_turns`, `idle_turns`, `audit_rejections`, `budget_noticed_at`) |
| `082`     | Recetas y encargos quitados de `harness` (`flows`/`delegations` tools); encargos activos cancelados, conservando tablas `delegations*` sólo como histórico                                 |
| `083`     | `agents.simulated_conversations` (reemplazado por el interruptor por chat `whatsapp_sim_on`)                                                                                               |

## Cambios fundacionales respecto al POC Buyer y propuestas del 26-oct

De la transición del POC Buyer (SQLite) a Agents v2 (Postgres + DBOS) se consolidaron estas decisiones estructurales:

| POC Buyer (SQLite)                  | Agents v2 (Postgres)                                                          | Motivo                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `tasks`                             | `runs`                                                                        | Una corrida puede atender varios mensajes (seguimientos y desbloqueos)                |
| `tasks.prompt`                      | `messages`                                                                    | El trabajo entra por un buzón único desde cualquier canal                             |
| `tasks.result` (JSON de cotización) | `runs.answer` (markdown) + `files`                                            | Agentes generales sin esquema rígido de salida                                        |
| `artifacts`                         | `files` con `direction` (`in`/`out`)                                          | Unifica adjuntos de entrada y entregables de salida                                   |
| —                                   | `conversations`, `agent_webhooks`, `webhook_deliveries` + schedules en `dbos` | Conversaciones continuas por tab, webhooks firmados y cron nativo sin tabla duplicada |
| —                                   | `people.run_quota`, `runs.priority`, `runs.workflow_id`                       | Cola de dos niveles y prioridad admin en DBOS                                         |
| Tokens en claro, fechas en ms       | `*_hash` (`sha256`), `timestamptz`, `text + check`                            | Seguridad y evolución simple de estados                                               |

**Preguntas operativas abiertas:**

- Retención/particionamiento de `run_events` bajo alta concurrencia sostenida.
- Política de retención de `files`, snapshots en `AGENTS_DATA` y conversaciones archivadas en los volúmenes Docker de cada agente.
