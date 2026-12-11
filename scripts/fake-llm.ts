// Dev only: a scripted stand-in for CLIProxyAPI that speaks OpenAI's Responses API stream (GPT
// only, like Agents). It drives a real sandbox, browser and all, without spending a cent:
// just dev fake on | off.
//
// The run's prompt picks the script; each step is chosen by how many tool results came back since
// that prompt. The conversation continues between runs, so the whole history arrives every time:
//   [blocked]     gets stuck and asks for help        [vault]       logs in with "local-test"
//   [cookie-set]  leaves a cookie on example.com      [cookie-get]  shows example.com's cookies
//   [texto]       answers without tools or files    [lento]       ~20 s of work (to get messages mid-run)
//   [nada]        a schedule with nothing new: «[nada que enviar] …» (BW-30 M4)
//   [proxy]       curls httpbin.org with $TEST_KEY (the egress proxy of API keys, #24)
//   [self]        schedules itself with agents-self (BW-30 M5): a Friday 17:00 schedule, undoable
//   Structured calls (the assistant's json_schema, BW-30 M11/M12) get canned JSON: always 3 questions; «afinar»
//   (assistant_refine) names it «Agente de prueba», suggests gmail + googlesheets, and «[secreto]» in the prompt
//   makes it also ask for FAKE_WEATHER_KEY.
//   [adjunto]     reads the attachments in ~/work/in/
//   [diag]        what the agent really has: tools pi offers (mcp__… too), key variables, CLI PATH, mcp.json
//   "anota el número N"  writes N to ~/work/nota.txt
//   "qué número anotaste"  reads it back and quotes what the conversation says
//   anything else: visits a page and leaves a screenshot and a summary in ~/work/out/
type Step = { text: string | ((ctx: Ctx) => string) } | { bash: string | ((prompt: string) => string) };
type Ctx = { history: string; lastOutput: string; tools: string[] };

const SITE = `mkdir -p ~/site && printf '%s' '<html><body><h1>Portal de prueba</h1><form action="/ok.html"><input id="u" name="u"><input id="p" name="p" type="password"><button>Entrar</button></form></body></html>' > ~/site/login.html && echo '<h1>Dentro del portal</h1>' > ~/site/ok.html && (cd ~/site && nohup python3 -m http.server 8000 >/dev/null 2>&1 &) && sleep 1 && echo listo`;

