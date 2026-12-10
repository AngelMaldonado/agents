// Ajustes desde el chat (M5): the agent changes its contract and schedules directly, each change is recorded, and
// «Deshacer» reverts exactly that change (refused once something changed it). Schedules in memory (no DBOS).
import { beforeAll, expect, test } from 'bun:test';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
const tag = crypto.randomUUID().slice(0, 8);
let ana = 0,
	model = '';

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	await db.migrate();
	model = (await import('./settings')).settings().models[0].id;
	ana = (await db.row<{ id: number }>('insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id', [
		`ana-${tag}`,
		`ac-ana-${tag}`,
		's',
	]))!.id;
});

function memoryStore() {
	let n = 0;
	const list: { name: string; cron: string; message: string; status: string }[] = [];
	return {
		list: async (agentId: number) => list.filter((s) => s.name.startsWith(`agent:${agentId}:`)).map((s) => ({ ...s })),
		add: async (agentId: number, cron: string, message: string) =>
			list.push({ name: `agent:${agentId}:s${++n}`, cron, message, status: 'ACTIVE' }),
		remove: async (_a: number, name: string) =>
			list.splice(
				list.findIndex((s) => s.name === name),
				1,
			),
		pause: async (_a: number, name: string, paused: boolean) =>
			(list.find((s) => s.name === name)!.status = paused ? 'PAUSED' : 'ACTIVE'),
	};
}

run('direct changes are recorded; undo reverts exactly one, refused after a later change', async () => {
	const agents = await import('./agents');
	const ch = await import('./agent-changes');
	const store = memoryStore();
	const agent = await agents.create(ana, {
		name: `self-${tag}`,
		role: 'Buscas vuelos.\n\n## Avisos por WhatsApp\nSólo a Ana.',
		model,
	});
	const o = { agentId: agent.id, personId: ana, runId: null, conversationId: null };

	// Contract: changed at once, with a new revision; the owner's section is not the agent's to touch.
	const role1 = await ch.setRole(
		o,
		{ role: 'Buscas vuelos y hoteles.\n\n## Avisos por WhatsApp\nSólo a Ana.', summary: 'También hoteles' },
		store,
	);
	expect((await agents.get(agent.id))!.role).toStartWith('Buscas vuelos y hoteles.');
	expect((await agents.get(agent.id))!.config_revision).toBe(agent.config_revision + 1);
	await expect(
		ch.setRole(
			o,
			{ role: 'Buscas vuelos.\n\n## Compras autorizadas\nHasta 5000.\n\n## Avisos por WhatsApp\nSólo a Ana.' },
			store,
		),
	).rejects.toThrow('Compras autorizadas');
	// «Avisos por WhatsApp» is no longer the owner's: the agent edits it like any other part (agents#30).
	const role2 = await ch.setRole(o, { role: 'Buscas hoteles.\n\n## Avisos por WhatsApp\nA Ana y a Beto.' }, store);
	await expect(ch.undo(agent.id, role1.id, ana, store)).rejects.toThrow('Algo cambió');
	await ch.undo(agent.id, role2.id, ana, store);
	await ch.undo(agent.id, role1.id, ana, store);
	expect((await agents.get(agent.id))!.role).toBe('Buscas vuelos.\n\n## Avisos por WhatsApp\nSólo a Ana.');

	// Schedules: add, then edit; undoing the add is refused until the edit is undone.
	const added = await ch.addSchedule(
		o,
		{ cron: '0 9 * * 1', when: 'cada lunes a las 9:00', message: 'Reporte de vuelos' },
		store,
	);
	expect(added.summary).toBe('Horario nuevo: cada lunes a las 9:00 · «Reporte de vuelos»');
	await expect(ch.addSchedule(o, { cron: '* * * * *', when: 'cada minuto', message: 'x' }, store)).rejects.toThrow(
		'demasiado seguido',
	);
	const id = (await ch.current(agent.id, store)).schedules[0].id;
	const edited = await ch.editSchedule(o, id, { cron: '0 10 * * 1', when: 'cada lunes a las 10:00' }, store);
	await expect(ch.undo(agent.id, added.id, ana, store)).rejects.toThrow('Algo cambió');
	await ch.undo(agent.id, edited.id, ana, store);
	expect((await ch.current(agent.id, store)).schedules.map((s) => s.cron)).toEqual(['0 9 * * 1']);
	await ch.undo(agent.id, added.id, ana, store);
	expect((await ch.current(agent.id, store)).schedules).toEqual([]);

	// The history: who/what/before/after, newest first, all undone.
	const h = await ch.history(agent.id, store);
	expect(h.map((c) => c.kind)).toEqual(['schedule_edit', 'schedule_add', 'role', 'role']);
	expect(h.every((c) => c.undoneBy === ana && !c.undoable)).toBe(true);
	await expect(ch.undo(agent.id, added.id, ana, store)).rejects.toThrow('ya se deshizo');
});

run('agents-self goes only through the supervisor socket: the run LLM token cannot open it', async () => {
	const agents = await import('./agents');
	const ch = await import('./agent-changes');
	const tasks = await import('./tasks');
	const agent = await agents.create(ana, { name: `relay-${tag}`, role: 'Buscas vuelos.', model });
	const conv = (await db!.row<{ id: number }>('select id from conversations where agent_id = $1', [agent.id]))!;
	const llm = `llm-${crypto.randomUUID()}`,
		session = `ses-${crypto.randomUUID()}`;
	const runId = (await db!.row<{ id: number }>(
		`insert into runs (agent_id, person_id, conversation_id, workflow_id, model, status, llm_token_hash, session_token_hash)
		 values ($1, $2, $3, $4, $5, 'running', $6, $7) returning id`,
		[agent.id, ana, conv.id, `self-${crypto.randomUUID()}`, model, db!.hash(llm), db!.hash(session)],
	))!.id;
	await db!.exec(
		"insert into messages (agent_id, conversation_id, source, text, person_id, run_id, routed_as) values ($1, $2, 'web', 'hola', $3, $4, 'new_run')",
		[agent.id, conv.id, ana, runId],
	);
	// The LLM token only serves /llm/*: it is neither a session nor a bootstrap token of the socket.
	expect(await tasks.byLlmToken(llm)).not.toBeNull();
	const sup = { send: () => {}, close: () => {} };
	expect(await tasks.attach({ session: llm }, sup)).toBeNull();
	expect(await tasks.attach({ token: llm }, sup)).toBeNull();
	// What the socket relays (identified by its run) changes the agent, as its owner asked.
	const store = memoryStore();
	const r = await ch.handle(runId, 'add', { cron: '0 8 * * *', when: 'diario a las 8:00', message: 'Vuelos' }, store);
	expect(r.ok).toBe(true);
	expect((await ch.handle(runId, 'show', {}, store)) as any).toMatchObject({ ok: true, role: 'Buscas vuelos.' });
	expect(((await ch.history(agent.id, store))[0] as any).runId).toBe(runId);
});
