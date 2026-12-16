# Arquitectura de Agents

Cómo encajan todas las piezas de **Agents** en su estado vigente (`wip`, migraciones `001`–`085`). El modelo de datos se detalla en [entidades.md](entidades.md); el contrato de webhooks, horarios y WhatsApp está en [canales.md](canales.md).

## Estilo arquitectónico y módulos

Agents es un **monolito modular durable en el plano de control** acoplado a un **plano de ejecución efímero por contenedor** y un **plano de mediación de salida**.

Combina cuatro patrones principales:

- **Control Plane vs. Execution Plane**: `agents-server` (Bun + Hono + DBOS embebido) nunca ejecuta herramientas ni código del agente; orquesta contenedores efímeros (`agents-sandbox`) montando un volumen persistente por agente.
- **Durable Execution + Inbox desacoplado**: DBOS corre embebido en el proceso sobre Postgres 18 y todos los canales entran por un buzón único (`inbox.ts`) antes de abrir o continuar una corrida.
- **Zero-Trust / Capability-Mediated Sandbox**: el sandbox no ve keys de OpenAI, API keys protegidas por dominio ni la LAN; todo sale mediado por `/llm/*` (CLIProxyAPI) y `agents-proxy` (marcadores `agk_…` y lista blanca por corrida para servicios internos).
- **Tiempo real Snapshot + Delta (`seq`)**: Hub WebSocket nativo por tópicos con visibilidad por persona, más canales interactivos separados para takeover, terminal PTY y escritorio noVNC.

### Mapa por módulos (6 bloques)

```mermaid
flowchart TB
  subgraph pres["6. Presentación (web/ + shared/)"]
    ui["Shell · Página del agente · Asistente · Monitor/Admin · Takeover/VNC"]
  end

  subgraph cp["Plano de control (server/)"]
    subgraph m2["2. Canales (Ingress/Egress)"]
      c1["Webhooks HMAC + 24h retry · Cron nativo (DBOS)"]
      c2["WhatsApp (cuby-whatsapp / whatsmeow Go) · Simulador por chat"]
      c3["PocketBase por agente (HTTPS/SSE ↔ inbox + callbacks HMAC)"]
    end

    subgraph m3["3. Dominio del agente"]
      d1["Agentes, shares, contactos · Conversaciones y Trabajos"]
      d2["Listas de tareas (task_plan) · Aprendizajes M9 + evaluaciones · Asistente y harness"]
    end

    subgraph m1["1. Núcleo de ejecución (Runtime y Orquestación)"]
      n1["Buzón (inbox) → Colas 2 niveles DBOS → Corrida (tasks) → Docker"]
      n2["Gateway /llm/* · Estado (AgentState) · Snapshots"]
    end

    subgraph m4["4. Seguridad y accesos"]
      s1["Personas, sesiones, PIN · Vault (logins + purgas)"]
      s2["API Keys, MCP + OAuth · Servicios internos (dev)"]
    end

    subgraph m5["5. Operación y mantenimiento"]
      o1["Hub WS · Monitor · /metrics"]
      o2["Autodiagnóstico (#29) · Updates de imagen (#28) · Releases (just deploy)"]
    end

    m2 --> m1
    m3 --> m1
    m1 --> m4
    m1 --> m5
  end

  subgraph med["Plano de mediación"]
    mp1["agents-proxy (mitmproxy + swap/egress)"]
    mp2["CLIProxyAPI → OpenAI GPT"]
  end

  subgraph exec["Plano de ejecución (sandbox/)"]
    ex1["supervisor + pi RPC + tools"]
    ex2["Chrome/Xvfb + Openbox + PTY"]
    ex3[("Volumen AgentState (pi / work / browser)")]
  end

  pres <-->|"HTTP / WS (tópicos + seq)"| cp
  m4 -->|"GET /internal/proxy/rules"| med
  m1 -->|"Docker API + /sandbox/ws"| exec
  exec -->|"HTTPS_PROXY / túneles tcp-ssh"| med
```

| Módulo                           | Responsabilidad                                                                               | Piezas principales                                                                                                                                                                                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Núcleo de ejecución**       | Recibir mensajes, encolar por cuota/tope, levantar sandboxes y sobrevivir a reinicios         | `inbox.ts`, `tasks.ts`, `dbos.ts`, `run-identity.ts`, `sandbox/docker.ts`, `state.ts`, `snapshots.ts`, `llm.ts`, `providers.ts`, `responses-stream.ts`, `sandbox/`                                                                                                                                              |
| **2. Canales (Ingress/Egress)**  | Traducir protocolos externos hacia y desde el buzón sin acoplar el núcleo al canal            | `channels.ts`, `sign.ts`, `devices.ts`, `pocketbase/`, `whatsapp.ts`, `cuby-whatsapp.ts`, `whatsapp-log.ts`, `whatsapp-status.ts`, `whatsapp-sim.ts`, `whatsapp-actor.ts`, `simulated-card.ts`, `whatsapp/`                                                                                                     |
| **3. Dominio del agente**        | Identidad, compartidos, conversaciones/trabajos, tareas, aprendizajes M9 y evolución          | `agents.ts`, `agent-contacts.ts`, `aliases.ts`, `transfers.ts`, `agent-bundle.ts`, `conversations.ts`, `jobs.ts`, `flows.ts`, `help.ts`, `evaluations.ts`, `chat-list.ts`, `search.ts`, `lessons.ts`, `prompt.ts`, `assistant.ts`, `assistant-drafts.ts`, `agent-changes.ts`, `harnesses.ts`, `harness-tune.ts` |
| **4. Seguridad y accesos**       | Autenticación, cifrado, concesión de credenciales/MCP/servicios internos y frontera de red    | `people.ts`, `crypto.ts`, `settings.ts`, `apps.ts`, `accesses.ts`, `vault.ts`, `secrets.ts`, `internal-services.ts`, `proxy/`                                                                                                                                                                                   |
| **5. Operación y mantenimiento** | Streaming en vivo, monitor, autodiagnóstico/reparación, updates de imagen y releases firmados | `hub.ts`, `monitor.ts`, `artifact-preview.ts`, `self-maintenance.ts`, `computer-updates.ts`, `computer-maintenance.ts`, `image-updates.ts`, `deploy/`, `release/`, `scripts/release/`                                                                                                                           |
| **6. Presentación**              | Interfaz web y contratos tipados compartidos                                                  | `web/src/`, `shared/`                                                                                                                                                                                                                                                                                           |