const SCRIPTS: { match: RegExp; steps: Step[] }[] = [
	{
		match: /\[self\]/,
		steps: [
			{
				bash: 'agents-self schedule add "0 17 * * 5" "cada viernes a las 17:00" "Revisa el tipo de cambio USD/MXN y mándame una línea con el valor."',
			},
			{ text: (c) => `Listo, quedó programado. ${c.lastOutput.trim()}` },
		],
	},
	{
		match: /\[lento\]/,
		steps: [{ bash: 'sleep 10 && echo uno' }, { bash: 'sleep 10 && echo dos' }, { text: 'Terminé lo lento.' }],
	},
	{
		// A page that never stops moving: the browser streams frames the whole time (frame-rate tests).
		match: /\[animado\]/,
		steps: [
			{
				bash: `mkdir -p ~/site && printf '%s' '<html><body style="margin:0;background:#123"><div style="width:200px;height:200px;margin:100px;background:#e84;animation:s 1s linear infinite"></div><style>@keyframes s{to{transform:rotate(360deg)}}</style></body></html>' > ~/site/anim.html && (cd ~/site && nohup python3 -m http.server 8001 >/dev/null 2>&1 &) && sleep 1 && agent-browser open http://localhost:8001/anim.html && sleep 40 && echo listo`,
			},
			{ text: 'Miré la animación 40 s.' },
		],
	},
	{
		// The egress proxy (#24): a granted TEST_KEY bound to httpbin.org; httpbin echoes what arrived.
		match: /\[proxy\]/,
		steps: [
			{
				bash: 'echo "variable: ${TEST_KEY:0:4}…"; [ -n "$HTTPS_PROXY" ] && echo "con proxy"; curl -s https://httpbin.org/headers -H "Authorization: Bearer $TEST_KEY" | grep -i \'"authorization"\'',
			},
			{ text: (c) => `Resultado del proxy:\n\n\`\`\`\n${c.lastOutput.trim()}\n\`\`\`` },
		],
	},
	{
		// Granted keys, MCP servers and CLI tools (#24, Crear agente): names only, never a value.
		match: /\[diag\]/,
		steps: [
			{
				bash: 'echo "PATH: $PATH"; for v in $(env | cut -d= -f1 | grep -E "^[A-Z][A-Z0-9_]+$" | grep -vE "^(PATH|HOME|USER|SHELL|LANG|TZ|TERM|PWD|SHLVL|HOSTNAME|OLDPWD|DISPLAY|XAUTHORITY|_)$|^(AGENTS_|AGENT_BROWSER_|PI_|NODE_|NPM_|UV_|HTTP|NO_PROXY|SSL_|REQUESTS_|CURL_|GIT_|OPENAI_)" | sort); do eval "x=\\${$v}"; echo "env $v=${x:0:4}…"; done; ls "$HOME/state/tools/bin" "$HOME/state/tools/npm/node_modules/.bin" 2>&1 | tr "\\n" " "; echo; jq -c "{mcpServers: (.mcpServers // {} | keys)}" "$PI_CODING_AGENT_DIR/mcp.json" 2>&1',
			},
			{ text: (c) => `Diagnóstico:\n\n\`\`\`\n${c.lastOutput.trim()}\ntools: ${c.tools.join(' ')}\n\`\`\`` },
		],
	},
	{
		match: /\[adjunto\]/,
		steps: [
			{ bash: 'for f in ~/work/in/*/*; do echo "$f: $(cat "$f")"; done' },
			{ text: (c) => `Leí los adjuntos:\n\n\`\`\`\n${c.lastOutput.trim() || '(ninguno)'}\n\`\`\`` },
		],
	},
	{
		match: /\[blocked\]/,
		steps: [
			{ bash: 'agent-browser open https://example.com' },
			{ bash: 'agents-blocked "El sitio pide un captcha. ¿Lo salto?"' },
			{ text: 'Terminé: el sitio pedía captcha y seguí sin él.' },
		],
	},
	{
		match: /\[vault\]/,
		steps: [
			{ bash: SITE },
			{ bash: 'agents-login local-test' },
			{ bash: 'agent-browser get url | sed "s/[?].*//"' },
			{ bash: 'agents-login no-concedida' },
			{ text: 'Entré al portal de prueba con `local-test`; `no-concedida` me fue negada.' },
		],
	},
	{
		match: /\[cookie-set\]/,
		steps: [
			// A persistent cookie (a session one dies with the browser, like on any desktop) and a localStorage value.
			{
				bash: "agent-browser open https://example.com >/dev/null && agent-browser cookies set probe agents-v2 --url https://example.com --expires $(( $(date +%s) + 86400 )) && agent-browser eval \"localStorage.setItem('probe', 'agents-v2')\" >/dev/null && agent-browser cookies get",
			},
			{ text: 'Dejé la cookie `probe` y `localStorage.probe` en example.com.' },
		],
	},
	{
		match: /\[cookie-get\]/,
		steps: [
			{
				bash: 'agent-browser open https://example.com >/dev/null && echo "cookies: $(agent-browser cookies get | tr \'\\n\' \' \')" && echo "localStorage.probe: $(agent-browser eval "localStorage.getItem(\'probe\')" | tail -1)"',
			},
			{ text: (c) => `En example.com:\n\n\`\`\`\n${c.lastOutput.trim() || '(nada)'}\n\`\`\`` },
		],
	},
	{
		// A schedule that found nothing new (BW-30 M4): its answer goes to no one and its tile says so.
		match: /\[nada\]/,
		steps: [{ text: '[nada que enviar] Revisé el tipo de cambio: sigue igual.' }],
	},
	{
		match: /\[texto\]/,
		steps: [{ text: '## Respuesta\n\nSin herramientas ni archivos: sólo esta respuesta en **markdown**.' }],
	},
	{
		match: /anota el n[uú]mero (\d+)/i,
		steps: [
			{
				bash: (p) => {
					const n = p.match(/anota el n[uú]mero (\d+)/i)![1];
					return `echo ${n} > ~/work/nota.txt && echo "anotado ${n}"`;
				},
			},
			{ text: (c) => `Anoté el **${c.lastOutput.match(/\d+/)?.[0] ?? '?'}** en \`~/work/nota.txt\`.` },
		],
	},
	{
		match: /qu[eé] n[uú]mero anotaste/i,
		steps: [
			{ bash: 'cat ~/work/nota.txt' },
			{
				text: (c) => {
					const asked = c.history.match(/anota el n[uú]mero (\d+)/i)?.[1];
					return `Me pediste anotar el **${asked ?? 'no lo encuentro en la conversación'}**, y \`~/work/nota.txt\` dice: \`${c.lastOutput.trim() || '(vacío)'}\`.`;
				},
			},
		],
	},
	{
		match: /./,
		steps: [
			{ bash: 'agent-browser open https://example.com' },
			{ bash: 'agent-browser screenshot ~/work/out/pagina.png' },
			{ bash: 'printf "# Resumen\\n\\nexample.com es un dominio de ejemplo.\\n" > ~/work/out/resumen.md && echo ok' },
			{
				text: '## Listo\n\nVisité **example.com** (prueba con el LLM falso).\n\n- Captura: `pagina.png`\n- Resumen: `resumen.md`',
			},
		],
	},
];

