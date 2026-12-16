// Core control-plane service for per-agent managed PocketBase instances.
// Owns provisioning, versioned releases (backup -> isolated stage -> cutover -> auto-rollback),
// manual backups/restores, sealed env vars, sandbox service auth, and lifecycle reconciliation.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DBOS } from '@dbos-inc/dbos-sdk';
import {
	PB_CALLBACK_PATH_RE,
	PB_SLUG_RE,
	slugifyAgentName,
	type PocketBaseBackup,
	type PocketBaseDelivery,
	type PocketBaseEnvKey,
	type PocketBaseRelease,
	type PocketBaseRequestView,
	type PocketBaseView,
} from '../../../shared/pocketbase';
import { open, seal } from '../crypto';
import { DATA_DIR, exec, row, rows, tx } from '../db';
import { launched as dbosLaunched } from '../dbos';
import * as devices from '../devices';
import { runIdentity } from '../self-maintenance';
import { migrationsDiffer, validateAndNormalizeBundle } from './bundle';
import { DockerPocketBaseHost, pbDefaultImage, pbDomainTemplate, pbInstance, pbPublicHost } from './docker-host';
import type { PocketBaseHost } from './provider';

/** Swappable host engine and timeouts for unit tests (same pattern as agent-bundle.ts). */
export const pbEngine: { host: PocketBaseHost; healthTimeoutMs: number; healthIntervalMs: number } = {
	host: new DockerPocketBaseHost(),
	healthTimeoutMs: 15_000,
	healthIntervalMs: 400,
};

