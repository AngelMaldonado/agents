# Canales: webhooks, horarios y WhatsApp

Un agente puede recibir trabajo por cuatro vías: **Web**, **Webhooks firmados**, **Horarios cron nativos** y **WhatsApp**. Todos desembocan en el mismo buzón (`server/src/inbox.ts`) y comparten la misma cola y las mismas corridas durables.

Agents es privado: sólo se alcanza desde la LAN o la tailnet de Cuby (`agents.cubytest.space`). Un puente externo que necesite recibir tráfico de internet (p. ej. Meta, Stripe, GitHub) se expone él, no Agents.

**No hay reinicio de conversación.** Lo que entra por webhook y por horario va siempre a la conversación **Principal** (`is_default = true`) del agente, aunque haya otros tabs abiertos o la Principal esté archivada visualmente. Cada chat de WhatsApp mantiene su propia conversación.

---

## 1. Webhooks (contrato para un puente)

Las URLs y los secretos están en la sección **Canales** del agente (sólo su dueño los ve).

### Firma (ambas direcciones)

```text
X-Agents-Signature: t=<unix en segundos>,v1=<hex HMAC-SHA256(secreto, "<t>.<cuerpo crudo>")>
```

- Se firma el cuerpo **exacto** que viaja, byte a byte.
- Agents rechaza firmas con más de **5 minutos** de diferencia respecto a su reloj (protección contra replay).
- Los secretos empiezan con `whsec_`. Entrada y salida tienen secretos distintos.

En bash:

```bash
t=$(date +%s)
sig=$(printf '%s.%s' "$t" "$body" | openssl dgst -sha256 -hmac "$SECRETO" -hex | sed 's/^.* //')
curl -s "$URL" -H 'content-type: application/json' -H "x-agents-signature: t=$t,v1=$sig" -d "$body"
```

En Node o Bun:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

const sign = (secret, body, t = Math.floor(Date.now() / 1000)) =>
	`t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

// Verificar lo que manda Agents (cuerpo crudo, sin parsear antes):
function verify(header, secret, body) {
	const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
	if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
	const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'), 'hex');
	const given = Buffer.from(v1, 'hex');
	return given.length === expected.length && timingSafeEqual(given, expected);
}
```

### Entrada: despertar al agente

`POST <URL de entrada>` (forma `https://agents.cubytest.space/hooks/ag_…`).

| Encabezado                       | Uso                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `Content-Type: application/json` | Obligatorio                                                                                                               |
| `X-Agents-Signature`             | Obligatorio                                                                                                               |
| `Idempotency-Key`                | Opcional, recomendado: el id del mensaje en tu canal. El mismo valor dos veces es un solo mensaje (`messages.dedupe_key`) |

Cuerpo:

```json
{
	"text": "¿Me cotizas 3 laptops para diseño?",
	"from": "+52 55 1234 5678",
	"context": { "chat": "123", "lo": "que quieras" },
	"attachments": [{ "name": "requisitos.pdf", "mime": "application/pdf", "data": "<base64>" }]
}
```

| Campo              | Reglas                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `text`             | Lo que lee el agente. Obligatorio si no hay adjuntos. Hasta 20,000 caracteres                                                 |
| `from`             | Quién lo manda; el agente lo ve («Mensaje recibido por webhook de …»)                                                         |
| `context`          | Opaco: Agents no lo interpreta y lo devuelve en el webhook de salida (`jsonb`: valor igual, orden de llaves no garantizado)   |
| `new_conversation` | **Retirado**: omitirlo. Sólo se tolera `false` por compatibilidad; cualquier otro valor devuelve `400` sin guardar el mensaje |
| `attachments`      | Hasta 10 archivos, cada uno hasta 10 MB decodificados. El agente los encuentra en `~/work/in/<message_id>/`                   |

Límite total del cuerpo: **20 MB**.

Respuestas:

| Código | Cuándo                                                                                     | Cuerpo                                                        |
| ------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `202`  | Mensaje nuevo aceptado                                                                     | `{ "message_id", "routed_as", "run_id", "duplicate": false }` |
| `200`  | `Idempotency-Key` repetida                                                                 | Mismo resultado del primero, con `"duplicate": true`          |
| `400`  | JSON inválido, sin texto ni adjuntos, adjunto excedido o intento de reiniciar conversación | `{ "error" }`                                                 |
| `401`  | Firma inválida/vencida o URL rotada                                                        | `{ "error" }`                                                 |
| `413`  | Cuerpo mayor a 20 MB                                                                       | `{ "error" }`                                                 |