// ---------- reading what pi sent ----------

const textOf = (item: any): string =>
	typeof item?.content === 'string'
		? item.content
		: Array.isArray(item?.content)
			? item.content.map((c: any) => c?.text ?? '').join('')
			: '';
const isUser = (item: any) => item?.role === 'user';
const isSteer = (item: any) => textOf(item).includes('Steer de prueba');

function plan(input: any[], tools: string[] = []) {
	// The run's prompt: the last user message that is not a test steer.
	let at = -1;
	for (let i = input.length - 1; i >= 0; i--)
		if (isUser(input[i]) && !isSteer(input[i])) {
			at = i;
			break;
		}
	const prompt = at >= 0 ? textOf(input[at]) : '';
	const since = input.slice(at + 1);
	const results = since.filter((i) => i?.type === 'function_call_output');
	const steps = SCRIPTS.find((s) => s.match.test(prompt))!.steps;
	const ctx: Ctx = {
		history: input
			.slice(0, at >= 0 ? at : input.length)
			.filter(isUser)
			.map(textOf)
			.join('\n'),
		lastOutput: String(results.at(-1)?.output ?? ''),
		tools,
	};
	const steered =
		since.some((i) => isUser(i) && isSteer(i)) &&
		!since
			.slice(since.findLastIndex((i) => isUser(i) && isSteer(i)))
			.some((i) => i?.type === 'message' && i?.role === 'assistant');
	return { prompt, step: steps[Math.min(results.length, steps.length - 1)], ctx, steered };
}

// ---------- a test bridge: receives an agent's outbound webhook ----------
// POST /hook-receiver records the delivery (500 while failing is on); GET /hook-receiver/log lists
// them; POST /hook-receiver/fail?on=1|0 turns failing on or off.

const received: { at: string; headers: Record<string, string>; body: string }[] = [];
let failing = false;

