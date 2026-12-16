// Asistente (M11, agents#30): a new agent from the owner's prompt, beside the designer (designs.ts). One model call
// asks 3–5 easy chip questions so the problem is clear; a second one («afinar») rewrites the problem, writes the mini
// contract, three idea cards, the catalog apps that fit and the API keys it needs. The agent gets the default harness
// and the current sandbox image: nothing to validate or initialize.
import { askJson } from './gpt';
import { exec, row, tx, type Exec } from './db';
import * as agents from './agents';
import * as tasks from './tasks';
import { catalogFor } from './providers';
import { cleanSecrets, SECRETS_SCHEMA } from './design-format';
import {
	ASSISTANT_MAX_OPTIONS,
	ASSISTANT_MAX_QUESTIONS,
	ASSISTANT_MIN_OPTIONS,
	ASSISTANT_MIN_QUESTIONS,
	ASSISTANT_OTHER_CHARS,
	ASSISTANT_PROMPT_CHARS,
	MINI_CONTRACT_MAX_CHARS,
	MINI_CONTRACT_MAX_PARAGRAPHS,
	type AssistantAnswer,
	type AssistantAppSuggestion,
	type AssistantCreateResponse,
	type AssistantPocketBase,
	type AssistantQuestion,
	type AssistantSecretRequest,
	type IdeaCard,
} from '../../shared/assistant';
import { APP_CATALOG } from '../../shared/apps';

/** The model call and the readiness check, swappable in tests. */
export type Deps = { ask: typeof askJson; check: (...a: Parameters<typeof tasks.checkRunnable>) => Promise<unknown> };
const DEPS: Deps = { ask: askJson, check: tasks.checkRunnable };

/** A platform rule now (prompt.ts), no longer appended to the contract: the contract is exactly the owner's. */
export { FIRST_RESULT } from './prompt';

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A GPT model of the person's catalog (providers.catalogFor): the one asked for, or its first. */
export async function model(personId: number, input: unknown) {
	const catalog = await catalogFor(personId);
	const id = typeof input === 'string' && input ? input : catalog[0]?.id;
	if (!id || !id.startsWith('openai/') || !catalog.some((m) => m.id === id))
		throw new Error('Elige un modelo GPT del catálogo.');
	return id;
}
/** The owner's prompt, trimmed; empty or too long is refused. */
export function prompt(input: unknown) {
	const p = typeof input === 'string' ? input.trim() : '';
	if (!p) throw new Error('Cuéntame qué quieres que haga tu agente.');
	if (p.length > ASSISTANT_PROMPT_CHARS) throw new Error(`Escribe hasta ${ASSISTANT_PROMPT_CHARS} caracteres.`);
	return p;
}

// IDs are UI keys, never permissions: keep a clean slug, otherwise allocate a unique one.
const SLUG = /^[a-z][a-z0-9-]{0,39}$/;
function uniqueId(value: unknown, fallback: string, used: Set<string>) {
	let id = typeof value === 'string' && SLUG.test(value) ? value : fallback;
	for (let n = 2; used.has(id); n++) id = `${fallback}-${n}`;
	used.add(id);
	return id;
}

/** The model's questions, cleaned: at most 5, each with 2–6 distinct chips; a broken one is dropped. */
export function cleanQuestions(raw: unknown): AssistantQuestion[] {
	if (!Array.isArray(raw)) return [];
	const ids = new Set<string>();
	const out: AssistantQuestion[] = [];
	for (const [i, q] of raw.entries()) {
		if (!object(q) || out.length >= ASSISTANT_MAX_QUESTIONS) continue;
		const title = clip(q.title, 120);
		const seen = new Set<string>();
		const optionIds = new Set<string>();
		const options = (Array.isArray(q.options) ? q.options : [])
			.map((o: unknown, j: number) => {
				const label = object(o) ? clip(o.label, 60) : '';
				if (!label || seen.has(label.toLowerCase())) return null;
				seen.add(label.toLowerCase());
				return { id: uniqueId(o && (o as any).id, `o${j + 1}`, optionIds), label };
			})
			.filter(Boolean)
			.slice(0, ASSISTANT_MAX_OPTIONS) as AssistantQuestion['options'];
		if (!title || options.length < ASSISTANT_MIN_OPTIONS) continue;
		out.push({
			id: uniqueId(q.id, `q${i + 1}`, ids),
			title,
			selectionMode: q.selectionMode === 'multi' ? 'multi' : 'single',
			options,
			other: q.other === true,
		});
	}
	return out;
}

