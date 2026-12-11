// Internal services (076): what of the internal network an agent may reach (Postgres, a NAS, S3, MQTT, SSH,
// a web panel), per agent. Only a person with the «dev» flag (an admin's switch) defines them and grants them
// to their own agents; without the flag nothing of theirs is delivered or routed, so taking it away closes
// the door at the next connection (the proxy asks again within its cache's seconds).
//
// The egress proxy is the only way in: the sandbox's own network never reaches the LAN in production.
//   web  HTTP(S): CLIs, scripts and MCP through HTTPS_PROXY; the browser through a PAC for these hosts only.
//   tcp  any other protocol: the supervisor opens 127.0.0.1:<local> and tunnels it through the proxy.
//   ssh  a tcp tunnel plus an ssh alias (the sandbox's ssh config), with its own key per agent (077).
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { open, seal } from './crypto';
import { row, rows, exec, tx } from './db';

export type InternalKind = 'web' | 'tcp' | 'ssh';
export const INTERNAL_KINDS: InternalKind[] = ['web', 'tcp', 'ssh'];

export type InternalService = {
	id: number;
	name: string;
	description: string;
	kind: InternalKind;
	host: string;
	port: number;
	target: string | null;
	/** ssh: the user it logs in as. */
	user: string | null;
	/** The technology the last test recognized (a logo slug in server/logos), else null. */
	tech: string | null;
	check: { ok: boolean; detail: string; at: string } | null;
	agents: number[];
	/** ssh: each granted agent's public key, to add to the host's authorized_keys. */
	keys: { agent: number; publicKey: string }[];
};

/** What a run gets: the service and, for tcp and ssh, the local port its tunnel listens on. */
export type RunService = Pick<InternalService, 'name' | 'description' | 'kind' | 'host' | 'port'> & {
	local: number | null;
	/** ssh: its user and this agent's private key (OpenSSH). */
	user?: string | null;
	key?: string;
};

/** What the proxy gets for a run: where each granted host:port may go. */
export type ProxyService = { host: string; port: number; target: string | null; kind: InternalKind };

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const USER = /^[a-z_][a-z0-9_.-]{0,31}$/i;

const normHost = (h: unknown) =>
	String(h ?? '')
		.trim()
		.toLowerCase()
		.replace(/\.$/, '');
const validHost = (h: string) => (IPV4.test(h) ? h.split('.').every((n) => Number(n) <= 255) : HOST.test(h));

/** «host» or «host:port» (where the proxy connects); null when empty. */
function parseTarget(raw: unknown): string | null {
	const t = normHost(raw);
	if (!t) return null;
	const m = t.match(/^([^:]+)(?::(\d{1,5}))?$/);
	if (!m || !validHost(m[1]) || (m[2] && (Number(m[2]) < 1 || Number(m[2]) > 65535)))
		throw new Error('El destino es un host o IP, con :puerto opcional (192.168.20.30:5432).');
	return t;
}

export async function isDev(personId: number) {
	return !!(await row<{ dev: boolean }>('select dev from people where id = $1', [personId]))?.dev;
}

async function mustBeDev(personId: number) {
	if (!(await isDev(personId)))
		throw new Error('Sólo una persona con acceso de desarrollador (lo activa un admin) maneja servicios internos.');
}

export async function list(personId: number): Promise<InternalService[]> {
	return rows<InternalService>(
		`select s.id, s.name, s.description, s.kind, s.host, s.port, s.target, s.ssh_user as "user", s.tech,
		        case when s.checked_at is null then null
		             else json_build_object('ok', s.check_ok, 'detail', s.check_detail, 'at', s.checked_at) end as "check",
		        coalesce((select array_agg(g.agent_id order by g.agent_id) from internal_service_grants g
		                  where g.service_id = s.id), '{}') as agents,
		        coalesce((select json_agg(json_build_object('agent', k.agent_id, 'publicKey', k.public_key)
		                                  order by k.agent_id)
		                  from internal_service_keys k where k.service_id = s.id), '[]') as keys
		 from internal_services s where s.person_id = $1 order by s.name`,
		[personId],
	).then((r) =>
		r.map((s) => ({ ...s, agents: s.agents.map(Number), keys: s.keys.map((k) => ({ ...k, agent: Number(k.agent) })) })),
	);
}