> A nivel de despliegue existen cuatro imágenes versionadas por separado (`agents-app`, `agents-sandbox`, `agents-proxy`, `agents-pocketbase`) más Postgres y CLIProxyAPI. En código, `server/src/` mantiene sus módulos en una carpeta plana con `index.ts` y `tasks.ts` como punto de composición (y subcarpetas para `sandbox/` y `pocketbase/`).

## Componentes del sistema

```mermaid
flowchart LR
  subgraph canales["Canales"]
    web["Web (React + shadcn/ui + assistant-ui)"]
    puente["Puentes externos (n8n, Bubble, etc.)"]
    wa["WhatsApp (cuby-whatsapp · whatsmeow Go · simulador)"]
    pb["PocketBase del agente (HTTPS/SSE · pb_hooks · SQLite)"]
  end

  subgraph api["agents-server (Bun + Hono + DBOS embebido)"]
    hooks["POST /hooks/:token (HMAC)"]
    buzon["Buzón y ruteo (inbox.ts)"]
    cron["Cron nativo (DBOS schedules)"]
    corrida["Workflow corrida (tasks.ts)"]
    entrega["Workflow entrega (channels.ts)"]
    maint["Reparación y updates (self-maintenance · computer-updates)"]
    gw["Gateway /llm/openai/v1/responses"]
    hub["Hub WebSocket por tópicos + PTY/noVNC"]
    mon["Monitor: docker stats + /metrics :9464"]
  end

  pg[("Postgres 18 (public · dbos · whatsmeow)")]
  cliproxy["CLIProxyAPI"]
  egress["agents-proxy (mitmproxy + swap/egress)"]
  sbx["Sandbox por corrida (supervisor + pi RPC + Chrome/Xvfb + PTY)"]
  vol[("Volumen por agente (pi/, work/, browser/)")]
  prom["Prometheus / Grafana + ntfy"]

  puente --> hooks --> buzon
  pb -->|"Device token acotado (conversaciones/corridas)"| buzon
  web -->|"chat, steer, cancelar, takeover"| buzon
  wa --> buzon
  cron --> buzon
  buzon --> corrida
  corrida <--> pg
  entrega <--> pg
  maint <--> pg
  corrida -->|"Docker Engine API (unix socket)"| sbx
  vol --- sbx
  sbx <-->|"/sandbox/ws (frames, eventos, logins, archivos, PTY/VNC)"| hub
  sbx -->|"/llm/* (token de corrida)"| gw --> cliproxy
  sbx -->|"HTTPS_PROXY / túneles tcp-ssh"| egress
  egress -->|"HTTPS + JWT de servicio"| pb
  egress -->|"/internal/proxy/rules"| api
  corrida --> entrega -->|"webhook firmado"| puente
  entrega -->|"callback HMAC (callback_path)"| pb
  corrida -->|"avisos y respuestas"| wa
  hub --> web
  mon --> hub
  mon --> prom
```

Principios estructurales:

- **Un solo proceso de backend (`agents-server`)** corre Hono (HTTP + WebSocket nativo de Bun) y **DBOS embebido** sobre el mismo Postgres 18. No hay worker separado ni broker externo.
- **Un contenedor efímero por corrida (`agents-sandbox`)** conectado al **volumen persistente del agente** (`agents-<instancia>-agent-<id>`, detrás de `AgentState` en `server/src/state.ts`). El contenedor se destruye al terminar la corrida; el volumen conserva sesiones de `pi`, `~/work` y el perfil de Chrome.
- **El sandbox nunca recibe credenciales del proveedor LLM ni las API keys protegidas por dominio**: `pi` habla con `/llm/openai/v1/responses` con un token efímero de corrida, y sus herramientas HTTP salen por `agents-proxy` con marcadores `agk_…`.
- **Sólo modelos GPT**: el catálogo inicial (`openai/gpt-6.1-sol`, `openai/gpt-6-sol`) y el gateway sirven únicamente `/llm/openai/v1/responses` vía CLIProxyAPI.

## Red, aislamiento y modelo de seguridad

```mermaid
flowchart LR
  user["Navegador / Cliente (LAN / tailnet)"] -->|HTTPS / SSE| traefik["Traefik"]
  traefik -->|"red proxy"| server["agents-server (:8787)"]
  traefik -->|"red proxy (subdominio por agente)"| pb["agents-pocketbase (:8090)"]
  pb -->|"red proxy (Device token)"| server
  server -->|"red proxy (health, backup, callback HMAC)"| pb
  server -->|"agents-prod-internal"| pg[("Postgres 18")]
  server -->|"agents-prod-internal"| cliproxy["CLIProxyAPI (:8317)"]
  cliproxy --> openai(("OpenAI (sólo GPT)"))
  pg --> dump["backup: pg_dump diario (14 días)"]

  sbx["Sandboxes (agents-sandbox)"] -->|"agents-prod-sandbox (bridge agents-prd-sbx)"| server
  sbx -->|"HTTPS_PROXY + túneles tcp/ssh"| aproxy["agents-proxy (:8080)"]
  sbx -->|"Chrome directo (internet)"| inet(("Internet público"))
  sbx -.->|"DROP (DOCKER-USER)"| priv(("LAN, otras redes Docker, tailnet, metadata, host"))

  aproxy -->|"red proxy (gw_priority: 1) — sólo dominios de keys"| inet
  aproxy -->|"sólo host:puerto concedido (dueño dev) + PB propio"| internal(("Servicios internos / PocketBase del agente"))
  aproxy -.->|"rechazo en egress.py"| priv
```