/** The owner's answers as lines for the model; skipped questions are absent, unknown chips refused. */
export function answersText(questionsRaw: unknown, answersRaw: unknown) {
	const questions = cleanQuestions(questionsRaw);
	if (answersRaw === undefined || answersRaw === null) return '';
	if (!Array.isArray(answersRaw) || answersRaw.length > ASSISTANT_MAX_QUESTIONS)
		throw new Error('Las respuestas no tienen un formato válido.');
	const lines: string[] = [];
	const done = new Set<string>();
	for (const a of answersRaw as AssistantAnswer[]) {
		const q = object(a) ? questions.find((x) => x.id === a.questionId) : undefined;
		if (!q || done.has(q.id)) throw new Error('El cuestionario cambió. Vuelve a empezar.');
		done.add(q.id);
		const selected = Array.isArray(a.selected) ? a.selected : [];
		const labels = selected.map((id) => q.options.find((o) => o.id === id)?.label);
		if (labels.some((l) => !l) || new Set(selected).size !== selected.length)
			throw new Error('Hay opciones desconocidas o repetidas.');
		if (q.selectionMode === 'single' && labels.length > 1) throw new Error('Esa pregunta admite una sola opción.');
		const other = q.other ? clip(a.other, ASSISTANT_OTHER_CHARS) : '';
		const said = [...(labels as string[]), ...(other ? [other] : [])];
		if (said.length) lines.push(`- ${q.title} ${said.join('; ')}`);
	}
	return lines.join('\n');
}

const QUESTIONS_INSTRUCTIONS = `Ayudas a alguien a crear un agente de Cuby: un asistente que trabaja solo en una computadora con navegador, y que después puede repetir trabajos con horarios.

Lee lo que pide y haz SIEMPRE de ${ASSISTANT_MIN_QUESTIONS} a ${ASSISTANT_MAX_QUESTIONS} preguntas fáciles, de las que se contestan con un toque, para que quede del todo claro qué necesita. Cubre lo que todavía no dijo, en este orden de importancia:
- Qué hay que hacer exactamente (la tarea concreta, qué se revisa o produce).
- Con qué trabaja: de dónde salen los datos o documentos (correo, carpeta, sitio, sistema).
- Qué entrega y en qué forma, y a dónde o a quién se lo entrega. Para mensajes sólo existen el chat de la web y WhatsApp: no ofrezcas correo, Telegram, Slack ni otros canales (un documento o una hoja sí pueden ser el destino).
- Cada cuándo o qué lo dispara (a pedido, cada día, cuando llega algo).
- Los criterios o límites que debe respetar (qué revisar, qué no hacer, qué es un error).

Las opciones son concretas de su problema, con las palabras de su oficio (para «auditoría de documentos de importación»: Pedimentos / Facturas comerciales / Certificados de origen…), no genéricas.

Cada pregunta:
- "title": corta y en lenguaje cotidiano (hasta 60 caracteres), sin jerga técnica.
- "options": de 2 a 6 opciones de 1 a 4 palabras, distintas entre sí; "id" en minúsculas (letras, números y guiones).
- "selectionMode": "multi" si caben varias respuestas, si no "single".
- "other": true si una respuesta libre («Algo más») aporta; false si las opciones cubren todo.

No preguntes lo que ya dijo, ni contraseñas, cuentas, credenciales, API keys ni detalles técnicos de cómo lo hará el agente. Cada pregunta se puede saltar: que ninguna sea indispensable. Escribe en español de México.`;