async function receiver(req: Request, path: string) {
	if (path === '/hook-receiver/log') return Response.json(received);
	if (path === '/hook-receiver/fail') {
		failing = new URL(req.url).searchParams.get('on') === '1';
		return Response.json({ failing });
	}
	const body = await req.text();
	if (failing) return new Response('receiver is failing on purpose', { status: 500 });
	received.push({ at: new Date().toISOString(), headers: Object.fromEntries(req.headers), body });
	return Response.json({ ok: true });
}

// ---------- the Responses stream ----------

function sse(events: unknown[]) {
	return events.map((e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

// ---------- structured calls (json_schema, not streamed) ----------

/** Also the assistant smoke's (scripts/assistant-smoke.ts) answers to the assistant's structured calls. */
export function structured(body: any) {
	const asked = (Array.isArray(body.input) ? body.input : []).map((m: any) => String(m?.content ?? '')).join('\n');
	const chips = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label }));
	let value: unknown;
	switch (body.text.format.name) {
		case 'assistant_questions':
			value = {
				questions: [
					{
						id: 'q1',
						title: '¿Cada cuánto?',
						selectionMode: 'single',
						options: chips('Diario', 'Semanal', 'Mensual'),
						other: true,
					},
					{
						id: 'q2',
						title: '¿Dónde te aviso?',
						selectionMode: 'multi',
						options: chips('WhatsApp', 'Correo', 'Aquí en el chat'),
						other: false,
					},
					{
						id: 'q3',
						title: '¿Qué tono?',
						selectionMode: 'single',
						options: chips('Breve', 'Detallado'),
						other: false,
					},
				],
			};
			break;
		case 'assistant_refine':
			value = {
				problemStatement:
					'Necesito un agente de prueba que haga lo que pedí en el asistente de dev y me entregue un resultado claro.',
				name: 'Agente de prueba',
				contract:
					'Haces lo que tu dueño pidió en el asistente de dev y le entregas un resultado breve y claro.\n\nAvísale por el canal que eligió; no inventes datos que no tengas.',
				now: { title: 'Dame un primer resultado', description: 'Lo hago ahora con lo que ya sé.' },
				recurring: [
					{ title: 'Resumen cada lunes', description: 'Un resumen corto al empezar la semana.' },
					{ title: 'Revisión cada viernes', description: 'Lo pendiente antes del fin de semana.' },
				],
				suggestions: [
					{ slug: 'gmail', reason: 'Para leer los correos donde llega lo que revisa.' },
					{ slug: 'googlesheets', reason: 'Para dejar el resultado en una hoja compartida.' },
				],
				secrets: /\[secreto\]/.test(asked)
					? [
							{
								name: 'FAKE_WEATHER_KEY',
								description: 'Tu API key del servicio del clima (falsa, de dev).',
								domains: ['api.openweathermap.org'],
							},
						]
					: [],
			};
			break;
		// Aprendizajes (M9): nothing to remember and nothing to reflect on, so a fake turn leaves no notes.
		case 'memoria_recordar':
			value = { notes: [] };
			break;
		case 'memoria_reflexion':
			value = { ops: [] };
			break;
		default:
			return Response.json({ error: `fake LLM: no canned answer for ${body.text.format.name}` }, { status: 400 });
	}
	const text = JSON.stringify(value);
	return Response.json({
		id: `resp_fake_${Date.now()}_${++seq}`,
		object: 'response',
		status: 'completed',
		model: body.model,
		output: [
			{
				type: 'message',
				id: `msg_fake_${seq}`,
				role: 'assistant',
				status: 'completed',
				content: [{ type: 'output_text', text, annotations: [] }],
			},
		],
		output_text: text,
		usage: { input_tokens: 600, output_tokens: 200, total_tokens: 800 },
	});
}

