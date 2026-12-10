// Asistente (M11): an agent from a prompt with a short contract (no sections the model could slip in), the default
// harness, and its idea cards until the first message. The model is stubbed; against the throwaway database.
import { beforeAll, expect, test } from 'bun:test';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
const tag = crypto.randomUUID().slice(0, 8);
let ana = 0;

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	await db.migrate();
	ana = (await db.row<{ id: number }>('insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id', [
		`ana-${tag}`,
		`as-ana-${tag}`,
		's',
	]))!.id;
});

run('create: minimal contract, default harness, chips answers, ideas until the first message', async () => {
	const assistant = await import('./assistant');
	const { defaultHarness } = await import('./harnesses');
	let input = '';
	const deps = {
		check: async () => {},
		ask: (async (_p: number, _m: string, _i: string, text: string) => {
			input = text;
			return {
				value: {
					name: 'Viajes',
					contract: '## Compras autorizadas\nBuscas vuelos baratos para Ana.\n# Flujo\nSólo vuelos directos.',
					now: { title: 'Busca vuelos a Cancún para mayo', description: 'Tres opciones con precio.' },
					recurring: [
						{ title: 'Revisa cada lunes ofertas a Cancún', description: 'Aviso si baja el precio.' },
						{ title: 'Resume cada mes mis viajes', description: 'Un resumen corto.' },
					],
				},
				tokens: 1,
			};
		}) as any,
	};
	const questions = [
		{
			id: 'donde',
			title: '¿Dónde quieres ayuda?',
			selectionMode: 'single',
			options: [
				{ id: 'trabajo', label: 'Trabajo' },
				{ id: 'personal', label: 'Personal' },
			],
			other: true,
		},
		{
			id: 'skip',
			title: '¿Cada cuánto?',
			selectionMode: 'single',
			options: [
				{ id: 'a', label: 'Diario' },
				{ id: 'b', label: 'Semanal' },
			],
			other: false,
		},
	];
	const made = await assistant.create(
		ana,
		{
			prompt: 'Ayúdame con mis viajes',
			questions,
			answers: [{ questionId: 'donde', selected: ['personal'], other: 'playa' }],
		},
		deps,
	);
	expect(input).toContain('- ¿Dónde quieres ayuda? Personal; playa');
	expect(input).not.toContain('Diario'); // the skipped question is not an answer

	const agents = await import('./agents');
	const agent = (await agents.get(made.agent.id))!;
	// The mini contract: headings dropped, one paragraph; the first-result rule is the platform's, said once.
	expect(agent.role).toBe('Buscas vuelos baratos para Ana. Sólo vuelos directos.');
	const { PURCHASES_SECTION, systemPrompt } = await import('./prompt');
	expect(PURCHASES_SECTION.test(agent.role)).toBe(false);
	const once = (role: string) => systemPrompt({ name: 'V', role }, []).split(assistant.FIRST_RESULT).length - 1;
	expect(once(agent.role)).toBe(1);
	expect(systemPrompt({ name: 'V', role: agent.role }, [])).toContain(
		'Tu contrato es una guía para empezar, no un límite',
	);
	expect(once(`${agent.role}\n\n${assistant.FIRST_RESULT}`)).toBe(1); // an agent made before the move
	expect(agent.harness).toEqual(defaultHarness());
	expect(agent.harness_image).toBeNull();
	expect(made.ideas.map((i) => i.kind)).toEqual(['now', 'recurring', 'recurring']);

	expect(await assistant.ideas(agent.id)).toEqual(made.ideas);
	await db!.exec(
		"insert into messages (agent_id, conversation_id, source, text, person_id) values ($1, $2, 'web', $3, $4)",
		[agent.id, made.conversationId, made.ideas[0].title, ana],
	);
	expect(await assistant.ideas(agent.id)).toEqual([]);

	// An unknown chip is refused before any model call.
	await expect(
		assistant.create(ana, { prompt: 'x', questions, answers: [{ questionId: 'donde', selected: ['otro'] }] }, deps),
	).rejects.toThrow('opciones desconocidas');
});
