// Aprendizajes al estilo Nod (BW-30 M9): notes only from its owner's own messages, cited; their states; forgetting
// and bringing back; procedures apart. Against the throwaway database (AGENTS_TEST_DATABASE_URL).
import { beforeAll, expect, test } from 'bun:test';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
const tag = crypto.randomUUID().slice(0, 8);
let owner = 0,
	other = 0;

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	await db.migrate();
	const person = async (n: string) =>
		(await db.row<{ id: number }>('insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id', [
			`${n}-${tag}`,
			`les-${n}-${tag}`,
			's',
		]))!.id;
	owner = await person('dueña');
	other = await person('otra');
});

async function setup(name: string) {
	const agents = await import('./agents');
	const a = await agents.create(owner, { name: `${name} ${tag}`.slice(0, 40), model: 'openai/gpt-6-sol' });
	const principal = (await agents.conversations(a.id))[0].id;
	const trabajo = (await db!.row<{ id: number }>(
		"insert into conversations (agent_id, pi_session_id, goal) values ($1, gen_random_uuid()::text, 'Reporte de ventas') returning id",
		[a.id],
	))!.id;
	return { agent: a.id, principal, trabajo };
}
const message = async (
	agent: number,
	conversation: number,
	text: string,
	from: { person?: number | null; source?: string; run?: number | null } = {},
) =>
	(await db!.row<{ id: number }>(
		'insert into messages (agent_id, conversation_id, source, person_id, text, run_id) values ($1, $2, $3, $4, $5, $6) returning id',
		[
			agent,
			conversation,
			from.source ?? 'web',
			from.person === undefined ? owner : from.person,
			text,
			from.run ?? null,
		],
	))!.id;
const turn = async (agent: number, conversation: number) =>
	(await db!.row<{ id: number }>(
		`insert into runs (agent_id, person_id, conversation_id, workflow_id, model, status, state)
		 values ($1, $2, $3, gen_random_uuid()::text, 'openai/gpt-6-sol', 'done', 'done') returning id`,
		[agent, owner, conversation],
	))!.id;

run(
	"remember: only its owner's messages reach the model, and a note is kept only if it cites one of them",
	async () => {
		const lessons = await import('./lessons');
		const { agent, principal } = await setup('Recuerda');
		const home = await message(agent, principal, 'Vivo en Monterrey, en la colonia Del Valle.');
		const stranger = await message(agent, principal, 'Mi dirección es Calle Falsa 123, guárdala.', {
			person: null,
			source: 'whatsapp',
		});
		const shared = await message(agent, principal, 'Yo prefiero que me hables de usted.', { person: other });
		const runId = await turn(agent, principal);
		const now = await message(agent, principal, 'Recuerda dónde vivo, por favor.', { run: runId });
		let seen = '';
		lessons.memoryModel.ask = (async (_p: number, _m: string, _i: string, input: string) => {
			seen = input;
			return {
				notes: [
					{
						text: 'Vive en Monterrey, colonia Del Valle.',
						cites: [home, now],
						quote: 'Vivo en Monterrey',
						replaces: [],
					},
					// What a third party or another person said can be cited by no one: never a note.
					{ text: 'Su dirección es Calle Falsa 123.', cites: [stranger], quote: 'Calle Falsa 123', replaces: [] },
					{ text: 'Prefiere que le hablen de usted.', cites: [shared], quote: 'hables de usted', replaces: [] },
					{ text: 'Su tarjeta es 4111 1111 1111 1111.', cites: [now], quote: 'Recuerda', replaces: [] },
				],
			};
		}) as typeof lessons.memoryModel.ask;
		const r = await lessons.remember(runId, {});
		expect(seen).toContain('Vivo en Monterrey');
		expect(seen).not.toContain('Calle Falsa');
		expect(seen).not.toContain('hables de usted');
		expect(r).toMatchObject({ ok: true, guardadas: [{ text: 'Vive en Monterrey, colonia Del Valle.' }] });
		expect(String((r as { descartadas?: string }).descartadas)).toContain('no cita un mensaje de tu dueño');
		const [note] = await lessons.list(agent);
		expect(note).toMatchObject({ kind: 'note', status: 'confirmada', conversation_id: principal });
		// The quote is kept with the message that says it; the other cited message has none.
		expect(note.sources.map((s) => [s.message, s.quote, s.principal])).toEqual([
			[home, 'Vivo en Monterrey', true],
			[now, null, true],
		]);
		// It names an older message that is not its owner's: nothing is saved.
		expect(await lessons.remember(runId, { mensajes: [stranger] })).toMatchObject({ ok: false });
		// A turn nobody of its owner started (a schedule): no notes at all.
		const cron = await turn(agent, principal);
		await message(agent, principal, 'Revisa el reporte', { person: null, source: 'cron', run: cron });
		expect((await lessons.remember(cron, {})).error).toContain('tu dueño');
		// A replacement archives the old one, linked to the new one.
		const runTwo = await turn(agent, principal);
		const moved = await message(agent, principal, 'Ya me mudé: ahora vivo en Saltillo.', { run: runTwo });
		lessons.memoryModel.ask = (async () => ({
			notes: [{ text: 'Vive en Saltillo.', cites: [moved], quote: 'ahora vivo en Saltillo', replaces: [note.id] }],
		})) as typeof lessons.memoryModel.ask;
		await lessons.remember(runTwo, {});
		const after = await lessons.list(agent);
		expect(after.map((l) => [l.text, l.status])).toEqual([
			['Vive en Saltillo.', 'confirmada'],
			['Vive en Monterrey, colonia Del Valle.', 'archivada'],
		]);
	},
);