// `just dev` runs it next to the real CLIProxyAPI (which keeps 8317), on FAKE_LLM_PORT. Imported (the assistant
// smoke takes `structured`), it serves nothing.
const PORT = Number(process.env.FAKE_LLM_PORT ?? 8317);
let seq = 0;
if (import.meta.main) {
	Bun.serve({
		port: PORT,
		async fetch(req) {
			// Also plays a person's own CLIProxyAPI in Ajustes: URL http://127.0.0.1:8318 in `just dev`, key fake-proxy-key.
			if (req.url.endsWith('/v1/models')) {
				if (req.headers.get('authorization') !== 'Bearer fake-proxy-key')
					return Response.json({ error: 'bad key' }, { status: 401 });
				return Response.json({
					object: 'list',
					data: ['gpt-6.1-sol', 'gpt-6-sol'].map((id) => ({ id, object: 'model' })),
				});
			}
			const path = new URL(req.url).pathname;
			if (path.startsWith('/hook-receiver')) return receiver(req, path);
			if (!req.url.endsWith('/v1/responses')) return new Response('not here', { status: 404 });
			const body = await req.json();
			if (body.text?.format?.type === 'json_schema') return structured(body);
			const input: any[] = Array.isArray(body.input) ? body.input : [];
			const tools = (Array.isArray(body.tools) ? body.tools : []).map((t: any) =>
				String(t?.name ?? t?.function?.name ?? '?'),
			);
			const { prompt, step, ctx, steered } = plan(input, tools);
			await Bun.sleep(1500); // look like thinking

			const id = `resp_fake_${Date.now()}_${++seq}`;
			const usage = {
				input_tokens: 1200,
				output_tokens: 80,
				total_tokens: 1280,
				input_tokens_details: { cached_tokens: 0 },
				output_tokens_details: { reasoning_tokens: 0 },
			};
			const ev: unknown[] = [
				{
					type: 'response.created',
					response: { id, object: 'response', status: 'in_progress', model: body.model, output: [] },
				},
			];
			const output: unknown[] = [];
			const message = (text: string) => {
				const idx = output.length;
				const item = {
					type: 'message',
					id: `msg_${id}_${idx}`,
					role: 'assistant',
					status: 'completed',
					content: [{ type: 'output_text', text, annotations: [] }],
				};
				ev.push({
					type: 'response.output_item.added',
					output_index: idx,
					item: { ...item, status: 'in_progress', content: [] },
				});
				ev.push({
					type: 'response.output_text.delta',
					output_index: idx,
					item_id: item.id,
					content_index: 0,
					delta: text,
				});
				ev.push({ type: 'response.output_item.done', output_index: idx, item });
				output.push(item);
			};
			if (steered) message('Entendido, sigo tu instrucción.');
			if ('bash' in step) {
				const idx = output.length;
				const command = typeof step.bash === 'function' ? step.bash(prompt) : step.bash;
				const args = JSON.stringify({ command });
				const item = {
					type: 'function_call',
					id: `fc_${id}_${idx}`,
					call_id: `call_${id}_${idx}`,
					name: 'bash',
					arguments: args,
					status: 'completed',
				};
				ev.push({
					type: 'response.output_item.added',
					output_index: idx,
					item: { ...item, arguments: '', status: 'in_progress' },
				});
				ev.push({ type: 'response.function_call_arguments.delta', output_index: idx, item_id: item.id, delta: args });
				ev.push({
					type: 'response.function_call_arguments.done',
					output_index: idx,
					item_id: item.id,
					arguments: args,
				});
				ev.push({ type: 'response.output_item.done', output_index: idx, item });
				output.push(item);
			} else {
				message(typeof step.text === 'function' ? step.text(ctx) : step.text);
			}
			ev.push({
				type: 'response.completed',
				response: { id, object: 'response', status: 'completed', model: body.model, output, usage },
			});
			return new Response(sse(ev), { headers: { 'content-type': 'text/event-stream' } });
		},
	});
	console.log(`fake LLM (OpenAI Responses) on :${PORT}`);
}
