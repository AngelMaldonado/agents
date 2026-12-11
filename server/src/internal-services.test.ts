import { beforeAll, expect, test } from 'bun:test';
import { localPorts } from './internal-services';
import { grantedSection } from './prompt';

test('local ports: 10000 + the port when free, never a sandbox port, none for web', () => {
	const got = localPorts([
		{ kind: 'tcp', port: 5432 },
		{ kind: 'tcp', port: 5432 },
		{ kind: 'ssh', port: 22 },
		{ kind: 'web', port: 443 },
		{ kind: 'tcp', port: 7890 }, // 17890 is the browser's forwarder
		{ kind: 'tcp', port: 60000 },
	] as const);
	expect(got.map((s) => s.local)).toEqual([15432, 15433, 10022, null, 17891, 40000]);
});

test('the prompt says how to reach each internal service', () => {
	const text = grantedSection({
		keys: [],
		mcp: [],
		internal: [
			{ name: 'nas', description: 'NAS', kind: 'web', host: 'nas.cubytest.space', port: 5001, local: null },
			{ name: 'pg-erp', description: '', kind: 'tcp', host: 'pg.cubytest.space', port: 5432, local: 15432 },
			{ name: 'builder', description: '', kind: 'ssh', host: 'builder.cubytest.space', port: 22, local: 10022 },
		],
	});
	expect(text).toContain('`nas` (NAS): https://nas.cubytest.space:5001');
	expect(text).toContain('`pg-erp`: 127.0.0.1:15432 (es pg.cubytest.space:5432');
	expect(text).toContain('`ssh builder`');
});

// Against the throwaway database (AGENTS_TEST_DATABASE_URL), like the other DB tests.
const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
let ana = 0,
	beto = 0,
	anaA = 0,
	anaB = 0,
	betoA = 0;
const tag = crypto.randomUUID().slice(0, 8);

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	assertTestDatabase(url, db.DATABASE_URL, (await db.row<{ name: string }>('select current_database() as name'))!.name);
	await db.migrate();
	const { create } = await import('./agents');
	const { settings } = await import('./settings');
	const model = settings().models[0].id;
	const person = async (n: string) =>
		(await db.row<{ id: number }>('insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id', [
			`${n}-${tag}`,
			`int-${n}-${tag}`,
			's',
		]))!.id;
	ana = await person('ana');
	beto = await person('beto');
	anaA = (await create(ana, { name: `ia-${tag}`, model })).id;
	anaB = (await create(ana, { name: `ib-${tag}`, model })).id;
	betoA = (await create(beto, { name: `ic-${tag}`, model })).id;
});

run('only a dev defines them; each agent gets only what it was granted; losing «dev» closes the door', async () => {
	const s = await import('./internal-services');
	const pg = { name: 'pg-erp', kind: 'tcp', host: 'pg.cubytest.space', port: 5432, target: '192.168.20.30' };
	await expect(s.save(ana, pg)).rejects.toThrow('desarrollador');
	await s.setDev(ana, true);
	for (const bad of [
		{ ...pg, name: 'PG ERP' },
		{ ...pg, kind: 'ftp' },
		{ ...pg, host: 'https://pg' },
		{ ...pg, port: 70000 },
		{ ...pg, target: '192.168.20.30:99999' },
	])
		await expect(s.save(ana, bad)).rejects.toThrow();
	const [made] = await s.save(ana, pg);
	await expect(s.save(ana, pg)).rejects.toThrow('Ya tienes');
	// Someone else's agent is never granted, whatever is sent.
	await s.grant(ana, made.id, [anaA, betoA]);
	expect((await s.list(ana))[0].agents).toEqual([anaA]);
	expect(await s.forRun(anaA)).toEqual([
		{ name: 'pg-erp', description: '', kind: 'tcp', host: 'pg.cubytest.space', port: 5432, local: 15432 },
	]);
	expect(await s.forProxy(anaA)).toEqual([
		{ host: 'pg.cubytest.space', port: 5432, target: '192.168.20.30', kind: 'tcp' },
	]);
	expect(await s.forRun(anaB)).toEqual([]);
	expect(await s.forProxy(betoA)).toEqual([]);
	// Beto, not dev, cannot grant Ana's service, nor touch it.
	await expect(s.grant(beto, made.id, [betoA])).rejects.toThrow();
	// The admin takes the flag away: nothing is delivered or routed, the grant stays for when it returns.
	await s.setDev(ana, false);
	expect(await s.forRun(anaA)).toEqual([]);
	expect(await s.forProxy(anaA)).toEqual([]);
	expect((await s.list(ana))[0].agents).toEqual([anaA]);
	await s.setDev(ana, true);
	expect(await s.forProxy(anaA)).toHaveLength(1);
	// Its web services' hosts may have their favicons fetched from the LAN only while their owner is dev.
	const nas = `nas-${tag}.cubytest.space`;
	await s.save(ana, { name: 'nas', kind: 'web', host: nas.toUpperCase(), port: 443 });
	expect(s.isWebHost(nas)).toBe(true);
	await s.setDev(ana, false);
	expect(s.isWebHost(nas)).toBe(false);
	await s.setDev(ana, true);
	expect((await s.remove(ana, made.id)).map((x) => x.name)).toEqual(['nas']);
	expect(await s.forProxy(anaA)).toEqual([]);
});

