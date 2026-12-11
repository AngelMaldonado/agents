// Chat (M2): one list of the agent's chats, paged and filtered, and its messages searched across WhatsApp and the
// web, accents and case aside. Against the throwaway database.
import { beforeAll, expect, test } from 'bun:test';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
const tag = crypto.randomUUID().slice(0, 8);
let ana = { id: 0, name: '' },
	model = '';

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	await db.migrate();
	model = (await import('./settings')).settings().models[0].id;
	const name = `ana-${tag}`;
	ana = {
		id: (await db.row<{ id: number }>('insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id', [
			name,
			`cl-${tag}`,
			's',
		]))!.id,
		name,
	};
});

run('one list, paged and filtered; messages searched across channels', async () => {
	const agents = await import('./agents');
	const chatList = await import('./chat-list');
	const owner = { id: ana.id, name: ana.name } as import('./people').Person;
	const agent = await agents.create(ana.id, { name: `cl-${tag}`, role: 'Cotizas.', model });
	const t0 = Date.now() - 60_000;
	const line = (chat: string, direction: string, text: string, at: number) =>
		db!.exec(
			`insert into whatsapp_log (agent_id, chat, direction, author, text, at) values ($1, $2, $3, 'Luis', $4, to_timestamp($5 / 1000.0))`,
			[agent.id, chat, direction, text, at],
		);
	await line('e:5215550000001', 'in', 'Hola, ¿me pasas la Canción?', t0);
	await line('e:5215550000002', 'in', 'Precio del cemento', t0 + 1000);
	await line('e:5215550000002', 'out', 'La canción va mañana', t0 + 2000);
	const conv = (await db!.row<{ id: number }>('select id from conversations where agent_id = $1 and is_default', [
		agent.id,
	]))!;
	await db!.exec(
		`insert into messages (agent_id, source, person_id, text, conversation_id, routed_as, routed_at, received_at)
		 values ($1, 'web', $2, 'busca la CANCION de ayer', $3, 'follow_up', now(), to_timestamp($4 / 1000.0))`,
		[agent.id, ana.id, conv.id, t0 + 3000],
	);

	// The latest first, one at a time: the cursor leads to the next page, and the last says there is none.
	const p1 = await chatList.list(agent.id, owner, { limit: 1 });
	expect(p1.chats.map((c) => c.id)).toEqual(['e:5215550000002']);
	const p2 = await chatList.list(agent.id, owner, { limit: 1, before: p1.next! });
	expect(p2.chats.map((c) => c.id)).toEqual(['e:5215550000001']);
	expect(p2.next).toBeNull();
	expect((await chatList.list(agent.id, owner, { filter: 'web' })).chats).toEqual([]);
	expect(p1.people.map((p) => p.key).sort()).toEqual(['t:5215550000001', 't:5215550000002']);
	expect((await chatList.list(agent.id, owner, { who: 't:5215550000001' })).chats.map((c) => c.id)).toEqual([
		'e:5215550000001',
	]);

	// «cancion» finds Canción, canción and CANCION: on WhatsApp and on the web, the latest first, paged.
	const s1 = await chatList.search(agent.id, owner, { q: 'cancion', limit: 2 });
	expect(s1.hits.map((h) => [h.chat, h.anchor.split(':')[0]])).toEqual([
		[`c:${conv.id}`, 'input'],
		['e:5215550000002', 'line'],
	]);
	const s2 = await chatList.search(agent.id, owner, { q: 'cancion', limit: 2, before: s1.next! });
	expect(s2.hits.map((h) => h.chat)).toEqual(['e:5215550000001']);
	expect(s2.next).toBeNull();
	expect(s1.hits[0].title).toBe('Conversación principal');
	// Under a person or a chip, only their chats' messages.
	expect(
		(await chatList.search(agent.id, owner, { q: 'cancion', who: 't:5215550000001' })).hits.map((h) => h.chat),
	).toEqual(['e:5215550000001']);
	expect(
		(await chatList.search(agent.id, owner, { q: 'cancion', filter: 'whatsapp' })).hits.map((h) => h.chat),
	).toEqual(['e:5215550000002', 'e:5215550000001']);
	expect((await chatList.search(agent.id, owner, { q: 'cancion', filter: 'web' })).hits.map((h) => h.chat)).toEqual([
		`c:${conv.id}`,
	]);
	expect((await chatList.search(agent.id, owner, { q: 'x' })).hits).toEqual([]);
});

run('a person is found by their name in both channels, even when WhatsApp shows them by another (M7)', async () => {
	const agents = await import('./agents');
	const chatList = await import('./chat-list');
	const owner = { id: ana.id, name: ana.name } as import('./people').Person;
	const agent = await agents.create(ana.id, { name: `cl7-${tag}`, role: 'Cotizas.', model });
	const bea = (await db!.row<{ id: number }>(
		'insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id',
		[`Beatriz ${tag}`, `cl7-${tag}`, 's'],
	))!.id;
	const number = (await db!.row<{ id: number }>(
		"insert into whatsapp_numbers (owner_id, status) values ($1, 'linked') returning id",
		[ana.id],
	))!.id;
	const phone = `52155${String(Date.now()).slice(-8)}`;
	await db!.exec("insert into whatsapp_phones (number_id, phone, list, person_id) values ($1, $2, 'allow', $3)", [
		number,
		phone,
		bea,
	]);
	await db!.exec(
		"insert into whatsapp_log (agent_id, chat, direction, author, text) values ($1, $2, 'in', 'Bety', 'Hola')",
		[agent.id, `d:${phone}`],
	);
	const conv = (await db!.row<{ id: number }>(
		`insert into conversations (agent_id, pi_session_id, origin, person_id) values ($1, gen_random_uuid()::text, 'web', $2)
		 returning id`,
		[agent.id, bea],
	))!.id;
	await db!.exec(
		`insert into messages (agent_id, source, person_id, text, conversation_id, routed_as, routed_at)
		 values ($1, 'web', $2, 'Hola desde la web', $3, 'new_run', now())`,
		[agent.id, bea, conv],
	);
	const found = (await chatList.list(agent.id, owner, { q: `beatriz ${tag}` })).chats.map((c) => c.id).sort();
	expect(found).toEqual([`c:${conv}`, `d:${phone}`]);
	// Its last line is the agent's: known only by its number, the chat reads as the person.
	await db!.exec(
		"insert into whatsapp_log (agent_id, chat, direction, author, text) values ($1, $2, 'out', 'Agente', 'Listo')",
		[agent.id, `d:${phone}`],
	);
	const chat = (await chatList.list(agent.id, owner, { id: `d:${phone}` })).chats[0];
	expect(chat.name).toBe(`Beatriz ${tag}`);
});