const QUESTIONS_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['questions'],
	properties: {
		questions: {
			type: 'array',
			minItems: ASSISTANT_MIN_QUESTIONS,
			maxItems: ASSISTANT_MAX_QUESTIONS,
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['id', 'title', 'selectionMode', 'options', 'other'],
				properties: {
					id: { type: 'string' },
					title: { type: 'string' },
					selectionMode: { type: 'string', enum: ['single', 'multi'] },
					other: { type: 'boolean' },
					options: {
						type: 'array',
						minItems: ASSISTANT_MIN_OPTIONS,
						maxItems: ASSISTANT_MAX_OPTIONS,
						items: {
							type: 'object',
							additionalProperties: false,
							required: ['id', 'label'],
							properties: { id: { type: 'string' }, label: { type: 'string' } },
						},
					},
				},
			},
		},
	},
};

/**
 * 3–5 easy questions with chips. Fewer usable ones after cleaning (cleanQuestions drops broken ones): asked once
 * more, then an error; never zero, so «Detalles» always has something to make clear.
 */
export async function ask(
	personId: number,
	input: { prompt?: unknown; model?: unknown },
	deps: Deps = DEPS,
): Promise<{ questions: AssistantQuestion[] }> {
	const p = prompt(input.prompt),
		m = await model(personId, input.model);
	await deps.check({ id: 0, person_id: personId, model: m }, { initialization: true });
	for (let attempt = 0; attempt < 2; attempt++) {
		const { value } = await deps.ask<{ questions: unknown }>(
			personId,
			m,
			QUESTIONS_INSTRUCTIONS,
			`Lo que pide el dueño:\n\n${p}${attempt ? `\n\n(Devuelve de ${ASSISTANT_MIN_QUESTIONS} a ${ASSISTANT_MAX_QUESTIONS} preguntas válidas, cada una con 2 a 6 opciones distintas.)` : ''}`,
			QUESTIONS_SCHEMA,
			{ name: 'assistant_questions', label: 'Asistente: preguntas', maxTokens: 3000 },
		);
		const questions = cleanQuestions(value?.questions);
		if (questions.length >= ASSISTANT_MIN_QUESTIONS) return { questions };
	}
	throw new Error('La IA no devolvió preguntas suficientes. Intenta de nuevo.');
}

/** POST /api/assistant/questions: the same 3–5 questions as the wizard's drafts. */
export const questions = ask;

const CATALOG_LINES = APP_CATALOG.map((a) => `- ${a.slug}: ${a.name} (${a.kind})`).join('\n');

