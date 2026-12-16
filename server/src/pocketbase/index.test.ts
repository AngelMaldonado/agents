import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { buildTar } from './bundle';
import type { PocketBaseHost } from './provider';
import { slugifyAgentName } from '../../../shared/pocketbase';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const runDb = url ? test : test.skip;
const tmp = mkdtempSync(join(tmpdir(), 'agents-pb-test-'));
process.env.AGENTS_DATA = tmp;
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 9).toString('base64');

const db = url ? await import('../db') : null;
const pbMod = url ? await import('./index') : null;

const u8 = (s: string) => new TextEncoder().encode(s);
const makeBundle = (files: Record<string, string>) =>
	new Uint8Array(gzipSync(buildTar(Object.entries(files).map(([path, body]) => ({ path, data: u8(body) })))));

type FakeState = {
	stageShouldFail: boolean;
	healthShouldFailOnRelease: number | null;
	activeReleaseByAgent: Map<number, number | null>;
	restoredCount: number;
	stoppedCount: number;
	volumesWritten: string[];
};

function createFakeHost(state: FakeState): PocketBaseHost {
	return {
		async upsertSuperuser() {},
		async ensureRunning(spec) {
			state.activeReleaseByAgent.set(spec.agentId, spec.releaseVersion);
			return {
				containerId: `fake-pb-${spec.agentId}-${spec.releaseVersion ?? 0}`,
				internalUrl: `http://fake-pb-${spec.agentId}:8090`,
				devPort: spec.devPort ?? 18090,
			};
		},
		async stop(agentId) {
			state.stoppedCount++;
			state.activeReleaseByAgent.delete(agentId);
		},
		async logs() {
			return 'pocketbase booted ok\n';
		},
		async health(internalUrl) {
			const m = /fake-pb-(\d+)/.exec(internalUrl);
			const agentId = m ? Number(m[1]) : 0;
			const ver = state.activeReleaseByAgent.get(agentId) ?? null;
			if (state.healthShouldFailOnRelease !== null && ver === state.healthShouldFailOnRelease) {
				return { ok: false, status: 500, detail: 'simulated crash' };
			}
			return { ok: true, status: 200 };
		},
		internalUrl(agentId) {
			return `http://fake-pb-${agentId}:8090`;
		},
		sandboxEndpoint(_agentId, publicHost) {
			return {
				publicUrl: `https://${publicHost}`,
				sandboxUrl: `https://${publicHost}`,
				sandboxHost: publicHost,
				sandboxPort: 443,
				proxyTarget: null,
			};
		},
		async writeReleaseVolume(volumeName) {
			state.volumesWritten.push(volumeName);
		},
		async removeVolume() {},
		async createBackup() {
			return { archive: u8('fake-pb-data-zip'), format: 'zip' };
		},
		async restoreBackup() {
			state.restoredCount++;
		},
		async stageTest() {
			if (state.stageShouldFail) {
				return { ok: false, log: 'SyntaxError in pb_hooks/bad.pb.js', error: 'Staging failed' };
			}
			return { ok: true, log: '[stage] ok\n' };
		},
		async list() {
			return [];
		},
		async stats() {
			return null;
		},
		async cleanStagingOrphans() {
			return 0;
		},
	};
}

const fakeState: FakeState = {
	stageShouldFail: false,
	healthShouldFailOnRelease: null,
	activeReleaseByAgent: new Map(),
	restoredCount: 0,
	stoppedCount: 0,
	volumesWritten: [],
};

let personId = 0;
let agentId = 0;

