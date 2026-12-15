import { beforeAll, expect, test } from 'bun:test';
import { allowsApiRoute, parseDeviceHeader } from './devices';
import * as hub from './hub';
import { imagesOf } from './inbox';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const runDb = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	assertTestDatabase(url, db.DATABASE_URL, (await db.row<{ name: string }>('select current_database() as name'))!.name);
	await db.migrate();
});

test('parseDeviceHeader accepts only Device <token>', () => {
	expect(parseDeviceHeader('Device agd_abc123')).toBe('agd_abc123');
	expect(parseDeviceHeader('device   agd_xyz')).toBe('agd_xyz');
	expect(parseDeviceHeader('Bearer agd_abc123')).toBeNull();
	expect(parseDeviceHeader('Device ')).toBeNull();
	expect(parseDeviceHeader(undefined)).toBeNull();
});

test('allowsApiRoute enforces agent scope and blocks admin/account/terminal routes', () => {
	// Allowed on scoped agent 28
	expect(allowsApiRoute('GET', '/api/me', 28)).toBe(true);
	expect(allowsApiRoute('GET', '/api/agents', 28)).toBe(true);
	expect(allowsApiRoute('GET', '/api/agents/28/tasks', 28)).toBe(true);
	expect(allowsApiRoute('GET', '/api/agents/28/conversations', 28)).toBe(true);
	expect(allowsApiRoute('POST', '/api/agents/28/conversations', 28)).toBe(true);
	expect(allowsApiRoute('GET', '/api/agents/28/conversations/5', 28)).toBe(true);
	expect(allowsApiRoute('POST', '/api/agents/28/conversations/5/messages', 28)).toBe(true);
	expect(allowsApiRoute('GET', '/api/tasks/77', 28)).toBe(true);
	expect(allowsApiRoute('POST', '/api/tasks/77/cancel', 28)).toBe(true);
	expect(allowsApiRoute('POST', '/api/tasks/77/steer', 28)).toBe(true);
	expect(allowsApiRoute('POST', '/api/tasks/77/help', 28)).toBe(true);
	expect(allowsApiRoute('POST', '/api/tasks/77/help/item', 28)).toBe(true);
	expect(allowsApiRoute('GET', '/api/tasks/77/files/plan.pdf', 28)).toBe(true);
	expect(allowsApiRoute('GET', '/api/tasks/77/files/plan.pdf/preview', 28)).toBe(true);

	// Denied on another agent
	expect(allowsApiRoute('GET', '/api/agents/29/tasks', 28)).toBe(false);
	expect(allowsApiRoute('POST', '/api/agents/29/conversations/1/messages', 28)).toBe(false);

	// Denied sensitive routes even when unscoped
	for (const [m, p] of [
		['GET', '/api/admin'],
		['POST', '/api/admin/devices'],
		['POST', '/api/admin/unlock'],
		['GET', '/api/keys'],
		['GET', '/api/vault'],
		['GET', '/api/access'],
		['GET', '/api/internal-services'],
		['GET', '/api/agents/28/terminal'],
		['GET', '/api/agents/28/desktop'],
		['DELETE', '/api/agents/28'],
		['POST', '/api/logout'],
		['GET', '/api/monitor'],
	]) {
		expect(allowsApiRoute(m, p, 28)).toBe(false);
		expect(allowsApiRoute(m, p, null)).toBe(false);
	}
});

test('hub scopes device viewers to their agent and disconnects them on revoke', () => {
	const owner = { id: 901, name: 'angel', avatar_seed: 'a', admin: false };
	const got: string[] = [];
	let closed = false;
	const v = hub.join(
		owner,
		(d) => got.push(d),
		() => false,
		{ id: 55, agentId: 28, close: () => (closed = true) },
	);
	hub.watch(v, 28, owner.id);
	hub.watch(v, 29, owner.id); // ignored because scoped to 28

	hub.runPerson(9001, owner.id);
	hub.runPerson(9002, owner.id);
	hub.publishTask(owner.id, 28, 9001, { t: 'task', agent: 28 }, { t: 'task', other: true });
	hub.publishTask(owner.id, 29, 9002, { t: 'task', agent: 29 }, { t: 'task', other: true });
	hub.toWatchers(28, owner.id, { t: 'event', taskId: 9001, agentId: 28 });
	hub.toWatchers(29, owner.id, { t: 'event', taskId: 9002, agentId: 29 });
	hub.toPerson(owner.id, { t: 'private_maint' });
	hub.everyone(() => ({ t: 'broadcast' }));

	const parsed = got.map((s) => JSON.parse(s));
	expect(parsed).toEqual([
		{ t: 'task', agent: 28 },
		{ t: 'event', taskId: 9001, agentId: 28 },
	]);

	hub.disconnectDevice(55);
	expect(closed).toBe(true);
	hub.publishTask(owner.id, 28, 9001, { t: 'task', afterRevoke: true }, { t: 'task', other: true });
	expect(got.length).toBe(2);
	hub.forgetAgent(28);
	hub.forgetAgent(29);
});

test('imagesOf extracts jpeg, png, webp for pi RPC images and skips non-vision files', () => {
	const imgs = imagesOf([
		{ name: 'refri.jpg', mime: 'image/jpeg', data: 'AAA' },
		{ name: 'alacena.JPG', mime: 'image/jpg; charset=binary', data: 'BBB' },
		{ name: 'limpieza.png', mime: 'application/octet-stream', data: 'CCC' },
		{ name: 'mesa.webp', mime: 'image/webp', data: 'DDD' },
		{ name: 'lista.pdf', mime: 'application/pdf', data: 'EEE' },
		{ name: 'logo.svg', mime: 'image/svg+xml', data: 'FFF' },
	]);
	expect(imgs).toEqual([
		{ type: 'image', data: 'AAA', mimeType: 'image/jpeg' },
		{ type: 'image', data: 'BBB', mimeType: 'image/jpeg' },
		{ type: 'image', data: 'CCC', mimeType: 'image/png' },
		{ type: 'image', data: 'DDD', mimeType: 'image/webp' },
	]);
});

runDb('devices create, authenticate (non-admin, updates last_seen_at), and revoke in Postgres', async () => {
	const people = await import('./people');
	const devices = await import('./devices');
	const joined = (await people.join(`DeviceTest ${crypto.randomUUID().slice(0, 8)}`))!;
	const agent = (await db!.row<{ id: number }>(
		`insert into agents (person_id, name, model, seed, state_ref)
		 values ($1, 'Chefsito Test', 'openai/gpt-6.1-sol', 'seed', 'vol-test') returning id`,
		[joined.person.id],
	))!;

	const { device, token } = await devices.create({
		personId: joined.person.id,
		label: 'Tablet cocina',
		agentId: agent.id,
	});
	expect(token.startsWith('agd_')).toBe(true);
	expect(device.agent_id).toBe(agent.id);

	const auth = await devices.authenticate(token);
	expect(auth?.id).toBe(device.id);
	expect(auth?.person.id).toBe(joined.person.id);
	expect(auth?.person.admin).toBe(false);
	expect(auth?.agentId).toBe(agent.id);

	expect(await devices.revoke(device.id)).toBe(true);
	expect(await devices.authenticate(token)).toBeNull();
});
