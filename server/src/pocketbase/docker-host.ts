// Direct Docker + Traefik host provider for per-agent PocketBase instances.
// Uses Docker Engine API over unix socket (matching server/src/sandbox/docker.ts) so prod (reko-5)
// and dev (reko-2 over SSH docker socket) behave identically with zero host bind-mount assumptions.
import { randomBytes } from 'node:crypto';
import type { SandboxStats } from '../sandbox/provider';
import type {
	PocketBaseContainerInfo,
	PocketBaseContainerSpec,
	PocketBaseHealth,
	PocketBaseHost,
	StageTestSpec,
} from './provider';

const SOCKET = process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
const API = 'http://docker/v1.45';

export function pbInstance() {
	return process.env.AGENTS_INSTANCE ?? 'dev';
}

export function pbDefaultImage() {
	return (
		process.env.AGENTS_PB_IMAGE ??
		(pbInstance() === 'dev' ? 'agents-pocketbase:dev' : 'registry.cubytest.space/cuby/agents-pocketbase:beta')
	);
}

export function pbDomainTemplate() {
	return process.env.AGENTS_PB_DOMAIN_TEMPLATE ?? '{{slug}}.pb.agents.cubytest.space';
}

export function pbPublicHost(slug: string) {
	return pbDomainTemplate().replace(/\{\{slug\}\}/g, slug);
}

export function pbTraefikNetwork() {
	const v = process.env.AGENTS_PB_TRAEFIK_NETWORK;
	if (v !== undefined) return v.trim() || null;
	return pbInstance() === 'dev' ? null : 'proxy';
}

export function pbDevPublicHost() {
	if (process.env.AGENTS_PB_DEV_HOST) return process.env.AGENTS_PB_DEV_HOST.trim();
	// In dev, sandboxes + PocketBase run on reko-2 while the server runs on this Mac.
	return 'reko-2';
}

const SANDBOX_NETWORK = () => process.env.AGENTS_SANDBOX_NETWORK ?? 'agents-sandbox';

async function dockerCall(method: string, path: string, body?: unknown, ok: number[] = [], timeout = 15_000) {
	const res = await fetch(`${API}${path}`, {
		method,
		signal: AbortSignal.timeout(timeout),
		unix: SOCKET,
		headers: body ? { 'content-type': 'application/json' } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	} as RequestInit);
	if (!res.ok && !ok.includes(res.status)) {
		throw new Error(`docker ${method} ${path}: ${res.status} ${await res.text()}`);
	}
	const text = await res.text();
	return text ? JSON.parse(text) : null;
}

/** Demultiplexes Docker's 8-byte framed log stream (when Tty=false) or returns plain text. */
function decodeDockerLogs(buf: Uint8Array): string {
	if (buf.length < 8) return new TextDecoder().decode(buf);
	// Check if stream uses Docker's multiplexed frame header (stream type 1/2, bytes 1-3 zero).
	if ((buf[0] === 1 || buf[0] === 2) && buf[1] === 0 && buf[2] === 0 && buf[3] === 0) {
		const parts: Uint8Array[] = [];
		let i = 0;
		while (i + 8 <= buf.length) {
			const size = ((buf[i + 4]! << 24) | (buf[i + 5]! << 16) | (buf[i + 6]! << 8) | buf[i + 7]!) >>> 0;
			i += 8;
			if (i + size > buf.length) break;
			parts.push(buf.subarray(i, i + size));
			i += size;
		}
		if (parts.length > 0) {
			const total = parts.reduce((s, p) => s + p.byteLength, 0);
			const out = new Uint8Array(total);
			let pos = 0;
			for (const p of parts) {
				out.set(p, pos);
				pos += p.byteLength;
			}
			return new TextDecoder().decode(out);
		}
	}
	return new TextDecoder().decode(buf);
}

export class DockerPocketBaseHost implements PocketBaseHost {
	private containerName(agentId: number) {
		return `agents-${pbInstance()}-pb-${agentId}`;
	}

	private networkAlias(agentId: number) {
		return `pb-agent-${agentId}`;
	}

