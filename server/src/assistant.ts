// Asistente (M11, agents#30): a new agent from the owner's prompt, beside the designer (designs.ts). One model call
// decides whether the prompt needs a few easy chip questions; a second one writes a short contract and three idea
// cards. The agent gets the default harness and the current sandbox image: nothing to validate or initialize.
import { askJson } from './gpt';
import { exec, row, tx } from './db';
import * as agents from './agents';
import * as tasks from './tasks';
import { settings } from './settings';
import {
	ASSISTANT_MAX_OPTIONS,
	ASSISTANT_MAX_QUESTIONS,
	ASSISTANT_MIN_OPTIONS,
	ASSISTANT_OTHER_CHARS,
	ASSISTANT_PROMPT_CHARS,
	type AssistantAnswer,
	type AssistantCreateResponse,
	type AssistantQuestion,
	type IdeaCard,
} from '../../shared/assistant';

/** The model call and the readiness check, swappable in tests. */
export type Deps = { ask: typeof askJson; check: typeof tasks.checkRunnable };
const DEPS: Deps = { ask: askJson, check: tasks.checkRunnable };

/** Always the closing line of its contract: something useful first, schedules only after. */
export const FIRST_RESULT =
	'Empieza entregando un resultado concreto con lo que ya sabes; sólo después, si sirve, ofrece una sola vez repetirlo con un horario.';