const REFINE_INSTRUCTIONS = `Afinas un agente de Cuby a partir de lo que pidió su dueño y sus respuestas (las preguntas que saltó no tienen respuesta). El agente trabaja solo en una computadora con navegador; la plataforma ya le da sus reglas, herramientas, canales y forma de hablar, y le dice que entregue primero un resultado.

Devuelve:
- "problemStatement": el problema del dueño reescrito con claridad, en 1 a 3 frases, en primera persona del dueño («Tengo que…», «Necesito…»), con lo que dijo y contestó; sin inventar nada.
- "name": un nombre corto y humano para el agente (1 a 3 palabras, hasta 30 caracteres), sin la palabra «agente».
- "contract": su MINI CONTRATO: uno o dos párrafos cortos (hasta ${MINI_CONTRACT_MAX_CHARS} caracteres en total) que le dicen al agente qué hará. Escríbelo como las instrucciones de un buen CLAUDE.md:
  - En segunda persona e imperativo («Revisas…», «Entrega…»), concreto y específico; cada frase debe cambiar lo que el agente haría sin ella.
  - Sólo lo que no es obvio y es de esta tarea: para quién trabaja, qué entrega, dónde o cuándo, y los criterios, límites, tono o destinos que el dueño dijo explícitamente.
  - Sin títulos ni encabezados, sin listas ni viñetas, sin pasos, sin relleno ni saludos, sin repetir reglas de la plataforma (seguridad, compras, horarios, cómo pedir ayuda) y sin inventar nada que el dueño no dijo.
  - No nombres el canal por el que avisa (WhatsApp, el chat): eso lo decide la plataforma según lo que el dueño encienda.
- "now": una idea para hacer ahora mismo, que dé un primer resultado útil sin configurar nada.
- "recurring": dos ideas de trabajos que se repiten (cada día, cada semana…), que luego pueden ir en un horario.
- "suggestions": hasta 6 apps del catálogo de abajo que de verdad sirven para este problema (por su "slug"), cada una con "reason": una línea en español que diga para qué la usaría aquí. [] si ninguna aplica.
- "secrets": las API keys propias del dueño que el agente necesitará, sólo para un servicio que se usa con una key (no para sitios donde basta entrar con el navegador). Cada una con "name" estilo variable de entorno, en mayúsculas (por ejemplo NOTION_TOKEN), "description" de una línea que diga para qué es y dónde la saca, y "domains" los dominios de su API (por ejemplo api.notion.com). [] si no hace falta ninguna.
- "pocketbase": indica si este agente necesita su propia instancia persistente de PocketBase (base de datos SQLite, archivos, rutas HTTPS/SSE y frontend estático siempre encendidos aunque el agente duerma). Pon "needed": true sólo cuando el pedido requiere exponer una API, tablero, app web/tablet, base de datos propia o servicio continuo; en ese caso escribe "reason" en una línea en español y un "slug" corto en minúsculas con letras/números/guiones (3 a 32 caracteres). Si basta con la computadora normal del agente, pon "needed": false, "reason": "", "slug": "".

Cada idea: "title" es el mensaje que el dueño le enviaría al agente, en primera persona e imperativo, hasta 80 caracteres (por ejemplo «Busca vuelos baratos a Cancún para mayo»); "description" dice en una línea corta qué obtiene. Deben caber en lo que pidió y no requerir contraseñas ni accesos que no mencionó. Escribe en español de México.

Catálogo de apps (slug: nombre (cómo se conecta: mcp, key, site = con el navegador, cli)):
${CATALOG_LINES}`;

const IDEA_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['title', 'description'],
	properties: { title: { type: 'string' }, description: { type: 'string' } },
};
const MAX_SUGGESTIONS = 6;
const REFINE_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['problemStatement', 'name', 'contract', 'now', 'recurring', 'suggestions', 'secrets', 'pocketbase'],
	properties: {
		problemStatement: { type: 'string' },
		name: { type: 'string' },
		contract: { type: 'string' },
		now: IDEA_SCHEMA,
		recurring: { type: 'array', minItems: 2, maxItems: 2, items: IDEA_SCHEMA },
		suggestions: {
			type: 'array',
			maxItems: MAX_SUGGESTIONS,
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['slug', 'reason'],
				properties: { slug: { type: 'string', enum: APP_CATALOG.map((a) => a.slug) }, reason: { type: 'string' } },
			},
		},
		secrets: SECRETS_SCHEMA,
		pocketbase: {
			type: 'object',
			additionalProperties: false,
			required: ['needed', 'reason', 'slug'],
			properties: {
				needed: { type: 'boolean' },
				reason: { type: 'string' },
				slug: { type: 'string' },
			},
		},
	},
};
type Refined = {
	problemStatement: unknown;
	name: unknown;
	contract: unknown;
	now: unknown;
	recurring: unknown;
	suggestions: unknown;
	secrets: unknown;
	pocketbase?: unknown;
};

export function cleanPocketBase(raw: unknown): AssistantPocketBase {
	if (!object(raw) || raw.needed !== true) return { enabled: false, reason: null, slug: null };
	const rawSlug =
		typeof raw.slug === 'string'
			? raw.slug
					.toLowerCase()
					.replace(/[^a-z0-9-]+/g, '-')
					.replace(/^-+|-+$/g, '')
					.slice(0, 32)
			: '';
	const slug = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(rawSlug) ? rawSlug : null;
	return {
		enabled: true,
		reason: clip(raw.reason, 200) || 'Requiere una API y base de datos persistentes aunque el agente duerma.',
		slug,
	};
}

