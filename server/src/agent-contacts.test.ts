// WhatsApp per agent, simplified: its own contacts (with «Yo» derived from the owner's phone), whatsapp_notify by a
// contact's name with no contract section, the channel switch, and a contact's answer allowed back to the agent
// that wrote to them. Simulated conversations (no bridge, no Cuby). Against the throwaway database.
import { beforeAll, afterAll, expect, test } from 'bun:test';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
const tag = crypto.randomUUID().slice(0, 8);
const digits = () => `52${String(Math.floor(Math.random() * 1e10)).padStart(10, '1')}`;
let ana = 0,
	model = '',
	madeNumber: number | null = null;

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
afterAll(async () => {
	if (db && madeNumber) await db.exec('update whatsapp_numbers set deleted_at = now() where id = $1', [madeNumber]);
});

run('own contacts: «Yo» derived, notify by name, channel switch, answers allowed back', async () => {
	const whatsapp = await import('./whatsapp');
	const contacts = await import('./agent-contacts');
	const agents = await import('./agents');
	// The groups number (only one may exist): the one there, else one of ours for this test.
	let n = await whatsapp.groupNumber();
	if (!n?.jid) {
		madeNumber = (await db!.row<{ id: number }>(
			"insert into whatsapp_numbers (owner_id, jid, status, groups) values ($1, $2, 'linked', true) returning id",
			[ana, `${digits()}@s.whatsapp.net`],
		))!.id;
		n = await whatsapp.groupNumber();
	}
	const mine = digits();
	await db!.exec("insert into whatsapp_phones (number_id, phone, list, person_id) values ($1, $2, 'allow', $3)", [
		n!.id,
		mine,
		ana,
	]);
	const agent = await agents.create(ana, { name: `wa-${tag}`, role: 'Cotizas material.', model });

	// Its list: «Yo» first (read-only, not stored), then its contacts; E.164 in, E.164 out.
	const ferre = digits();
	let v = await contacts.add(agent, { name: 'Ana Ferretería', phone: `+${ferre}`, note: 'Proveedora' });
	expect(v.contacts.map((c) => [c.name, c.phone, c.readOnly])).toEqual([
		['Yo', `+${mine}`, true],
		['Ana Ferretería', `+${ferre}`, false],
	]);
	await expect(contacts.add(agent, { name: 'Yo', phone: `+${digits()}` })).rejects.toThrow('propio número');
	await expect(contacts.add(agent, { name: 'Otra', phone: ferre })).rejects.toThrow('con + y lada');
	await expect(contacts.add(agent, { name: 'Otra', phone: `+${ferre}` })).rejects.toThrow('ya es de');
	await expect(contacts.add(agent, { name: 'Mía', phone: `+${mine}` })).rejects.toThrow('«Yo»');

	// whatsapp_notify by name: its contact needs no contract section (her chat simulated: it stays here).
	await db!.exec('insert into whatsapp_sim_on (agent_id, phone) values ($1, $2)', [agent.id, ferre]);
	const conv = (await db!.row<{ id: number }>('select id from conversations where agent_id = $1', [agent.id]))!.id;
	const runId = (await db!.row<{ id: number }>(
		`insert into runs (agent_id, person_id, conversation_id, workflow_id, model, status) values ($1,$2,$3,$4,$5,'running') returning id`,
		[agent.id, ana, conv, `wa-${crypto.randomUUID()}`, model],
	))!.id;
	const noon = new Date('2026-11-02T18:00:00Z');
	const sent = await whatsapp.notify(runId, { to: ['ana'], text: '¿Precio del cemento?' }, noon);
	expect(sent).toMatchObject({ ok: true, enviado_a: ['Ana Ferretería'] });
	expect(
		await db!.row('select text from whatsapp_sim_messages where agent_id = $1 and chat = $2', [agent.id, `e:${ferre}`]),
	).toMatchObject({ text: expect.stringContaining('¿Precio del cemento?') });
	expect((await whatsapp.notify(runId, { to: ['Beto'], text: 'x' }, noon)).no_enviado).toEqual([
		{ para: 'Beto', motivo: expect.stringContaining('no es uno de tus contactos') },
	]);

	// A contact may write first (nobody wrote to them): every agent that has them gets it, each in its own
	// conversation, told who else did; still an external contact's message (no authority).
	const other = await agents.create(ana, { name: `wa2-${tag}`, model });
	const luis = digits();
	await contacts.add(agent, { name: 'Luis', phone: `+${luis}` });
	await contacts.add(other, { name: 'Luis Pérez', phone: `+${luis}` });
	expect(await whatsapp.allowed({ number: n!.jid, phone: luis, text: 'Hola' })).toEqual({ allowed: true });
	expect(
		await whatsapp.inbound({ number: n!.jid, phone: luis, id: `m-${tag}`, text: '¿Tienen cemento?' }),
	).toMatchObject({ contact: true });
	const got = await db!.rows<{ agent_id: number; sender: string; conversation_id: number }>(
		'select agent_id, sender, conversation_id from messages where dedupe_key = $1 order by agent_id',
		[`wa:${n!.id}:m-${tag}`],
	);
	expect(got.map((m) => m.agent_id)).toEqual([agent.id, other.id]);
	expect(got[0].conversation_id).not.toBe(got[1].conversation_id);
	const { EXTERNAL_ROLE } = await import('./inbox');
	expect(got[0].sender).toBe(
		`Luis (+${luis}), tu contacto [también les llegó a ${other.name}: contesta sólo lo que te toca a ti], ${EXTERNAL_ROLE}`,
	);
	// Off, that agent stops getting them; the other one still does.
	await contacts.setChannel(other, { enabled: false });
	await whatsapp.inbound({ number: n!.jid, phone: luis, id: `m2-${tag}`, text: '¿Y varilla?' });
	expect(
		(await db!.rows('select agent_id from messages where dedupe_key = $1', [`wa:${n!.id}:m2-${tag}`])).map(
			(m: { agent_id: number }) => m.agent_id,
		),
	).toEqual([agent.id]);

	// Their answer reaches the agent that wrote to them lately (its thread), only while its channel is on.
	await db!.exec(
		'insert into whatsapp_external_threads (number_id, phone, agent_id, conversation_id) values ($1, $2, $3, $4)',
		[n!.id, ferre, agent.id, conv],
	);
	expect(await whatsapp.allowed({ number: n!.jid, phone: ferre, text: 'A 250 el bulto' })).toEqual({ allowed: true });
	v = await contacts.setChannel(agent, { enabled: false });
	expect(v.enabled).toBe(false);
	expect(await whatsapp.allowed({ number: n!.jid, phone: ferre, text: 'hola' })).toEqual({ allowed: false });
	expect(await whatsapp.notify(runId, { to: ['ana'], text: 'x' }, noon)).toMatchObject({
		ok: false,
		error: expect.stringContaining('apagó tu canal'),
	});

	// Edit and remove.
	const id = v.contacts.find((c) => c.id)!.id!;
	v = await contacts.update(agent, id, { name: 'Ferre' });
	expect(v.contacts.map((c) => c.name)).toEqual(['Yo', 'Ferre', 'Luis']);
	v = await contacts.remove(agent, id);
	expect(v.contacts.map((c) => c.name)).toEqual(['Yo', 'Luis']);
	await db!.exec('delete from whatsapp_phones where number_id = $1 and phone = $2', [n!.id, mine]);
});