const MAX_BACKUPS_KEPT = 10;
const MAX_RELEASE_VOLUMES_KEPT = 3;
const ENV_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const RESERVED_ENV = new Set(['PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'TZ', 'TERM']);
const RESERVED_ENV_PREFIX = ['AGENTS_', 'PB_', 'LD_'];

type PbRow = {
	agent_id: number;
	slug: string;
	status: 'provisioning' | 'running' | 'stopped' | 'error';
	pb_image: string;
	container_id: string | null;
	data_volume: string;
	active_release_id: number | null;
	superuser_email: string;
	superuser_password_enc: string;
	device_id: number | null;
	device_token_enc: string | null;
	callback_path: string | null;
	callback_secret_enc: string;
	dev_port: number | null;
	last_error: string | null;
	last_health_at: number | null;
	created_at: number;
	updated_at: number;
};

type ReleaseRow = PocketBaseRelease & {
	agent_id: number;
	bundle_path: string;
	volume_name: string | null;
};

type BackupRow = PocketBaseBackup & {
	agent_id: number;
	file_path: string;
};

function memoryBytes() {
	const mb = Number(process.env.AGENTS_PB_MEMORY_MB ?? '256');
	return (Number.isFinite(mb) && mb >= 64 ? mb : 256) * 1024 * 1024;
}

function cpus() {
	const n = Number(process.env.AGENTS_PB_CPUS ?? '0.5');
	return Number.isFinite(n) && n >= 0.1 ? n : 0.5;
}

function pbDataDir(agentId: number, sub: 'releases' | 'backups') {
	const dir = join(DATA_DIR, 'pocketbase', String(agentId), sub);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function absDataPath(rel: string) {
	return join(DATA_DIR, 'pocketbase', rel);
}

function agentsApiUrlForContainer() {
	return (process.env.AGENTS_SANDBOX_SERVER_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
}

function sha256Hex(buf: Uint8Array) {
	return createHash('sha256').update(buf).digest('hex');
}

function checkEnvName(raw: unknown) {
	const name = String(raw ?? '')
		.trim()
		.toUpperCase();
	if (!ENV_NAME.test(name)) {
		throw new Error('El nombre va en mayúsculas, con letras, números y _ (por ejemplo CUBY_WORK_KEY).');
	}
	if (RESERVED_ENV.has(name) || RESERVED_ENV_PREFIX.some((p) => name.startsWith(p))) {
		throw new Error(`${name} está reservada por la plataforma; usa otro nombre.`);
	}
	return name;
}

function checkCallbackPath(raw: unknown): string | null {
	if (raw === undefined || raw === null) return null;
	const s = String(raw).trim();
	if (!s) return null;
	if (!PB_CALLBACK_PATH_RE.test(s)) {
		throw new Error('La ruta de callback debe empezar con / (por ejemplo /api/agents/callback).');
	}
	return s;
}

async function getRow(agentId: number) {
	return row<PbRow>('select * from agent_pocketbases where agent_id = $1', [agentId]);
}

async function getRelease(agentId: number, releaseId: number) {
	return row<ReleaseRow>('select * from agent_pb_releases where agent_id = $1 and id = $2', [agentId, releaseId]);
}

async function envMap(agentId: number, pb: PbRow): Promise<Record<string, string>> {
	const custom = await rows<{ name: string; value_enc: string }>(
		'select name, value_enc from agent_pb_env where agent_id = $1 order by name',
		[agentId],
	);
	const out: Record<string, string> = {};
	for (const c of custom) out[c.name] = open(c.value_enc);
	// Platform callback variables always win over user env vars.
	out.AGENTS_API_URL = agentsApiUrlForContainer();
	out.AGENTS_AGENT_ID = String(agentId);
	if (pb.device_token_enc) out.AGENTS_DEVICE_TOKEN = open(pb.device_token_enc);
	out.AGENTS_CALLBACK_SECRET = open(pb.callback_secret_enc);
	out.AGENTS_PB_PUBLIC_URL = pbEngine.host.sandboxEndpoint(agentId, pbPublicHost(pb.slug), pb.dev_port).publicUrl;
	return out;
}

async function waitHealthy(internalUrl: string, timeoutMs = pbEngine.healthTimeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let last = { ok: false, detail: 'sin respuesta' as string | undefined };
	while (Date.now() < deadline) {
		const h = await pbEngine.host.health(internalUrl, 2500);
		if (h.ok) return h;
		last = { ok: false, detail: h.detail ?? (h.status ? `HTTP ${h.status}` : 'sin respuesta') };
		await new Promise((r) => setTimeout(r, pbEngine.healthIntervalMs));
	}
	return last;
}

async function startWithRelease(pb: PbRow, release: ReleaseRow | null) {
	const publicHost = pbPublicHost(pb.slug);
	const env = await envMap(pb.agent_id, pb);
	const started = await pbEngine.host.ensureRunning({
		agentId: pb.agent_id,
		slug: pb.slug,
		publicHost,
		image: pb.pb_image,
		dataVolume: pb.data_volume,
		releaseVolume: release?.volume_name ?? null,
		releaseVersion: release?.version ?? null,
		env,
		memoryBytes: memoryBytes(),
		cpus: cpus(),
		devPort: pb.dev_port,
	});
	await exec(
		`update agent_pocketbases set container_id = $2, dev_port = coalesce($3, dev_port), updated_at = now() where agent_id = $1`,
		[pb.agent_id, started.containerId, started.devPort],
	);
	return started;
}

async function saveBackupFile(
	agentId: number,
	reason: 'pre_deploy' | 'manual' | 'pre_restore',
	releaseId: number | null,
	archive: Uint8Array,
	format: 'zip' | 'tar',
): Promise<BackupRow> {
	const dir = pbDataDir(agentId, 'backups');
	const fileName = `${Date.now()}-${reason}-${randomBytes(4).toString('hex')}.${format}`;
	const relPath = join(String(agentId), 'backups', fileName);
	writeFileSync(join(dir, fileName), archive);
	const inserted = (await row<BackupRow>(
		`insert into agent_pb_backups (agent_id, release_id, reason, file_path, size_bytes, sha256)
		 values ($1, $2, $3, $4, $5, $6)
		 returning *`,
		[agentId, releaseId, reason, relPath, archive.byteLength, sha256Hex(archive)],
	))!;
	await pruneBackups(agentId);
	return inserted;
}

async function pruneBackups(agentId: number) {
	const old = await rows<{ id: number; file_path: string }>(
		`select id, file_path from agent_pb_backups where agent_id = $1 order by id desc offset $2`,
		[agentId, MAX_BACKUPS_KEPT],
	);
	for (const b of old) {
		rmSync(absDataPath(b.file_path), { force: true });
		await exec('delete from agent_pb_backups where id = $1', [b.id]);
	}
}

async function pruneReleaseVolumes(agentId: number, activeReleaseId: number | null) {
	const all = await rows<{ id: number; volume_name: string | null }>(
		`select id, volume_name from agent_pb_releases
		 where agent_id = $1 and volume_name is not null and status in ('active', 'superseded')
		 order by id desc`,
		[agentId],
	);
	const keep = new Set(all.slice(0, MAX_RELEASE_VOLUMES_KEPT).map((r) => r.id));
	if (activeReleaseId) keep.add(activeReleaseId);
	for (const r of all) {
		if (keep.has(r.id) || !r.volume_name) continue;
		await pbEngine.host.removeVolume(r.volume_name).catch(() => {});
		await exec('update agent_pb_releases set volume_name = null where id = $1', [r.id]);
	}
}

async function captureBackup(pb: PbRow, reason: 'pre_deploy' | 'manual' | 'pre_restore', releaseId: number | null) {
	const internalUrl = pbEngine.host.internalUrl(pb.agent_id, pb.dev_port);
	const healthy = pb.status === 'running' ? (await pbEngine.host.health(internalUrl, 2500)).ok : false;
	const { archive, format } = await pbEngine.host.createBackup({
		agentId: pb.agent_id,
		internalUrl,
		dataVolume: pb.data_volume,
		image: pb.pb_image,
		running: healthy,
		superuserEmail: pb.superuser_email,
		superuserPassword: open(pb.superuser_password_enc),
	});
	const saved = await saveBackupFile(pb.agent_id, reason, releaseId, archive, format);
	return { saved, archive, format };
}

async function readBackupArchive(b: BackupRow): Promise<{ archive: Uint8Array; format: 'zip' | 'tar' }> {
	const full = absDataPath(b.file_path);
	if (!existsSync(full)) throw new Error('El archivo del respaldo ya no existe en disco.');
	const archive = new Uint8Array(readFileSync(full));
	const format: 'zip' | 'tar' = b.file_path.endsWith('.tar') ? 'tar' : 'zip';
	return { archive, format };
}

function redactSecrets(text: string, secrets: string[]) {
	let out = text;
	for (const s of secrets) {
		if (s && s.length >= 6) out = out.split(s).join('[REDACTED]');
	}
	return out;
}

// ---------- public view & lifecycle ----------

export async function view(agentId: number): Promise<PocketBaseView> {
	const agent = await row<{ id: number; name: string }>(
		'select id, name from agents where id = $1 and deleted_at is null',
		[agentId],
	);
	if (!agent) throw new Error('Agente no encontrado.');
	const pb = await getRow(agentId);
	const suggestedSlug = slugifyAgentName(agent.name, agent.id);
	if (!pb) {
		return {
			enabled: false,
			domainTemplate: pbDomainTemplate(),
			suggestedSlug,
			instance: null,
			releases: [],
			backups: [],
			env: [],
			deliveries: [],
		};
	}

	const [releases, backups, env, deliveries, activeRel] = await Promise.all([
		rows<PocketBaseRelease>(
			`select id, version, status, sha256, summary, files_manifest, has_migrations, migration_names,
			        callback_path, actor, run_id, pre_backup_id, staging_log, error, created_at, activated_at
			 from agent_pb_releases where agent_id = $1 order by version desc limit 30`,
			[agentId],
		),
		rows<PocketBaseBackup>(
			`select id, release_id, reason, size_bytes, sha256, created_at
			 from agent_pb_backups where agent_id = $1 order by id desc limit 20`,
			[agentId],
		),
		rows<PocketBaseEnvKey>('select name, updated_at from agent_pb_env where agent_id = $1 order by name', [agentId]),
		rows<PocketBaseDelivery>(
			`select id, run_id, event, url, status, attempts, last_code, last_error, next_at, created_at, delivered_at
			 from webhook_deliveries where agent_id = $1 and target = 'pocketbase' order by id desc limit 30`,
			[agentId],
		),
		pb.active_release_id
			? row<{ version: number }>('select version from agent_pb_releases where id = $1', [pb.active_release_id])
			: Promise.resolve(null),
	]);

	const endpoint = pbEngine.host.sandboxEndpoint(agentId, pbPublicHost(pb.slug), pb.dev_port);
	return {
		enabled: true,
		domainTemplate: pbDomainTemplate(),
		suggestedSlug,
		instance: {
			agent_id: pb.agent_id,
			slug: pb.slug,
			status: pb.status,
			publicUrl: endpoint.publicUrl,
			adminUrl: `${endpoint.publicUrl}/_/`,
			pb_image: pb.pb_image,
			active_release_id: pb.active_release_id,
			active_version: activeRel?.version ?? null,
			superuser_email: pb.superuser_email,
			device_id: pb.device_id,
			callback_path: pb.callback_path,
			last_error: pb.last_error,
			last_health_at: pb.last_health_at,
			created_at: pb.created_at,
			updated_at: pb.updated_at,
		},
		releases,
		backups,
		env,
		deliveries,
	};
}

export async function enable(agentId: number, input: { slug?: string } = {}): Promise<PocketBaseView> {
	const existing = await getRow(agentId);
	if (existing) throw new Error('Este agente ya tiene una instancia de PocketBase.');

	const agent = await row<{ id: number; person_id: number; name: string }>(
		'select id, person_id, name from agents where id = $1 and deleted_at is null',
		[agentId],
	);
	if (!agent) throw new Error('Agente no encontrado.');

	let slug = (input.slug ?? slugifyAgentName(agent.name, agent.id)).trim().toLowerCase();
	if (!PB_SLUG_RE.test(slug)) {
		throw new Error('El subdominio debe tener de 3 a 40 caracteres: letras minúsculas, números y guiones.');
	}
	const taken = await row<{ agent_id: number }>('select agent_id from agent_pocketbases where slug = $1', [slug]);
	if (taken) {
		if (input.slug) throw new Error(`El subdominio «${slug}» ya está en uso por otro agente.`);
		slug = `${slug.slice(0, 32)}-${agent.id}`;
	}

	const inst = pbInstance();
	const image = pbDefaultImage();
	const dataVolume = `agents-${inst}-pb-data-${agent.id}`;
	const superuserEmail = `admin@${slug}.pb.local`;
	const superuserPassword = `pb_${randomBytes(18).toString('base64url')}`;
	const callbackSecret = `pbcb_${randomBytes(24).toString('base64url')}`;

	// Auto-provision an agent-scoped device token so pb_hooks can message/cancel runs natively.
	const dev = await devices.create({
		personId: agent.person_id,
		agentId: agent.id,
		label: `PocketBase (${slug})`,
	});

	await exec(
		`insert into agent_pocketbases
		 (agent_id, slug, status, pb_image, data_volume, superuser_email, superuser_password_enc, device_id, device_token_enc, callback_secret_enc)
		 values ($1, $2, 'provisioning', $3, $4, $5, $6, $7, $8, $9)`,
		[
			agent.id,
			slug,
			image,
			dataVolume,
			superuserEmail,
			seal(superuserPassword),
			dev.device.id,
			seal(dev.token),
			seal(callbackSecret),
		],
	);

	try {
		await pbEngine.host.upsertSuperuser({
			agentId: agent.id,
			image,
			dataVolume,
			email: superuserEmail,
			password: superuserPassword,
		});
		const pb = (await getRow(agent.id))!;
		const started = await startWithRelease(pb, null);
		const health = await waitHealthy(started.internalUrl);
		if (!health.ok) {
			await exec(
				`update agent_pocketbases set status = 'error', last_error = $2, updated_at = now() where agent_id = $1`,
				[agent.id, `PocketBase no respondió /api/health: ${health.detail ?? 'timeout'}`],
			);
		} else {
			await exec(
				`update agent_pocketbases set status = 'running', last_error = null, last_health_at = now(), updated_at = now() where agent_id = $1`,
				[agent.id],
			);
		}
	} catch (err) {
		await exec(
			`update agent_pocketbases set status = 'error', last_error = $2, updated_at = now() where agent_id = $1`,
			[agent.id, (err as Error).message.slice(0, 1000)],
		);
		throw err;
	}

	return view(agent.id);
}

export async function start(agentId: number) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const rel = pb.active_release_id ? await getRelease(agentId, pb.active_release_id) : null;
	const started = await startWithRelease(pb, rel);
	const health = await waitHealthy(started.internalUrl, 15_000);
	if (!health.ok) {
		await exec(
			`update agent_pocketbases set status = 'error', last_error = $2, updated_at = now() where agent_id = $1`,
			[agentId, `PocketBase no respondió /api/health: ${health.detail ?? 'timeout'}`],
		);
		throw new Error(`PocketBase no respondió al iniciar: ${health.detail ?? 'timeout'}`);
	}
	await exec(
		`update agent_pocketbases set status = 'running', last_error = null, last_health_at = now(), updated_at = now() where agent_id = $1`,
		[agentId],
	);
	return view(agentId);
}

export async function stop(agentId: number) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	await pbEngine.host.stop(agentId);
	await exec(
		`update agent_pocketbases set status = 'stopped', container_id = null, updated_at = now() where agent_id = $1`,
		[agentId],
	);
	return view(agentId);
}

export async function restart(agentId: number) {
	return start(agentId);
}

export async function logs(agentId: number, tail = 200) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const raw = await pbEngine.host.logs(agentId, Math.max(10, Math.min(tail, 1000)));
	const env = await envMap(agentId, pb);
	const sensitive = [
		open(pb.superuser_password_enc),
		open(pb.callback_secret_enc),
		...(pb.device_token_enc ? [open(pb.device_token_enc)] : []),
		...Object.entries(env)
			.filter(([k]) => !['AGENTS_API_URL', 'AGENTS_AGENT_ID', 'AGENTS_PB_PUBLIC_URL'].includes(k))
			.map(([, v]) => v),
	];
	return redactSecrets(raw, sensitive);
}

export async function credentials(agentId: number) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	return {
		email: pb.superuser_email,
		password: open(pb.superuser_password_enc),
	};
}