### Fronteras de red y salida

- **Exposición privada**: `agents.cubytest.space` sólo es alcanzable desde la LAN o la tailnet de Cuby detrás de Traefik. Los puentes que necesiten recibir tráfico desde internet se exponen por su cuenta.
- **Red interna (`agents-prod-internal`)**: Postgres y CLIProxyAPI viven exclusivamente aquí; ningún sandbox puede alcanzarlos.
- **Bloqueo de salida de sandboxes (`agents-prd-sbx` / `agents-dev-sbx`)**: en producción y en el entorno E2E de `reko-5`, reglas `DOCKER-USER` del host (gestionadas en `~/dev/work/reko-3`) impiden que un sandbox alcance la LAN, otras redes Docker, la tailnet, direcciones link-local/metadata o el propio host. Los sandboxes usan DNS públicos (`AGENTS_SANDBOX_DNS`, por defecto `1.1.1.1,9.9.9.9`). `scripts/egress-check.sh` verifica este bloqueo.
- **Contenedor sin privilegios**: corre como usuario no-root (`agent`), sin nuevas capacidades (`no-new-privileges`, capabilities dropped), con límites de CPU/RAM/tiempo/costo y Chrome en modo headed sobre Xvfb `:99` (`--no-sandbox`, sin flag de automatización).
- **Instancias PocketBase por agente (`agents-pocketbase`)**: cada agente habilitado corre su propio contenedor Alpine sin privilegios (`uid 1001`, `ReadonlyRootfs`, `CapDrop: ALL`, `no-new-privileges`, tope de 256 MiB RAM / 0.5 CPU) sobre la red `proxy` detrás de Traefik (`<slug>.pb.agents.cubytest.space`, configurable por `AGENTS_PB_DOMAIN_TEMPLATE`). Nunca se conectan a `agents-prod-internal` (Postgres/CLIProxyAPI) y llevan etiquetas `agents.pb.instance` (nunca `agents.instance`) para que el barrido de huérfanos de sandboxes nunca los toque.

### Proxy de salida (`proxy/`) y servicios internos (`076`–`077`)

`agents-proxy` (`mitmproxy 12.1.2` + `agents.py`, `swap.py`, `egress.py`) tiene dos responsabilidades:

1. **Sustitución de API Keys (`#24`)**:
   - Cuando una API key de la persona tiene dominios definidos (por defecto), el sandbox recibe un **marcador `agk_…`** derivado del token de proxy de la corrida (`HTTPS_PROXY=http://run:<token>@agents-prod-proxy:8080`, CA de Agents inyectada en `/tmp`, `NODE_USE_ENV_PROXY=1`).
   - El proxy consulta las reglas de la corrida al backend (`GET /internal/proxy/rules` autenticado con `AGENTS_PROXY_SECRET`), abre TLS únicamente hacia los dominios autorizados e inyecta el valor real en los encabezados HTTP (incluido `Basic`). Todo otro destino pasa como túnel sin inspección.
   - Si una herramienta requiere la key fuera de HTTP o para firmar payloads (p. ej. AWS SigV4), la opción **«Entregar el valor real»** (`expose_real`) la expone directamente en el entorno del sandbox.
   - Chrome navega directo a internet (`--no-proxy-server`) salvo cuando hay servicios internos `web` concedidos, en cuyo caso recibe un archivo **PAC** que enruta únicamente esos hosts por `agents-proxy`.

2. **Servicios internos por agente (`076`, `077`)**:
   - Sólo una persona con la bandera **`people.dev`** (activable por un admin) puede registrar servicios internos (`web`, `tcp` o `ssh`: Postgres, NAS, S3, MQTT, SSH, paneles) y concederlos a sus agentes desde **Apps**.
   - `agents-proxy` tiene su ruta por defecto en la red `proxy` de Traefik (`gw_priority: 1`), que sí alcanza la LAN/Traefik, pero `proxy/egress.py` rechaza cualquier destino no público salvo el `host:puerto` exacto concedido al agente de esa corrida (o Traefik para servicios `web` en `80`/`443` sin target explícito).
   - Si se retira la bandera `dev` o la concesión, el proxy refresca reglas cada ~20 s y corta nuevas conexiones e incluso sesiones TCP/SSH activas.
   - En el sandbox, `sandbox/internal.mjs` abre túneles locales `127.0.0.1:<puerto>` para servicios `tcp` y `ssh`. Para `ssh`, la plataforma genera un par **ed25519 por agente** (`internal_service_keys`), muestra la clave pública en Apps para que el dueño la agregue en el host destino y configura `ssh <nombre>` dentro del sandbox.
   - **«Probar conexión»** ejecuta `proxy/probe.py` en un contenedor efímero sobre la red del proxy (sin capacidades) para detectar protocolo y tecnología (Postgres, MQTT, Redis, AMQP, MySQL, SSH, HTTP y productos derivados).

### Secretos y tokens