run("a contact's group shows in the list: failed with its error, open without a problem, none one to one", async () => {
	const whatsapp = await import('./whatsapp');
	const contacts = await import('./agent-contacts');
	const agents = await import('./agents');
	let n = await whatsapp.groupNumber();
	if (!n?.jid) {
		madeNumber = (await db!.row<{ id: number }>(
			"insert into whatsapp_numbers (owner_id, jid, status, groups) values ($1, $2, 'linked', true) returning id",
			[ana, `${digits()}@s.whatsapp.net`],
		))!.id;
		n = await whatsapp.groupNumber();
	}
	const beto = (await db!.row<{ id: number }>(
		'insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id',
		[`beto-g-${tag}`, `ac-beto-g-${tag}`, 's'],
	))!.id;
	const [betoPhone, guestPhone] = [digits(), digits()];
	await db!.exec("insert into whatsapp_phones (number_id, phone, list, person_id) values ($1, $2, 'allow', $3)", [
		n!.id,
		betoPhone,
		beto,
	]);
	const agent = await agents.create(ana, { name: `grp-${tag}`, role: 'Cotizas material.', model });
	await db!.exec('update agents set whatsapp_enabled = true where id = $1', [agent.id]);
	await db!.exec("insert into agent_contacts (agent_id, name, phone) values ($1, 'Beto', $2), ($1, 'Ferre', $3)", [
		agent.id,
		betoPhone,
		guestPhone,
	]);
	const groupOf = async (name: string) => (await contacts.view(agent)).contacts.find((c) => c.name === name)!.group;
	// A person of Agents without a group yet: missing; a guest is one to one, no group at all.
	expect(await groupOf('Beto')).toMatchObject({ state: 'missing', retry: true });
	expect(await groupOf('Ferre')).toBeNull();
	// «Reintentar» asks WhatsApp for it now; it fails here (no bridge, or one that does not answer), and the list says why.
	const betoId = (await contacts.view(agent)).contacts.find((c) => c.name === 'Beto')!.id!;
	const retried = (await contacts.retry(agent, betoId)).contacts.find((c) => c.name === 'Beto')!.group;
	expect(retried).toMatchObject({ state: 'failed', retry: true, problem: expect.any(String) });
	expect(retried!.problem).not.toBe('');
	await db!.exec("update whatsapp_groups set error = 'not on WhatsApp' where number_id = $1 and phone = $2", [
		n!.id,
		betoPhone,
	]);
	expect(await groupOf('Beto')).toEqual({ state: 'failed', problem: 'not on WhatsApp', retry: true });
	await db!.exec(
		"update whatsapp_groups set status = 'open', error = null, ref = $3 where number_id = $1 and phone = $2",
		[n!.id, betoPhone, `g-${tag}`],
	);
	expect(await groupOf('Beto')).toEqual({ state: 'open', problem: null, retry: false });
	await db!.exec("update whatsapp_groups set member_out = 'self' where number_id = $1 and phone = $2", [
		n!.id,
		betoPhone,
	]);
	expect(await groupOf('Beto')).toEqual({ state: 'out', problem: 'Salió del grupo por su cuenta.', retry: false });
	// With its WhatsApp off nobody has a group for it: nothing to show.
	await db!.exec('update agents set whatsapp_enabled = false where id = $1', [agent.id]);
	expect(await groupOf('Beto')).toBeNull();
	await db!.exec('delete from whatsapp_groups where number_id = $1 and phone = $2', [n!.id, betoPhone]);
	await db!.exec('delete from whatsapp_phones where number_id = $1 and phone = $2', [n!.id, betoPhone]);
});