export async function rotateSuperuserPassword(agentId: number) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const wasRunning = pb.status === 'running';
	const newPassword = `pb_${randomBytes(18).toString('base64url')}`;
	if (wasRunning) await pbEngine.host.stop(agentId);
	await pbEngine.host.upsertSuperuser({
		agentId,
		image: pb.pb_image,
		dataVolume: pb.data_volume,
		email: pb.superuser_email,
		password: newPassword,
	});
	await exec('update agent_pocketbases set superuser_password_enc = $2, updated_at = now() where agent_id = $1', [
		agentId,
		seal(newPassword),
	]);
	if (wasRunning) await start(agentId);
	return { email: pb.superuser_email, password: newPassword };
}

export async function rotateDeviceToken(agentId: number) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const agent = await row<{ person_id: number }>('select person_id from agents where id = $1', [agentId]);
	if (!agent) throw new Error('Agente no encontrado.');
	const oldDeviceId = pb.device_id;
	const created = await devices.create({
		personId: agent.person_id,
		agentId,
		label: `PocketBase (${pb.slug})`,
	});
	await exec(
		'update agent_pocketbases set device_id = $2, device_token_enc = $3, updated_at = now() where agent_id = $1',
		[agentId, created.device.id, seal(created.token)],
	);
	if (oldDeviceId) await devices.revoke(oldDeviceId).catch(() => {});
	if (pb.status === 'running') await start(agentId);
	return view(agentId);
}