/** Catalog slugs only, once each, up to 6, each with a one-line reason. */
export function cleanSuggestions(raw: unknown): AssistantAppSuggestion[] {
	const out: AssistantAppSuggestion[] = [];
	for (const s of Array.isArray(raw) ? raw : []) {
		const slug = object(s) && typeof s.slug === 'string' ? s.slug.trim().toLowerCase() : '';
		if (!APP_CATALOG.some((a) => a.slug === slug) || out.some((x) => x.slug === slug)) continue;
		out.push({ slug, reason: clip(s.reason, 160) });
		if (out.length >= MAX_SUGGESTIONS) break;
	}
	return out;
}

const HEADING = /^\s*#{1,6}\s/;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const paragraphsOf = (text: string) =>
	text
		.replace(/\r\n?/g, '\n')
		.split(/\n\s*\n/)
		.map((p) => p.trim())
		.filter(Boolean);
/** Cut at the last sentence that fits, else at the limit. */
function fit(text: string, max: number) {
	if (text.length <= max) return text;
	const cut = text.slice(0, max);
	const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
	return (end > max / 2 ? cut.slice(0, end + 1) : cut).trim();
}

/**
 * The model's mini contract, made to fit: headings dropped (a «## Compras autorizadas» or any other section with
 * effect on the platform is never written by the model here), list markers stripped and each paragraph joined into
 * one, at most 2 paragraphs (the rest joins the second) and 900 characters (cut at a sentence).
 */
export function minimalContract(role: unknown) {
	const paragraphs = paragraphsOf(typeof role === 'string' ? role : '')
		.map((p) =>
			p
				.split('\n')
				.filter((l) => !HEADING.test(l))
				.map((l) => l.replace(LIST_ITEM, '').trim())
				.filter(Boolean)
				.join(' '),
		)
		.filter(Boolean);
	const kept = [
		...paragraphs.slice(0, MINI_CONTRACT_MAX_PARAGRAPHS - 1),
		paragraphs.slice(MINI_CONTRACT_MAX_PARAGRAPHS - 1).join(' '),
	].filter(Boolean);
	const body = fit(kept.join('\n\n'), MINI_CONTRACT_MAX_CHARS);
	if (!body) throw new Error('La IA no devolvió el propósito del agente. Intenta de nuevo.');
	return body;
}

/** The owner's edit of a mini contract: refused (never rewritten behind their back), saying what to fix. */
export function checkMiniContract(raw: unknown) {
	if (typeof raw !== 'string') throw new Error('El contrato va como texto.');
	const text = raw
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((l) => l.trimEnd())
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	if (!text) throw new Error('Escribe qué hará tu agente.');
	const lines = text.split('\n');
	if (lines.some((l) => HEADING.test(l))) throw new Error('Sin encabezados: escribe uno o dos párrafos cortos.');
	if (lines.some((l) => LIST_ITEM.test(l))) throw new Error('Sin listas: escribe uno o dos párrafos cortos.');
	if (paragraphsOf(text).length > MINI_CONTRACT_MAX_PARAGRAPHS)
		throw new Error(`Hasta ${MINI_CONTRACT_MAX_PARAGRAPHS} párrafos: júntalos o quita lo que sobre.`);
	if (text.length > MINI_CONTRACT_MAX_CHARS)
		throw new Error(`Hasta ${MINI_CONTRACT_MAX_CHARS} caracteres (lleva ${text.length}).`);
	return text;
}

function idea(kind: IdeaCard['kind'], v: unknown): IdeaCard | null {
	if (!object(v)) return null;
	const title = clip(v.title, 120),
		description = clip(v.description, 200);
	return title ? { kind, title, description } : null;
}

/** What the model wrote for the new agent, cleaned; nothing is stored yet. `seed`: its avatar (else random). */
export type Composed = {
	model: string;
	name: string;
	role: string;
	ideas: IdeaCard[];
	seed?: string;
	/** The «afinar» extras (shown in the wizard; not stored on the agent). */
	problemStatement?: string;
	suggestions?: AssistantAppSuggestion[];
	secrets?: AssistantSecretRequest[];
	pocketbase?: AssistantPocketBase;
};