// ssh-keygen is only the checker here (the keys are made in JS): the release's test image (oven/bun) has no OpenSSH.
test.skipIf(!Bun.which('ssh-keygen'))(
	'an ssh key pair in OpenSSH formats: ssh-keygen derives the same public key from the private one',
	async () => {
		const { sshKeyPair } = await import('./internal-services');
		const pair = sshKeyPair('agents-ia@builder');
		expect(pair.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+ agents-ia@builder$/);
		const dir = (await import('node:fs')).mkdtempSync('/tmp/sshkey-');
		const file = `${dir}/k`;
		await Bun.write(file, pair.privateKey);
		(await import('node:fs')).chmodSync(file, 0o600);
		const out = Bun.spawnSync(['ssh-keygen', '-y', '-f', file]);
		(await import('node:fs')).rmSync(dir, { recursive: true });
		expect(out.exitCode).toBe(0);
		expect(out.stdout.toString().trim().split(' ').slice(0, 2)).toEqual(pair.publicKey.split(' ').slice(0, 2));
	},
);

run('ssh: one key per granted agent, only for that agent; the test remembers what answered', async () => {
	const s = await import('./internal-services');
	await s.setDev(ana, true);
	const [made] = (
		await s.save(ana, { name: `ssh-${tag}`, kind: 'ssh', host: 'builder.cubytest.space', user: 'deploy' })
	).filter((x) => x.name === `ssh-${tag}`);
	expect(made.port).toBe(22);
	expect(made.keys).toEqual([]);
	let [svc] = (await s.grant(ana, made.id, [anaA, anaB])).filter((x) => x.id === made.id);
	expect(svc.keys.map((k) => k.agent)).toEqual([anaA, anaB]);
	const [a, b] = svc.keys.map((k) => k.publicKey);
	expect(a).not.toBe(b);
	const run = (await s.forRun(anaA)).find((x) => x.name === `ssh-${tag}`)!;
	expect(run.user).toBe('deploy');
	expect(run.key).toStartWith('-----BEGIN OPENSSH PRIVATE KEY-----');
	// Revoked: its key goes; the other agent keeps its own.
	[svc] = (await s.grant(ana, made.id, [anaB])).filter((x) => x.id === made.id);
	expect(svc.keys.map((k) => k.publicKey)).toEqual([b]);
	// «Probar conexión»: remembered only while it still points there.
	const probe: import('./internal-services').Prober = async () => ({ ok: true, tech: 'gnubash', detail: 'SSH-2.0' });
	expect((await s.test(ana, svc, probe, svc.id)).ok).toBe(true);
	[svc] = (await s.list(ana)).filter((x) => x.id === made.id);
	expect([svc.tech, svc.check?.ok]).toEqual(['gnubash', true]);
	await s.test(ana, { ...svc, port: 2222 }, probe, svc.id);
	await s.save(ana, { ...svc, port: 2222 }, svc.id);
	[svc] = (await s.list(ana)).filter((x) => x.id === made.id);
	expect([svc.tech, svc.check]).toEqual([null, null]);
	// Not dev: no test either.
	await expect(s.test(beto, svc, probe)).rejects.toThrow('desarrollador');
	await s.remove(ana, made.id);
});

test('its logo: what the test recognized, else the port of a never tested tcp one, else none', async () => {
	const { techOf } = await import('./internal-services');
	expect(techOf({ tech: null, kind: 'tcp', port: 5432, check: null })).toBe('postgresql');
	expect(techOf({ tech: 'mqtt', kind: 'tcp', port: 5432, check: null })).toBe('mqtt');
	expect(techOf({ tech: null, kind: 'tcp', port: 5432, check: { ok: false, detail: '', at: '' } })).toBeNull();
	expect(techOf({ tech: null, kind: 'ssh', port: 22, check: null })).toBeNull();
});