export async function setCallbackPath(agentId: number, rawPath: unknown) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const path = checkCallbackPath(rawPath);
	await exec('update agent_pocketbases set callback_path = $2, updated_at = now() where agent_id = $1', [
		agentId,
		path,
	]);
	return view(agentId);
}

export async function setEnv(agentId: number, rawName: unknown, rawValue: unknown) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const name = checkEnvName(rawName);
	const value = String(rawValue ?? '');
	if (!value || value.length > 8000) throw new Error('El valor va de 1 a 8000 caracteres.');
	const count = (await row<{ n: number }>(
		'select count(*)::int as n from agent_pb_env where agent_id = $1 and name <> $2',
		[agentId, name],
	))!.n;
	if (count >= 40) throw new Error('Hasta 40 variables por instancia de PocketBase.');
	await exec(
		`insert into agent_pb_env (agent_id, name, value_enc) values ($1, $2, $3)
		 on conflict (agent_id, name) do update set value_enc = excluded.value_enc, updated_at = now()`,
		[agentId, name, seal(value)],
	);
	if (pb.status === 'running') await start(agentId);
	return view(agentId);
}

export async function deleteEnv(agentId: number, rawName: string) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	await exec('delete from agent_pb_env where agent_id = $1 and name = $2', [agentId, rawName]);
	if (pb.status === 'running') await start(agentId);
	return view(agentId);
}

export async function createManualBackup(agentId: number) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const { saved } = await captureBackup(pb, 'manual', pb.active_release_id);
	return saved;
}

export async function backupFile(agentId: number, backupId: number) {
	const b = await row<BackupRow>('select * from agent_pb_backups where agent_id = $1 and id = $2', [agentId, backupId]);
	if (!b) throw new Error('Respaldo no encontrado.');
	const { archive, format } = await readBackupArchive(b);
	return {
		archive,
		filename: `pb-agent-${agentId}-backup-${b.id}.${format}`,
		mime: format === 'zip' ? 'application/zip' : 'application/x-tar',
	};
}

// ---------- versioned publish pipeline (DBOS durable workflow) ----------

async function executeDeploy(releaseId: number): Promise<ReleaseRow> {
	const rel = await row<ReleaseRow>('select * from agent_pb_releases where id = $1', [releaseId]);
	if (!rel) throw new Error('Release no encontrado.');
	const pb = (await getRow(rel.agent_id))!;
	const prevRelease = pb.active_release_id ? await getRelease(rel.agent_id, pb.active_release_id) : null;
	const inst = pbInstance();
	const releaseVol = `agents-${inst}-pb-rel-${rel.agent_id}-v${rel.version}`;

	// Step 1: consistent pre-deploy backup of pb_data
	const runStep = async <T>(name: string, fn: () => Promise<T>): Promise<T> =>
		dbosLaunched ? DBOS.runStep(fn, { name }) : fn();

	const backupMeta = await runStep('backup', async () => {
		const { saved } = await captureBackup(pb, 'pre_deploy', rel.id);
		await exec("update agent_pb_releases set pre_backup_id = $2, status = 'testing' where id = $1", [rel.id, saved.id]);
		return saved;
	});

	// Step 2: unpack candidate bundle to immutable volume & run isolated staging dry-run on backup copy
	const stage = await runStep('stage', async () => {
		const rawBundle = new Uint8Array(readFileSync(absDataPath(rel.bundle_path)));
		const normalized = validateAndNormalizeBundle(rawBundle);
		await pbEngine.host.writeReleaseVolume(releaseVol, pb.pb_image, normalized.tar, {
			'agents.pb.instance': inst,
			'agents.pb.agent': String(rel.agent_id),
			'agents.pb.release': String(rel.version),
		});
		await exec('update agent_pb_releases set volume_name = $2 where id = $1', [rel.id, releaseVol]);

		const backup = await readBackupArchive(backupMeta);
		const stageEnv = await envMap(rel.agent_id, pb);
		// Disable callback URLs during staging so nothing leaves the container.
		stageEnv.AGENTS_API_URL = 'http://127.0.0.1:0';
		return pbEngine.host.stageTest({
			agentId: rel.agent_id,
			version: rel.version,
			image: pb.pb_image,
			releaseVolume: releaseVol,
			backupArchive: backup.archive,
			backupFormat: backup.format,
			env: stageEnv,
		});
	});

	if (!stage.ok) {
		await runStep('stage-failed', async () => {
			await pbEngine.host.removeVolume(releaseVol).catch(() => {});
			await exec(
				`update agent_pb_releases set status = 'failed', volume_name = null, staging_log = $2, error = $3 where id = $1`,
				[rel.id, stage.log.slice(-32_000), (stage.error ?? 'Falló la prueba en staging.').slice(0, 1000)],
			);
		});
		return (await getRelease(rel.agent_id, rel.id))!;
	}

	// Step 3: cutover live container & verify /api/health (auto-rollback if unhealthy)
	await runStep('activate', async () => {
		await exec("update agent_pb_releases set status = 'deploying', staging_log = $2 where id = $1", [
			rel.id,
			stage.log.slice(-32_000),
		]);
		const freshPb = (await getRow(rel.agent_id))!;
		const freshRel = (await getRelease(rel.agent_id, rel.id))!;
		const started = await startWithRelease(freshPb, freshRel);
		const health = await waitHealthy(started.internalUrl);

		if (health.ok) {
			await tx(async (c) => {
				if (prevRelease) {
					await exec(
						"update agent_pb_releases set status = 'superseded' where id = $1 and status = 'active'",
						[prevRelease.id],
						c,
					);
				}
				await exec(
					"update agent_pb_releases set status = 'active', activated_at = now(), error = null where id = $1",
					[rel.id],
					c,
				);
				await exec(
					`update agent_pocketbases
					 set active_release_id = $2,
					     status = 'running',
					     callback_path = coalesce($3, callback_path),
					     last_error = null,
					     last_health_at = now(),
					     updated_at = now()
					 where agent_id = $1`,
					[rel.agent_id, rel.id, rel.callback_path],
					c,
				);
			});
			await pruneReleaseVolumes(rel.agent_id, rel.id);
			return;
		}

		// Live cutover failed healthcheck: capture logs and auto-rollback.
		const liveLogs = await pbEngine.host.logs(rel.agent_id, 150).catch(() => '');
		const errMsg = `El contenedor en vivo no respondió /api/health (${health.detail ?? 'timeout'}); se revirtió automáticamente.`;
		await pbEngine.host.stop(rel.agent_id);
		if (rel.has_migrations) {
			const backup = await readBackupArchive(backupMeta);
			await pbEngine.host.restoreBackup({
				agentId: rel.agent_id,
				dataVolume: freshPb.data_volume,
				image: freshPb.pb_image,
				archive: backup.archive,
				format: backup.format,
				labels: { 'agents.pb.instance': inst, 'agents.pb.agent': String(rel.agent_id), 'agents.pb.kind': 'data' },
			});
		}
		const prevStarted = await startWithRelease(freshPb, prevRelease);
		const prevHealth = await waitHealthy(prevStarted.internalUrl);
		await exec(`update agent_pb_releases set status = 'rolled_back', staging_log = $2, error = $3 where id = $1`, [
			rel.id,
			`${stage.log}\n--- live logs ---\n${liveLogs}`.slice(-32_000),
			errMsg,
		]);
		await exec(`update agent_pocketbases set status = $2, last_error = $3, updated_at = now() where agent_id = $1`, [
			rel.agent_id,
			prevHealth.ok ? 'running' : 'error',
			prevHealth.ok ? null : errMsg,
		]);
	});

	return (await getRelease(rel.agent_id, rel.id))!;
}