	internalUrl(agentId: number, devPort?: number | null): string {
		if (pbTraefikNetwork()) {
			return `http://${this.containerName(agentId)}:8090`;
		}
		const port = devPort ?? 18090 + (agentId % 1000);
		return `http://${pbDevPublicHost()}:${port}`;
	}

	sandboxEndpoint(agentId: number, publicHost: string, devPort?: number | null) {
		if (pbTraefikNetwork()) {
			const url = `https://${publicHost}`;
			return {
				publicUrl: url,
				sandboxUrl: url,
				sandboxHost: publicHost,
				sandboxPort: 443,
				proxyTarget: null, // goes through Traefik on `proxy` network
			};
		}
		const alias = this.networkAlias(agentId);
		const port = devPort ?? 18090 + (agentId % 1000);
		return {
			publicUrl: `http://${pbDevPublicHost()}:${port}`,
			sandboxUrl: `http://${alias}:8090`,
			sandboxHost: alias,
			sandboxPort: 8090,
			proxyTarget: `${alias}:8090`,
		};
	}

	async upsertSuperuser(spec: {
		agentId: number;
		image: string;
		dataVolume: string;
		email: string;
		password: string;
	}): Promise<void> {
		const inst = pbInstance();
		const created = await dockerCall(
			'POST',
			'/containers/create',
			{
				Image: spec.image,
				Entrypoint: ['sh', '-c'],
				Cmd: ['pocketbase superuser upsert "$PB_SU_EMAIL" "$PB_SU_PASS" --dir=/pb/pb_data'],
				User: '1001:1001',
				Env: [`PB_SU_EMAIL=${spec.email}`, `PB_SU_PASS=${spec.password}`],
				Labels: { 'agents.pb.staging': inst, 'agents.pb.agent': String(spec.agentId) },
				HostConfig: {
					NetworkMode: 'none',
					ReadonlyRootfs: true,
					CapDrop: ['ALL'],
					SecurityOpt: ['no-new-privileges'],
					Memory: 128 * 1024 * 1024,
					NanoCpus: 5e8,
					PidsLimit: 64,
					Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=32m,mode=1777' },
					Mounts: [
						{
							Type: 'volume',
							Source: spec.dataVolume,
							Target: '/pb/pb_data',
							VolumeOptions: {
								Labels: {
									'agents.pb.instance': inst,
									'agents.pb.agent': String(spec.agentId),
									'agents.pb.kind': 'data',
								},
							},
						},
					],
				},
			},
			[],
			15_000,
		);
		try {
			await dockerCall('POST', `/containers/${created.Id}/start`, undefined, [], 10_000);
			const wait = await dockerCall('POST', `/containers/${created.Id}/wait`, undefined, [], 20_000);
			if (wait?.StatusCode !== 0) {
				const raw = await this.readContainerLogs(created.Id, 40);
				throw new Error(`No se pudo configurar el superusuario de PocketBase: ${raw.slice(-500)}`);
			}
		} finally {
			await dockerCall('DELETE', `/containers/${created.Id}?force=true&v=true`, undefined, [404, 409], 10_000);
		}
	}