run('073: the old per-agent switches become contacts of the agent', async () => {
	const agents = await import('./agents');
	const number = (await db!.row<{ id: number }>(
		"insert into whatsapp_numbers (owner_id, jid, status) values ($1, $2, 'linked') returning id",
		[ana, `${digits()}@s.whatsapp.net`],
	))!.id;
	const beto = (await db!.row<{ id: number }>(
		'insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id',
		[`beto-${tag}`, `ac-beto-${tag}`, 's'],
	))!.id;
	try {
		const agent = await agents.create(ana, { name: `mig-${tag}`, role: 'Cotizas material.', model });
		const gone = await agents.create(ana, { name: `mig-gone-${tag}`, role: 'Nada.', model });
		await db!.exec('update agents set deleted_at = now() where id = $1', [gone.id]);
		const [kept, clash, nameless, owner, person, off, blocked] = Array.from({ length: 7 }, digits);
		await db!.exec("insert into agent_contacts (agent_id, name, phone) values ($1, 'Ferretería', $2)", [
			agent.id,
			kept,
		]);
		const listed: [string, string, string | null, number | null, boolean][] = [
			[kept, 'allow', 'Otro nombre', null, true],
			[clash, 'allow', 'Ferretería', null, true],
			[nameless, 'allow', ' ', null, true],
			[owner, 'allow', 'Yo', null, true],
			[person, 'allow', 'Beto', beto, true],
			[off, 'allow', 'Apagado', null, false],
			[blocked, 'block', 'Spam', null, true],
		];
		for (const [phone, list, label, personId, enabled] of listed) {
			await db!.exec(
				'insert into whatsapp_phones (number_id, phone, list, label, person_id) values ($1, $2, $3, $4, $5)',
				[number, phone, list, label, personId],
			);
			for (const a of [agent.id, gone.id])
				await db!.exec(
					'insert into whatsapp_agent_phones (agent_id, number_id, phone, enabled) values ($1, $2, $3, $4)',
					[a, number, phone, enabled],
				);
		}
		const sql = await Bun.file(new URL('../migrations/073_contacts_from_switches.sql', import.meta.url)).text();
		await db!.exec(sql);
		await db!.exec(sql); // twice: nothing changes
		const got = await db!.rows<{ name: string; phone: string }>(
			'select name, phone from agent_contacts where agent_id = $1 order by name',
			[agent.id],
		);
		expect(got).toEqual(
			[
				{ name: 'Ferretería', phone: kept },
				{ name: `Ferretería ${clash.slice(-4)}`, phone: clash },
				{ name: 'Invitado', phone: nameless },
				{ name: `Yo ${owner.slice(-4)}`, phone: owner },
			].sort((a, b) => (a.name < b.name ? -1 : 1)),
		);
		expect(await db!.rows('select 1 from agent_contacts where agent_id = $1', [gone.id])).toEqual([]);
	} finally {
		await db!.exec('delete from whatsapp_numbers where id = $1', [number]);
	}
});
