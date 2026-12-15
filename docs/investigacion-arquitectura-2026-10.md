# Investigación de arquitectura (26-oct-2026)

> Documento histórico preservado de la wiki de `agents` en Cuby Bubble. Recoge las alternativas comparadas, los números y las fuentes que alimentaron el interrogatorio de diseño de Agents v2. **La arquitectura vigente y las decisiones actuales están en [README.md](README.md) y [arquitectura.md](arquitectura.md)**; si algo de aquí los contradice, mandan esos documentos.

## Punto de partida (POC Buyer, 26-oct-2026)

- `reko-3` tenía 6 núcleos y 15 GB de RAM, con 42 contenedores y una carga de ~4.4. Cada sandbox pedía 1.5 GB y 1 CPU, así que cabían unos 4 o 5 a la vez.
- El estado de las corridas vivía en memoria (`runs`, `viewers`, `lastFrame`). Un reinicio las dejaba huérfanas, y el token de arranque se quemaba al conectar.
- La cola era un FIFO global con tope de 1 a 5. La base era SQLite en WAL.
- El tiempo real difundía todo a todos los que podían verlo; el admin recibía todos los frames (~5 JPEG por segundo por agente).
- Los artefactos viajaban por el socket del supervisor al disco del API, así que mover los sandboxes a otro host no cambiaba eso.

## Capacidad por techo de recursos

| Agentes a la vez | RAM   | CPU |
| ---------------- | ----- | --- |
| 20               | 30 GB | 20  |
| 40               | 60 GB | 40  |
| 60               | 90 GB | 60  |

Son techos de reserva (1.5 GB / 1 CPU por sandbox); el consumo real se mide en Grafana/Monitor.

## Runtime de sandboxes: alternativas

- **Docker en nodo(s) dedicado(s).** `DockerSandbox` implementa `SandboxProvider`: se extiende a varios hosts con colocación por capacidad, y Komodo los administra. Fue la opción elegida.
- **E2B self-hosted (Firecracker).** Da el mejor aislamiento (microVM con kernel propio), pero el despliegue requiere Nomad + Consul + Terraform y está pensado para GCP o AWS.
- **kubernetes-sigs/agent-sandbox (gVisor/Kata).** Sus APIs estaban en alpha.
- **Navegador como servicio (Steel o Browserless self-hosted).** Steel ofrece vista en vivo por WebRTC (H.264, 25 fps), pero su versión self-hosted no traía perfiles ni credenciales, y rompía el vault por plugin de `agent-browser`.
- **gVisor (`runsc`)** es el escalón barato de aislamiento sobre Docker; quedó como evaluación posterior con Chrome headed sobre Xvfb.

## Orquestación durable: comparación

|                                 | DBOS                                 | Hatchet                                  | Restate                     | Temporal           |
| ------------------------------- | ------------------------------------ | ---------------------------------------- | --------------------------- | ------------------ |
| **Forma**                       | Librería dentro del proceso          | Servicio (engine + UI)                   | Servidor aparte             | 4 servicios + BD   |
| **Almacenamiento**              | Postgres                             | Postgres                                 | Propio                      | Postgres/Cassandra |
| **Licencia**                    | MIT                                  | MIT                                      | BSL (uso interno permitido) | MIT                |
| **Concurrencia por persona**    | Colas particionadas / por cola       | Concurrencia por clave + fair scheduling | Virtual objects por clave   | Manual             |
| **Cron**                        | `@DBOS.scheduled` / `createSchedule` | Sí                                       | Timers                      | Schedules          |
| **Mensajes a una corrida viva** | `send`/`recv`                        | Eventos durables                         | Awakeables                  | Signals            |
| **Bun**                         | Validado en spike propio             | No documentado                           | No documentado              | No                 |

Inngest y Trigger.dev se descartaron temprano por estar pensados primero como servicio administrado y por sus restricciones de self-hosting. **Se eligió DBOS** embebido en el proceso del servidor compartiendo el mismo Postgres (esquema `dbos`).

## Tiempo real: alternativas

- **El WebSocket nativo de Bun** con suscripción por tópicos basta para una instancia (opción elegida).
- Con varias instancias: NATS o Redis pub/sub entre ellas, o **Centrifugo** (historial, presencia y recuperación al reconectar; su historial no es un log durable).
- **WebRTC** sólo si el JPEG no alcanza en la vista de detalle.

## WhatsApp: alternativas evaluadas

|                          | Cloud API oficial                                                                  | Baileys / whatsmeow (no oficial)                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Costo**                | Entrantes gratis; Meta cobra por mensaje de servicio según volumen/categoría       | Gratis                                                                                                                                     |
| **Requisitos**           | Meta Business verificado, número dedicado y plantillas fuera de la ventana de 24 h | Número vinculado por QR                                                                                                                    |
| **Riesgo**               | Restricciones de política de Meta para asistentes de IA de propósito general       | Bloqueo del número y cambios del protocolo de WhatsApp                                                                                     |
| **Resolución posterior** | —                                                                                  | En Agents se integró `cuby-whatsapp` como canal compartido (#18) junto con el puente Go (`whatsmeow`, en `whatsapp/`) para números propios |

## Fuentes originales

- Durable execution: [Cadenya](https://cadenya.com/other-content/durable-execution-for-ai-agents), [Turion](https://turion.ai/blog/temporal-vs-restate-vs-hatchet-vs-inngest-durable-execution-agents-2026/), [CloudRPS](https://cloudrps.com/blog/durable-execution-restate-dbos-hatchet-beyond-temporal/), [ZenML](https://www.zenml.io/blog/temporal-alternatives)
- DBOS: [Colas](https://docs.dbos.dev/typescript/tutorials/queue-tutorial), [Métodos](https://docs.dbos.dev/typescript/reference/methods), [Novedades ago-2026](https://dbos.dev/blog/new-in-dbos-august-2026), [Repo](https://github.com/dbos-inc/dbos-transact-ts)
- [Hatchet](https://github.com/hatchet-dev/hatchet) · [Restate](https://github.com/restatedev/restate)
- Sandboxes: [amux](https://amux.io/guides/ai-agent-sandboxing/), [HelixML](https://helixml.tech/blog/self-hosted-agent-sandboxes), [Beam](https://www.beam.cloud/blog/how-to-self-host-code-sandbox)
- Navegadores: [Steel WebRTC](https://steel.dev/blog/webrtc), [Steel live sessions](https://docs.steel.dev/overview/sessions-api/embed-sessions/live-sessions), [Browserless self-hosted](https://blog.elest.io/give-your-ai-agent-a-browser-self-host-browserless/)
- Tiempo real: [Centrifugo](https://centrifugal.dev/docs/getting-started/comparisons)
- WhatsApp: [EngageLab](https://www.engagelab.com/blog/whatsapp-business-api-pricing), [Authgear](https://www.authgear.com/post/whatsapp-api-pricing/), [respond.io: prohibición](https://respond.io/blog/whatsapp-general-purpose-chatbots-ban), [respond.io: política 2026](https://respond.io/blog/whatsapp-chatbot-policy-2026)