beforeAll(async () => {
	if (!db || !url || !pbMod) return;
	const { assertTestDatabase } = await import('../test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	assertTestDatabase(url, db.DATABASE_URL, (await db.row<{ name: string }>('select current_database() as name'))!.name);
	await db.migrate();
	pbMod.pbEngine.host = createFakeHost(fakeState);
	pbMod.pbEngine.healthTimeoutMs = 200;
	pbMod.pbEngine.healthIntervalMs = 20;

	const p = (await db.row<{ id: number }>(
		`insert into people (name, key, avatar_seed) values ('PB Owner', $1, 'seed') returning id`,
		[`pb-owner-${Date.now()}`],
	))!;
	personId = p.id;
	const a = (await db.row<{ id: number }>(
		`insert into agents (person_id, name, role, model, seed, state_ref)
		 values ($1, 'Chefsito Test', 'Cocina', 'openai/gpt-6-sol', 'seed', 'vol-pb-test') returning id`,
		[personId],
	))!;
	agentId = a.id;
});

afterAll(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe('pocketbase shared helpers', () => {
	test('slugifyAgentName normalizes accents and enforces DNS label rules', () => {
		expect(slugifyAgentName('Chefsito Cocina!', 28)).toBe('chefsito-cocina');
		expect(slugifyAgentName('Óscar', 3)).toBe('oscar');
		expect(slugifyAgentName('!!', 42)).toBe('agent-42');
	});
});

describe('pocketbase service lifecycle (db)', () => {
	runDb(
		'enable -> publish v1 -> failed stage v2 keeps v1 -> auto-rollback v3 -> code/schema rollback -> retire',
		async () => {
			if (!pbMod) return;
			const slug = `chefsito-t-${agentId}`;

			// 1. Enable instance
			const enabled = await pbMod.enable(agentId, { slug });
			expect(enabled.enabled).toBe(true);
			expect(enabled.instance?.status).toBe('running');
			expect(enabled.instance?.slug).toBe(slug);
			expect(enabled.instance?.device_id).toBeTruthy();

			// 2. Publish v1 (with migration + hook)
			const rel1 = await pbMod.publish({
				agentId,
				actor: 'agent',
				bundle: makeBundle({
					'pb_hooks/main.pb.js': 'routerAdd("GET", "/api/ping", (e) => e.json(200, { ok: true }))',
					'pb_migrations/100_init.js': 'migrate(() => {}, () => {})',
				}),
				summary: 'Initial kitchen API',
				callbackPath: '/api/agents/callback',
			});
			expect(rel1.status).toBe('active');
			expect(rel1.version).toBe(1);
			expect(rel1.has_migrations).toBe(true);
			expect(rel1.pre_backup_id).toBeTruthy();

			const vAfter1 = await pbMod.view(agentId);
			expect(vAfter1.instance?.active_version).toBe(1);
			expect(vAfter1.instance?.callback_path).toBe('/api/agents/callback');

			// 3. Publish broken v2 (staging fails -> live stays on v1)
			fakeState.stageShouldFail = true;
			const rel2 = await pbMod.publish({
				agentId,
				actor: 'agent',
				bundle: makeBundle({ 'pb_hooks/bad.pb.js': 'syntax {{{' }),
				summary: 'Broken hook',
			});
			fakeState.stageShouldFail = false;
			expect(rel2.status).toBe('failed');
			expect(rel2.staging_log).toContain('SyntaxError');
			expect((await pbMod.view(agentId)).instance?.active_version).toBe(1);

			// 4. Publish v3 where live healthcheck fails -> auto-rollback to v1 + restores pre-deploy backup
			fakeState.healthShouldFailOnRelease = 3;
			const restoresBefore = fakeState.restoredCount;
			const rel3 = await pbMod.publish({
				agentId,
				actor: 'agent',
				bundle: makeBundle({
					'pb_hooks/main.pb.js': 'routerAdd("GET", "/api/ping", (e) => e.json(200, { ok: true }))',
					'pb_migrations/100_init.js': 'migrate(() => {}, () => {})',
					'pb_migrations/200_extra.js': 'migrate(() => {}, () => {})',
				}),
				summary: 'Unhealthy live release',
			});
			fakeState.healthShouldFailOnRelease = null;
			expect(rel3.status).toBe('rolled_back');
			expect(fakeState.restoredCount).toBe(restoresBefore + 1);
			expect((await pbMod.view(agentId)).instance?.active_version).toBe(1);

			// 5. Publish v4 (same migration, updated hook) -> code-only rollback to v1 succeeds
			const rel4 = await pbMod.publish({
				agentId,
				actor: 'agent',
				bundle: makeBundle({
					'pb_hooks/main.pb.js': 'routerAdd("GET", "/api/ping", (e) => e.json(200, { v: 4 }))',
					'pb_migrations/100_init.js': 'migrate(() => {}, () => {})',
				}),
				summary: 'Hook-only update',
			});
			expect(rel4.status).toBe('active');
			expect(rel4.has_migrations).toBe(false);
			const rolledBack = await pbMod.rollback(agentId, 1, { actor: 'agent' });
			expect(rolledBack.instance?.active_version).toBe(1);

			// 6. Env var validation rejects reserved prefixes and stores custom secrets
			await expect(pbMod.setEnv(agentId, 'AGENTS_SECRET', 'bad')).rejects.toThrow(/reservada/);
			const withEnv = await pbMod.setEnv(agentId, 'CUBY_WORK_KEY', 'secret-value');
			expect(withEnv.env.map((e) => e.name)).toContain('CUBY_WORK_KEY');

			// 7. Retire stops PB and revokes device token
			await pbMod.onAgentRetired(agentId);
			const retired = await pbMod.view(agentId);
			expect(retired.instance?.status).toBe('stopped');
			expect(retired.instance?.device_id).toBeNull();
		},
	);
});