const pbDeployWorkflow = DBOS.registerWorkflow(executeDeploy, { name: 'pbDeployV1' });

export async function publish(input: {
	agentId: number;
	actor: 'agent' | 'owner';
	runId?: number | null;
	bundle: Uint8Array;
	summary?: string;
	callbackPath?: string | null;
}): Promise<ReleaseRow> {
	const pb = await getRow(input.agentId);
	if (!pb) throw new Error('Este agente no tiene una instancia de PocketBase habilitada.');

	const normalized = validateAndNormalizeBundle(input.bundle);
	const callbackPath = input.callbackPath !== undefined ? checkCallbackPath(input.callbackPath) : null;
	const summary = String(input.summary ?? '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 300);

	const activeRel = pb.active_release_id ? await getRelease(input.agentId, pb.active_release_id) : null;
	const hasMigrations = migrationsDiffer(activeRel?.migration_names ?? [], normalized.migrationNames);

	const created = await tx(async (c) => {
		const nextVer =
			(
				await row<{ v: number }>(
					'select coalesce(max(version), 0)::int + 1 as v from agent_pb_releases where agent_id = $1',
					[input.agentId],
					c,
				)
			)?.v ?? 1;
		const relDir = pbDataDir(input.agentId, 'releases');
		const fileName = `v${nextVer}-${normalized.sha256.slice(0, 12)}.tar.gz`;
		const relPath = join(String(input.agentId), 'releases', fileName);
		writeFileSync(join(relDir, fileName), normalized.tarGz);

		try {
			return (await row<ReleaseRow>(
				`insert into agent_pb_releases
				 (agent_id, version, status, sha256, bundle_path, summary, files_manifest, has_migrations, migration_names, callback_path, actor, run_id)
				 values ($1, $2, 'validating', $3, $4, $5, $6, $7, $8, $9, $10, $11)
				 returning *`,
				[
					input.agentId,
					nextVer,
					normalized.sha256,
					relPath,
					summary,
					JSON.stringify(normalized.manifest),
					hasMigrations,
					normalized.migrationNames,
					callbackPath,
					input.actor,
					input.runId ?? null,
				],
				c,
			))!;
		} catch (err) {
			rmSync(join(relDir, fileName), { force: true });
			if ((err as { code?: string }).code === '23505') {
				throw new Error('Ya hay un despliegue de PocketBase en curso para este agente.');
			}
			throw err;
		}
	});

	if (dbosLaunched) {
		const handle = await DBOS.startWorkflow(pbDeployWorkflow, {
			workflowID: `pb-deploy-${input.agentId}-v${created.version}`,
		})(created.id);
		return handle.getResult();
	}
	return executeDeploy(created.id);
}

export async function rollback(
	agentId: number,
	targetVersion: number,
	opts: { actor: 'agent' | 'owner'; restoreBackupId?: number | null },
) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const target = await row<ReleaseRow>('select * from agent_pb_releases where agent_id = $1 and version = $2', [
		agentId,
		targetVersion,
	]);
	if (!target) throw new Error(`No existe la versión v${targetVersion}.`);
	if (!['active', 'superseded'].includes(target.status)) {
		throw new Error(`La versión v${targetVersion} no se puede reactivar (estado: ${target.status}).`);
	}
	const activeRel = pb.active_release_id ? await getRelease(agentId, pb.active_release_id) : null;
	const schemaChanged = migrationsDiffer(activeRel?.migration_names ?? [], target.migration_names);

	if (schemaChanged && !opts.restoreBackupId) {
		throw new Error(
			`La versión v${targetVersion} tiene migraciones distintas a la versión activa. Volver atrás requiere restaurar un respaldo desde la sección PocketBase del dueño.`,
		);
	}
	if (opts.restoreBackupId && opts.actor !== 'owner') {
		throw new Error('Solo el dueño puede restaurar un respaldo de pb_data.');
	}

	const inst = pbInstance();
	const volName = target.volume_name ?? `agents-${inst}-pb-rel-${agentId}-v${target.version}`;
	// Ensure release volume exists (re-unpack from stored bundle if previously pruned).
	const rawBundle = new Uint8Array(readFileSync(absDataPath(target.bundle_path)));
	const normalized = validateAndNormalizeBundle(rawBundle);
	await pbEngine.host.writeReleaseVolume(volName, pb.pb_image, normalized.tar, {
		'agents.pb.instance': inst,
		'agents.pb.agent': String(agentId),
		'agents.pb.release': String(target.version),
	});
	await exec('update agent_pb_releases set volume_name = $2 where id = $1', [target.id, volName]);

	if (opts.restoreBackupId) {
		const backupRow = await row<BackupRow>('select * from agent_pb_backups where agent_id = $1 and id = $2', [
			agentId,
			opts.restoreBackupId,
		]);
		if (!backupRow) throw new Error('Respaldo no encontrado.');
		// Always capture a pre_restore safety backup first.
		await captureBackup(pb, 'pre_restore', pb.active_release_id);
		await pbEngine.host.stop(agentId);
		const archive = await readBackupArchive(backupRow);
		await pbEngine.host.restoreBackup({
			agentId,
			dataVolume: pb.data_volume,
			image: pb.pb_image,
			archive: archive.archive,
			format: archive.format,
			labels: { 'agents.pb.instance': inst, 'agents.pb.agent': String(agentId), 'agents.pb.kind': 'data' },
		});
	}

	const freshTarget = (await getRelease(agentId, target.id))!;
	const started = await startWithRelease(pb, freshTarget);
	const health = await waitHealthy(started.internalUrl, 15_000);
	if (!health.ok) {
		await exec(
			`update agent_pocketbases set status = 'error', last_error = $2, updated_at = now() where agent_id = $1`,
			[agentId, `La versión v${targetVersion} no respondió /api/health al revertir.`],
		);
		throw new Error(`La versión v${targetVersion} no respondió al revertir.`);
	}

	await tx(async (c) => {
		if (activeRel && activeRel.id !== target.id) {
			await exec("update agent_pb_releases set status = 'superseded' where id = $1", [activeRel.id], c);
		}
		await exec("update agent_pb_releases set status = 'active', activated_at = now() where id = $1", [target.id], c);
		await exec(
			`update agent_pocketbases
			 set active_release_id = $2, status = 'running', last_error = null, last_health_at = now(), updated_at = now()
			 where agent_id = $1`,
			[agentId, target.id],
			c,
		);
	});
	return view(agentId);
}