	async ensureRunning(spec: PocketBaseContainerSpec) {
		const inst = pbInstance();
		const name = this.containerName(spec.agentId);
		const traefikNet = pbTraefikNetwork();
		const routerId = `agents-pb-${inst}-${spec.agentId}`;

		// Stop & remove existing container cleanly so SQLite WAL flushes before cutover.
		await this.stop(spec.agentId);

		const labels: Record<string, string> = {
			'agents.pb.instance': inst,
			'agents.pb.agent': String(spec.agentId),
			'agents.pb.slug': spec.slug,
			...(spec.releaseVersion != null ? { 'agents.pb.release': String(spec.releaseVersion) } : {}),
		};
		if (traefikNet) {
			labels['traefik.enable'] = 'true';
			labels['traefik.docker.network'] = traefikNet;
			labels[`traefik.http.routers.${routerId}.rule`] = `Host(\`${spec.publicHost}\`)`;
			labels[`traefik.http.routers.${routerId}.entrypoints`] = process.env.AGENTS_PB_TRAEFIK_ENTRYPOINT ?? 'websecure';
			labels[`traefik.http.routers.${routerId}.service`] = routerId;
			labels[`traefik.http.services.${routerId}.loadbalancer.server.port`] = '8090';
			const resolver = process.env.AGENTS_PB_TRAEFIK_CERTRESOLVER?.trim();
			if (resolver) labels[`traefik.http.routers.${routerId}.tls.certresolver`] = resolver;
		}

		const mounts: Record<string, unknown>[] = [
			{
				Type: 'volume',
				Source: spec.dataVolume,
				Target: '/pb/pb_data',
				ReadOnly: false,
				VolumeOptions: {
					Labels: { 'agents.pb.instance': inst, 'agents.pb.agent': String(spec.agentId), 'agents.pb.kind': 'data' },
				},
			},
		];
		if (spec.releaseVolume) {
			mounts.push({
				Type: 'volume',
				Source: spec.releaseVolume,
				Target: '/pb/release',
				ReadOnly: true,
			});
		}

		const devPort = traefikNet ? null : (spec.devPort ?? 18090 + (spec.agentId % 1000));
		const networkMode = traefikNet ?? SANDBOX_NETWORK();
		const env = Object.entries(spec.env).map(([k, v]) => `${k}=${v}`);

		const created = await dockerCall(
			'POST',
			`/containers/create?name=${encodeURIComponent(name)}`,
			{
				Image: spec.image,
				User: '1001:1001',
				Env: env,
				Labels: labels,
				ExposedPorts: { '8090/tcp': {} },
				HostConfig: {
					NetworkMode: networkMode,
					ReadonlyRootfs: true,
					CapDrop: ['ALL'],
					SecurityOpt: ['no-new-privileges'],
					Memory: spec.memoryBytes,
					MemorySwap: spec.memoryBytes,
					NanoCpus: Math.round(spec.cpus * 1e9),
					PidsLimit: 128,
					Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=64m,mode=1777' },
					Mounts: mounts,
					RestartPolicy: { Name: 'unless-stopped' },
					LogConfig: { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } },
					...(devPort ? { PortBindings: { '8090/tcp': [{ HostIp: '0.0.0.0', HostPort: String(devPort) }] } } : {}),
				},
				NetworkingConfig: {
					EndpointsConfig: {
						[networkMode]: {
							Aliases: [name, this.networkAlias(spec.agentId)],
						},
					},
				},
			},
			[],
			20_000,
		);

