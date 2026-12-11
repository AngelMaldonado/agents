// /clear (M2): the conversation gets a new pi session (the model starts from zero), its history stays, and the
// mark it leaves in the chat never routes into a run. Against the throwaway database.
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
		`cc-ana-${tag}`,
		's',
	]))!.id;
});

run('/clear: new pi session, history kept, the mark never routes', async () => {
	const agents = await import('./agents');
	const tasks = await import('./tasks');
	const conversations = await import('./conversations');
	const agent = await agents.create(ana, { name: `clear-${tag}`, role: 'Resumes noticias.', model });
	const conv = (await db!.row<{ id: number; pi_session_id: string }>(
		'select id, pi_session_id from conversations where agent_id = $1 and is_default',
		[agent.id],
	))!;
	// Something said before, already handled.
	const before = (await db!.row<{ id: number }>(
		`insert into messages (agent_id, source, person_id, text, conversation_id, routed_as, routed_at)
		 values ($1, 'web', $2, 'hola', $3, 'follow_up', now()) returning id`,
		[agent.id, ana, conv.id],
	))!.id;

	const out = await tasks.clearConversation(agent.id, conv.id, { id: ana, name: `ana-${tag}` }, true);
	expect(out.stopped).toBeNull();
	const after = (await db!.row<{ pi_session_id: string }>('select pi_session_id from conversations where id = $1', [
		conv.id,
	]))!;
	expect(after.pi_session_id).not.toBe(conv.pi_session_id);

	const mark = (await db!.row<{ text: string; routed_as: string; routed_at: number | null; run_id: number | null }>(
		'select text, routed_as, routed_at, run_id from messages where id = $1',
		[out.message_id],
	))!;
	expect(mark).toMatchObject({ text: '/clear · Contexto reiniciado.', routed_as: 'clear', run_id: null });
	expect(mark.routed_at).not.toBeNull();
	// The router only takes messages with no routed_at: nothing waits to start a run.
	expect(await db!.row('select 1 from messages where agent_id = $1 and routed_at is null', [agent.id])).toBeNull();
	// The chat still has what was said, and the mark after it.
	const page = await conversations.transcript(agent.id, conv.id);
	expect(page.inputs.map((m: { id: number }) => m.id)).toEqual([before, out.message_id]);
});
