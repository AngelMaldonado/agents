import { expect, test } from 'bun:test';
import { validateAnswers, validateQuestions, QUESTIONS_SCHEMA, type Question } from './interview';
const questions: Question[] = [
	{
		id: 'scope',
		title: '¿Cómo quieres precisar el alcance antes de generar el contrato?',
		description: 'No voy a sustituir tu objetivo por una primera versión reducida sin que lo decidas.',
		selectionMode: 'single',
		options: [
			{
				id: 'clarify',
				label: 'Resolver primero las decisiones que falten',
				description: 'Pregúntame por el objetivo, fuentes, entregable y cuándo pedir aprobación.',
			},
			{
				id: 'specified',
				label: 'Mi prompt ya define el alcance; úsalo como base',
				description: 'Conserva ese objetivo y señala aparte los permisos o conexiones que falten.',
			},
		],
		recommended: 'clarify',
	},
];
const pending = { round: 1, questions };
const values = { scope: { selected: ['specified'], other: '' } };
test('answers to another round, missing or foreign questions are rejected', () => {
	expect(() => validateAnswers({ round: 0, values }, pending)).toThrow('cambió');
	expect(() => validateAnswers({ round: 1, values }, null)).toThrow('cambió');
	expect(() => validateAnswers({ round: 1, values: {} }, pending)).toThrow('todas');
	expect(() => validateAnswers({ round: 1, values: { ...values, foreign: values.scope } }, pending)).toThrow('todas');
});
test('complete validated answers become the round answers and their text', () => {
	const answer = validateAnswers({ round: 1, values }, pending);
	expect(answer.answers).toEqual({ round: 1, values });
	expect(answer.content).toContain('Mi prompt ya define el alcance');
});
test('free text is explicit and bounded; unknown or duplicate options are rejected', () => {
	for (const selected of [['invented'], ['specified', 'specified'], ['clarify', 'specified']])
		expect(() => validateAnswers({ round: 1, values: { scope: { selected, other: '' } } }, pending)).toThrow();
	expect(() =>
		validateAnswers({ round: 1, values: { scope: { selected: ['other'], other: ' ' } } }, pending),
	).toThrow();
	expect(() =>
		validateAnswers({ round: 1, values: { scope: { selected: ['other'], other: 'x'.repeat(1001) } } }, pending),
	).toThrow();
	expect(() =>
		validateAnswers({ round: 1, values: { scope: { selected: ['specified'], other: 'hidden' } } }, pending),
	).toThrow('Otra');
	const answer = validateAnswers(
		{
			round: 1,
			values: { scope: { selected: ['other'], other: '  Inventario es requisito; no reduzcas el objetivo. ' } },
		},
		pending,
	);
	expect(answer.content).toContain('Inventario es requisito');
	expect(answer.answers.values.scope.other).not.toMatch(/^ /);
});
test('question schema still rejects unsupported fields, code, malformed shapes and oversized content', () => {
	expect(validateQuestions(questions)).toEqual(questions);
	for (const invalid of [
		[...questions, ...questions, ...questions, ...questions],
		[{ ...questions[0], execute: 'bash' }],
		[{ ...questions[0], component: '<script>' }],
		[{ ...questions[0], recommended: true }],
		[{ ...questions[0], id: 123 }],
		[{ ...questions[0], id: 'x'.repeat(201) }],
		[{ ...questions[0], title: 'x'.repeat(301) }],
	])
		expect(() => validateQuestions(invalid)).toThrow();
});
test('fresh model IDs with underscores, repeated IDs and alias collisions are repaired', () => {
	const raw = ['pregunta_1', 'pregunta_1', 'question-1'].map((id, i) => ({
		...questions[0],
		id,
		title: `Decisión ${i + 1}`,
	}));
	const original = structuredClone(raw),
		normalized = validateQuestions(raw);
	expect(new Set(normalized.map((q) => q.id)).size).toBe(3);
	for (const q of normalized) expect(q.id).toMatch(/^[a-z][a-z0-9-]{0,39}$/);
	expect(normalized.map((q) => q.title)).toEqual(raw.map((q) => q.title));
	expect(raw).toEqual(original);
	expect(validateQuestions(normalized)).toEqual(normalized);
});
test('option aliases preserve a unique recommendation and omit ambiguous or unknown annotations', () => {
	const q = {
		...questions[0],
		options: [
			{ id: 'Option_A', label: 'Primera', description: '' },
			{ id: 'other', label: 'Segunda', description: '' },
			{ id: 'Option_A', label: 'Tercera', description: '' },
		],
		recommended: 'other',
	};
	const [normalized] = validateQuestions([q]);
	expect(new Set(normalized.options.map((o) => o.id)).size).toBe(3);
	expect(normalized.options.some((o) => o.id === 'other')).toBe(false);
	expect(normalized.recommended).toBe(normalized.options[1].id);
	expect(normalized.options.map((o) => o.label)).toEqual(['Primera', 'Segunda', 'Tercera']);
	expect(validateQuestions([{ ...q, recommended: 'Option_A' }])[0].recommended).toBeNull();
	expect(validateQuestions([{ ...q, recommended: 'missing' }])[0].recommended).toBeNull();
});
test('technical repair never rewrites saved rounds or relaxes submitted-answer validation', () => {
	const [q] = validateQuestions([
		{
			...questions[0],
			id: 'Fuente_1',
			options: [{ id: 'opción 1', label: 'Datos propios', description: '' }],
			recommended: 'opción 1',
		},
	]);
	const repaired = { round: 9, questions: [q] };
	expect(() =>
		validateAnswers({ round: 9, values: { Fuente_1: { selected: ['opción 1'], other: '' } } }, repaired),
	).toThrow();
	const values = { [q.id]: { selected: [q.options[0].id], other: '' } };
	expect(validateAnswers({ round: 9, values }, repaired).content).toContain('Datos propios');
	const stored = structuredClone(pending);
	validateQuestions([{ ...q, id: 'otro_id' }]);
	expect(pending).toEqual(stored);
});
test('prototype/reserved keys become safe aliases and the provider schema documents the accepted ID format', () => {
	for (const id of ['constructor', 'prototype', '__proto__', 'other', 'Pregunta 1', '¿objetivo?', '']) {
		const [q] = validateQuestions([
			{ ...questions[0], id, options: [{ id, label: 'Opción', description: '' }], recommended: id },
		]);
		expect(['constructor', 'prototype', '__proto__', 'other']).not.toContain(q.id);
		expect(q.options[0].id).toMatch(/^[a-z][a-z0-9-]{0,39}$/);
		expect(q.recommended).toBe(q.options[0].id);
	}
	expect(QUESTIONS_SCHEMA.items.properties.id.pattern).toBe('^[a-z][a-z0-9-]{0,39}$');
	expect(QUESTIONS_SCHEMA.items.properties.options.items.properties.id.maxLength).toBe(40);
});
test('multi-select and independent questions keep their own option namespaces', () => {
	const multi = { ...questions[0], id: 'sources', selectionMode: 'multi' as const };
	const round = { round: 7, questions: [...questions, multi] };
	const answer = validateAnswers(
		{ round: 7, values: { ...values, sources: { selected: ['clarify', 'other'], other: 'Datos aportados' } } },
		round,
	);
	expect(answer.answers.values.sources.selected).toEqual(['clarify', 'other']);
	expect(answer.content).toContain('Datos aportados');
});