| Secreto / Token                                                    | Almacenamiento                | Alcance y vida                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENTS_MASTER_KEY`                                                | Entorno del stack (1Password) | Cifra en AES-GCM todas las columnas `*_enc` y deriva firmas de enlaces públicos de 7 días                                                                                                                                                                            |
| `sessions.token_hash` / `invites.code_hash` / `devices.token_hash` | `sha256` en Postgres          | Sesión web (`agents_session`), invitaciones de un uso y tokens de dispositivo (`Authorization: Device <token>`, sin admin y acotables a un agente)                                                                                                                   |
| `runs.bootstrap_token_hash`                                        | `sha256` en Postgres          | Entra por env al contenedor; se quema en el primer handshake `/sandbox/ws`                                                                                                                                                                                           |
| `runs.session_token_hash`                                          | `sha256` en Postgres          | Entregado al supervisor tras el handshake; permite reconectar tras un deploy; muere con la corrida                                                                                                                                                                   |
| `runs.llm_token_hash`                                              | `sha256` en Postgres          | Usado por `pi` contra `/llm/*`; válido sólo para el modelo y la corrida viva                                                                                                                                                                                         |
| `runs.proxy_token_hash`                                            | `sha256` en Postgres          | Autentica al sandbox ante `agents-proxy` y deriva los marcadores `agk_…` de esa corrida                                                                                                                                                                              |
| `agent_pocketbases.*_enc` / `AGENTS_PB_TOKEN`                      | AES-GCM en Postgres / JWT     | Contraseña de superusuario, secreto HMAC de callback (`pbcb_…`) y token de dispositivo acotado al agente; el sandbox recibe `AGENTS_PB_TOKEN` como marcador `agk_…` sustituido por `agents-proxy` hacia el host propio del agente con un JWT efímero de superusuario |

## De un mensaje a una respuesta

```mermaid
sequenceDiagram
  autonumber
  participant C as Canal (Web / Webhook / Cron / WhatsApp)
  participant A as agents-server
  participant D as DBOS + Postgres
  participant S as Sandbox (supervisor)
  participant L as pi + Gateway /llm/* + CLIProxyAPI

  C->>A: Mensaje (texto, adjuntos, contexto)
  A->>D: Persiste mensaje en buzón (messages + files in)
  A-->>C: 202 / ack inmediato
  A->>D: inbox.ts rutea según estado del agente
  D->>D: Encola admit-<uuid> en person:<id> y run-<uuid> en sandboxes
  D->>S: Crea contenedor Docker montando volumen del agente
  S->>A: Conecta /sandbox/ws con bootstrap_token (se quema)
  A-->>S: Devuelve session_token + prompt + contexto (trabajo, playbook, tareas)
  S->>L: pi continúa la sesión de esa conversación
  L-->>S: Texto y llamadas a herramientas (bash, browser, MCP, vault, etc.)
  S-->>A: Eventos con seq y frames JPEG (~5 fps si hay observadores)
  A-->>A: Hub publica en agente:<id>, persona:<id> y admin (respetando visibilidad)
  S-->>A: Fin del turno + archivos ~/work/out + snapshot de navegador
  A->>D: Marca corrida done/incomplete/error + dispara reflexión/evaluación si aplica
  D->>C: Entrega salida (web en vivo / webhook firmado 24 h / WhatsApp)
  D->>S: Destruye contenedor (el volumen del agente permanece)
```

Si `agents-server` se reinicia a mitad de una corrida (p. ej. un deploy), DBOS retoma los workflows desde el último paso completado y el supervisor reconecta a `/sandbox/ws` usando su `session_token`. Todos los pasos del workflow (crear contenedor, recolectar, entregar webhooks) son idempotentes.

## Buzón, conversaciones, Trabajos y agentes compartidos

### Ruteo del buzón (`server/src/inbox.ts`)

```mermaid
flowchart TD
  m["Mensaje al buzón (web: su conversación; webhook/cron: Principal; WA: chat o trabajo)"] --> st{"¿Qué hace el agente?"}
  st -->|"dormido (sin corrida viva)"| run["Abre corrida nueva en cola de la persona (new_run)"]
  st -->|"en cola o arrancando (misma conv y persona)"| q["Se suma al primer prompt de esa corrida (queued_with)"]
  st -->|"trabajando (misma conv y persona)"| fu["Queda en cola visible de la corrida (queued); al terminar el turno entra como follow_up (o steer si el dueño pulsa Enviar ahora)"]
  st -->|"bloqueado (misma conv y persona)"| ub["Desbloquea y entra como respuesta/steer (unblock)"]
  st -->|"otra conversación, otra persona, sesión de navegador o mantenimiento"| w["Espera sin rutear (routed_at = null) hasta que quede libre, en orden de llegada"]
```

- **Sin reinicio de conversación**: abrir otro contexto es crear un tab (`POST /api/agents/:id/conversations` con `requestId` UUID). Los webhooks y horarios caen siempre en la conversación **Principal** (`is_default = true`), sin importar qué tab esté abierto o cerrado. El antiguo endpoint de reinicio responde `410` y `new_conversation != false` responde `400`.
- **Fuera de DBOS**: el ruteo (`inbox.ts`) arranca workflows, por lo que nunca corre dentro de un workflow DBOS; el cierre de una corrida, un disparo de cron o una reparación piden ruteo mediante `requestRoute` y un ciclo del proceso los atiende en orden de llegada, un agente a la vez.

### Trabajos (`server/src/jobs.ts`) y listas de tareas (`server/src/flows.ts`)

- Toda conversación que no es **Principal** representa un **Trabajo** (`conversations.status`: `open` | `done` | `closed`, con `goal`, `summary`, `result`, `origin`, `person_id`, `rating`).
- Un trabajo se cierra cuando el agente alcanza su objetivo (`job_done`), cuando su dueño/solicitante lo cierra, o por inactividad (`agents.inactivity_hours`). Al cerrarse, un evaluador automático (`evaluations.ts`) genera métricas, puntuación y sugerencias (`job_evaluations`) y actualiza aprendizajes (`lessons.ts`).
- Cada trabajo puede llevar una **lista propia de tareas** (`flows` + `flow_steps` + `flow_events`, creada por el agente con `task_plan` o editada por el dueño desde la web). Los pasos soportan 4 tipos (`agent`, `subagent`, `question`, `wait` por tiempo o por respuesta de un contacto). **Recetas preinstaladas y encargos delegados se retiraron en `082`**: el agente escribe directo a sus contactos (`whatsapp_notify`) y sus respuestas aterrizan en el trabajo.

### Agentes compartidos y privacidad (`server/src/hub.ts`, `server/src/tasks.ts`)

- El dueño comparte un agente con otras personas (`agent_shares`). Las corridas usan la cuenta GPT y cuota del dueño, pero cada persona conversa en sus propias conversaciones.
- **Exclusión por solicitante**: mientras una corrida atiende a una persona, los mensajes de otra persona esperan sin rutear y abren su propia corrida en orden de llegada cuando la actual termina.
- **Privacidad estricta (`e7f7a2c`)**:
  - Dueño y admins ven todas las corridas, eventos, miniaturas y frames del agente.
  - Quien tiene el agente compartido ve completas **sólo las corridas de sus conversaciones**; de las ajenas ve únicamente un resumen de estado («Ocupado con la tarea de…» o aviso de trabajo programado), **sin eventos, miniaturas ni frames**.
  - Intentar cancelar o manipular mensajes en cola de una corrida ajena devuelve **`404`**; intentar `steer`, `help` o `control` sobre una corrida ajena devuelve **`403`**.

## Estados de una corrida y colas DBOS

### Ciclo de estados (`runs.status`)

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> starting: cupo libre (persona + global)
  queued --> cancelled
  starting --> running: supervisor conectó /sandbox/ws
  starting --> error: fallo de arranque o imagen
  running --> blocked: request_help / agents-blocked
  blocked --> running: respuesta humana o steer
  running --> done: terminó sin error
  running --> incomplete: límite de tiempo o costo
  blocked --> incomplete: límite de tiempo
  running --> error
  running --> cancelled
  blocked --> cancelled
  done --> [*]
  incomplete --> [*]
  error --> [*]
  cancelled --> [*]
```

Además del tipo normal `task`, una corrida puede tener `kind = 'initialize'` (inicialización de revisión/imagen) o `kind = 'browser'` (sesión interactiva de navegador/terminal/escritorio abierta por el dueño). Una restricción única parcial (`runs_one_live_per_agent`) garantiza **a lo sumo una corrida viva por agente** para proteger la integridad de su volumen y sesiones de `pi`.

### Cola de dos niveles (`server/src/tasks.ts`)

```mermaid
flowchart LR
  subgraph personas["Nivel 1: una cola por persona (person:<id>)"]
    pa["person:ana · concurrencia = run_quota (def. 3)"]
    pb["person:beto · concurrencia = run_quota (def. 3)"]
  end
  pa -->|"admit-<uuid> espera a run-<uuid>"| sb
  pb -->|"admit-<uuid> espera a run-<uuid>"| sb
  sb["Nivel 2: cola sandboxes · concurrencia = tope global (hasta 60) · prioridad 0 admin, 10 resto"] --> host["Docker Engine (sandboxes)"]
```

- Se usan dos niveles porque cada persona tiene su propia cuota (`people.run_quota`, 0–60), mientras que una cola particionada de DBOS impondría el mismo límite a todas las particiones.
- En DBOS, menor prioridad sale antes: corridas lanzadas con PIN de admin activo llevan prioridad `0`; el resto, `10`.
- Los cambios de cuota o tope global se reflejan en ~1–2 s.

## Tiempo real, vista en vivo y control del dueño

```mermaid
flowchart LR
  sup["Supervisor: frames ~5 fps, eventos, PTY, x11vnc"] --> hub["Hub WebSocket (Bun nativo)"]
  stats["docker stats + métricas de host"] --> hub
  hub --> ta["agente:<id>: stream ~5 fps y eventos con seq (filtrado por visibilidad)"]
  hub --> tp["persona:<id>: miniaturas ~1 fps, estados y su monitor"]
  hub --> tad["admin: miniaturas globales, host y monitor completo"]
  hub --> tmon["monitor: contenedores, cola y huérfanos"]
  ta --> det["Página del agente"]
  tp --> gal["Galería y monitor"]
  tad --> adm["Galería y monitor admin"]
```

- **Snapshot + deltas por `seq`**: al suscribirse se entrega un snapshot inicial; después, deltas ordenados por `run_events.seq`. Al reconectar, el cliente pide lo posterior a su último `seq`. Si un socket acumula más de `512 KiB` sin enviar (`BACKLOG_BYTES`), los frames nuevos se descartan en vez de encolarse.
- **Snapshots históricos**: al cerrar una corrida, el último frame del navegador se persiste de forma atómica en `AGENTS_DATA/snapshots/<run>.json`, visible sólo para dueño/admin (`/api/tasks/:id/snapshot`, `private, no-store`).
- **Takeover del navegador (`#10`)**: durante un takeover, los frames viajan exclusivamente a quien tomó el control (nunca a un admin ni a cachés) y su entrada llega al navegador del sandbox.
- **Terminal interactiva y escritorio remoto (`#27`)**: el dueño puede abrir una terminal PTY (`/api/agents/:id/terminal`, `agents-pty` + xterm) o el escritorio Openbox sobre Xvfb vía noVNC (`/api/agents/:id/desktop`, `x11vnc`) en el sandbox del agente. En terminales del dueño, `pi` apunta a `agents-pi` para operar el contexto de su agente.

## La computadora del agente (`sandbox/`)

Cada imagen `agents-sandbox` empaqueta:

- **Runtime**: Bun, `tini`, `supervisor.mjs`, `pi` en modo RPC (`--mode rpc`), `fd` 10.3.0 y `rg` (verificados por SHA-256), `uv` 0.13.6 (Python aislado) y herramientas de plataforma en `/usr/local/bin/agents-*` (`agents-blocked`, `agents-login`, `agents-vault`, `agents-self`, `agents-self-maintenance`, `agents-memory`, `agents-notify`, `agents-config`, `agents-flow`, `agents-job`, `agents-mcp`, `agents-pb`, `agents-pty`, `agents-pi`, `agents-theme`, `agents-open`, `agents-xterm`).
- **Navegador**: Chrome/Chromium en modo headed sobre Xvfb `:99` + Openbox, controlado mediante `agent-browser` (con wrapper en `/opt/agents/browser-bin/agent-browser` que repara tabs perdidos y respeta pagos simulados) y el plugin `agents-vault` (`credential.read`).
- **Volumen persistente (`~/state`)**:
  - `pi/`: sesiones de `pi` por conversación.
  - `work/`: espacio de trabajo persistente (`~/work`); `~/work/out/` se limpia al inicio de cada corrida y recoge los entregables; `~/work/in/<message_id>/` recibe adjuntos.
  - `browser/`: perfil de Chrome (cookies, sesiones, localStorage; caché en `/tmp/chrome-cache`). Quitar un acceso del vault registra una fila en `profile_purges` que purga las cookies de ese origen en la siguiente corrida.

### Harness versionado v1 (`sandbox/harness.ts`)

- Manifiesto declarativo estricto (`HARNESS_VERSION = 1`) sin código arbitrario ni descubrimiento automático de extensiones/skills/MCP:
  - **Herramientas base**: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `browser`, `request_help`, `login`, `subagents`, `whatsapp_notify`.
  - **Restricciones de archivos**: `workspaceFilesOnly` y `readOnlyFiles` (exigen desactivar `bash`; no constituyen una frontera frente a código arbitrario si `bash` está activo).
  - **Skills, pautas y plugins revisados**: hasta 4 skills acotadas, hasta 8 pautas y plugins puros empaquetados (`text-utils@1.0.0`, `json-utils@1.0.0`).
  - **MCP y CLI**: los servidores MCP concedidos por la persona entran por `AGENTS_GRANTED_MCP` sin exigir reaprobar el harness; los declarados en el harness e instalaciones (`installs`) sí forman parte de la revisión.
- **Inmutabilidad por corrida**: cada revisión aprobada (`agent_revisions`) fija contrato, modelo, harness e **ID inmutable de imagen Docker** (`harness_image`). Al encolar una corrida se guarda su snapshot completo en `runs.definition`, de modo que ediciones posteriores del agente no alteran corridas en curso o en cola.

## Subsistemas clave de producto

### Asistente de creación y autoajuste (`#30`)

- **Asistente de 5 pasos** (`#/new/asistente/<id>`, `assistant-drafts.ts`, `assistant.ts`): Problema → Detalles (3–5 preguntas con opciones de un toque + «Afinar») → Apps → WhatsApp → Revisar y crear. Guarda borradores automáticamente y crea el agente de forma idempotente con el harness por defecto. El diseñador antiguo (`/api/designs`) responde `410`.
- **Ajuste desde el chat (`agents-self`, `agent-changes.ts`)**: el propio agente puede ajustar su contrato y horarios desde la conversación; cada modificación queda en `agent_changes` (con `actor = 'agent' | 'owner'`) y el dueño puede **Deshacer** el último cambio en Ajustes → Historial. La sección «Compras autorizadas» es exclusiva del dueño.
- **Ajuste manual del harness (`harness-tune.ts`)**: desde Avanzado, un cambio de harness se valida en una sonda aislada de `pi` sobre la imagen del agente y sólo crea una revisión nueva si pasa.

### Aprendizajes al estilo Nod (`server/src/lessons.ts`, M9, migración `078`)

Dos bancos distintos en `agent_lessons` que nunca se mezclan:

1. **Notas (`kind = 'note'`)**: hechos duraderos sobre el dueño, **únicamente** a partir de mensajes del propio dueño (nunca de terceros, páginas web o resultados de herramientas). Cada nota cita sus fuentes (`sources`: `[{message, conversation, quote, at}]`).
   - Ciclo de confianza: **Mencionado una vez** (inferida de 1 mensaje en reflexión) → **Aprendido** (2 o más mensajes) → **Confirmado** (`stated = true`: el dueño pidió recordarlo vía `remember`, lo escribió, editó o confirmó).
   - La reflexión lee mensajes del dueño posteriores a `agents.notes_watermark` al cerrar un trabajo o terminar un turno en Principal.
2. **Procedimientos (`kind = 'procedure'`)**: cómo operar un sitio, app o flujo. El agente los registra al trabajar y el evaluador ajusta contadores `helpful`/`harmful` al terminar cada trabajo; si el dueño edita un procedimiento (`owner_edited = true`), el agente y el evaluador dejan de modificarlo.

- **Playbook por trabajo**: al iniciar un trabajo se construye un playbook priorizando notas confirmadas, relevancia full-text (`tsvector` en español), procedimientos útiles y recientes, y se guarda la fotografía en `conversations.playbook`. Olvidar archiva (`archived_at`, recuperable); borrar elimina definitivamente.

### Autodiagnóstico, reparación (`#29`) y actualizaciones de computadora (`#28`)

- **Autodiagnóstico (`self-maintenance.ts`)**: «Revisar configuración» funciona incluso si el modelo no arranca; inspecciona contrato/harness, modelo, admisión y concesiones sin revelar valores secretos. Las comprobaciones runtime caducan a los 5 min o al cambiar la revisión (`agent_diagnoses`).
- **Reparaciones (`agent_repairs`, workflow `selfRepairV1`)**: el agente principal (nunca subagentes) propone conceder un acceso existente, instalar dependencias locales con versiones fijas (`installPolicy`: hasta 3 automáticas conservadoras sin lifecycle scripts y con verificación de tamaño/SHA256) o ajustar contrato/harness (siempre con autorización explícita del dueño). Los cambios persistentes esperan a que terminen corridas activas reservando la siguiente ventana libre (`computer-maintenance.ts`) y guardan revisión + mensaje de continuación en la misma transacción.
- **Actualizaciones de imagen (`computer-updates.ts`)**: job durable DBOS (`computer_update_jobs` / `computer_update_items`) que valida cada agente contra la nueva imagen de release fijada en Docker sin interrumpir corridas activas, permitiendo cancelar pendientes o reintentar fallidas sin revertir éxitos.

### Catálogo de Apps y accesos (`shared/apps.ts`, `server/src/accesses.ts`, `server/src/vault.ts`)

- Unifica en una galería con logos locales (`server/logos/` + fallback a favicon) los 4 tipos de acceso de la persona: **API Keys** (`person_keys`), **Servidores MCP** (`person_mcp`, HTTP o stdio + OAuth por agente en `mcp_sessions`/`mcp_logouts`), **Logins de sitios** (`credentials`) y **Servicios internos** (`internal_services`, si tiene bandera `dev`).
- Conceder un acceso a un agente sólo agrega el vínculo en la tabla `*_grants` sin alterar secretos ni pedir reaprobar el harness.

### PocketBase propio por agente (`085`, `server/src/pocketbase/`)

Permite que cualquier agente tenga un backend persistente, siempre encendido y aislado (SQLite + archivos + rutas Goja `pb_hooks/` + migraciones `pb_migrations/` + estáticos `pb_public/`), habilitado por su dueño (o un admin) desde la sección **PocketBase** del agente.

#### Comunicación bidireccional cliente ↔ PocketBase ↔ agente

Los clientes externos (tablets, Kindles, apps internas o paneles web en LAN/tailnet) se autentican y hablan directamente con el PocketBase del agente por **HTTPS y Realtime SSE**, sin depender de que el agente esté despierto ni de un puente intermedio:

```mermaid
sequenceDiagram
  autonumber
  participant Cl as Cliente externo (Kindle / App)
  participant PB as PocketBase del agente (pb_hooks + SQLite)
  participant A as agents-server (API + DBOS)
  participant S as Sandbox del agente

  Note over Cl,PB: Acciones con el agente dormido (checklists, estado, archivos)
  Cl->>PB: HTTPS write (auth de PocketBase)
  PB-->>Cl: 200 OK + push por Realtime SSE a suscriptores

  Note over Cl,S: Mensaje al agente con continuidad de conversación
  Cl->>PB: Solicitud de chat / acción
  PB->>A: POST /api/agents/:id/conversations/:cid/messages (Authorization: Device AGENTS_DEVICE_TOKEN, requestId)
  A-->>PB: 202 { message_id, run_id, routed_as }
  A->>S: Arranca corrida (inyecta AGENTS_PB_URL + AGENTS_PB_TOKEN vía agents-proxy)
  S->>PB: Lee/escribe colecciones o rutas con Bearer $AGENTS_PB_TOKEN (swapped por proxy)
  S-->>A: Fin del turno (done / blocked / error / cancelled)
  A->>PB: POST callback_path firmado con X-Agents-Signature (DBOS retry 24h)
  PB-->>Cl: Guarda respuesta en colección → PocketBase Realtime SSE actualiza al cliente
```

- **PocketBase → Agents**: cada instancia recibe en su entorno `AGENTS_API_URL`, `AGENTS_AGENT_ID` y `AGENTS_DEVICE_TOKEN` (un token acotado estrictamente a ese agente), lo que permite continuidad de conversación (`conversations/:cid/messages` con `requestId` y `replyTo`), cancelación (`cancel`), `steer` y descarga de artefactos de corridas, además de compatibilidad con webhooks firmados.
- **Agents → PocketBase**: cuando se configura `callback_path` (p. ej. `/api/agents/callback`), `channels.ts` encola una entrega durable DBOS (`webhook_deliveries.target = 'pocketbase'`, reintentos 24 h) firmada con `AGENTS_CALLBACK_SECRET` usando el mismo esquema HMAC `X-Agents-Signature`.
- **Sandbox → PocketBase**: `accesses.ts` expone automáticamente `AGENTS_PB_URL`, `AGENTS_PB_PUBLIC_URL` y `AGENTS_PB_TOKEN` (marcador `agk_…` que `agents-proxy` sustituye por un JWT de superusuario sólo hacia el host propio del agente) y añade su host a `proxyView().internal` sin exigir la bandera `people.dev`.
- **Secretos de `pb_hooks`**: el dueño puede guardar variables cifradas en `agent_pb_env` (p. ej. credenciales para Cuby Work) accesibles en Goja vía `$os.getenv(...)`; el agente sólo ve los nombres.

#### Publicación versionada, staging aislado y rollback (`pbDeployV1`)

- **Separación código vs. datos**: los datos viven en un volumen `pb_data` (rw) y cada versión publicada se desempaqueta en un volumen inmutable `pb_rel-vN` montado en modo sólo lectura (`/pb/release`).
- **Flujo de publicación (`pocketbase` tool / `agents-pb publish` → `POST /sandbox/pb/publish`)**: restringido a corridas del dueño (nunca usuarios compartidos ni contactos). Valida el `.tar.gz`/`.zip` (`bundle.ts`: sin symlinks, sin traversal, sólo `pb_hooks/`, `pb_migrations/`, `pb_public/`), toma un respaldo consistente de `pb_data` (`POST /api/backups`), prueba `migrate up` + `serve` + `/api/health` en un contenedor temporal sin red (`NetworkMode: 'none'`) sobre una copia del respaldo y sólo entonces hace el cambio en vivo con verificación `/api/health` y rollback automático (restaurando `pb_data` si corrieron migraciones y falló el arranque).
- **Rollback manual**: si las migraciones coinciden, cambia sólo el volumen de código; si el esquema cambió, exige al dueño elegir qué respaldo restaurar (guardando primero un respaldo de seguridad `pre_restore`).
- **Proveedor intercambiable**: detrás de `PocketBaseHost` (`server/src/pocketbase/provider.ts`), con `DockerPocketBaseHost` como implementación por defecto (Traefik en prod, alias de red + puerto en dev sobre `reko-2`).

### Interfaz web (`web/src/`)

- React + Vite + Tailwind CSS 4 + shadcn/ui + Radix + tema Cuby de Nova (fuentes Inter Variable y JetBrains Mono empaquetadas localmente, cero CDN).
- **Shell**: sidebar redimensionable (plegable a riel con personajes animados), búsqueda global (`⌘/Ctrl-K`, `GET /api/search`), modal de configuración de la app (API Key, Accesos, Monitor, Administración).
- **Página del agente (`#30`)**: barra lateral plegable por secciones con URL propia (**Chat**, **Artefactos**, **Programado**, **Apps**, **Canales**, **Bóveda**, **PocketBase**, **Trabajos** y **Ajustes**).
- **Chat y decisiones**: transcript continuo sobre `useExternalStoreRuntime` (assistant-ui); `request_help` soporta cuestionarios estructurados JSON v1 (1–3 preguntas con snapshot de opciones mostradas e idempotencia por ronda); archivos con drawer de preview privado sanitizado (DOMPurify + iframe `sandbox=""` + CSP restrictiva, sin HTML ejecutable en el origen).

## Despliegue y releases (`just deploy`)

Producción corre el stack `agents` en **Komodo** (`deploy/agents.compose.yaml`) y los builds, pruebas con Postgres, E2E y firma corren en **`reko-5`**.

Cuatro artefactos independientes con versionado semver propio en tags anotados de git y en Zot (`registry.cubytest.space/cuby/*`):

| Artefacto       | Imagen              | Rutas que disparan cambio                                                                                 | Tag git             |
| --------------- | ------------------- | --------------------------------------------------------------------------------------------------------- | ------------------- |
| **App**         | `agents-app`        | `Dockerfile`, `package.json`, `bun.lock`, `server/`, `web/`, `shared/`, `whatsapp/`, `sandbox/harness.ts` | `app/vX.Y.Z`        |
| **Computadora** | `agents-sandbox`    | `sandbox/`                                                                                                | `sandbox/vX.Y.Z`    |
| **Proxy**       | `agents-proxy`      | `proxy/`                                                                                                  | `proxy/vX.Y.Z`      |
| **PocketBase**  | `agents-pocketbase` | `pocketbase/`                                                                                             | `pocketbase/vX.Y.Z` |

Flujo de `just deploy` (desde `wip`, orquestado por `scripts/release/deploy.ts`):

1. Verifica árbol limpio y rama sincronizada; calcula qué artefactos cambiaron y pide versión (o «no publicar») y confirmación explícita escribiendo `prod`.
2. Corre en local `just sanitize history`, `format check`, `lint` y `check`.
3. En `reko-5`: compila sólo los artefactos elegidos (`linux/amd64`) y sube `:<sha12>` a Zot; corre `scripts/ci/e2e.sh` contra Postgres desechable, app real, Chrome/Docker reales y smokes del asistente y de agentes compartidos.
4. Sube `wip`, despliega el stack efímero `agents-firma` en Komodo para firmar con **Cosign** (`git_sha=<sha>`), destruye el stack de firma y verifica la firma en `reko-5` contra `release/cosign.pub`.
5. Promueve `:beta` y `:<versión>` al digest firmado, escribe `deploy/agents.compose.yaml` del commit en el stack `agents` de Komodo (sin tocar su Environment con secretos), despliega, espera `/healthz` listo y empuja los tags anotados.
6. `just deploy volver` revierte `:beta` a versiones firmadas previas (no deshace migraciones SQL).

## Observabilidad y monitor

- **Monitor en la app (`server/src/monitor.ts`)**: cada persona ve sus sandboxes (CPU, RAM, red, tiempo, costo), sus instancias PocketBase y su posición en cola; el admin ve todos, salud del host y contenedores huérfanos con acción de limpieza.
- **Prometheus / Grafana**: `GET /metrics` en el puerto `9464` (no expuesto en Traefik) reporta corridas por estado, cola por persona, CPU/RAM por sandbox e instancia PocketBase (`agents_pocketbase_*`), costo, arranque promedio y frames enviados. El dashboard «Agents» y sus alertas (ntfy tema `cuby-agents`) viven en `~/dev/work/reko-3`.