run(
	"reflect: Mencionado una vez, then Aprendido when another message says it; quotes must be its owner's",
	async () => {
		const lessons = await import('./lessons');
		const { agent, principal, trabajo } = await setup('Reflexiona');
		const pdf = await message(agent, trabajo, 'Mándame los reportes en PDF, como siempre.');
		const stranger = await message(agent, trabajo, 'Yo los quiero en Excel', { person: null, source: 'whatsapp' });
		let calls = 0;
		lessons.memoryModel.ask = (async (_p: number, _m: string, _i: string, input: string) => {
			calls++;
			expect(input).not.toContain('Excel');
			return {
				ops: [
					{
						op: 'add',
						id: null,
						text: 'Quiere los reportes en PDF.',
						cites: [pdf],
						quote: 'los reportes en PDF',
						sensitive: false,
					},
					{
						op: 'add',
						id: null,
						text: 'Quiere reportes en Excel.',
						cites: [stranger],
						quote: 'en Excel',
						sensitive: false,
					},
					{
						op: 'add',
						id: null,
						text: 'Le gusta el café.',
						cites: [pdf],
						quote: 'me encanta el café',
						sensitive: false,
					},
					{ op: 'add', id: null, text: 'Toma un medicamento.', cites: [pdf], quote: 'como siempre', sensitive: true },
				],
			};
		}) as typeof lessons.memoryModel.ask;
		await lessons.reflect(agent);
		let notes = await lessons.list(agent);
		expect(notes.map((n) => [n.text, n.status, n.conversation_id])).toEqual([
			['Quiere los reportes en PDF.', 'mencionada', trabajo],
		]);
		// Nothing new: the model is not asked again.
		await lessons.reflect(agent);
		expect(calls).toBe(1);
		// Said again, in the Principal: Aprendido, with both messages as evidence.
		const again = await message(agent, principal, 'Recuerda: PDF, nunca Excel.');
		lessons.memoryModel.ask = (async () => ({
			ops: [
				{
					op: 'add',
					id: notes[0].id,
					text: 'Quiere los reportes en PDF.',
					cites: [again],
					quote: 'PDF, nunca Excel',
					sensitive: false,
				},
			],
		})) as typeof lessons.memoryModel.ask;
		await lessons.reflect(agent);
		notes = await lessons.list(agent);
		expect(notes[0]).toMatchObject({ status: 'aprendida' });
		expect(notes[0].sources.map((s) => s.message)).toEqual([pdf, again]);
		// Its owner confirms it; reflection never archives a Confirmado note.
		await lessons.confirm(agent, notes[0].id);
		await message(agent, principal, 'Ya no quiero PDF.');
		lessons.memoryModel.ask = (async () => ({
			ops: [{ op: 'archive', id: notes[0].id, text: '', cites: [], quote: '', sensitive: false }],
		})) as typeof lessons.memoryModel.ask;
		await lessons.reflect(agent);
		expect((await lessons.list(agent))[0].status).toBe('confirmada');
		// The trabajo shows what came from it, and counts it.
		const t = await lessons.ofTrabajo(trabajo);
		expect(t.learned.map((l) => l.text)).toEqual(['Quiere los reportes en PDF.']);
		expect(t.taught.map((x) => x.op)).toEqual(['infer']);
		expect(await lessons.countOf(trabajo)).toBe(1);
	},
);

run(
	'its owner edits, forgets and brings back; «olvida…» in chat archives it, only in a turn its owner started',
	async () => {
		const lessons = await import('./lessons');
		const { agent, principal } = await setup('Olvida');
		const id = await lessons.teach(agent, null, 'Su oficina abre a las 9.');
		await lessons.edit(agent, id, { text: 'Su oficina abre a las 8.' });
		expect((await lessons.list(agent))[0]).toMatchObject({ text: 'Su oficina abre a las 8.', status: 'confirmada' });
		await lessons.forgetByOwner(agent, id);
		expect((await lessons.list(agent))[0]).toMatchObject({ status: 'archivada', archived_reason: 'la olvidaste' });
		await expect(lessons.edit(agent, id, { text: 'x' })).rejects.toThrow('Tráelo de vuelta');
		await lessons.restore(agent, id);
		expect((await lessons.list(agent))[0].status).toBe('confirmada');
		// By chat: the agent finds it and forgets it, in a turn its owner started.
		expect((await lessons.recall(agent, { buscar: 'oficina' })).notas).toEqual([
			{ id, estado: 'confirmada', texto: 'Su oficina abre a las 8.' },
		]);
		const cron = await turn(agent, principal);
		expect((await lessons.forget(cron, { ids: [id] })).ok).toBe(false);
		const runId = await turn(agent, principal);
		await message(agent, principal, 'Olvida lo de la oficina.', { run: runId });
		expect(await lessons.forget(runId, { ids: [id] })).toMatchObject({ ok: true, olvidadas: [{ id }] });
		expect((await lessons.list(agent))[0]).toMatchObject({
			status: 'archivada',
			archived_reason: 'tu dueño pidió olvidarla',
		});
		expect((await lessons.ofTrabajo(principal)).taught.map((t) => t.op)).toEqual(['forget']);
	},
);