Valores de `routed_as`:

| `routed_as`   | El agente estaba…                                                                                                                           | Qué ocurre                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `new_run`     | Dormido                                                                                                                                     | Abre una corrida nueva en la cola de su dueño                                                                                         |
| `queued_with` | En cola o arrancando                                                                                                                        | Entra junto al primer prompt de esa corrida                                                                                           |
| `queued`      | Trabajando                                                                                                                                  | Espera en la cola visible de la corrida; al acabar el turno pasa a `follow_up` (o `steer` si el dueño pulsa «Enviar ahora» en la web) |
| `unblock`     | Bloqueado (`request_help`)                                                                                                                  | Lo desbloquea y entra como respuesta                                                                                                  |
| `null`        | Ocupado con otro tab, con la tarea de otra persona (agente compartido), con una sesión de navegador del dueño, mantenimiento o reconectando | Espera sin rutear y entra en orden al quedar libre                                                                                    |

`follow_up`, `steer` y `cleared` nunca aparecen en el `202` inicial: ocurren después sobre un mensaje `queued`. Si el agente no puede trabajar (sin API key GPT, cuota 0, etc.), igual se crea la corrida en estado `error` con el motivo y el webhook de salida lo reporta.

### Salida: respuestas y bloqueos del agente

Agents hace `POST` a `agent_webhooks.out_url` cuando una corrida termina (`done`, `incomplete`, `error`, `cancelled`) y **cada vez que se atasca** (`blocked`). Ante un `blocked`, el siguiente `POST` a la URL de entrada actúa como respuesta.

| Encabezado           | Valor                                                                           |
| -------------------- | ------------------------------------------------------------------------------- |
| `X-Agents-Signature` | Firmado con el secreto de **salida**                                            |
| `X-Agents-Event`     | `done`, `incomplete`, `error`, `cancelled` o `blocked`                          |
| `X-Agents-Delivery`  | ID de la entrega en `webhook_deliveries` (los reintentos conservan el mismo ID) |

Cuerpo:

```json
{
	"event": "done",
	"agent": { "id": 12, "name": "Rocío" },
	"run": {
		"id": 53,
		"status": "done",
		"end_reason": null,
		"cost": 0.012,
		"tokens": 5120,
		"created_at": "2026-10-26T21:02:11.000Z",
		"started_at": "2026-10-26T21:02:12.000Z",
		"ended_at": "2026-10-26T21:02:40.000Z"
	},
	"text": "## Listo\n\nEncontré tres opciones…",
	"links": {
		"run": "https://agents.cubytest.space/api/public/runs/53?exp=…&sig=…",
		"files": [
			{
				"name": "opciones.png",
				"mime": "image/png",
				"size": 48211,
				"url": "https://agents.cubytest.space/api/public/runs/53/files/opciones.png?exp=…&sig=…"
			}
		]
	},
	"message_id": 57,
	"context": { "chat": "123", "lo": "que quieras" },
	"delivery_id": 10
}
```

- `text`: último mensaje del agente en markdown (o el motivo del bloqueo en `blocked`).
- `links`: firmados con HMAC derivado de `AGENTS_MASTER_KEY`, válidos **7 días** sin login (sólo accesibles en LAN/tailnet), servidos con encabezados seguros de descarga (`nosniff`, CSP sandbox).
- `context` y `message_id`: los del último mensaje que entró a esa corrida.
- Responde **2xx** para confirmar recepción. Cualquier otro código o timeout (> 10 s) cuenta como fallo; no se siguen redirecciones.
- **Reintentos durables (DBOS)**: a los 30 s, 1, 2, 5, 10, 30 min, 1, 2, 4, 8 h y 8 h más (~24 h en total); luego pasa a `failed`. Sobreviven a reinicios del servidor. Desde **Canales** se inspecciona cada entrega y **Reenviar** crea una copia (`resend_of`) hacia la URL vigente.

### Rotar secretos