/** An agent from a contract already written (a wizard draft's): no model call, only the readiness check. */
export async function composed(
	personId: number,
	input: { contract: string; name: string; ideas: IdeaCard[]; seed?: string; model?: unknown },
	deps: Deps = DEPS,
): Promise<Composed> {
	const m = await model(personId, input.model);
	await deps.check({ id: 0, person_id: personId, model: m }, { initialization: true });
	return { model: m, name: input.name || 'Mi agente', role: input.contract, ideas: input.ideas, seed: input.seed };
}

/**
 * «Afinar»: one model call from the prompt and the answers given writes the problem statement, the mini contract,
 * a name, the idea cards, the catalog apps that fit and the API keys it needs. Creates nothing.
 */
export async function compose(
	personId: number,
	input: { prompt?: unknown; questions?: unknown; answers?: unknown; model?: unknown },
	deps: Deps = DEPS,
): Promise<Composed> {
	const p = prompt(input.prompt),
		m = await model(personId, input.model),
		answers = answersText(input.questions, input.answers);
	await deps.check({ id: 0, person_id: personId, model: m }, { initialization: true });
	const { value } = await deps.ask<Refined>(
		personId,
		m,
		REFINE_INSTRUCTIONS,
		`Lo que pide el dueño:\n\n${p}${answers ? `\n\nSus respuestas:\n${answers}` : ''}`,
		REFINE_SCHEMA,
		{ name: 'assistant_refine', label: 'Asistente: afinar', maxTokens: 4000 },
	);
	const role = minimalContract(value?.contract);
	const name = clip(value?.name, 40) || 'Mi agente';
	const ideas = [
		idea('now', value?.now),
		...(Array.isArray(value?.recurring) ? value.recurring : []).slice(0, 2).map((r) => idea('recurring', r)),
	].filter((x): x is IdeaCard => !!x);
	return {
		model: m,
		name,
		role,
		ideas,
		problemStatement: clip(value?.problemStatement, 600),
		suggestions: cleanSuggestions(value?.suggestions),
		secrets: cleanSecrets(value?.secrets),
		pocketbase: cleanPocketBase(value?.pocketbase),
	};
}

/** Stores the composed agent (default harness) with its idea cards, inside the caller's transaction. */
export async function insert(personId: number, x: Composed, c: Exec): Promise<AssistantCreateResponse> {
	const agent = await agents.create(personId, { name: x.name, role: x.role, model: x.model, seed: x.seed }, c);
	await exec('update agents set ideas = $2 where id = $1', [agent.id, JSON.stringify(x.ideas)], c);
	return created(agent.id, c);
}

/** An agent made here, as POST /api/assistant/agents returns it (its cards as stored, sent or not). */
export async function created(agentId: number, on?: Exec): Promise<AssistantCreateResponse> {
	const agent = await agents.get(agentId, on);
	if (!agent) throw new Error('Ese agente ya no existe.');
	const r = (await row<{ id: number; ideas: IdeaCard[] | null }>(
		'select c.id, a.ideas from conversations c join agents a on a.id = c.agent_id where c.agent_id = $1 and c.is_default',
		[agent.id],
		on,
	))!;
	return {
		agent: { id: agent.id, name: agent.name, role: agent.role, model: agent.model },
		conversationId: r.id,
		ideas: Array.isArray(r.ideas) ? r.ideas : [],
	};
}

/** Creates the agent from the prompt and the answers given; returns it with its chat's idea cards. */
export async function create(
	personId: number,
	input: { prompt?: unknown; questions?: unknown; answers?: unknown; model?: unknown },
	deps: Deps = DEPS,
): Promise<AssistantCreateResponse> {
	const composed = await compose(personId, input, deps);
	return tx((c) => insert(personId, composed, c));
}

/** Its idea cards while nothing was ever sent to it (any message, any channel); [] after. */
export async function ideas(agentId: number): Promise<IdeaCard[]> {
	const r = await row<{ ideas: IdeaCard[] | null }>(
		'select a.ideas from agents a where a.id = $1 and not exists (select 1 from messages m where m.agent_id = a.id)',
		[agentId],
	);
	return Array.isArray(r?.ideas) ? r.ideas : [];
}
