// A round of questions (help and work questions): UI data, not an executable tool call or an authorization.
export type Question = {
	id: string;
	title: string;
	description: string;
	selectionMode: 'single' | 'multi';
	options: { id: string; label: string; description: string }[];
	recommended: string | null;
};
export type Answer = { selected: string[]; other: string };
export type Answers = { round: number; values: Record<string, Answer> };
export type QuestionRound = { round: number; questions: Question[] };
const slug = /^[a-z][a-z0-9-]{0,39}$/;
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
function keys(v: Record<string, any>, names: string[]) {
	if (Object.keys(v).some((k) => !names.includes(k))) throw new Error('El cuestionario contiene campos desconocidos.');
}
function text(v: unknown, max: number, empty = false): string {
	if (typeof v !== 'string' || (!empty && !v.trim()) || v.length > max)
		throw new Error('El cuestionario contiene texto vacío o demasiado largo.');
	return v.trim();
}
// IDs are UI metadata, not permissions: repair only fresh model output, never saved
// rounds or submitted answers. Keep valid IDs; allocate safe unique aliases otherwise.
function questionId(value: unknown, kind: 'question' | 'option', index: number, used: Set<string>) {
	if (typeof value !== 'string' || value.length > 200)
		throw new Error('La IA devolvió un identificador de cuestionario malformado.');
	let id =
		slug.test(value) &&
		!['other', 'constructor', 'prototype'].includes(value) &&
		!Object.hasOwn(Object.prototype, value)
			? value
			: `${kind}-${index + 1}`;
	let suffix = 2;
	while (used.has(id)) id = `${kind}-${index + 1}-${suffix++}`;
	used.add(id);
	return id;
}
export function validateQuestions(v: unknown, max = 3): Question[] {
	if (!Array.isArray(v) || v.length > max) throw new Error(`Una ronda necesita de cero a ${max} preguntas.`);
	const ids = new Set<string>();
	return v.map((q, index) => {
		if (!object(q)) throw new Error('Pregunta inválida.');
		keys(q, ['id', 'title', 'description', 'selectionMode', 'options', 'recommended']);
		const id = questionId(q.id, 'question', index, ids);
		if (
			!['single', 'multi'].includes(q.selectionMode) ||
			!Array.isArray(q.options) ||
			q.options.length < 1 ||
			q.options.length > 4
		)
			throw new Error('Cada pregunta necesita de una a cuatro opciones y un modo válido.');
		const optionIds = new Set<string>();
		const options = q.options.map((o: unknown, optionIndex: number) => {
			if (!object(o)) throw new Error('Opción inválida.');
			keys(o, ['id', 'label', 'description']);
			return {
				id: questionId(o.id, 'option', optionIndex, optionIds),
				label: text(o.label, 200),
				description: text(o.description, 400, true),
			};
		});
		if (q.recommended !== null && (typeof q.recommended !== 'string' || q.recommended.length > 200))
			throw new Error('La recomendación del cuestionario tiene un formato inválido.');
		const matches =
			q.recommended === null
				? []
				: q.options.flatMap((o: { id: string }, i: number) => (o.id === q.recommended ? [options[i].id] : []));
		// A missing/ambiguous annotation is omitted, never guessed or pre-selected.
		const recommended = matches.length === 1 ? matches[0] : null;
		return {
			id,
			title: text(q.title, 300),
			description: text(q.description, 600, true),
			selectionMode: q.selectionMode,
			options,
			recommended,
		};
	});
}
export function validateAnswers(value: unknown, pending: QuestionRound | null): { answers: Answers; content: string } {
	if (!pending || !object(value) || value.round !== pending.round || !object(value.values))
		throw new Error('El cuestionario cambió. Recarga antes de responder.');
	keys(value, ['round', 'values']);
	const supplied = Object.keys(value.values);
	if (
		supplied.length !== pending.questions.length ||
		supplied.some((id) => !pending.questions.some((q) => q.id === id))
	)
		throw new Error('Responde todas las preguntas de esta ronda, sin añadir otras.');
	const entries = pending.questions.map((q) => {
		const a = value.values[q.id];
		if (!object(a)) throw new Error('Respuesta inválida.');
		keys(a, ['selected', 'other']);
		if (
			!Array.isArray(a.selected) ||
			!a.selected.length ||
			a.selected.length > q.options.length + 1 ||
			(q.selectionMode === 'single' && a.selected.length !== 1)
		)
			throw new Error('Selecciona una respuesta válida para cada pregunta.');
		const allowed = new Set([...q.options.map((o) => o.id), 'other']);
		if (
			a.selected.some((s: unknown) => typeof s !== 'string' || !allowed.has(s)) ||
			new Set(a.selected).size !== a.selected.length
		)
			throw new Error('Hay opciones desconocidas o repetidas.');
		const other = text(a.other, 1000, !a.selected.includes('other'));
		if (!a.selected.includes('other') && other) throw new Error('El texto libre requiere seleccionar Otra respuesta.');
		return [q.id, { selected: [...a.selected] as string[], other }] satisfies [string, Answer];
	});
	const answers: Answers = { round: pending.round, values: Object.fromEntries(entries) };
	const content = pending.questions
		.map(
			(q, i) =>
				`${i + 1}. ${q.title}\n${answers.values[q.id].selected.map((id) => (id === 'other' ? answers.values[q.id].other : q.options.find((o) => o.id === id)!.label)).join('; ')}`,
		)
		.join('\n\n');
	return { answers, content };
}
const QUESTION_ID_SCHEMA = {
	type: 'string',
	pattern: slug.source,
	minLength: 1,
	maxLength: 40,
	description:
		'ID técnico único: minúsculas, números y guiones, empieza por letra. Ejemplo: q-1. No usar other, constructor ni prototype.',
};
export const QUESTIONS_SCHEMA = {
	type: 'array',
	maxItems: 3,
	items: {
		type: 'object',
		additionalProperties: false,
		required: ['id', 'title', 'description', 'selectionMode', 'options', 'recommended'],
		properties: {
			id: QUESTION_ID_SCHEMA,
			title: { type: 'string' },
			description: { type: 'string' },
			selectionMode: { type: 'string', enum: ['single', 'multi'] },
			recommended: { anyOf: [{ type: 'string' }, { type: 'null' }] },
			options: {
				type: 'array',
				minItems: 1,
				maxItems: 4,
				items: {
					type: 'object',
					additionalProperties: false,
					required: ['id', 'label', 'description'],
					properties: { id: QUESTION_ID_SCHEMA, label: { type: 'string' }, description: { type: 'string' } },
				},
			},
		},
	},
};
