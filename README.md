# Agents

Agentes IA con su propia computadora (shell + Chrome) y un navegador que se ve en vivo. Herramienta interna de Cuby en `agents.cubytest.space`, sólo LAN/tailnet. El plan, las decisiones de v2 y lo descartado viven en Cuby Bubble, proyecto `agents` (README y módulo «Agents v2»).

Código: [AngelMaldonado/agents](https://github.com/AngelMaldonado/agents) (privado). Trabajo nuevo en `wip`, PRs a `main`; `v2` queda congelada mientras los entornos existentes la puedan necesitar.

## Calidad y releases

- `bun install --frozen-lockfile`: dependencias fijadas y hook Lefthook (en CI, `LEFTHOOK=0`). No requiere instalaciones globales de ESLint/Prettier/Lefthook.
- `just sanitize staged|history`, `just format check|write`, `just lint`, `just check`. El hook sólo comprueba: no reescribe ni hace staging.
- `just ci`: exige PostgreSQL `_test` aislado mediante `AGENTS_TEST_DATABASE_URL` y `AGENTS_DATABASE_URL` idénticas. Nunca apuntar a una base con usuarios.
- `just release plan`: explica sin operar. `just release`: calidad → PR/checks → merge protegido sin confirmación interactiva → dos ejecutores Komodo (`agents-app`, `agents-sandbox`) → prerelease GitHub. Sin runner ni servidor Git temporal. Nunca despliega ni migra; la preparación no ejecuta el comando de publicación.
- [Operación, activación, firma en Komodo y recuperación](release/README.md). Builds app+sandbox `linux/amd64`; clave privada Cosign sólo en Komodo. Primer baseline previsto: `v0.0.1-beta`, todavía NO publicado.
- WhatsApp está fuera del producto beta por un feature gate compartido. Se conserva código/migración para después; no se alteran los servicios ni los datos actuales.

Viene del POC **Buyer** (oct-2026), que cotizaba compras. Hoy son agentes generales sobre Postgres + DBOS: el rol de cada uno es texto libre, la conversación continúa entre tareas y responden en markdown. Sólo modelos GPT. v2 lo vuelve una plataforma de agentes generales.

## Hacia dónde va (v2)

```
                 ┌──────────── canales (agnósticos) ────────────┐
                 │ web · cron nativo · webhook firmado por agente│
                 └───────────────────────┬───────────────────────┘
                                         │ {text, from?, attachments?, context?}
                                         ▼
 navegadores ◄── /ws por tópico ── api (Bun + Hono) ── DBOS ──► Postgres (propio, en el stack)
 (persona / admin)                 │  buzón del agente → workflow «corrida»
                                   │  cola particionada por persona, prioridad admin
                                   │  webhook de salida con reintentos (24 h)
                                   │  gateway /llm/* ──► CLIProxyAPI (red interna)
                                   │  /metrics ──► Prometheus / Grafana
                                   │
                                   │ Docker API + /sandbox/ws (frames, eventos, archivos; reconexión)
                                   ▼
                 ┌──────────── reko-3 (por ahora) ───────────────┐
                 │ sandbox por corrida: pi + agent-browser/Chrome │
                 │ volumen por agente: sesión pi, workspace, perfil│
                 │ salida: internet sí; LAN, tailnet, metadata no │
                 └────────────────────────────────────────────────┘
```

## Hoy

```
Navegador (React) ── /ws: frames sólo lectura, tareas, eventos ──► server (Bun + Hono)
                                                                    │  Postgres 18: tablas de la app (public) + DBOS (dbos)
                                                                    │  vault y keys cifrados (AGENTS_MASTER_KEY)
                                                                    │  Docker API ──► agents-sandbox (uno por tarea)
                                                                    │                   supervisor.mjs
                                                                    │                   pi --mode rpc ── /llm/* ──┐
                                                                    │                   agent-browser + Chrome    │
                                                                    ◄── /sandbox/ws (frames, eventos, logins) ────┘
                                                                    └─ u<persona>/<modelo> ──► CLIProxyAPI ──► OpenAI (sólo GPT)
```

## Piezas

| Ruta                                     | Qué es                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/src/tasks.ts`                    | Corridas durables con DBOS: cola `person:<id>` (cuota de cada persona) → cola `sandboxes` (tope global, prioridad 0 para el admin); contenedor por corrida, reconexión del supervisor, eventos de pi → estados del personaje, steer, cancelar, límites |
| `server/src/db.ts`, `server/migrations/` | Postgres: pool, migraciones en orden (`NNN_*.sql`, una vez cada una) y tokens guardados como sha256                                                                                                                                                    |
| `server/src/llm.ts`                      | Gateway LLM: el token de la tarea se vuelve el usuario y su modelo; el sandbox nunca ve una key real                                                                                                                                                   |
| `server/src/providers.ts`                | Keys de cada persona y la config de CLIProxyAPI (prefijo `u<id>` + `force-model-prefix`)                                                                                                                                                               |
| `server/src/vault.ts`                    | Accesos a sitios: cifrados, concedidos por agente, log de cada uso                                                                                                                                                                                     |
| `server/src/accesses.ts`, `proxy/`       | API Keys y servidores MCP de la persona, concedidos a sus agentes (#24); proxy de salida (mitmproxy + addon) que cambia marcadores `agk_…` por la key sólo hacia sus dominios                                                                          |
| `server/src/people.ts`                   | Login por nombre, link de un solo uso, PIN de admin (como `~/dev/sonos`)                                                                                                                                                                               |
| `sandbox/`                               | Imagen de la mini-computadora: pi 1.4.0, agent-browser 0.39.2, Chrome, `supervisor.mjs`, `agents-blocked`, `agents-login`, plugin `agents-vault`                                                                                                       |
| `web/`                                   | Galería, vista del agente, ajustes y admin (React + Vite)                                                                                                                                                                                              |
| `scripts/fake-llm.ts`                    | LLM falso con guion para probar sin gastar (`just dev fake on`)                                                                                                                                                                                        |

## Modelos

- **Sólo GPT**: Agents no usa Claude. Catálogo inicial: **GPT-6.1 Sol** (`openai/gpt-6.1-sol`) y **GPT-6 Sol** (`openai/gpt-6-sol`); el admin puede cambiarlo, siempre con modelos `openai/`. El gateway sólo sirve `/llm/openai/v1/responses`.
- GPT usa `/v1/responses` (necesario para herramientas en GPT-6.1 Sol); pi 1.4.0 ya incluye ambos modelos en su catálogo offline.
- Con un CLIProxyAPI propio, Agents consulta `/v1/models` antes de encolar: si no ofrece el modelo del agente, devuelve un error sin crear el contenedor. Que un modelo aparezca ahí no garantiza cuota ni acceso upstream.
- Referencia: [GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol), [GPT-6 Sol](https://developers.openai.com/api/docs/models/gpt-6-sol).

## Memoria de un agente

Cada agente tiene un volumen Docker (`agents-<instancia>-agent-<id>`, montado en `~/state`) que se conserva entre tareas:

- `pi/`: sesiones persistidas de pi, una por conversación. Cada conversación continúa entre tareas. Abrir otra explícitamente crea un contexto nuevo sin borrar el anterior; cerrar su tab sólo lo archiva visualmente. Workspace y perfil de navegador siguen siendo del agente y se comparten, con una sola ejecución activa. Webhooks y horarios usan siempre la conversación Principal, independientemente del tab seleccionado o cerrado; cada chat de WhatsApp (número + teléfono) tiene su propia conversación, titulada «WhatsApp · <quien escribe>», que se abre con su primer mensaje y, si se cierra o elimina, se vuelve a abrir nueva con el siguiente. El antiguo POST vacío de reinicio sigue en 410; crear un tab exige `{requestId}` UUID. Los webhooks que solicitan `new_conversation` con un valor distinto de `false` siguen en 400 sin guardar mensajes ni ejecutar banderas antiguas.
- `work/`: `~/work`. Se conserva; `~/work/out/` empieza vacía en cada tarea y lo que el agente deja ahí son los archivos de esa tarea.
- `browser/`: el perfil de Chrome (sesiones iniciadas, cookies, almacenamiento; la caché va a `/tmp`). Quitarle un acceso del vault borra las cookies y el almacenamiento de ese origen; «Borrar perfil del navegador» lo borra entero en su siguiente tarea.

### API Keys y servidores MCP (#24)

Cada persona registra en **Configuración → Accesos** sus API Keys (la variable es el nombre: `GITHUB_TOKEN`) y sus servidores MCP, y los concede a sus agentes (también desde Herramientas del agente). Conceder agrega: no pide volver a aprobar el harness; los MCP concedidos entran a `mcp.json` y a `--tools` por `AGENTS_GRANTED_MCP`, fuera del digest (si el nombre choca, gana el del harness).

- **Proxy de salida:** una key con dominios llega al agente como marcador `agk_…` (derivado del token de proxy de la corrida). pi, su shell, sus CLI y sus MCP salen por `proxy/` (`HTTPS_PROXY=http://run:<token>@…`, CA de Agents en un bundle de `/tmp`, `NODE_USE_ENV_PROXY=1`). El proxy pide al backend las reglas de esa corrida (`GET /internal/proxy/rules`, con `AGENTS_PROXY_SECRET`) y sólo hacia esos dominios abre el TLS y cambia el marcador por el valor en los headers (incluido `Basic`). Todo lo demás pasa como túnel. Si una herramienta ignora el proxy, sólo manda el marcador. Chrome no usa el proxy (`--no-proxy-server`).
- **«Entregar el valor real»:** para lo que no es HTTP o firma con la key (AWS SigV4); el agente la puede leer.
- **Credenciales de un MCP:** sus headers y variables secretos se guardan cifrados con él y van por el proxy atados al dominio de su URL (o a los dominios que declare un MCP local). Su OAuth es por agente. Revocar o borrar cierra la sesión del agente en su siguiente tarea (`mcp_logouts`). «Probar» lista las herramientas de un MCP por HTTP desde el backend.
- **Migración:** los `agent_secrets` de cada agente pasaron a keys de su dueño (como «valor real», concedidas a esos agentes) al arrancar el server. Si una misma variable tenía valores distintos en dos agentes, se queda en cada agente marcada «por resolver» (Herramientas) hasta elegir cuál queda.
- **Dev:** `just dev` corre el proxy en reko-2 (`just proxy build`). La CA de dev vive en `data/dev/proxy` (`just dev init`). `[proxy]` en el LLM falso prueba una key `TEST_KEY` contra httpbin.org.
- **Producción:** el proxy aún no está desplegado. Sin `AGENTS_PROXY_URL`, las keys con dominios no se entregan y las de «valor real» sí.

La respuesta de una tarea es el último mensaje del agente, en markdown.

## Autonomía dentro de la computadora

La plataforma aprovisiona y aísla el entorno; el contrato y el harness aprobados delimitan el trabajo y las herramientas de pi. El asistente de creación y los ajustes del agente configuran ese harness, no administran el host.

- **Con bash**, el agente puede escribir y ejecutar scripts propios de Python/JavaScript/shell, procesar archivos e instalar dependencias locales con uv/npm en `~/work`, sin una aprobación por cada detalle de implementación. Utilidades reutilizables en `~/work/tools/`, versiones fijas y uso/dependencias documentados junto al script; dependencias en entornos virtuales o proyectos locales. No se instala globalmente ni se modifica `~/state/tools` (gestionado por la plataforma).
- **Sin bash**, no se promete ejecución ni instalación autónoma. Se usan sólo las tools habilitadas y sus restricciones; necesitar una shell sí requiere proponer un cambio de harness al dueño.
- Un script invocado por bash **no es una herramienta nueva de pi**. Escribir una extensión o skill no la carga: la carga sigue siendo explícita, sólo para tools, skills, plugins y MCP aprobados. No cambia el manifiesto, sus validaciones ni los permisos del host.
- Navegación e interacción con páginas web: navegador visible (`browser` o `agent-browser` mediante bash). APIs de servicios autorizados: MCP/CLI/scripts permitidos con los accesos existentes. Se permiten descargas de dependencias; no se permite eludir bloqueos, extraer sesiones del navegador ni concederse nuevos accesos.
- Se mantienen usuario sin root, aislamiento de red, límites de CPU/RAM/tiempo/costo y manejo de secretos. Scripts y dependencias tienen los mismos permisos del proceso; no son otra frontera de seguridad. Si faltan paquetes del sistema o accesos, el agente informa y pide ayuda, no improvisa administración privilegiada.

Este ajuste es de prompts (`server/src/prompt.ts`, `sandbox/harness.ts`), sin cambios de imagen base ni de provisionamiento. La inicialización sigue sin turno LLM y no acredita funcionamiento de CLI/MCP ni de dependencias externas sólo porque pase la sonda del harness. Las pruebas de regresión del prompt están en `server/src/prompt.test.ts`; no prueban por sí solas el comportamiento de un modelo real.

## Autodiagnóstico y reparación (#29)

- **Revisar configuración**, en Trabajo, funciona aunque el modelo no arranque. Sólo el dueño consulta el diagnóstico: contrato/harness, modelo y admisión, nombres/campos de accesos, concesiones y agentes que comparten cada acceso; no sus valores secretos. `self_maintenance` agrega comprobaciones desde la computadora sin instalar durante el diagnóstico. Un timeout o fallo de `tools/list` no se presenta como prueba de credencial inválida. Los resultados runtime caducan a los cinco minutos o al cambiar la revisión.
- El agente principal propone; el servidor comprueba identidad, alcance, revisión y autorización. La herramienta no se registra en subagentes. Conceder una key/MCP existente requiere aprobación explícita y sólo agrega este agente: no cambia secretos ni concesiones ajenas. Los campos compartidos se corrigen en **Ajustes → Accesos**, viendo a quién puede afectar; nunca por el chat. La configuración anterior mostrada en la propuesta oculta encabezados, variables y argumentos MCP antiguos y credenciales en URLs.
- Las propuestas de dependencias locales (`kind: install`) requieren bash aprobado y versiones exactas. `shared/self-maintenance.ts::installPolicy` contiene la lista automática conservadora (hasta tres dependencias); otros paquetes, binarios o lotes mayores requieren autorización. npm no ejecuta lifecycle scripts; uv usa un entorno relocatable, sólo wheels, dependencias explícitas y `pip check`; los binarios requieren HTTPS sin credenciales y SHA256. El instalador no recibe las keys concedidas ni la key LLM. Límite total de comandos/descarga de 120/300 s y rechazo del resultado por encima de 50/250 MiB instalados: **es una comprobación posterior, no una cuota de disco durante la descarga/instalación**. No es un detector de malware ni sustituye las restricciones del sandbox. Con bash se conserva autonomía por otras vías; el instalador aporta registro/política, no una barrera absoluta.
- Cambiar contrato/harness exige autorizar la propuesta exacta y comprobarla sobre la imagen inmutable vigente con el presupuesto de pruebas compartido. Si cambia `harness.installs`, se advierte expresamente que la preparación persistente preexistente puede ejecutar scripts de paquetes en el sandbox y no tiene los límites del nuevo instalador local; la sonda no comprueba esos paquetes. No se deben confundir ambos caminos. No cambia modelo, pi, supervisor, imagen base, cuotas ni permisos del host. Una revisión, acceso o secreto modificado invalida la propuesta anterior. Los cambios persistentes esperan a que terminen las corridas y sesiones existentes, reservando la siguiente ventana libre; no las interrumpen. Un fallo de validación conserva la configuración previa. Una prueba técnica del harness no certifica semántica, seguridad de cualquier paquete ni funcionamiento completo de servicios externos.
- Las propuestas y decisiones viven en `agent_repairs` (migración `036`; `037` completa diagnósticos y huellas en instalaciones Dev que aplicaron su primera versión), con identidad idempotente, caducidad de 24 h y recuperación DBOS (`selfRepairV1`). Para cambios persistentes, revisión nueva, resultado y un único mensaje de continuación se guardan en la misma transacción. Se retoma la misma conversación: el agente debe comprobar el arreglo y continuar sólo desde un punto seguro, sin repetir envíos/pagos ni otros efectos externos; si no lo hay, pregunta. No se promete ejecución exactamente una vez de efectos externos ni rollback de archivos.
- En web, assistant-ui muestra diagnóstico, propuesta actual → propuesta, autorización/rechazo y progreso; los botones llaman al backend autenticado, no a un resultado de herramienta que se considere autorización. WhatsApp mantiene su feature gate: cuando está habilitado, los avisos se envían sólo al destino privado vinculado al dueño que originó la tarea y la decisión exige `AUTORIZAR R<12 hex>` o `RECHAZAR R<12 hex>`, identidad vinculada y alcance del agente. Un «sí», una cita o un integrante invitado no autoriza.

Código: `server/src/self-maintenance.ts`, `shared/self-maintenance.ts`, `sandbox/self-maintenance.mjs`, `sandbox/bin/agents-self-maintenance`, `web/src/components/self-maintenance.tsx`. Pruebas enfocadas: `server/src/self-maintenance.test.ts`, `sandbox/self-maintenance.test.ts` y `web/tests/work-transcript.test.ts`; usan Postgres de pruebas, sonda/instaladores simulados y bridge WhatsApp local. La recuperación DBOS se comprueba reiniciando sobre un esquema temporal. No sustituyen la prueba visual ni una corrida con imagen/modelo/proveedores reales. `just sandbox test` incluye el wrapper de pi y el instalador.

### Laboratorio con modelo real

`just sandbox lab` crea `agents-sandbox:repair-lab` sobre la imagen Dev local, copiando el supervisor y las herramientas actuales; no descarga un runtime nuevo, no sustituye `agents-sandbox:dev` y **no es un build completo ni una release validada**. `just dev repair seed` verifica el proveedor real y la sonda del harness, y crea cuatro agentes `[LAB <lote>]` de Angel en la base local de dev: dependencia ausente, shell deshabilitada, MCP existente sin conceder y modelo inexistente. No usa el LLM simulado, no cambia credenciales ni agentes previos y no aprueba propuestas por el dueño. El MCP es un fixture stdio inocuo que responde `LAB_OK`, sin red ni secretos; no necesita dejar otro servicio ejecutándose.

`just dev repair status` muestra corridas, respuestas, propuestas e imágenes/revisiones actuales del lote. `just dev repair retry` reenvía los pedidos sólo a agentes libres sin reparación pendiente. `just dev repair refresh` sondea y fija la imagen de laboratorio actual sólo en agentes libres, preservando la revisión de propuestas que esperan decisión; no actualiza agentes ajenos al lote. Las descargas de dependencias desde npm/PyPI están permitidas para esta prueba, no los servicios externos de negocio. Los agentes quedan visibles para inspección y reintento desde Trabajo; las solicitudes originales, IDs e imagen inmutable quedan en `data/dev/self-repair-lab.json` (ignorado por git). El comando rechaza sembrar otro lote mientras exista ese manifiesto, para no duplicar agentes inadvertidamente. La dependencia puede arreglarse autónomamente; ampliar shell o conceder el MCP requiere autorización; si el modelo no arranca, sólo la plataforma puede diagnosticar ese bloqueo. Si falla la infraestructura antes del primer turno, no cuenta como prueba de autorreparación. El laboratorio usa únicamente `dev`, localhost:5433 y la base `agents`; se niega a operar en producción.

## Agentes compartidos y estado «Ocupado»

El dueño comparte el agente con otras personas desde Configuración → General. Quien lo recibe ejecuta tareas y consulta el trabajo, pero no lo configura ni deshace sus ajustes, no ve el prompt ni toma el control del navegador. Las conversaciones, el workspace y las sesiones siguen siendo compartidos; esto no crea contextos privados por usuario. Las corridas consumen la cuenta GPT y la cuota del dueño.

Cada ejecución atiende a una persona: sus seguimientos se incorporan a su tarea; los mensajes de otras personas quedan pendientes hasta que termine, en orden de llegada. La vista muestra **Ocupado con la tarea de…** y permite dejar el siguiente encargo sin interrumpir. Una solicitud de ayuda ajena no captura ese encargo como respuesta. Sólo el solicitante o el dueño responden/dirigen/cancelan la tarea; un admin conserva la cancelación. Quien lo tiene compartido sólo puede quitar o enviar ahora sus propios mensajes de la cola; el dueño puede manejarla entera. El solicitante se deriva del mensaje inicial persistido (`requested_by`), sin cambiar `runs.person_id` ni requerir migración.

`just dev sharing` verifica por HTTP con tres usuarios ficticios, GPT simulado y pi/Chrome/DBOS reales: exclusión entre personas, permisos, cola, orden de ejecución y recuperación después de reiniciar la API. Usa su propia base, contenedores y volúmenes temporales y los elimina al terminar; no usa cuentas GPT reales ni cambia el routing compartido de dev.

## Canales

Un agente despierta por la web, por su **webhook de entrada** (`POST /hooks/<token>`, firmado con HMAC: `X-Agents-Signature: t=…,v1=…`) o por sus **horarios** (cron de DBOS, hora de `America/Mexico_City`). Todo entra a su buzón (`server/src/inbox.ts`): si duerme, empieza una tarea; si está trabajando, es un seguimiento; si está atascado, es la respuesta. Cuando una tarea termina o se atasca, su **webhook de salida** recibe la respuesta, enlaces firmados de 7 días a los archivos y el `context` del puente, con reintentos durante ~24 h (`server/src/channels.ts`). Los webhooks se configuran en **Configuración → Canales** y la agenda en su propia pestaña **Configuración → Horarios**, dentro del mismo modal. Canales y Horarios son secciones directas, sin cards envolventes; el contenido de las pestañas usa ScrollArea de shadcn. La agenda usa **FullCalendar Standard 6.1.20 (MIT)**, con vistas Mes/Semana/Agenda, creación visual diaria/laborable/semanal/mensual y cron avanzado. Luxon y cron-parser proyectan los disparos en la zona del horario; DBOS sigue ejecutándolos. Los bloques no indican duración, no se arrastran y las acciones afectan toda la recurrencia. Elegir una fecha sólo propone el día semanal: la regla empieza a aplicar al guardar, no permite diferir su inicio ni excepciones por fecha. Los cron existentes se conservan; para cambiar una regla se crea su reemplazo y se elimina la anterior. La vista previa se limita a 200 disparos por horario y 1,000 totales, sin limitar la ejecución. El contrato completo para quien construya un puente está en Bubble: proyecto `agents`, `docs/canales.md`.

En dev, el fake-llm también es un receptor de prueba en `http://127.0.0.1:8318/hook-receiver`.

## Monitor y tiempo real

- **Por tópicos** (`server/src/hub.ts`): la galería recibe el estado de las tareas y una miniatura por segundo por agente; el stream completo (~5 fps) y los eventos de una tarea sólo llegan a quien tiene abierta la vista de ese agente, y el supervisor sólo lo manda mientras alguien la mira. Al reconectar, la web vuelve a pedir lo que se perdió.
- **Monitor** (pestaña Monitor, `server/src/monitor.ts`): cada persona ve sus computadoras (CPU, RAM, red, tiempo, costo) y su lugar en la cola; el admin ve todas, el host y los huérfanos, que puede limpiar.
- **`/metrics`** en el puerto 9464 (no pasa por Traefik): corridas por estado, cola por persona, CPU y RAM por sandbox, host, costo por persona, arranque promedio e imágenes enviadas. El panel «Agents» de Grafana y sus dos alertas viven en `~/dev/work/reko-3` (`roles/monitoring/files/dashboards/cuby/agents.json`, `roles/monitoring/files/alerting/agents.yaml`, job `agents` en `prometheus_extra_scrape_configs`).

## Ejemplo de rol: compras

Lo que el POC traía cableado ahora es un rol que se pega en el agente:

> Cotizas compras para Cuby en México. Precios en MXN, sitios .mx o que envían a México, salvo que la tarea diga otra cosa. Para cada opción toma una captura de la página del producto donde se vea el precio (`~/work/out/opcion-<n>.png`) y usa sólo precios que viste. En MercadoLibre busca abriendo `https://listado.mercadolibre.com.mx/<términos-separados-por-guiones>` (no `/buscar?q=`), entra a la ficha de cada producto y cierra los avisos de cookies o ubicación si tapan el precio. Responde con una tabla: producto, tienda, precio, envío, disponibilidad, enlace y captura, y di cuál recomiendas y por qué.

## Crear y ajustar un agente

- **Nuevo agente** (`#/new`) es un asistente de 5 pasos: Problema, Detalles, Apps, WhatsApp y Revisar y crear. Cada pedido es un borrador que se guarda solo (`#/new/asistente/<id>`, en «Borradores» de la barra) hasta crear el agente (`server/src/assistant-drafts.ts`, tipos en `shared/assistant.ts`).
- En Detalles la IA hace de 3 a 5 preguntas con opciones de un toque. «Afinar» escribe en limpio el problema, un nombre, ideas para el chat, las apps del catálogo que sirven y las API keys que hacen falta (`server/src/assistant.ts`).
- El **mini contrato** es uno o dos párrafos cortos (hasta 900 caracteres), sin encabezados ni listas; el dueño puede editarlo. Crear hace el agente una sola vez (otra llamada devuelve el mismo), con el harness por defecto, y después concede los accesos y agrega los contactos elegidos.
- El agente se **ajusta solo desde su chat**: cambia su contrato y sus horarios con `agents-self` (`server/src/agent-changes.ts`). Cada cambio queda en Ajustes → Historial, donde el dueño lo deshace: Deshacer revierte exactamente uno y se niega si después hubo otro. La sección «Compras autorizadas» sólo la concede el dueño.
- El harness se ajusta a mano en Avanzado: el cambio se prueba en pi aislado sobre la imagen del agente y se aplica como revisión nueva sólo si pasa (`server/src/harness-tune.ts`).
- El diseñador y Automejora ya no existen: `/api/designs` responde 410. Un agente que el diseñador ya aprobó todavía puede terminar su inicialización.

### Harness y revisiones (28-oct, dev)

- Manifiesto estricto v1 compartido en `sandbox/harness.ts`: tools `read/write/edit/bash/grep/find/ls/browser/request_help/login` (ayuda obligatoria); hasta 4 skills con nombre seguro e instrucciones acotadas, hasta 8 pautas y plugins exactos `text-utils@1.0.0` (`text_stats`) y `json-utils@1.0.0` (`json_validate`). Los plugins iniciales son puros, revisados y empaquetados en la imagen; no se instala código al crear el agente.
- `workspaceFilesOnly` comprueba rutas reales, incluidos destinos de enlaces y archivos nuevos; `readOnlyFiles` bloquea escritura y capturas a disco. Ambos requieren desactivar bash; sólo lectura también excluye write/edit. Los controles cubren las operaciones de archivos del harness confiable, no crean una frontera para código arbitrario. Browser/login gestionan su estado mediante la plataforma. **Con bash habilitado, quitar otra tool no impide operaciones equivalentes**. Pautas y skills son instrucciones, no permisos ni barreras de seguridad.
- pi mantiene RPC con descubrimiento de extensiones/skills/contexto/MCP desactivado. Se carga únicamente la extensión de plataforma en `/opt/agents`, skills explícitas y herramientas de la revisión aprobada; `fd` 10.3.0 (release fijado y SHA-256 verificado) y `rg` se aprovisionan en la imagen; la prueba también comprueba los flags de `find` que necesita pi. La inicialización y cada arranque comprueban el hash y las tools efectivas antes del primer prompt. Las confirmaciones identificadas viajan por stderr, separado de stdout/RPC. No se habilitan plugins TUI interactivos ni su puente de diálogos web.
- **No se admite cargar plugins arbitrarios desde código generado, URLs/npm/git externos ni ampliar red, cuotas o credenciales**. Esto limita las extensiones registradas en pi, no los scripts y dependencias locales que ejecuta bash. Las extensiones nativas heredan permisos del proceso y no son un sandbox; habilitar extensiones generadas requiere diseñar otra frontera de ejecución.
- Migración `004_agent_harness.sql`: manifiesto y prueba persistentes por borrador, harness/imagen en agentes, `agent_revisions` y snapshot completo de definición por corrida (contrato/modelo/harness/revisión/hashes/imagen). La aprobación liga la versión exacta probada y su ID inmutable de imagen; cambiar un tag administrativo no cambia esa definición. Deben conservarse las imágenes referidas: si faltan, se falla, no se sustituuyen silenciosamente por otro tag. Los agentes existentes reciben capacidades predeterminadas compatibles; no se inventan snapshots para corridas históricas previas.
- **Configuración → General** muestra harness y últimas 20 revisiones. Admin ajeno sólo consulta. Las corridas encoladas fijan la definición al crearse y no leen un rol más reciente al arrancar; la política y los accesos concedidos de plataforma siguen vigentes.
- **Computadora → Versiones** y la selección de computadoras en **Agentes** programan el mismo job durable DBOS (`computer-updates.ts`, migración `035`). Sólo el dueño ve su progreso. La petición devuelve `202`; cerrar la UI no lo cancela. El job fija imagen y revisión, espera corridas/sesiones existentes sin apagarlas y reserva la siguiente ventana libre: nuevos mensajes quedan en inbox y no se abren nuevas corridas hasta liberar el mantenimiento. Valida cada harness con el presupuesto compartido; revisión e ítem terminado se guardan en la misma transacción para no duplicarlos al recuperar. Permite cancelar pendientes y reintentar sólo fallidas; los fallos no revierten éxitos del lote.
- El destino es la imagen configurada por Agents y ya identificada en Docker, no la última versión npm de pi ni una imagen elegida por el cliente. Si desaparece durante la espera, el job puede recuperar su digest de registry conocido y comprueba el ID exacto; sin digest o acceso al registry falla con la revisión anterior intacta. La preparación es común, no se construye una imagen por agente. pi se actualiza con la imagen validada; volver a una imagen anterior no restaura sesiones ni configuración persistente.

Código: `server/src/assistant.ts`, `assistant-drafts.ts`, `agent-changes.ts`, `harness-tune.ts`, `harnesses.ts`, `sandbox/harness*.ts`/`harness*.mjs`; `web/src/AgentAssistant.tsx`, `components/assistant-steps.tsx`, `AgentSettings.tsx` y `AgentConfiguration.tsx`/`components/harness-content.tsx`. Selecciona `AGENTS_DATABASE_URL` de pruebas antes de cargar Bun; las pruebas destructivas comprueban URL capturada y `current_database()` contra la base `_test` antes de migrar/truncar. No basta cambiar la variable de entorno después de importar el pool. `just dev assistant` crea una base/API temporales, usa GPT simulado (las respuestas del asistente salen de `scripts/fake-llm.ts`) y Docker/Chrome/pi reales: crea el agente con el asistente (preguntas, respuestas estrictas, afinar y crear una sola vez), comprueba que sin imagen de release nada se fija ni se prueba, fija la imagen y aplica un harness ajustado tras probarlo en pi aislado, IDs públicos reutilizados sobre historia DBOS completada, recuperación del hueco insert/encolado tras reiniciar, lectura fuera del workspace denegada, escritura no disponible no ejecutada y plugin/operaciones nativas efectivos. También comprueba request_help real por el `reason` anterior, respuesta HTTP ligada al bloqueo e idempotente, reanudación de la misma corrida, permisos de vistas privadas/descargas y recopilación real de archivos preparados explícitamente por el harness de prueba (no escritos por GPT). Además comprueba tabs y envíos idempotentes, metadata descriptiva omitida, un tab cerrado con trabajo pendiente, separación real de sesiones pi, reanudación por respuesta libre y continuidad de memoria de otra conversación tras reiniciar API/DBOS con una corrida bloqueada y un mensaje pendiente. Usa `bun --watch` e incluye timeout huérfano real de 90 s para comprobar que el consumidor sigue ejecutando trabajo; limpia su base, contenedores y volúmenes etiquetados. No cambia el routing compartido de dev ni usa keys reales.

## Seguridad, en corto

- El contenedor recibe un token de arranque que se quema al conectar y a cambio recibe uno de sesión, con el que se reconecta si el backend se reinicia (un deploy); muere con la corrida. Los logins de sitios viajan sólo por ese socket. pi recibe otro token que sólo sirve en `/llm/*`, para el modelo de su tarea. En la base sólo se guarda el sha256 de cada token.
- CLIProxyAPI sólo es alcanzable por el backend (red `*-internal`); los sandboxes están en otra red.
- Nadie toca el navegador ni la terminal del agente: la vista es sólo lectura; el humano hace steer o cancela.
- Los sandboxes salen a internet y a su propia red (el backend), nunca a la LAN, otras redes Docker, la tailnet, link-local/metadata ni al host. La regla es del host y vive en `~/dev/work/reko-3` (`docker_egress_lock_interfaces` y `firewall_deny_interfaces`, sobre el bridge `agents-prd-sbx`); los scripts de deploy la verifican con `scripts/egress-check.sh`. En dev (reko-2) no existe ese bloqueo. Los sandboxes resuelven DNS con resolvers públicos (`AGENTS_SANDBOX_DNS`).
- Excepción explícita: los **servicios internos** de Administración (p. ej. `sonos.cubytest.space`, que resuelve a la LAN). El proxy de salida tiene una segunda red, la de Traefik (`proxy`), y manda exactamente esos hosts, en 80/443, a `traefik`; con `AGENTS_PROXY_INTERNAL_UPSTREAM` puesto rechaza cualquier otro destino no público (`proxy/egress.py`), porque esa red no está bloqueada por el host. Sirve a todo lo que sale por el proxy (terminal, curl, CLIs, MCP); Chrome no usa el proxy y sigue sin llegar a la LAN.

## Producción

- Stack actual `agents` de Komodo en reko-3, sin auto-update y conservado durante la preparación. `just release` sólo publica artefactos por SHA/digest; los antiguos `just deploy image|sandbox|whatsapp` están retirados y fallan sin operar. El despliegue/corte se autoriza y prepara aparte. `just deploy plan|inspect|rehearse` prepara el traslado de datos de la primera beta, sin aplicar el corte; límites y respaldos en [deploy/README.md](deploy/README.md).
- Datos: `/srv/agents/{data,cliproxy,postgres}`; respaldos: `/srv/agents/backups/agents-AAAA-MM-DD.dump`. El primer `pg_dump` espera a las tablas de la app y DBOS para no respaldar una base recién creada todavía vacía; luego corre cada 24 h y conserva 14 días.
- `just transfer audit|apply|recover`: [ejecutor puntual del traslado beta1](deploy/transfer.md), tras autorización de Angel para trasladar usuarios/agentes y tomar copia local previa. Exige CI exact-head; preserva origen, Angelk separado y el backup diario existente. S3 y automatización de backup de la DB nueva siguen pendientes. `just cutover plan|rehearse` conserva el catálogo/modelo local histórico, sin SSH/DB/Docker; su `apply` no es el ejecutor real.
- `just backup plan|check|init|push|verify`: transporte S3/S3-compatible cifrado con restic para respaldos existentes, **deshabilitado por defecto**. Configuración/secrets en Komodo, sin cambiarlos en la app; [activación, comandos y límites](deploy/backup-s3.md). No crea calendario nuevo ni convierte los dumps diarios en backup completo de perfiles/archivos.
- Secretos y PIN de administrador: **1Password, bóveda Cuby, ítem `agents`**. No perder `AGENTS_MASTER_KEY`: cifra las keys y el vault de la app. `.env.production` contiene el acceso operativo con prefijo `AGENTS_PROD_`, modo 600 e ignorado por git; nunca se copia al entorno de la app.
- El POC Buyer nunca se desplegó en producción: no había `/srv/buyer` ni stack `buyer`, por lo que no existe un archivo de datos del POC que restaurar. No se migran las keys ni los datos de dev; cada persona registra su credencial GPT en Ajustes.
- Panel: [Agents en Grafana](https://grafana.cubytest.space/d/cuby-agents/agents). Las alertas de Agents usan el receptor ntfy de la plataforma, tema `cuby-agents`.

## Interfaz

React + **shadcn/ui**, Radix y Tailwind CSS 4, con iconos Lucide y el **tema Cuby de Nova** (`~/dev/work/nova.cuby.mx`, referencia `07d8528`). Tokens claros/oscuros, Inter Variable y JetBrains Mono Variable empaquetadas localmente, escala relativa `--ui-scale: 1` (bajada de 1.125 el 31-oct para una letra más chica en general) y tamaños compartidos de controles e iconos. No hay fuentes ni estilos cargados desde un CDN.

Shell de aplicación con el **Sidebar de shadcn** (variante inset, plegable a riel de iconos con ⌘/Ctrl-B; el estado se recuerda en la cookie `sidebar_state`). Su ancho se arrastra desde el borde, como en Nova (`components/sidebar-resizer.tsx`, `lib/sidebar-width.ts`): 14–32 rem, ← / → con el foco, doble clic o Inicio para volver a 18 rem, guardado en `localStorage`; mientras tanto se ilumina el borde izquierdo del panel, que sigue sus esquinas redondeadas, al estilo de ChatGPT y Claude.ai: Nuevo agente, Galería, búsqueda (⌘/Ctrl-K), la lista completa de **tus agentes** (los tuyos y los compartidos contigo, también para un admin; los de los demás siguen en la Galería) ordenada por actividad, con personaje fijo, punto de estado y marcas de **compartido** y **administrado** (catálogo del admin, aún sin backend: `managed` siempre es falso). Plegado, el riel muestra a los agentes como sus personajes animados (sólo ahí; nombre en tooltip), con scroll si son muchos. El menú del tile de la persona tiene **Configuración**, Apariencia y **Cerrar sesión** (con confirmación: para volver a entrar hace falta un enlace de un admin; `POST /api/logout` borra la sesión de la base, no sólo la cookie). Configuración es un modal al estilo de Claude.ai (`components/app-settings.tsx`, Dialog y Tabs verticales de Radix, como el del agente), sin tarjetas y con la etiqueta de cada campo a la izquierda (`label.field`, columna `--field-label`), con API Key, Accesos (Accesos a sitios, Servidores MCP y API Keys; los dos últimos siguen siendo de cada agente hasta el hilo #24 de Bubble), Monitor y Administración; los enlaces viejos `#/settings`, `#/monitor` y `#/admin` lo abren en su sección. La búsqueda filtra los agentes por nombre sin distinguir acentos y busca en `GET /api/search` lo dicho y respondido en sus conversaciones (`server/src/search.ts`, ILIKE, 30 resultados); un resultado abre el agente en esa conversación (reabre el tab si estaba cerrado). Los primitivos `ThreadList*` de assistant-ui listan los hilos de un runtime, así que siguen sólo en las pestañas de conversación. Cabecera fija y canvas interior con scroll independiente; en móvil, el sidebar es un Sheet. Login e invitaciones comparten el shell de acceso con logo de Agents, tarjeta central y fondo de puntos estático.

Símbolo de Agents generado con la herramienta nativa `image_gen` a través de `codex exec`, usando el isotipo de Cuby como referencia de familia visual (azul y acento rojo-naranja). `web/src/assets/agents-logo.png`: PNG transparente de 512 px; `web/public/favicon.png`: 64 px; `web/public/favicon.ico`: 16/32/48 px. Los favicons se derivan de la misma imagen, no de generaciones independientes. No se modifica el logo oficial de Cuby.

Galería adaptable y detalle con estado junto al nombre. **Página del agente** (agents#30, al estilo Nod): una barra lateral plegable con Chat · Artefactos · Programado · Apps · Canales · Bóveda · Trabajos, y Ajustes abajo; cada sección tiene su URL y entra deslizándose en el contenedor principal. Chat junta las conversaciones de todos los canales, con la Conversación principal del dueño arriba; la lista se puede compactar. En laptops (menos de 1536 px) sólo una barra izquierda está abierta a la vez, la principal o la del agente, y un agente recién creado abre con las del agente plegadas. Ajustes tiene General, Aprendizajes, Historial (los cambios que el agente hizo solo, con Deshacer) y Avanzado. La preferencia claro/oscuro usa `cuby-theme`, se aplica antes de pintar la página y cae en la del sistema si no hay una guardada. No requiere acceso a localStorage para funcionar.

General muestra iconos de archivos, terminal, navegador, ayuda y accesos junto a cada categoría, y renderiza el **system prompt completo como Markdown, sin toggle**. Los selectores visibles son Radix/shadcn. En Avanzado, el rol se edita con **CodeMirror 6**, Markdown, numeración de líneas y modo Vim conmutable; `i` inserta, Escape vuelve a normal sin cerrar el modal y Tab sale del editor. El texto se conserva al cambiar de pestaña y el editor queda de sólo lectura durante una corrida. Vim y los días seleccionados de la agenda usan controles outline con acento azul, no rellenos naranjas. El IDE y el calendario se cargan bajo demanda. Purga de perfil y acciones destructivas usan el hover danger semántico del tema. **Retirar agente** queda al final y exige escribir el nombre exacto; `DELETE /api/agents/:id` también requiere `{confirmName}` y devuelve 400 sin retirar ni borrar horarios si no coincide.

**Conversaciones:** cada conversación es un transcript continuo, con varias ejecuciones debajo (`useExternalStoreRuntime` de assistant-ui). Escribir continúa el chat o deja el mensaje en cola; una pregunta del agente se contesta ahí mismo. Los pasos del agente se ven en alto nivel o, en modo desarrollo (Ajustes de la app → Preferencias), con sus comandos. Los enlaces de archivos permanecen ligados a su corrida original.

`006_conversation_tabs.sql` preserva sesiones/corridas antiguas, identifica Principal y liga cada mensaje a su conversación **antes de encolarlo**, con claves foráneas compuestas que impiden cruces de agente. `conversations.ts` expone lista, creación idempotente, cierre/reapertura y transcript paginado por ejecuciones; `POST /api/agents/:id/conversations/:conversation/messages` persiste mensajes con `requestId` antes del routing. Se reutilizan inbox, workflows, colas y señales durables DBOS existentes, sin crear otra cola ni migrar de pi RPC. Una conversación espera si otra tiene la computadora; no puede incorporarse a su corrida ni responder su bloqueo. Cerrar un tab no cancela tareas ni mensajes aceptados. Sólo el dueño crea/cierra/escribe; admin ajeno consulta sin dirigir. Se conserva la selección con localStorage opcional y la lista de tabs en el servidor.

**Decisiones en Trabajo:** `request_help` conserva su interfaz y las imágenes aprobadas existentes: `reason` acepta un string JSON v1 acotado a 2000 caracteres con motivo y 1–3 preguntas/opciones. Backend valida la estructura y reutiliza QuestionFlow oficial mediante `components/questionnaire.tsx`; recomendaciones son anotaciones sin preselección. Descripciones y recomendación omitidas se normalizan sólo en metadata nueva, sin debilitar opciones, límites ni rechazo de campos ejecutables. Si el JSON es incompleto o inválido, se muestra el motivo humano legible y respuesta libre, nunca el transporte JSON ni alternativas inventadas. Los cuestionarios históricos ya respondidos conservan sus IDs/opciones exactos, incluidas respuestas al fallback antiguo; cada respuesta nueva guarda un snapshot de las opciones que realmente se mostraron, de modo que recibos y reintentos no reinterpretan una reparación pendiente; las respuestas enviadas se muestran una sola vez como recibo. `POST /api/tasks/:id/help` sólo admite al dueño, liga respuestas a la secuencia exacta del bloqueo y persiste respuestas/outbox en una transacción. Reintentos idénticos son idempotentes; respuestas distintas, obsoletas o ajenas se rechazan. Una respuesta pendiente durante reconexión no crea una tarea ni responde al siguiente bloqueo: expira explícitamente si el bloqueo terminó. El texto libre usa el mismo outbox ligado a corrida/ronda; el compositor recuerda la ronda al comenzar a escribir para que un envío tardío no se reinterprete como tarea nueva. Una elección no concede permisos, credenciales ni excepciones de política. Chat libre y seguimiento permanecen disponibles; formularios sin enviar se conservan al plegar/cambiar pestaña/modo, no al recargar.

**Archivos con vista privada:** tarjetas y enlaces relativos de Markdown a archivos conocidos abren `#/agent/<agent>/artifact/<run>/<nombre>` bajo el dominio de la app. Drawer con Markdown, CSV (200 filas/50 columnas, fórmulas literales), texto, imágenes raster y HTML/SVG estático sanitizado con DOMPurify 3.4.17 e iframe `sandbox=""`, CSP restrictiva, sin scripts/formularios/navegación ni recursos externos. Texto de preview máximo 1 MiB; archivos mayores y formatos no soportados (incluido PDF) conservan descarga explícita. `/api/tasks/:id/files/:name/preview` exige dueño/admin y devuelve datos con `private, no-store`. Los originales HTML/SVG/JS y MIME desconocidos se entregan como attachment/octet-stream con `nosniff`/CSP sandbox; nunca HTML ejecutable en el origen de Agents. Copiar enlace no vuelve público el archivo. Se mantienen los enlaces firmados existentes de webhooks y sus plazos, ahora con encabezados seguros de descarga. Los archivos de corridas anteriores también pueden previsualizarse si siguen en el volumen.

**Historial de trabajos:** botón en la cabecera, agrupado por conversación, con los trabajos finalizados entre las últimas 50 corridas que expone la API. Elegir uno abre un snapshot de sólo lectura (captura propia, respuesta, actividad, terminal, costos y archivos); «Trabajo actual» vuelve a la conversación seleccionada y su ejecución reciente. Las actualizaciones en vivo no reemplazan una selección histórica, y el stream completo se desuscribe mientras se consulta. Una captura no es una computadora restaurable ni una grabación.

Las nuevas corridas conservan la última imagen del navegador en `AGENTS_DATA/snapshots/<run>.json`; el supervisor la manda al recolectar y usa una captura explícita si una inicialización rápida aún no recibió el primer frame. El backend conserva la última imagen recibida como respaldo ante desconexiones. Escritura atómica, un archivo por corrida, separado de las salidas del agente y accesible por `/api/tasks/:id/snapshot` sólo al dueño/admin (`private, no-store`). No hay captura retroactiva: los trabajos antiguos sin ella muestran un aviso, nunca el navegador de otro trabajo. Estas imágenes requieren respaldar el volumen de datos; `pg_dump` no las incluye.

- Componentes editables: `web/src/components/ui/`; configuración del generador: `web/components.json`.
- Tokens: `web/src/cuby-theme.css`, port local de `services/spa/src/routes/layout.css` de Nova; no se sincronizan automáticamente entre repositorios. Layouts de Agents: `web/src/styles.css`.
- Shells: `web/src/components/app-shell.tsx` (marco), `app-sidebar.tsx` (sidebar) y `auth-shell.tsx`; `components/ui/sidebar.tsx` y `tooltip.tsx` vienen de shadcn sin tocar los componentes existentes. Preferencia visual: `web/src/lib/theme.ts`; bootstrap de primer pintado: `web/index.html`.
- Utilidades de clases: `web/src/lib/utils.ts`; alias `@/` → `web/src/`.
- Agregar componentes desde `web/`: `bunx shadcn@latest add <componente>`. Revisar el diff y conservar las personalizaciones locales (incluida la traducción de controles).
- `just check` valida los tipos y ejecuta pruebas del server y de proyección cron de la web; `cd web && bun run build` compila la web. La carga del detalle del agente es diferida para no incluir el renderizador markdown en el bundle inicial de la galería.

## Desarrollo (server y web en tu Mac, sandboxes en reko-2)

```
MacBook                                              reko-2 (Colima, arm64)
 tmux cuby-agents, una ventana por proceso:
  tunnel   data/dev/docker.sock ──ssh──────────────► Docker de Colima
  db       Postgres 18 propio, data/dev/pg :5433        └─ sandboxes agents-sandbox:dev
  cliproxy CLIProxyAPI 8.0.40 :8317 (como prod)            red agents-dev-sandbox
  fake     fake-llm :8318 (just dev fake on)                │
  server   bun --watch :8787  ◄───────── tailnet ───────────┘ el sandbox marca al backend
  web      Vite :5173 con HMR local → /api, /hooks, /ws al server
```

```bash
just dev              # init + tmux cuby-agents; web en http://localhost:5173 (PIN admin 1234)
just dev init         # una vez: .env.dev local (chmod 600), cluster Postgres, CLIProxyAPI y red en reko-2
just dev ps           # estado de cada ventana y sandboxes de dev en reko-2
just dev logs [win]   # data/dev/logs/<win>.log (tunnel, db, cliproxy, fake, server, web)
just dev restart [win] # por omisión server y web
just dev fake on|off  # LLM falso con guion en lugar de CLIProxyAPI (reinicia el server)
just sandbox build    # reconstruir agents-sandbox:dev en reko-2
just dev test         # pruebas del server contra agents_test del Postgres de dev
just dev assistant    # flujo HTTP aislado, GPT simulado y comprobación con sandbox/Chromium reales en reko-2
just dev sharing      # tres personas compartidas: permisos, espera y turnos tras reiniciar la API
just dev psql         # consola del Postgres de dev (desechable)
just dev stop         # cerrar tmux y apagar Postgres
```

- Todo está en `scripts/dev/` (`env.sh` tiene las rutas, puertos y el host de reko-2). Datos, logs y el socket del túnel viven en `data/dev/` (gitignored); borrarlo da un dev limpio.
- El sandbox llega al backend por la IP de tailnet del Mac (`tailscale ip -4`; se fuerza con `AGENTS_DEV_HOST_IP`).
- La imagen de dev es **arm64 con Chromium de Debian**: Chrome for Testing no publica Linux arm64. Producción (amd64, reko-3) sigue con Chrome; cambian user-agent y versión.
- En reko-2 **no hay firewall de salida**: los sandboxes de dev ven la LAN y la tailnet. El bloqueo de egress sólo aplica en reko-3 (producción).
- WhatsApp está apagado en dev (`FEATURES.whatsapp` y sin `AGENTS_WHATSAPP_URL`). El panel de monitor muestra 0 de memoria libre porque el server lee `/proc`, que no existe en macOS.
- Para GPT real, registra tu key en Ajustes: el server reescribe `data/dev/cliproxy/config.yaml` y CLIProxyAPI la recarga.

Producción: `just prod psql` abre la base en tmux `cuby-agents-prod` (túnel SSH + psql de sólo lectura, prompt `PROD`); `just prod tunnel` sólo el túnel y `just prod stop` cierra. Lee `.env.production` (copia de `.env.production.example`, chmod 600). Cambiar la cuota de alguien o el tope global tarda ~1–2 s en llegar a la cola (DBOS relee su configuración cada segundo).