/** What defines where a service is; validated. */
function parse(input: Record<string, unknown>) {
	const kind = String(input.kind ?? '') as InternalKind;
	if (!INTERNAL_KINDS.includes(kind)) throw new Error('El tipo es web, tcp o ssh.');
	const host = normHost(input.host);
	if (!validHost(host)) throw new Error('El host es un nombre o una IP (nas.cubytest.space, 192.168.20.30).');
	const port = Number(input.port || (kind === 'web' ? 443 : kind === 'ssh' ? 22 : NaN));
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('El puerto va de 1 a 65535.');
	return { kind, host, port, target: parseTarget(input.target) };
}

/** Creates or updates (by id) one of the person's services. */
export async function save(personId: number, input: Record<string, unknown>, id?: number) {
	await mustBeDev(personId);
	const name = String(input.name ?? '').trim();
	if (!NAME.test(name)) throw new Error('El nombre va en minúsculas, números y guiones (pg-erp, nas, mqtt).');
	const { kind, host, port, target } = parse(input);
	const user = kind === 'ssh' ? String(input.user ?? '').trim() || null : null;
	if (user && !USER.test(user)) throw new Error('El usuario de SSH va sin espacios (deploy, ubuntu).');
	const description = String(input.description ?? '')
		.trim()
		.slice(0, 300);
	try {
		if (id !== undefined) {
			// Somewhere else: what the last test found no longer says anything.
			const done = await exec(
				`update internal_services set name = $3, description = $4, kind = $5, host = $6, port = $7, target = $8,
				 ssh_user = $9, updated_at = now(),
				 tech = case when (kind, host, port, target) is not distinct from ($5, $6, $7, $8) then tech end,
				 checked_at = case when (kind, host, port, target) is not distinct from ($5, $6, $7, $8) then checked_at end
				 where id = $1 and person_id = $2`,
				[id, personId, name, description, kind, host, port, target, user],
			);
			if (!done) throw new Error('No existe ese servicio.');
		} else
			id = Number(
				(await row<{ id: number }>(
					`insert into internal_services (person_id, name, description, kind, host, port, target, ssh_user)
						 values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
					[personId, name, description, kind, host, port, target, user],
				))!.id,
			);
	} catch (e) {
		if ((e as { code?: string }).code === '23505') throw new Error(`Ya tienes un servicio «${name}».`);
		throw e;
	}
	await syncKeys(id);
	await refreshWebHosts();
	return list(personId);
}

export async function remove(personId: number, id: number) {
	await exec('delete from internal_services where id = $1 and person_id = $2', [id, personId]);
	await refreshWebHosts();
	return list(personId);
}

/** The whole list of agents that have it; only the person's own agents count. */
export async function grant(personId: number, id: number, agentIds: unknown) {
	await mustBeDev(personId);
	const want = Array.isArray(agentIds) ? [...new Set(agentIds.map(Number).filter(Number.isInteger))] : [];
	await tx(async (c) => {
		const s = await row(
			'select id from internal_services where id = $1 and person_id = $2 for update',
			[id, personId],
			c,
		);
		if (!s) throw new Error('No existe ese servicio.');
		await exec('delete from internal_service_grants where service_id = $1', [id], c);
		await exec(
			`insert into internal_service_grants (service_id, agent_id)
			 select $1, a.id from agents a where a.id = any($2::bigint[]) and a.person_id = $3 and a.deleted_at is null`,
			[id, want, personId],
			c,
		);
	});
	await syncKeys(id);
	return list(personId);
}

/**
 * An ed25519 key pair in OpenSSH's formats: the public line (authorized_keys) and the private key file
 * (openssh-key-v1, unencrypted: it is sealed at rest and lives only in the agent's sandbox).
 */
export function sshKeyPair(comment: string) {
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
	const priv = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url');
	const u32 = (n: number) => {
		const b = Buffer.alloc(4);
		b.writeUInt32BE(n);
		return b;
	};
	const str = (b: Buffer | string) => {
		const body = typeof b === 'string' ? Buffer.from(b) : b;
		return Buffer.concat([u32(body.length), body]);
	};
	const blob = Buffer.concat([str('ssh-ed25519'), str(pub)]);
	const check = randomBytes(4);
	let secret = Buffer.concat([
		check,
		check,
		str('ssh-ed25519'),
		str(pub),
		str(Buffer.concat([priv, pub])),
		str(comment),
	]);
	const pad = (8 - (secret.length % 8)) % 8;
	secret = Buffer.concat([secret, Buffer.from(Array.from({ length: pad }, (_, i) => i + 1))]);
	const file = Buffer.concat([
		Buffer.from('openssh-key-v1\0'),
		str('none'),
		str('none'),
		str(''),
		u32(1),
		str(blob),
		str(secret),
	]);
	const pem = file
		.toString('base64')
		.match(/.{1,70}/g)!
		.join('\n');
	return {
		publicKey: `ssh-ed25519 ${blob.toString('base64')} ${comment}`,
		privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${pem}\n-----END OPENSSH PRIVATE KEY-----\n`,
	};
}

/** An ssh service has one key per agent it is granted to; revoking it (or another kind) drops it. */
async function syncKeys(serviceId: number) {
	const s = await row<{ kind: InternalKind; name: string }>('select kind, name from internal_services where id = $1', [
		serviceId,
	]);
	if (!s) return;
	await exec(
		`delete from internal_service_keys k where k.service_id = $1 and ($2 <> 'ssh' or not exists
		   (select 1 from internal_service_grants g where g.service_id = k.service_id and g.agent_id = k.agent_id))`,
		[serviceId, s.kind],
	);
	if (s.kind !== 'ssh') return;
	const missing = await rows<{ agent_id: number; agent: string }>(
		`select g.agent_id, a.name as agent from internal_service_grants g join agents a on a.id = g.agent_id
		 where g.service_id = $1 and not exists
		   (select 1 from internal_service_keys k where k.service_id = g.service_id and k.agent_id = g.agent_id)`,
		[serviceId],
	);
	for (const m of missing) {
		const pair = sshKeyPair(`agents-${m.agent}@${s.name}`.replace(/[^\w.@-]/g, '-'));
		await exec(
			`insert into internal_service_keys (service_id, agent_id, public_key, private_key) values ($1, $2, $3, $4)
			 on conflict do nothing`,
			[serviceId, m.agent_id, pair.publicKey, seal(pair.privateKey)],
		);
	}
}

/** Granted to the agent by its owner, while its owner is dev. */
async function granted(agentId: number) {
	return rows<
		Pick<InternalService, 'id' | 'name' | 'description' | 'kind' | 'host' | 'port' | 'target' | 'user'> & {
			key: string | null;
		}
	>(
		`select s.id, s.name, s.description, s.kind, s.host, s.port, s.target, s.ssh_user as "user", k.private_key as key
		 from internal_services s
		 join internal_service_grants g on g.service_id = s.id
		 left join internal_service_keys k on k.service_id = s.id and k.agent_id = g.agent_id
		 join agents a on a.id = g.agent_id and a.person_id = s.person_id
		 join people p on p.id = s.person_id and p.dev
		 where g.agent_id = $1 order by s.name`,
		[agentId],
	);
}

/** The browser's forwarder in the sandbox (its PAC and its CONNECTs), sandbox/internal.mjs. */
export const BROWSER_PAC_PORT = 17890;
// Ports of the sandbox's own: the supervisor's API, Chrome's debugging and stream, the browser's forwarder.
const RESERVED = new Set([7777, 9222, 9223, BROWSER_PAC_PORT]);

/** A stable local port per tcp/ssh service of the run: 10000 + its port when free, else the next free one. */
export function localPorts<T extends { kind: InternalKind; port: number }>(services: T[]) {
	const used = new Set<number>();
	return services.map((s) => {
		if (s.kind === 'web') return { ...s, local: null };
		let p = s.port + 10000 <= 65535 && s.port + 10000 > 1024 ? s.port + 10000 : 40000;
		while (used.has(p) || RESERVED.has(p)) p++;
		used.add(p);
		return { ...s, local: p };
	});
}

/** For a run's start: what its supervisor opens and its prompt names. */
export async function forRun(agentId: number): Promise<RunService[]> {
	return localPorts(await granted(agentId)).map(({ name, description, kind, host, port, local, user, key }) => ({
		name,
		description,
		kind,
		host,
		port,
		local,
		...(kind === 'ssh' ? { user, ...(key ? { key: open(key) } : {}) } : {}),
	}));
}

/** For the proxy, per live run: only what its agent was granted, while its owner is dev. */
export async function forProxy(agentId: number): Promise<ProxyService[]> {
	return (await granted(agentId)).map(({ host, port, target, kind }) => ({ host, port, target, kind }));
}

export type ProbeResult = { ok: boolean; tech: string | null; detail: string; warning?: string };
export type Prober = (service: {
	kind: InternalKind;
	host: string;
	port: number;
	target: string | null;
}) => Promise<ProbeResult>;

/**
 * «Probar conexión»: reaches the service by the agents' own route (the egress proxy's network, Docker's
 * probeInternal) and says what answered. With the id of a saved one that still points there, it is remembered:
 * its technology becomes its logo in Apps.
 */
export async function test(personId: number, input: Record<string, unknown>, probe: Prober, id?: number) {
	await mustBeDev(personId);
	const where = parse(input);
	let result: ProbeResult;
	try {
		result = await probe(where);
	} catch (e) {
		result = { ok: false, tech: null, detail: (e as Error).message };
	}
	if (id !== undefined)
		await exec(
			`update internal_services set tech = $7, check_ok = $8, check_detail = $9, checked_at = now()
			 where id = $1 and person_id = $2 and (kind, host, port, target) is not distinct from ($3, $4, $5, $6)`,
			[id, personId, where.kind, where.host, where.port, where.target, result.tech, result.ok, result.detail],
		);
	return result;
}

/** The usual technology of a port, for a tcp service never tested. */
const PORT_TECH: Record<number, string> = {
	5432: 'postgresql',
	3306: 'mysql',
	6379: 'redis',
	1883: 'mqtt',
	8883: 'mqtt',
	5672: 'rabbitmq',
	27017: 'mongodb',
	8086: 'influxdb',
	9200: 'elasticsearch',
};
/** Its logo slug: what the last test recognized, else (never tested) its port's usual one; null: generic. */
export const techOf = (s: Pick<InternalService, 'tech' | 'kind' | 'port' | 'check'>) =>
	s.tech ?? (s.kind === 'tcp' && !s.check ? (PORT_TECH[s.port] ?? null) : null);

// The favicon resolver may fetch a web service's icon from the LAN (its tile in Apps): the hosts of every
// dev's web services, refreshed when they change.
let webHosts = new Set<string>();
export async function refreshWebHosts() {
	webHosts = new Set(
		(
			await rows<{ host: string }>(
				"select distinct s.host from internal_services s join people p on p.id = s.person_id and p.dev where s.kind = 'web'",
			)
		).map((r) => r.host),
	);
}
export const isWebHost = (host: string) => webHosts.has(normHost(host));

/** The admin's switch. Off: nothing of theirs is delivered or routed from the next connection on. */
export async function setDev(personId: number, on: boolean) {
	if (!(await exec('update people set dev = $2 where id = $1', [personId, !!on]))) throw new Error('No existe.');
	await refreshWebHosts();
}