export async function restoreBackupOnly(agentId: number, backupId: number) {
	const pb = await getRow(agentId);
	if (!pb) throw new Error('Este agente no tiene PocketBase habilitado.');
	const b = await row<BackupRow>('select * from agent_pb_backups where agent_id = $1 and id = $2', [agentId, backupId]);
	if (!b) throw new Error('Respaldo no encontrado.');
	const wasRunning = pb.status === 'running';
	await captureBackup(pb, 'pre_restore', pb.active_release_id);
	await pbEngine.host.stop(agentId);
	const archive = await readBackupArchive(b);
	await pbEngine.host.restoreBackup({
		agentId,
		dataVolume: pb.data_volume,
		image: pb.pb_image,
		archive: archive.archive,
		format: archive.format,
		labels: { 'agents.pb.instance': pbInstance(), 'agents.pb.agent': String(agentId), 'agents.pb.kind': 'data' },
	});
	if (wasRunning) await start(agentId);
	return view(agentId);
}

// ---------- sandbox auth, callbacks & lifecycle hooks ----------

const tokenCache = new Map<number, { token: string; expiresAt: number }>();

/** Mints/caches a short-lived superuser JWT so a sandbox run talks to its own PocketBase via agents-proxy. */
export async function forSandboxRun(agentId: number): Promise<{
	publicUrl: string;
	sandboxUrl: string;
	sandboxHost: string;
	sandboxPort: number;
	proxyTarget: string | null;
	token: string | null;
	activeVersion: number | null;
	callbackPath: string | null;
} | null> {
	const pb = await getRow(agentId);
	if (!pb || pb.status !== 'running') return null;

	const endpoint = pbEngine.host.sandboxEndpoint(agentId, pbPublicHost(pb.slug), pb.dev_port);
	const activeRel = pb.active_release_id
		? await row<{ version: number }>('select version from agent_pb_releases where id = $1', [pb.active_release_id])
		: null;

	let token: string | null = null;
	const cached = tokenCache.get(agentId);
	if (cached && cached.expiresAt > Date.now()) {
		token = cached.token;
	} else {
		try {
			const base = pbEngine.host.internalUrl(agentId, pb.dev_port).replace(/\/$/, '');
			const res = await fetch(`${base}/api/collections/_superusers/auth-with-password`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ identity: pb.superuser_email, password: open(pb.superuser_password_enc) }),
				signal: AbortSignal.timeout(4000),
			});
			if (res.ok) {
				const data = (await res.json()) as { token?: string };
				if (data.token) {
					token = data.token;
					tokenCache.set(agentId, { token, expiresAt: Date.now() + 30 * 60_000 });
				}
			}
		} catch {
			// If PB is momentarily unreachable, still return URL/host info; sandbox requests will report connection error.
		}
	}

	return {
		...endpoint,
		token,
		activeVersion: activeRel?.version ?? null,
		callbackPath: pb.callback_path,
	};
}

/** Outbound run callback target for channels.ts. */
export async function forCallback(agentId: number): Promise<{ url: string; secret: string } | null> {
	const pb = await getRow(agentId);
	if (!pb || pb.status !== 'running' || !pb.callback_path) return null;
	const base = pbEngine.host.internalUrl(agentId, pb.dev_port).replace(/\/$/, '');
	return {
		url: `${base}${pb.callback_path}`,
		secret: open(pb.callback_secret_enc),
	};
}

