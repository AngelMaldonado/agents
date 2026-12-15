// Device / bridge tokens (chefsito#3): long-lived, revocable tokens authenticated via
// `Authorization: Device <token>` on `/api/*` and `/ws`. Stored as sha256 only, never grant admin,
// and optionally scoped to a single agent (`agent_id`).
import { randomBytes } from 'node:crypto';
import { exec, hash, row, rows } from './db';
import type { Person } from './people';

export const TOKEN_PREFIX = 'agd_';

export type DeviceAuth = {
	id: number;
	person: Person;
	agentId: number | null;
	label: string;
};

export type DeviceRow = {
	id: number;
	person_id: number;
	person_name: string;
	agent_id: number | null;
	agent_name: string | null;
	label: string;
	created_at: number;
	last_seen_at: number | null;
	revoked_at: number | null;
};

/** Extracts `<token>` from `Authorization: Device <token>`, or null if the header is absent/other scheme. */
export function parseDeviceHeader(header: string | undefined): string | null {
	if (!header) return null;
	const m = /^Device\s+(\S+)\s*$/i.exec(header.trim());
	return m ? m[1] : null;
}

/** Authenticates a raw device token, updating `last_seen_at`. Never grants admin. */
export async function authenticate(token: string | undefined): Promise<DeviceAuth | null> {
	if (!token) return null;
	const r = await row<{
		device_id: number;
		agent_id: number | null;
		label: string;
		id: number;
		name: string;
		avatar_seed: string;
	}>(
		`update devices d set last_seen_at = now()
		 from people p
		 where d.token_hash = $1
		   and d.revoked_at is null
		   and p.id = d.person_id
		   and (d.agent_id is null or exists(select 1 from agents a where a.id = d.agent_id and a.deleted_at is null))
		 returning d.id as device_id, d.agent_id, d.label, p.id, p.name, p.avatar_seed`,
		[hash(token)],
	);
	if (!r) return null;
	return {
		id: r.device_id,
		agentId: r.agent_id,
		label: r.label,
		person: { id: r.id, name: r.name, avatar_seed: r.avatar_seed, admin: false },
	};
}

export function list() {
	return rows<DeviceRow>(
		`select d.id, d.person_id, p.name as person_name, d.agent_id, a.name as agent_name,
		        d.label, d.created_at, d.last_seen_at, d.revoked_at
		 from devices d
		 join people p on p.id = d.person_id
		 left join agents a on a.id = d.agent_id
		 order by d.id desc`,
	);
}

/** Creates a device token for `personId` (optionally scoped to `agentId`). Returns the plain token once. */
export async function create(input: { personId: number; label: string; agentId?: number | null }) {
	const personId = Number(input.personId);
	if (!Number.isSafeInteger(personId) || personId < 1) throw new Error('Persona inválida.');
	const label = String(input.label ?? '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 80);
	if (!label) throw new Error('Escribe una etiqueta para el dispositivo.');
	const person = await row<{ id: number; name: string }>('select id, name from people where id = $1', [personId]);
	if (!person) throw new Error('La persona no existe.');

	let agentId: number | null = null;
	let agentName: string | null = null;
	if (input.agentId !== undefined && input.agentId !== null && input.agentId !== ('' as unknown)) {
		agentId = Number(input.agentId);
		if (!Number.isSafeInteger(agentId) || agentId < 1) throw new Error('Agente inválido.');
		const a = await row<{ id: number; name: string }>(
			`select a.id, a.name from agents a
			 where a.id = $1 and a.deleted_at is null
			   and (a.person_id = $2 or exists(select 1 from agent_shares s where s.agent_id = a.id and s.person_id = $2))`,
			[agentId, personId],
		);
		if (!a) throw new Error('El agente no existe o no pertenece/está compartido con esa persona.');
		agentName = a.name;
	}

	const token = `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
	const inserted = (await row<{ id: number; created_at: number }>(
		`insert into devices (token_hash, person_id, agent_id, label)
		 values ($1, $2, $3, $4)
		 returning id, created_at`,
		[hash(token), personId, agentId, label],
	))!;
	const device: DeviceRow = {
		id: inserted.id,
		person_id: person.id,
		person_name: person.name,
		agent_id: agentId,
		agent_name: agentName,
		label,
		created_at: inserted.created_at,
		last_seen_at: null,
		revoked_at: null,
	};
	return { device, token };
}

/** Revokes a device token; returns true if the device existed (even if already revoked). */
export async function revoke(id: number): Promise<boolean> {
	if (!Number.isSafeInteger(id) || id < 1) return false;
	const n = await exec('update devices set revoked_at = coalesce(revoked_at, now()) where id = $1', [id]);
	return n > 0;
}

// Explicit allowlist of API routes a device token may call. Admin, keys, proxy, vault, access,
// internal-services, terminal/desktop, and account management are never allowed for device tokens.
const AGENT_ROUTE = /^\/api\/agents\/(\d+)(?:\/(tasks|conversations)(?:\/(\d+)(?:\/(messages))?)?)$/;
const TASK_ROUTE = /^\/api\/tasks\/(\d+)(?:\/(cancel|steer|help|help\/item|files\/[^/]+(?:\/preview)?))?$/;

/** Checks whether a device token may access `method` + `path` (and enforces `agentId` when scoped). */
export function allowsApiRoute(method: string, path: string, scopedAgentId: number | null): boolean {
	const m = method.toUpperCase();
	if (m === 'GET' && (path === '/api/me' || path === '/api/agents')) return true;

	const am = AGENT_ROUTE.exec(path);
	if (am) {
		const routeAgentId = Number(am[1]);
		if (scopedAgentId !== null && routeAgentId !== scopedAgentId) return false;
		const section = am[2];
		const convId = am[3];
		const sub = am[4];
		if (section === 'tasks' && !convId && m === 'GET') return true;
		if (section === 'conversations' && !convId && (m === 'GET' || m === 'POST')) return true;
		if (section === 'conversations' && convId && !sub && m === 'GET') return true;
		if (section === 'conversations' && convId && sub === 'messages' && m === 'POST') return true;
		return false;
	}

	const tm = TASK_ROUTE.exec(path);
	if (tm) {
		const action = tm[2];
		if (!action && m === 'GET') return true;
		if (action && action.startsWith('files/') && m === 'GET') return true;
		if ((action === 'cancel' || action === 'steer' || action === 'help' || action === 'help/item') && m === 'POST')
			return true;
		return false;
	}

	return false;
}