- **Entrada**: cambia `in_token` y `in_secret_enc` a la vez; la URL vieja devuelve `401` inmediatamente.
- **Salida**: cambia `out_secret_enc`; las siguientes entregas salen firmadas con el nuevo secreto.

---

## 2. Horarios (cron nativo de DBOS)

Configurados en la sección **Programado** del agente (y también editables por el agente desde el chat vía `agents-self`, con historial y Deshacer en `agent_changes`).

- Expresión cron de **5 campos** (minuto, hora, día, mes, día de semana) + mensaje, en zona **`America/Mexico_City`**.
- **Almacenamiento**: viven directamente en los schedules nativos de DBOS (esquema `dbos`, prefijo `agent:<id>:<8 hex>`), sin tabla paralela en `public`.
- Cada disparo entra al buzón con `source = 'cron'` en la conversación **Principal** y respeta el mismo ruteo que cualquier mensaje. Si el servidor estuvo caído, los disparos perdidos no se ejecutan retroactivamente.
- **Agenda visual**: FullCalendar Standard 6.1.20 (MIT) con vistas Mes/Semana/Agenda, creación visual (diaria, laborable, semanal, mensual y cron avanzado) y proyección en cliente con Luxon y `cron-parser` (tope visual de 200 disparos por regla / 1,000 totales, sin limitar la ejecución real).
- Si un agente se retira (`DELETE /api/agents/:id` con `{confirmName}` exacto), el retiro es suave (`deleted_at`) y elimina sus horarios en DBOS.

---

## 3. WhatsApp

Agents soporta WhatsApp a través de dos mecanismos unificados en `server/src/whatsapp.ts` y `server/src/cuby-whatsapp.ts`:

| Modo                                            | Cómo funciona                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`cuby-whatsapp` (compartido, `#18`)**         | Agents actúa como una integración del servicio interno `whatsapp.cubytest.space` (long-polling de eventos). Se expone como el número «Cuby WhatsApp» (`provider = 'cuby'`, `jid = 'cuby'`). Los admins habilitan el servicio y gestionan listas; cada persona vincula su teléfono desde Configuración → WhatsApp |
| **Números propios (`whatsapp/`, Go whatsmeow)** | Puente propio en Go que vincula números por QR y guarda su sesión en el esquema `whatsmeow` del mismo Postgres; reporta eventos a `POST /internal/whatsapp/event`                                                                                                                                                |

### Conversaciones, contactos y comandos

- **Un chat → una conversación**: cada chat de WhatsApp (número + teléfono o grupo) abre y continúa su propia conversación (`conversations.whatsapp_key`). También soporta grupos dedicados por agente/persona (`whatsapp_groups`), chats directos (`whatsapp_direct_chats`) e hilos de proveedores (`whatsapp_supplier_threads`).
- **Contactos del agente (`agent_contacts`, `067`)**: el dueño define a quién puede escribirle el agente (nombre, teléfono, nota). El agente usa la herramienta `whatsapp_notify` para avisar a su dueño o a sus contactos; las respuestas de esos contactos aterrizan en el trabajo correspondiente (o despiertan una espera `wait` de su lista de tareas).
- **Comandos de chat**: `/agentes`, `/agente`, `/terminar`, más inactividad configurable (`sleep_minutes`).
- **Auditoría**: `whatsapp_log` registra los mensajes entrantes/salientes por agente y chat, y `whatsapp_deferred` gestiona envíos diferidos.

### Simulador de WhatsApp por chat (`050`–`053`, `079`, `083`)

Permite probar flujos con contactos sin mandar mensajes reales por WhatsApp:

- **Interruptor por chat (`whatsapp_sim_on`, `083`)**: la simulación se activa o desactiva por teléfono/contacto (su grupo `g:` y su 1:1 `e:` van juntos), no a nivel global del agente. Sin fila en `whatsapp_sim_on`, el chat usa WhatsApp real.
- **Actores simulados (`whatsapp_sim_actors`, `whatsapp-actor.ts`)**: cada chat simulado puede responder a mano desde la UI o en automático usando un modelo configurable por agente (`agents.sim_model`, `079`), con persona, objetivo y tope de respuestas (`max_replies`).
- **Pagos simulados (`simulated_payments`, `simulated_card`)**: para pruebas de compras sin cargo real, el wrapper de `agent-browser` intercepta clics de pago y los registra sin ejecutar transacciones reales.