/** Boot reconciliation: clean staging orphans and restart PB instances marked running. */
export async function reconcile() {
	await pbEngine.host.cleanStagingOrphans().catch((err) => {
		console.warn('pocketbase staging cleanup:', (err as Error).message);
	});
	const running = await rows<PbRow>("select * from agent_pocketbases where status = 'running'");
	if (!running.length) return;
	const containers = await pbEngine.host.list().catch(() => []);
	const byAgent = new Map(containers.filter((c) => c.agentId != null).map((c) => [c.agentId!, c]));
	for (const pb of running) {
		const c = byAgent.get(pb.agent_id);
		if (c && c.state === 'running') continue;
		try {
			const rel = pb.active_release_id ? await getRelease(pb.agent_id, pb.active_release_id) : null;
			await startWithRelease(pb, rel);
		} catch (err) {
			console.error(`pocketbase reconcile agent ${pb.agent_id}:`, (err as Error).message);
		}
	}
}

export async function onAgentRetired(agentId: number) {
	const pb = await getRow(agentId);
	if (!pb) return;
	tokenCache.delete(agentId);
	await pbEngine.host.stop(agentId).catch(() => {});
	if (pb.device_id) await devices.revoke(pb.device_id).catch(() => {});
	await exec(
		`update agent_pocketbases set status = 'stopped', container_id = null, device_id = null, device_token_enc = null, updated_at = now() where agent_id = $1`,
		[agentId],
	);
}

export async function onAgentTransferred(agentId: number, newPersonId: number) {
	const pb = await getRow(agentId);
	if (!pb) return;
	const oldDeviceId = pb.device_id;
	const created = await devices.create({
		personId: newPersonId,
		agentId,
		label: `PocketBase (${pb.slug})`,
	});
	await exec(
		'update agent_pocketbases set device_id = $2, device_token_enc = $3, updated_at = now() where agent_id = $1',
		[agentId, created.device.id, seal(created.token)],
	);
	if (oldDeviceId) await devices.revoke(oldDeviceId).catch(() => {});
	if (pb.status === 'running') await start(agentId).catch(() => {});
}

// ---------- sandbox WS / tool handler ----------

export async function handleSandboxOp(
	runId: number,
	op: string,
	args: Record<string, unknown>,
): Promise<{ ok: true; [k: string]: unknown } | { ok: false; error: string }> {
	try {
		const run = await row<{ agent_id: number }>('select agent_id from runs where id = $1', [runId]);
		if (!run) return { ok: false, error: 'Esta corrida ya no existe.' };

		if (op === 'status') {
			const v = await view(run.agent_id);
			if (!v.enabled || !v.instance) {
				return {
					ok: true,
					enabled: false,
					message: 'Este agente no tiene PocketBase habilitado. Tu dueño puede activarlo en la sección PocketBase.',
				};
			}
			const pb = (await getRow(run.agent_id))!;
			const health =
				pb.status === 'running'
					? await pbEngine.host.health(pbEngine.host.internalUrl(run.agent_id, pb.dev_port), 2500)
					: { ok: false, detail: `estado: ${pb.status}` };
			return {
				ok: true,
				enabled: true,
				status: v.instance.status,
				healthy: health.ok,
				publicUrl: v.instance.publicUrl,
				activeVersion: v.instance.active_version,
				callbackPath: v.instance.callback_path,
				envNames: v.env.map((e) => e.name),
				recentReleases: v.releases.slice(0, 5).map((r) => ({
					version: r.version,
					status: r.status,
					summary: r.summary,
					hasMigrations: r.has_migrations,
					error: r.error,
				})),
			};
		}

		if (op === 'logs') {
			const lines = Number(args.lines ?? 120);
			const text = await logs(run.agent_id, Number.isFinite(lines) ? lines : 120);
			return { ok: true, logs: text.slice(-16_000) };
		}

		if (op === 'backups') {
			const v = await view(run.agent_id);
			if (!v.enabled) return { ok: false, error: 'PocketBase no está habilitado para este agente.' };
			return { ok: true, backups: v.backups };
		}

		if (op === 'request') {
			return await requestInstance(runId, {
				reason: args.reason,
				slug: args.slug,
			});
		}

		if (op === 'rollback') {
			// Mutating PB releases is restricted to owner-requested runs (matches agent-changes.ts / self-maintenance.ts).
			await runIdentity(runId).catch(() => {
				throw new Error('Solo puedes revertir PocketBase en una tarea de tu dueño.');
			});
			const version = Number(args.version);
			if (!Number.isInteger(version) || version < 1) {
				return { ok: false, error: 'Indica el número de versión (por ejemplo version: 1).' };
			}
			const v = await rollback(run.agent_id, version, { actor: 'agent' });
			return {
				ok: true,
				activeVersion: v.instance?.active_version ?? null,
				publicUrl: v.instance?.publicUrl ?? null,
			};
		}

		return { ok: false, error: `Operación desconocida: ${op}. Usa status, publish, logs, rollback o backups.` };
	} catch (err) {
		return { ok: false, error: (err as Error).message };
	}
}

/** Verifies owner-run permission before accepting a sandbox publish upload. */
export async function assertSandboxCanPublish(runId: number) {
	return runIdentity(runId).catch(() => {
		throw new Error('Solo puedes publicar en PocketBase durante una tarea de tu dueño.');
	});
}

// ---------- in-chat PocketBase requests (interactive approval card in work-chat) ----------

type PbRequestRow = {
	id: string;
	agent_id: number;
	run_id: number | null;
	conversation_id: number | null;
	status: 'pending' | 'approved' | 'rejected';
	reason: string;
	suggested_slug: string | null;
	decided_by: number | null;
	decided_at: number | null;
	error: string | null;
	created_at: number;
};