const ROLE_CHARS = 700;

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function model(input: unknown) {
	const id = typeof input === 'string' && input ? input : settings().models[0]?.id;
	if (!id || !id.startsWith('openai/') || !settings().models.some((m) => m.id === id))
		throw new Error('Elige un modelo GPT del catálogo.');
	return id;
}
function prompt(input: unknown) {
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

Lee lo que pide y decide si basta para crearlo.
- Si se entiende qué hará el agente y para qué (aunque falten detalles), devuelve "questions": []. Ante la duda, no preguntes: el agente resuelve los detalles con su dueño al trabajar.
- Si es vago, devuelve de 3 a 5 preguntas fáciles, de las que se contestan sin pensar con un toque, al estilo «¿Dónde quieres ayuda? Trabajo / Personal / Ambos».

Cada pregunta:
- "title": corta y en lenguaje cotidiano (hasta 60 caracteres), sin jerga técnica.
- "options": de 2 a 6 opciones de 1 a 4 palabras, distintas entre sí; "id" en minúsculas (letras, números y guiones).
- "selectionMode": "multi" si caben varias respuestas, si no "single".
- "other": true si una respuesta libre («Algo más») aporta; false si las opciones cubren todo.

No preguntes lo que ya dijo, ni contraseñas, cuentas, accesos, horarios, formatos de entrega, herramientas o detalles técnicos. Cada pregunta se puede saltar: que ninguna sea indispensable. Escribe en español de México.`;

const QUESTIONS_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['questions'],
	properties: {
		questions: {
			type: 'array',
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

/** Zero questions (the prompt is clear) or a few easy ones with chips. */
export async function questions(
	personId: number,
	input: { prompt?: unknown; model?: unknown },
	deps: Deps = DEPS,
): Promise<{ questions: AssistantQuestion[] }> {
	const p = prompt(input.prompt),
		m = model(input.model);
	await deps.check({ id: 0, person_id: personId, model: m }, { initialization: true });
	const { value } = await deps.ask<{ questions: unknown }>(
		personId,
		m,
		QUESTIONS_INSTRUCTIONS,
		`Lo que pide el dueño:\n\n${p}`,
		QUESTIONS_SCHEMA,
		{ name: 'assistant_questions', label: 'Asistente: preguntas', maxTokens: 3000 },
	);
	return { questions: cleanQuestions(value?.questions) };
}

const CREATE_INSTRUCTIONS = `Creas un agente de Cuby a partir de lo que pidió su dueño (y sus respuestas, si contestó alguna). El agente trabaja solo en una computadora con navegador; la plataforma ya le da sus reglas, herramientas y forma de hablar.

Devuelve:
- "name": un nombre corto y humano para el agente (1 a 3 palabras, hasta 30 caracteres), sin la palabra «agente».
- "role": su contrato mínimo, en segunda persona, de 2 a 4 líneas: qué haces, para quién, y lo que el dueño pidió explícitamente (límites, tono, destinos). Nada más: sin títulos ni encabezados, sin listas de pasos, sin rúbricas, sin flujos, sin reglas de la plataforma, sin inventar lo que no dijo.
- "now": una idea para hacer ahora mismo, que dé un primer resultado útil sin configurar nada.
- "recurring": dos ideas de trabajos que se repiten (cada día, cada semana…), que luego pueden ir en un horario.

Cada idea: "title" es el mensaje que el dueño le enviaría al agente, en primera persona e imperativo, hasta 80 caracteres (por ejemplo «Busca vuelos baratos a Cancún para mayo»); "description" dice en una línea corta qué obtiene. Deben caber en lo que pidió y no requerir contraseñas ni accesos que no mencionó. Escribe en español de México.`;

const IDEA_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['title', 'description'],
	properties: { title: { type: 'string' }, description: { type: 'string' } },
};
const CREATE_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['name', 'role', 'now', 'recurring'],
	properties: {
		name: { type: 'string' },
		role: { type: 'string' },
		now: IDEA_SCHEMA,
		recurring: { type: 'array', minItems: 2, maxItems: 2, items: IDEA_SCHEMA },
	},
};
type Draft = { name: string; role: string; now: unknown; recurring: unknown };

/**
 * Its contract: the model's few lines, as plain text (no headings: a «## Compras autorizadas» or any other section
 * with effect on the platform is never written by the model here), then the fixed first-result line.
 */
export function minimalContract(role: unknown) {
	const lines = (typeof role === 'string' ? role : '')
		.split('\n')
		.map((l) => l.replace(/^\s*#+\s*/, '').trim())
		.filter(Boolean);
	const body = lines.join('\n').slice(0, ROLE_CHARS).trim();
	if (!body) throw new Error('La IA no devolvió el propósito del agente. Intenta de nuevo.');
	return `${body}\n\n${FIRST_RESULT}`;
}

function idea(kind: IdeaCard['kind'], v: unknown): IdeaCard | null {
	if (!object(v)) return null;
	const title = clip(v.title, 120),
		description = clip(v.description, 200);
	return title ? { kind, title, description } : null;
}

/** Creates the agent from the prompt and the answers given; returns it with its chat's idea cards. */
export async function create(
	personId: number,
	input: { prompt?: unknown; questions?: unknown; answers?: unknown; model?: unknown },
	deps: Deps = DEPS,
): Promise<AssistantCreateResponse> {
	const p = prompt(input.prompt),
		m = model(input.model),
		answers = answersText(input.questions, input.answers);
	await deps.check({ id: 0, person_id: personId, model: m }, { initialization: true });
	const { value } = await deps.ask<Draft>(
		personId,
		m,
		CREATE_INSTRUCTIONS,
		`Lo que pide el dueño:\n\n${p}${answers ? `\n\nSus respuestas:\n${answers}` : ''}`,
		CREATE_SCHEMA,
		{ name: 'assistant_agent', label: 'Asistente: agente', maxTokens: 3000 },
	);
	const role = minimalContract(value?.role);
	const name = clip(value?.name, 40) || 'Mi agente';
	const ideas = [
		idea('now', value?.now),
		...(Array.isArray(value?.recurring) ? value.recurring : []).slice(0, 2).map((r) => idea('recurring', r)),
	].filter((x): x is IdeaCard => !!x);
	return tx(async (c) => {
		const agent = await agents.create(personId, { name, role, model: m }, c);
		await exec('update agents set ideas = $2 where id = $1', [agent.id, JSON.stringify(ideas)], c);
		const conversation = (await row<{ id: number }>(
			'select id from conversations where agent_id = $1 and is_default',
			[agent.id],
			c,
		))!;
		return {
			agent: { id: agent.id, name: agent.name, role: agent.role, model: agent.model },
			conversationId: conversation.id,
			ideas,
		};
	});
}

/** Its idea cards while nothing was ever sent to it (any message, any channel); [] after. */
export async function ideas(agentId: number): Promise<IdeaCard[]> {
	const r = await row<{ ideas: IdeaCard[] | null }>(
		'select a.ideas from agents a where a.id = $1 and not exists (select 1 from messages m where m.agent_id = a.id)',
		[agentId],
	);
	return Array.isArray(r?.ideas) ? r.ideas : [];
}