		const containerId = created.Id as string;
		await dockerCall('POST', `/containers/${containerId}/start`, undefined, [304], 15_000);
		return { containerId, internalUrl: this.internalUrl(spec.agentId, devPort), devPort };
	}

	async stop(agentId: number): Promise<void> {
		const name = this.containerName(agentId);
		// Graceful stop (15s) so PocketBase flushes SQLite WAL before removal.
		await dockerCall('POST', `/containers/${encodeURIComponent(name)}/stop?t=15`, undefined, [304, 404], 25_000);
		await dockerCall(
			'DELETE',
			`/containers/${encodeURIComponent(name)}?force=true&v=true`,
			undefined,
			[404, 409],
			15_000,
		);
	}

	private async readContainerLogs(idOrName: string, tail = 200): Promise<string> {
		const res = await fetch(
			`${API}/containers/${encodeURIComponent(idOrName)}/logs?stdout=true&stderr=true&tail=${Math.max(1, Math.min(tail, 2000))}`,
			{ unix: SOCKET, signal: AbortSignal.timeout(10_000) } as RequestInit,
		);
		if (res.status === 404) return '';
		if (!res.ok) throw new Error(`docker logs: ${res.status}`);
		return decodeDockerLogs(new Uint8Array(await res.arrayBuffer()));
	}

	async logs(agentId: number, tail = 200): Promise<string> {
		return this.readContainerLogs(this.containerName(agentId), tail);
	}

	async health(internalUrl: string, timeoutMs = 4000): Promise<PocketBaseHealth> {
		try {
			const res = await fetch(`${internalUrl.replace(/\/$/, '')}/api/health`, {
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (res.ok) return { ok: true, status: res.status };
			return { ok: false, status: res.status, detail: (await res.text().catch(() => '')).slice(0, 300) };
		} catch (err) {
			return { ok: false, detail: (err as Error).message };
		}
	}

	private async volumeHolder(
		volume: { name: string; target: string; labels?: Record<string, string> },
		image: string,
	): Promise<string> {
		const created = await dockerCall(
			'POST',
			'/containers/create',
			{
				Image: image,
				Entrypoint: ['true'],
				User: '1001:1001',
				Labels: { 'agents.pb.staging': pbInstance() },
				NetworkDisabled: true,
				HostConfig: {
					NetworkMode: 'none',
					AutoRemove: false,
					Mounts: [
						{
							Type: 'volume',
							Source: volume.name,
							Target: volume.target,
							VolumeOptions: { Labels: volume.labels ?? {} },
						},
					],
				},
			},
			[],
			15_000,
		);
		return created.Id as string;
	}

	async writeReleaseVolume(
		volumeName: string,
		image: string,
		tar: Uint8Array,
		labels: Record<string, string>,
	): Promise<void> {
		const id = await this.volumeHolder({ name: volumeName, target: '/pb/release', labels }, image);
		try {
			const res = await fetch(`${API}/containers/${id}/archive?path=${encodeURIComponent('/pb/release')}`, {
				method: 'PUT',
				unix: SOCKET,
				headers: { 'content-type': 'application/x-tar' },
				body: tar,
				signal: AbortSignal.timeout(120_000),
			} as RequestInit);
			if (!res.ok) throw new Error(`docker archive put: ${res.status} ${await res.text()}`);
		} finally {
			await dockerCall('DELETE', `/containers/${id}?force=true&v=true`, undefined, [404, 409], 10_000);
		}
	}

	async removeVolume(volumeName: string): Promise<void> {
		await dockerCall('DELETE', `/volumes/${encodeURIComponent(volumeName)}?force=true`, undefined, [404, 409], 10_000);
	}

	private async readVolumeTar(volumeName: string, image: string, target: string): Promise<Uint8Array> {
		const id = await this.volumeHolder({ name: volumeName, target }, image);
		try {
			const res = await fetch(`${API}/containers/${id}/archive?path=${encodeURIComponent(target)}`, {
				unix: SOCKET,
				signal: AbortSignal.timeout(180_000),
			} as RequestInit);
			if (!res.ok) throw new Error(`docker archive get: ${res.status} ${await res.text()}`);
			return new Uint8Array(await res.arrayBuffer());
		} finally {
			await dockerCall('DELETE', `/containers/${id}?force=true&v=true`, undefined, [404, 409], 10_000);
		}
	}

	private async superuserToken(internalUrl: string, email: string, password: string): Promise<string> {
		const base = internalUrl.replace(/\/$/, '');
		const res = await fetch(`${base}/api/collections/_superusers/auth-with-password`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ identity: email, password }),
			signal: AbortSignal.timeout(10_000),
		});
		if (!res.ok) throw new Error(`No se pudo autenticar como superusuario en PocketBase (HTTP ${res.status}).`);
		const data = (await res.json()) as { token?: string };
		if (!data.token) throw new Error('PocketBase no devolvió token de superusuario.');
		return data.token;
	}

	async createBackup(spec: {
		agentId: number;
		internalUrl: string;
		dataVolume: string;
		image: string;
		running: boolean;
		superuserEmail: string;
		superuserPassword: string;
	}): Promise<{ archive: Uint8Array; format: 'zip' | 'tar' }> {
		if (spec.running) {
			const base = spec.internalUrl.replace(/\/$/, '');
			const token = await this.superuserToken(base, spec.superuserEmail, spec.superuserPassword);
			const name = `agents-snap-${Date.now()}-${randomBytes(4).toString('hex')}.zip`;
			const create = await fetch(`${base}/api/backups`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: token },
				body: JSON.stringify({ name }),
				signal: AbortSignal.timeout(120_000),
			});
			if (!create.ok) {
				throw new Error(`No se pudo crear el respaldo en PocketBase (HTTP ${create.status}): ${await create.text()}`);
			}
			try {
				const ftokRes = await fetch(`${base}/api/files/token`, {
					method: 'POST',
					headers: { authorization: token },
					signal: AbortSignal.timeout(10_000),
				});
				if (!ftokRes.ok) throw new Error(`No se pudo pedir token de descarga de respaldo (HTTP ${ftokRes.status}).`);
				const { token: fileToken } = (await ftokRes.json()) as { token: string };
				const dl = await fetch(
					`${base}/api/backups/${encodeURIComponent(name)}?token=${encodeURIComponent(fileToken)}`,
					{ signal: AbortSignal.timeout(180_000) },
				);
				if (!dl.ok) throw new Error(`No se pudo descargar el respaldo (HTTP ${dl.status}).`);
				return { archive: new Uint8Array(await dl.arrayBuffer()), format: 'zip' };
			} finally {
				await fetch(`${base}/api/backups/${encodeURIComponent(name)}`, {
					method: 'DELETE',
					headers: { authorization: token },
					signal: AbortSignal.timeout(15_000),
				}).catch(() => {});
			}
		}
		return { archive: await this.readVolumeTar(spec.dataVolume, spec.image, '/pb/pb_data'), format: 'tar' };
	}

	async restoreBackup(spec: {
		agentId: number;
		dataVolume: string;
		image: string;
		archive: Uint8Array;
		format: 'zip' | 'tar';
		labels: Record<string, string>;
	}): Promise<void> {
		const inst = pbInstance();
		// Helper container cleans /pb/pb_data and unpacks either a PocketBase zip backup or a raw pb_data tar.
		const created = await dockerCall(
			'POST',
			'/containers/create',
			{
				Image: spec.image,
				Entrypoint: ['sh', '-c'],
				Cmd: [
					spec.format === 'zip'
						? 'set -eu; find /pb/pb_data -mindepth 1 -maxdepth 1 -exec rm -rf {} +; unzip -q /tmp/backup.zip -d /pb/pb_data; rm -f /tmp/backup.zip'
						: 'set -eu; find /pb/pb_data -mindepth 1 -maxdepth 1 -exec rm -rf {} +; tar -xf /tmp/backup.tar -C /pb; rm -f /tmp/backup.tar',
				],
				User: '1001:1001',
				Labels: { 'agents.pb.staging': inst, 'agents.pb.agent': String(spec.agentId) },
				HostConfig: {
					NetworkMode: 'none',
					CapDrop: ['ALL'],
					SecurityOpt: ['no-new-privileges'],
					Memory: 256 * 1024 * 1024,
					NanoCpus: 1e9,
					PidsLimit: 64,
					Mounts: [
						{
							Type: 'volume',
							Source: spec.dataVolume,
							Target: '/pb/pb_data',
							VolumeOptions: { Labels: spec.labels },
						},
					],
				},
			},
			[],
			15_000,
		);
		try {
			// Wrap the backup file in a single-file tar to place it at /tmp/backup.(zip|tar).
			const { buildTar } = await import('./bundle');
			const fileName = spec.format === 'zip' ? 'backup.zip' : 'backup.tar';
			const payloadTar = buildTar([{ path: fileName, data: spec.archive, mode: 0o644 }]);
			const put = await fetch(`${API}/containers/${created.Id}/archive?path=${encodeURIComponent('/tmp')}`, {
				method: 'PUT',
				unix: SOCKET,
				headers: { 'content-type': 'application/x-tar' },
				body: payloadTar,
				signal: AbortSignal.timeout(180_000),
			} as RequestInit);
			if (!put.ok) throw new Error(`No se pudo cargar el respaldo al contenedor: ${put.status}`);
			await dockerCall('POST', `/containers/${created.Id}/start`, undefined, [], 10_000);
			const wait = await dockerCall('POST', `/containers/${created.Id}/wait`, undefined, [], 120_000);
			if (wait?.StatusCode !== 0) {
				const log = await this.readContainerLogs(created.Id, 50);
				throw new Error(`Falló la restauración de pb_data: ${log.slice(-500)}`);
			}
		} finally {
			await dockerCall('DELETE', `/containers/${created.Id}?force=true&v=true`, undefined, [404, 409], 10_000);
		}
	}

	async stageTest(spec: StageTestSpec): Promise<{ ok: boolean; log: string; error?: string }> {
		const inst = pbInstance();
		const stageVol = `agents-${inst}-pb-stage-${spec.agentId}-${randomBytes(4).toString('hex')}`;
		let containerId: string | null = null;
		try {
			if (spec.backupArchive && spec.backupFormat) {
				await this.restoreBackup({
					agentId: spec.agentId,
					dataVolume: stageVol,
					image: spec.image,
					archive: spec.backupArchive,
					format: spec.backupFormat,
					labels: { 'agents.pb.staging': inst, 'agents.pb.agent': String(spec.agentId) },
				});
			}

			// Isolated dry-run: NetworkMode=none so hooks cannot trigger external side effects.
			// 1) Runs `pocketbase migrate up` against the copied pb_data.
			// 2) Boots `pocketbase serve` on 127.0.0.1:8090 and verifies /api/health returns 200.
			const probeScript = [
				'set -eu',
				'MFLAG=""',
				'HFLAG=""',
				'PFLAG=""',
				'[ -d /pb/release/pb_migrations ] && MFLAG="--migrationsDir=/pb/release/pb_migrations"',
				'[ -d /pb/release/pb_hooks ] && HFLAG="--hooksDir=/pb/release/pb_hooks"',
				'[ -d /pb/release/pb_public ] && PFLAG="--publicDir=/pb/release/pb_public"',
				'if [ -n "$MFLAG" ]; then',
				'  echo "[stage] running migrations..."',
				'  /usr/local/bin/pocketbase migrate up --dir=/pb/pb_data $MFLAG',
				'fi',
				'echo "[stage] booting pocketbase serve..."',
				'/usr/local/bin/pocketbase serve --http=127.0.0.1:8090 --dir=/pb/pb_data $HFLAG $MFLAG $PFLAG &',
				'PID=$!',
				'OK=0',
				'for i in $(seq 1 40); do',
				'  if ! kill -0 "$PID" 2>/dev/null; then',
				'    echo "[stage] pocketbase exited prematurely"',
				'    wait "$PID" || true',
				'    exit 1',
				'  fi',
				'  if curl -fsS http://127.0.0.1:8090/api/health >/dev/null 2>&1; then',
				'    OK=1',
				'    break',
				'  fi',
				'  sleep 0.25',
				'done',
				'kill -TERM "$PID" 2>/dev/null || true',
				'wait "$PID" 2>/dev/null || true',
				'if [ "$OK" != "1" ]; then',
				'  echo "[stage] healthcheck timed out"',
				'  exit 1',
				'fi',
				'echo "[stage] ok"',
			].join('\n');

			const created = await dockerCall(
				'POST',
				'/containers/create',
				{
					Image: spec.image,
					Entrypoint: ['sh', '-c'],
					Cmd: [probeScript],
					User: '1001:1001',
					Env: Object.entries(spec.env).map(([k, v]) => `${k}=${v}`),
					Labels: {
						'agents.pb.staging': inst,
						'agents.pb.agent': String(spec.agentId),
						'agents.pb.release': String(spec.version),
					},
					HostConfig: {
						NetworkMode: 'none',
						ReadonlyRootfs: true,
						CapDrop: ['ALL'],
						SecurityOpt: ['no-new-privileges'],
						Memory: 256 * 1024 * 1024,
						MemorySwap: 256 * 1024 * 1024,
						NanoCpus: 1e9,
						PidsLimit: 128,
						Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=64m,mode=1777' },
						Mounts: [
							{
								Type: 'volume',
								Source: stageVol,
								Target: '/pb/pb_data',
								ReadOnly: false,
								VolumeOptions: { Labels: { 'agents.pb.staging': inst } },
							},
							{
								Type: 'volume',
								Source: spec.releaseVolume,
								Target: '/pb/release',
								ReadOnly: true,
							},
						],
					},
				},
				[],
				15_000,
			);
			containerId = created.Id as string;
			await dockerCall('POST', `/containers/${containerId}/start`, undefined, [], 10_000);
			const wait = await dockerCall('POST', `/containers/${containerId}/wait`, undefined, [], 45_000);
			const log = (await this.readContainerLogs(containerId, 300)).slice(-32_000);
			if (wait?.StatusCode === 0) return { ok: true, log };
			return {
				ok: false,
				log,
				error: `La prueba aislada falló (código ${wait?.StatusCode ?? '?'}). Revisa los logs de staging.`,
			};
		} catch (err) {
			const log = containerId ? (await this.readContainerLogs(containerId, 200).catch(() => '')).slice(-32_000) : '';
			return { ok: false, log, error: (err as Error).message };
		} finally {
			if (containerId) {
				await dockerCall('DELETE', `/containers/${containerId}?force=true&v=true`, undefined, [404, 409], 10_000).catch(
					() => {},
				);
			}
			await this.removeVolume(stageVol).catch(() => {});
		}
	}

	async list(): Promise<PocketBaseContainerInfo[]> {
		const filters = encodeURIComponent(JSON.stringify({ label: [`agents.pb.instance=${pbInstance()}`] }));
		const cs = (await dockerCall('GET', `/containers/json?all=true&filters=${filters}`, undefined, [], 10_000)) ?? [];
		return cs.map((c: any) => ({
			id: c.Id,
			name: (c.Names?.[0] ?? '').replace(/^\//, ''),
			agentId: c.Labels?.['agents.pb.agent'] ? Number(c.Labels['agents.pb.agent']) : null,
			releaseVersion: c.Labels?.['agents.pb.release'] ? Number(c.Labels['agents.pb.release']) : null,
			state: c.State,
			created: c.Created * 1000,
			labels: c.Labels ?? {},
		}));
	}

	async stats(containerId: string): Promise<SandboxStats | null> {
		const s = await dockerCall('GET', `/containers/${containerId}/stats?stream=false`, undefined, [404], 5000);
		if (!s?.cpu_stats) return null;
		const cpuDelta = (s.cpu_stats.cpu_usage?.total_usage ?? 0) - (s.precpu_stats?.cpu_usage?.total_usage ?? 0);
		const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats?.system_cpu_usage ?? 0);
		const cpus = s.cpu_stats.online_cpus ?? s.cpu_stats.cpu_usage?.percpu_usage?.length ?? 1;
		const cpuPercent = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;
		const cache = s.memory_stats?.stats?.inactive_file ?? s.memory_stats?.stats?.cache ?? 0;
		const memoryBytes = Math.max(0, (s.memory_stats?.usage ?? 0) - cache);
		const nets = Object.values((s.networks ?? {}) as Record<string, { rx_bytes?: number; tx_bytes?: number }>);
		return {
			cpuPercent,
			memoryBytes,
			memoryLimit: s.memory_stats?.limit ?? 0,
			netRx: nets.reduce((a, n) => a + (n.rx_bytes ?? 0), 0),
			netTx: nets.reduce((a, n) => a + (n.tx_bytes ?? 0), 0),
		};
	}

	async cleanStagingOrphans(): Promise<number> {
		const filters = encodeURIComponent(JSON.stringify({ label: [`agents.pb.staging=${pbInstance()}`] }));
		const cs = (await dockerCall('GET', `/containers/json?all=true&filters=${filters}`, undefined, [], 10_000)) ?? [];
		let n = 0;
		for (const c of cs) {
			await dockerCall('DELETE', `/containers/${c.Id}?force=true&v=true`, undefined, [404, 409], 10_000).catch(
				() => {},
			);
			n++;
		}
		const vols = await dockerCall('GET', `/volumes?filters=${filters}`, undefined, [], 10_000).catch(() => null);
		for (const v of vols?.Volumes ?? []) {
			await this.removeVolume(v.Name).catch(() => {});
		}
		return n;
	}
}