const REQ_UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export async function requestInstance(
	runId: number,
	input: { reason?: unknown; slug?: unknown },
): Promise<{ ok: true; [k: string]: unknown } | { ok: false; error: string }> {
	const r = await runIdentity(runId).catch(() => {
		throw new Error('Solo puedes pedir PocketBase durante una tarea de tu dueño.');
	});
	const existingPb = await getRow(r.agent_id);
	if (existingPb) {
		const ep = pbEngine.host.sandboxEndpoint(r.agent_id, pbPublicHost(existingPb.slug), existingPb.dev_port);
		return {
			ok: true,
			alreadyEnabled: true,
			status: existingPb.status,
			publicUrl: ep.publicUrl,
			message: 'Ya tienes PocketBase habilitado; usa status o publish.',
		};
	}

	const reason = String(input.reason ?? '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 600);
	if (!reason) return { ok: false, error: 'Explica en reason para qué necesitas la instancia de PocketBase.' };

	const agent = (await row<{ id: number; name: string }>('select id, name from agents where id = $1', [r.agent_id]))!;
	const rawSlug =
		typeof input.slug === 'string'
			? input.slug
					.trim()
					.toLowerCase()
					.replace(/[^a-z0-9-]+/g, '-')
					.replace(/^-+|-+$/g, '')
					.slice(0, 32)
			: '';
	const suggestedSlug = PB_SLUG_RE.test(rawSlug) ? rawSlug : slugifyAgentName(agent.name, agent.id);

	let req = await row<PbRequestRow>(
		"select * from agent_pb_requests where agent_id = $1 and status = 'pending' order by created_at desc limit 1",
		[r.agent_id],
	);
	if (!req) {
		req = (await row<PbRequestRow>(
			`insert into agent_pb_requests (agent_id, run_id, conversation_id, status, reason, suggested_slug)
			 values ($1, $2, $3, 'pending', $4, $5)
			 returning *`,
			[r.agent_id, runId, r.conversation_id, reason, suggestedSlug],
		))!;
	}

	const { recordEvent } = await import('../tasks');
	await recordEvent(runId, 'pb_request', { id: req.id, status: req.status });

	return {
		ok: true,
		id: req.id,
		status: req.status,
		suggestedSlug: req.suggested_slug ?? suggestedSlug,
		message:
			'Solicitud enviada a tu dueño en una tarjeta del chat. Termina este turno indicando qué construirás en cuanto apruebe; al aprobar, la plataforma habilitará PocketBase y retomará esta conversación automáticamente.',
	};
}

export async function getRequest(id: string, viewer: { id: number; admin: boolean }): Promise<PocketBaseRequestView> {
	if (!REQ_UUID.test(id)) throw new Error('Solicitud no encontrada.');
	const req = await row<PbRequestRow & { owner_id: number; agent_name: string }>(
		`select r.*, a.person_id as owner_id, a.name as agent_name
		 from agent_pb_requests r join agents a on a.id = r.agent_id
		 where r.id = $1`,
		[id],
	);
	if (!req || (!viewer.admin && req.owner_id !== viewer.id)) throw new Error('Solicitud no encontrada.');
	const pb = await getRow(req.agent_id);
	const ep = pb ? pbEngine.host.sandboxEndpoint(req.agent_id, pbPublicHost(pb.slug), pb.dev_port) : null;
	return {
		id: req.id,
		agent_id: req.agent_id,
		status: req.status,
		reason: req.reason,
		suggested_slug: req.suggested_slug ?? slugifyAgentName(req.agent_name, req.agent_id),
		domainTemplate: pbDomainTemplate(),
		publicUrl: ep?.publicUrl ?? null,
		adminUrl: ep ? `${ep.publicUrl}/_/` : null,
		error: req.error,
		created_at: req.created_at,
		decided_at: req.decided_at,
	};
}

export async function decideRequest(
	id: string,
	viewer: { id: number; admin: boolean },
	input: { approve?: unknown; slug?: unknown },
): Promise<PocketBaseRequestView> {
	if (!REQ_UUID.test(id)) throw new Error('Solicitud no encontrada.');
	const req = await row<PbRequestRow & { owner_id: number }>(
		`select r.*, a.person_id as owner_id
		 from agent_pb_requests r join agents a on a.id = r.agent_id
		 where r.id = $1`,
		[id],
	);
	if (!req || (!viewer.admin && req.owner_id !== viewer.id)) throw new Error('Solicitud no encontrada.');
	if (req.status !== 'pending') return getRequest(id, viewer);

	const approve = input.approve === true;
	const { recordEvent } = await import('../tasks');

	if (!approve) {
		await exec("update agent_pb_requests set status = 'rejected', decided_by = $2, decided_at = now() where id = $1", [
			id,
			viewer.id,
		]);
		if (req.run_id) await recordEvent(req.run_id, 'pb_request', { id, status: 'rejected' }).catch(() => {});
		return getRequest(id, viewer);
	}

	const rawSlug =
		typeof input.slug === 'string' && input.slug.trim()
			? input.slug.trim().toLowerCase()
			: (req.suggested_slug ?? undefined);
	try {
		const existing = await getRow(req.agent_id);
		const enabledView = existing ? await view(req.agent_id) : await enable(req.agent_id, { slug: rawSlug });
		await exec(
			"update agent_pb_requests set status = 'approved', decided_by = $2, decided_at = now(), error = null where id = $1",
			[id, viewer.id],
		);
		if (req.run_id) await recordEvent(req.run_id, 'pb_request', { id, status: 'approved' }).catch(() => {});

		// Wake/resume the conversation automatically so the agent immediately gets AGENTS_PB_URL + AGENTS_PB_TOKEN.
		if (req.conversation_id) {
			const { receive } = await import('../inbox');
			const pubUrl = enabledView.instance?.publicUrl ?? '';
			await receive({
				agentId: req.agent_id,
				personId: req.owner_id,
				source: 'web',
				conversationId: req.conversation_id,
				text: `[Plataforma] Tu dueño aprobó y habilitó tu instancia de PocketBase (${pubUrl}). Ya tienes $AGENTS_PB_URL, $AGENTS_PB_TOKEN y la herramienta \`pocketbase\` listos para continuar con lo pendiente.`,
				dedupeKey: `pb-request-approved:${id}`,
			}).catch((err) => console.warn('pb request continuation:', (err as Error).message));
		}
	} catch (err) {
		await exec('update agent_pb_requests set error = $2 where id = $1', [id, (err as Error).message.slice(0, 600)]);
		throw err;
	}
	return getRequest(id, viewer);
}
