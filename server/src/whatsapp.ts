// WhatsApp with Agents' own numbers (#18), through the bridge in ../../whatsapp (whatsmeow, any number
// of linked devices). Any person links their numbers by QR; an admin also offers public numbers (with
// an alias, anyone may pick them) and private ones (admins only). Each agent talks through the number its
// owner picked. Whoever manages a number keeps its allow list (attended; each phone may be a person of
// Agents, who reaches their own and shared agents there, or a guest of the number's owner) and its block
// list (refused); any other phone is ignored. The number only answers: it never writes first.
// /agente switches between the agents of that number the phone may use.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { row, rows, exec, tx, DATA_DIR } from './db';
import { receive, EXTERNAL_ROLE } from './inbox';

/** How long an external contact's chat with an agent stays open for their answers (Cuby's longest thread: 7 days). */
const EXTERNAL_HOURS = 168;
import { whatsappConversation } from './conversations';
import { decodeHelp } from './help';
import { parseRepairDecision } from '../../shared/self-maintenance';
import * as cuby from './cuby-whatsapp';
import * as sim from './whatsapp-sim';
import * as log from './whatsapp-log';
import { TZ } from './channels';
import * as aliases from './aliases';
import { inQuietHours, quietHours, settings } from './settings';
import type { Person } from './people';

// Read on each use: the bridge's address and secret come from the environment.
const URL_ = () => process.env.AGENTS_WHATSAPP_URL ?? '';
/** Where people open Agents (links in messages). */
const PUBLIC_URL = () => (process.env.AGENTS_PUBLIC_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
const SECRET = () => process.env.AGENTS_WHATSAPP_SECRET ?? '';
/** Without a bridge (URL and secret) this server has no WhatsApp. */
export const enabled = () => !!URL_() && !!SECRET();
/** WhatsApp in this server: Agents' own bridge, the cuby-whatsapp integration, or both. */
export const available = () => enabled() || cuby.active();
const PHONE = /^[0-9]{8,15}$/;
const ALIAS = 60;
const LIST_MAX = 200;
/**
 * A phone as digits with its country code, one way per line: WhatsApp still names many Mexican mobiles
 * 521 + 10 digits while their E.164 number (what the web's country picker gives) is 52 + 10 digits.
 */
export const canonical = (raw: unknown) => {
	const d = String(raw ?? '').replace(/\D/g, '');
	return /^521\d{10}$/.test(d) ? `52${d.slice(3)}` : d;
};

export function checkSecret(header: string | undefined) {
	if (!enabled() || !header) return false;
	const a = Buffer.from(header),
		b = Buffer.from(SECRET());
	return a.length === b.length && timingSafeEqual(a, b);
}

async function bridge<T = any>(method: string, path: string, body?: unknown, timeoutMs = 60_000): Promise<T> {
	if (!enabled()) throw new Error('Este servidor no tiene el puente de WhatsApp configurado.');
	const res = await fetch(`${URL_()}${path}`, {
		method,
		headers: { 'x-agents-secret': SECRET(), 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(timeoutMs),
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error((data as { error?: string }).error ?? `El puente de WhatsApp respondió ${res.status}.`);
	return data as T;
}

// ---------- numbers ----------

type NumberRow = {
	id: number;
	owner_id: number;
	owner_name: string;
	scope: 'personal' | 'public' | 'private';
	alias: string;
	jid: string | null;
	phone: string | null;
	name: string;
	status: 'pairing' | 'linked' | 'unlinked' | 'failed';
	/** An awake agent sleeps after this many minutes without messages. */
	sleep_minutes: number;
	/** 'cuby': the company number through the cuby-whatsapp integration. */
	provider: 'bridge' | 'cuby';
	/** It hosts every person's groups «Agentes <owner>». */
	groups: boolean;
	created_at: number;
};
export type WhatsAppNumber = Omit<NumberRow, 'jid'> & {
	/** linked and the bridge has it connected right now */
	state: 'connected' | 'connecting' | 'down' | NumberRow['status'];
	mine: boolean;
	/** may rename, change who sees it or remove it */
	manage: boolean;
	label: string;
};

const SELECT = `select n.id, n.owner_id, p.name as owner_name, n.scope, n.alias, n.jid, n.phone, n.name, n.status, n.sleep_minutes, n.provider, n.groups,
	(extract(epoch from n.created_at)*1000)::bigint as created_at
	from whatsapp_numbers n join people p on p.id = n.owner_id`;
/** Who may see a number: its owner, everyone if public, admins if private. */
const VISIBLE = `n.deleted_at is null and (n.owner_id = $1 or n.scope = 'public' or (n.scope = 'private' and $2))`;
/**
 * Who edits a number: a personal one, its owner; a public or private one (Cuby WhatsApp too), only an
 * admin right now. Who added it does not keep it when they stop being admin (#18, Angel 2-nov-2026).
 */
const manages = (me: Person, n: Pick<NumberRow, 'owner_id' | 'scope'>) =>
	n.scope === 'personal' ? n.owner_id === me.id : me.admin;
const label = (n: Pick<NumberRow, 'alias' | 'name' | 'phone'>) =>
	n.alias || n.name || (n.phone ? `+${n.phone}` : 'Número sin vincular');

/** What the bridge says about each linked device right now, by JID; empty when it does not answer. */
async function live(): Promise<Map<string, string> | null> {
	if (!enabled()) return null;
	try {
		const r = await bridge<{ numbers: { jid: string; state: string }[] }>('GET', '/numbers', undefined, 5000);
		return new Map(r.numbers.map((n) => [n.jid, n.state]));
	} catch {
		return null;
	}
}

function view(me: Person, n: NumberRow, states: Map<string, string> | null): WhatsAppNumber {
	const { jid, ...rest } = n;
	const state: WhatsAppNumber['state'] =
		n.provider === 'cuby'
			? cuby.state()
			: n.status !== 'linked'
				? n.status
				: !states
					? 'down'
					: ((states.get(jid ?? '') as 'connected' | 'connecting' | undefined) ?? 'unlinked');
	return { ...rest, state, mine: n.owner_id === me.id, manage: manages(me, n), label: label(n) };
}

/**
 * What the status indicator reads (whatsapp-status.ts): every linked or logged-out number (the company one while
 * it is on), what the bridge says of each, and why the bridge did not answer.
 */
export async function healthRaw() {
	const list = (
		await rows<NumberRow>(`${SELECT} where n.deleted_at is null and n.status in ('linked', 'unlinked') order by n.id`)
	).filter((n) => n.provider !== 'cuby' || cuby.active());
	let states: Map<string, string> | null = null,
		bridgeError: string | null = null;
	if (enabled() && list.some((n) => n.provider === 'bridge'))
		try {
			const r = await bridge<{ numbers: { jid: string; state: string }[] }>('GET', '/numbers', undefined, 5000);
			states = new Map(r.numbers.map((n) => [n.jid, n.state]));
		} catch (err) {
			bridgeError = (err as Error).message.slice(0, 300);
		}
	return {
		numbers: list.map((n) => ({ ...n, label: label(n) })),
		states,
		bridgeError,
		cuby: cuby.adminView().status,
	};
}

/** The numbers this person sees: theirs, the public ones and, for an admin, the private ones. */
export async function numbers(me: Person) {
	const list = await rows<NumberRow>(
		// A pairing in progress lives in its dialog, not in the list.
		`${SELECT} where ${VISIBLE} and n.status not in ('failed', 'pairing') order by (n.owner_id = $1) desc, n.scope, n.created_at`,
		[me.id, me.admin],
	);
	const states = await live();
	return {
		available: available(),
		bridge: !enabled() ? 'off' : states ? 'up' : 'down',
		numbers: list.map((n) => view(me, n, states)),
	};
}

async function own(me: Person, id: number) {
	const n = await row<NumberRow>(`${SELECT} where n.id = $1 and n.deleted_at is null`, [id]);
	if (!n || !manages(me, n)) throw new Error('Ese número no existe o no lo administras.');
	return n;
}

const cleanAlias = (alias: unknown) =>
	String(alias ?? '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, ALIAS);
function cleanScope(me: Person, scope: unknown): NumberRow['scope'] {
	const s = scope === 'public' || scope === 'private' ? scope : 'personal';
	if (s !== 'personal' && !me.admin) throw new Error('Sólo un admin ofrece números públicos o privados.');
	return s;
}

/** Starts linking a new number: the person scans the QR that pairing() shows. */
export async function add(me: Person, input: { scope?: unknown; alias?: unknown }) {
	if (!enabled()) throw new Error('Este servidor no tiene el puente de WhatsApp configurado.');
	const scope = cleanScope(me, input.scope);
	const alias = cleanAlias(input.alias);
	if (scope === 'public' && !alias)
		throw new Error('Un número público necesita un alias para que los demás lo reconozcan.');
	// A pairing left open (the person closed the window) is replaced, not piled up.
	await exec(
		"update whatsapp_numbers set status = 'failed', deleted_at = now() where owner_id = $1 and status = 'pairing' and deleted_at is null",
		[me.id],
	);
	const n = await row<{ id: number }>(
		'insert into whatsapp_numbers (owner_id, scope, alias) values ($1, $2, $3) returning id',
		[me.id, scope, alias],
	);
	await bridge('POST', '/pairings', { ref: String(n!.id) });
	return { id: n!.id, ...(await pairing(me, n!.id)) };
}

/** A pairing's QR while it waits, and the number once it linked (or why it failed). */
export async function pairing(me: Person, id: number) {
	const n = await own(me, id);
	if (n.status !== 'pairing') return { state: n.status, number: view(me, n, await live()) };
	let p: { state: string; qr?: string; error?: string; jid?: string; phone?: string; name?: string };
	try {
		p = await bridge('GET', `/pairings/${id}`, undefined, 5000);
	} catch (err) {
		await exec("update whatsapp_numbers set status = 'failed', deleted_at = now() where id = $1", [id]);
		return { state: 'failed', error: `La vinculación se perdió: ${(err as Error).message}` };
	}
	if (p.state === 'linked') {
		const done = await linked({ ref: String(id), jid: p.jid, phone: p.phone, name: p.name });
		if (done.error) return { state: 'failed', error: done.error };
		const fresh = await own(me, id);
		return { state: 'linked', number: view(me, fresh, await live()) };
	}
	if (p.state === 'failed') {
		await exec("update whatsapp_numbers set status = 'failed', deleted_at = now() where id = $1", [id]);
		return { state: 'failed', error: p.error ?? 'La vinculación no se completó.' };
	}
	return { state: 'pairing', qr: p.qr ?? null };
}

/**
 * A pairing linked (the bridge's event, or the page that was waiting for it). A phone is linked once:
 * relinking one's own number replaces the old device; somebody else's number is refused and unlinked.
 */
export async function linked(e: { ref?: unknown; jid?: unknown; phone?: unknown; name?: unknown }) {
	const id = Number(e.ref),
		jid = String(e.jid ?? ''),
		phone = String(e.phone ?? '');
	if (!Number.isSafeInteger(id) || !jid || !PHONE.test(phone)) throw new Error('Vinculación inválida.');
	const n = await row<NumberRow>(`${SELECT} where n.id = $1 and n.deleted_at is null`, [id]);
	if (!n) return { error: 'Esa vinculación ya no existe.' };
	if (n.status === 'linked') return { ok: true }; // the event and the page both saw it
	const other = await row<{ id: number; owner_id: number; jid: string | null }>(
		"select id, owner_id, jid from whatsapp_numbers where phone = $1 and status = 'linked' and deleted_at is null and id <> $2",
		[phone, id],
	);
	if (other && other.owner_id !== n.owner_id) {
		await bridge('DELETE', `/numbers/${encodeURIComponent(jid)}`).catch(() => {});
		await exec("update whatsapp_numbers set status = 'failed', deleted_at = now() where id = $1", [id]);
		return { error: 'Ese número ya lo agregó otra persona en Agents.' };
	}
	await tx(async (c) => {
		if (other) {
			// The same person linked their number again: the new device takes the old one's place.
			await exec("update whatsapp_numbers set status = 'unlinked', deleted_at = now() where id = $1", [other.id], c);
			await exec('update agents set whatsapp_number_id = $2 where whatsapp_number_id = $1', [other.id, id], c);
			await exec(
				'insert into whatsapp_phones (number_id, phone, list, person_id, label) select $2, phone, list, person_id, label from whatsapp_phones where number_id = $1 on conflict do nothing',
				[other.id, id],
				c,
			);
		}
		await exec(
			"update whatsapp_numbers set status = 'linked', jid = $2, phone = $3, name = $4 where id = $1",
			[id, jid, phone, String(e.name ?? '').slice(0, 80)],
			c,
		);
	});
	if (other?.jid) await bridge('DELETE', `/numbers/${encodeURIComponent(other.jid)}`).catch(() => {});
	return { ok: true };
}

export async function update(
	me: Person,
	id: number,
	input: { alias?: unknown; scope?: unknown; sleepMinutes?: unknown; groups?: unknown },
) {
	const n = await own(me, id);
	// An admin picks which public or private number hosts everyone's groups (only one does).
	if (input.groups !== undefined && !!input.groups !== n.groups) {
		if (!me.admin || n.scope === 'personal')
			throw new Error('Sólo un admin elige el número de los grupos, entre los públicos o privados.');
		await tx(async (c) => {
			await exec('update whatsapp_numbers set groups = false where groups', [], c);
			if (input.groups) await exec('update whatsapp_numbers set groups = true where id = $1', [id], c);
		});
		void syncGroups();
	}
	// The company number is everyone's to pick.
	const scope = input.scope === undefined || n.provider === 'cuby' ? n.scope : cleanScope(me, input.scope);
	const alias = input.alias === undefined ? n.alias : cleanAlias(input.alias);
	if (scope === 'public' && !alias) throw new Error('Un número público necesita un alias.');
	const sleep = input.sleepMinutes === undefined ? n.sleep_minutes : Number(input.sleepMinutes);
	if (!Number.isInteger(sleep) || sleep < 5 || sleep > 1440)
		throw new Error('El agente se duerme entre 5 y 1440 minutos (24 h) sin mensajes.');
	await exec('update whatsapp_numbers set scope = $2, alias = $3, sleep_minutes = $4 where id = $1', [
		id,
		scope,
		alias,
		sleep,
	]);
	return numbers(me);
}

/** Unlinks a number from Agents (and from the phone's linked devices); its agents lose WhatsApp. */
export async function remove(me: Person, id: number) {
	const n = await own(me, id);
	if (n.provider === 'cuby') throw new Error('Cuby WhatsApp se activa y desactiva en Administración.');
	if (n.jid) await bridge('DELETE', `/numbers/${encodeURIComponent(n.jid)}`);
	else if (n.status === 'pairing') await bridge('DELETE', `/pairings/${id}`).catch(() => {});
	await tx(async (c) => {
		await exec("update whatsapp_numbers set status = 'unlinked', deleted_at = now() where id = $1", [id], c);
		await exec('update agents set whatsapp_number_id = null where whatsapp_number_id = $1', [id], c);
	});
	return numbers(me);
}

/** WhatsApp closed a number's session (unlinked from the phone, or expired). */
export async function loggedOut(e: { number?: unknown }) {
	await exec("update whatsapp_numbers set status = 'unlinked' where jid = $1 and deleted_at is null", [
		String(e.number ?? ''),
	]);
	return { ok: true };
}

// ---------- who may write: the allow and block lists ----------

type Phone = {
	phone: string;
	label: string;
	personId: number | null;
	personName: string | null;
	external: boolean;
	direct: boolean;
};

/** A number's lists, and the people an allow entry may be (who writes from that phone). */
export async function lists(me: Person, id: number) {
	await own(me, id);
	const phones = await rows<Phone & { list: 'allow' | 'block' }>(
		`select w.phone, w.list, w.label, w.person_id as "personId", p.name as "personName", w.external, w.direct
		 from whatsapp_phones w left join people p on p.id = w.person_id where w.number_id = $1 order by w.created_at, w.phone`,
		[id],
	);
	return {
		allow: phones.filter((p) => p.list === 'allow').map(({ list: _, ...p }) => p),
		block: phones
			.filter((p) => p.list === 'block')
			.map(({ list: _, personId: __, personName: ___, external: ____, direct: _____, ...p }) => p),
		people: await rows<{ id: number; name: string }>('select id, name from people order by name, id'),
	};
}

/** Replaces both lists. A phone is in one list at most; an allow entry may name a person. */
export async function setLists(me: Person, id: number, input: { allow?: unknown; block?: unknown }) {
	const n = await own(me, id);
	const clean = (list: unknown, kind: 'allow' | 'block') =>
		(Array.isArray(list) ? list : []).map((e: any) => {
			const phone = canonical(e?.phone);
			if (!PHONE.test(phone))
				throw new Error(`«${e?.phone ?? ''}» no es un número válido: elige el país y escribe el número.`);
			const personId = kind === 'allow' && e?.personId ? Number(e.personId) : null;
			const external = kind === 'allow' && !personId && !!e?.external;
			return {
				phone,
				kind,
				personId,
				// A external is a guest (no person) the agents write to one to one, never in a group.
				external,
				// A direct guest talks one to one with a single agent, never in a group.
				direct: kind === 'allow' && !personId && !external && !!e?.direct,
				label: String(e?.label ?? '')
					.trim()
					.slice(0, 60),
			};
		});
	const all = [...clean(input.allow, 'allow'), ...clean(input.block, 'block')];
	// The number's own phone cannot write to it: WhatsApp's «Mensaje para ti» chat is the account itself,
	// which the bridge never takes as a message.
	const self = n.phone ? canonical(n.phone) : null;
	if (self && all.some((e) => e.phone === self))
		throw new Error(
			`+${n.phone} es este mismo número: no puede escribirse a sí mismo. Agrega los teléfonos desde los que le escribirán.`,
		);
	if (all.length > LIST_MAX) throw new Error(`Hasta ${LIST_MAX} números entre las dos listas.`);
	const seen = new Set<string>();
	for (const e of all) {
		if (seen.has(e.phone)) throw new Error(`+${e.phone} está repetido: va en una sola lista, una vez.`);
		seen.add(e.phone);
	}
	const people = new Set(
		(
			await rows<{ id: number }>('select id from people where id = any($1::bigint[])', [
				all.map((e) => e.personId ?? 0),
			])
		).map((p) => Number(p.id)),
	);
	if (all.some((e) => e.personId !== null && !people.has(e.personId))) throw new Error('Esa persona ya no existe.');
	// A direct guest talks to one agent: one already switched on for several cannot become one.
	for (const e of all.filter((x) => x.direct)) {
		const on = await directAgents(id, e.phone);
		if (on.length > 1)
			throw new Error(
				`+${e.phone} está encendido en ${on.length} agentes (${on.map((a) => a.name).join(', ')}): un invitado directo habla con uno solo. Que sus dueños lo apaguen en los demás (Canales → Quién le escribe por WhatsApp).`,
			);
	}
	await tx(async (c) => {
		await exec('delete from whatsapp_phones where number_id = $1', [id], c);
		for (const e of all)
			await exec(
				'insert into whatsapp_phones (number_id, phone, list, person_id, label, external, direct) values ($1, $2, $3, $4, $5, $6, $7)',
				[id, e.phone, e.kind, e.personId, e.label, e.external, e.direct],
				c,
			);
		// A phone that is no longer a direct guest leaves its one-to-one chat.
		await exec(
			'delete from whatsapp_direct_chats d where d.number_id = $1 and not exists (select 1 from whatsapp_phones p where p.number_id = $1 and p.phone = d.phone and p.direct)',
			[id],
			c,
		);
		// A phone that may no longer write stops talking to its agent.
		await exec(
			"delete from whatsapp_chats w where w.number_id = $1 and not exists (select 1 from whatsapp_phones p where p.number_id = $1 and p.phone = w.phone and p.list = 'allow')",
			[id],
			c,
		);
	});
	if (n.provider === 'cuby') await cuby.syncAllowlist(); // its allow list lives in cuby-whatsapp too
	void syncGroups(); // who has a group follows the lists
	return lists(me, id);
}

// ---------- the number of the groups ----------

/** The number that hosts everyone's groups: the one an admin marked, or the company number (Cuby). */
export async function groupNumber(): Promise<NumberRow | null> {
	const marked = await row<NumberRow>(`${SELECT} where n.deleted_at is null and n.status = 'linked' and n.groups`);
	if (marked) return marked;
	return cuby.active()
		? await row<NumberRow>(`${SELECT} where n.deleted_at is null and n.status = 'linked' and n.provider = 'cuby'`)
		: null;
}

// ---------- per agent ----------

export async function agentView(agentId: number, owner: Person) {
	const a = await row<{ whatsapp_notify: boolean; whatsapp_enabled: boolean }>(
		'select whatsapp_notify, whatsapp_enabled from agents where id = $1',
		[agentId],
	);
	const n = await groupNumber();
	const states = n?.provider === 'bridge' ? await live() : null;
	return {
		available: available(),
		number: n ? view(owner, n, states) : null,
		notify: !!a?.whatsapp_notify,
		/** The agent's WhatsApp channel (agent-contacts.ts): off, nothing goes in or out for it. */
		enabled: !!a?.whatsapp_enabled,
		contacts: n ? (await contacts(agentId, owner, n)).map(({ phone: _phone, ...c }) => c) : [],
	};
}

/**
 * Who of the groups number's allow list may talk to this agent (in their group «Agentes <owner>»), as its
 * owner sees it: their own phone, the people it is shared with and the number's guests. On a number they
 * do not manage, others' phones show only their last digits (each row has an opaque key to switch it).
 */
async function contacts(agentId: number, owner: Person, n: NumberRow) {
	const sees = manages(owner, n);
	const list = await rows<{
		phone: string;
		label: string;
		person_id: number | null;
		person_name: string | null;
		reach: boolean;
		choice: boolean | null;
		external: boolean;
		direct: boolean;
	}>(
		`select w.phone, w.label, w.person_id, p.name as person_name, x.enabled as choice, w.external, w.direct,
		   coalesce(w.person_id = a.person_id or exists (select 1 from agent_contacts k where k.agent_id = a.id and k.phone = w.phone), false) as reach
		 from whatsapp_phones w join agents a on a.id = $1
		 left join people p on p.id = w.person_id
		 left join whatsapp_agent_phones x on x.agent_id = a.id and x.number_id = w.number_id and x.phone = w.phone
		 where w.number_id = $2 and w.list = 'allow'
		 order by (w.person_id = a.person_id) desc nulls last, w.person_id is null, coalesce(p.name, w.label), w.phone`,
		[agentId, n.id],
	);
	return list
		.filter((c) => (c.person_id ? c.reach : true))
		.map((c) => ({
			key: createHash('sha256').update(`${n.id}:${c.phone}`).digest('hex').slice(0, 16),
			phone: c.phone,
			shown: sees || c.person_id === owner.id ? c.phone : `••••${c.phone.slice(-4)}`,
			name: c.person_name ?? (c.label || 'Invitado'),
			kind: (c.person_id === owner.id
				? 'owner'
				: c.person_id
					? 'person'
					: c.external
						? 'external'
						: c.direct
							? 'direct'
							: 'guest') as 'owner' | 'person' | 'guest' | 'external' | 'direct',
			enabled: c.choice ?? !!c.person_id,
		}));
}

/** Its contacts as its owner sees them, with their phones (the server's own views: Conversaciones). */
export async function contactsOf(agentId: number, owner: Person) {
	const n = await groupNumber();
	return n ? contacts(agentId, owner, n) : [];
}

/** The agents a guest is switched on for (a direct guest's is one at most). */
async function directAgents(numberId: number, phone: string) {
	return rows<{ id: number; name: string; owner_id: number }>(
		`select a.id, a.name, a.person_id as owner_id from whatsapp_agent_phones x join agents a on a.id = x.agent_id
		 where x.number_id = $1 and x.phone = $2 and x.enabled and a.deleted_at is null and a.whatsapp_enabled
		 order by x.updated_at desc, a.id`,
		[numberId, phone],
	);
}

/** The agent's owner switches one contact on or off for this agent; their groups follow. */
export async function setContact(agentId: number, owner: Person, input: { key?: unknown; enabled?: unknown }) {
	const n = await groupNumber();
	if (!n) throw new Error('No hay un número de WhatsApp para los grupos.');
	const c = (await contacts(agentId, owner, n)).find((x) => x.key === String(input.key ?? ''));
	if (!c) throw new Error('Ese contacto ya no está en la lista blanca del número.');
	if (c.kind === 'direct' && input.enabled) {
		const other = (await directAgents(n.id, c.phone)).find((a) => a.id !== agentId);
		if (other)
			throw new Error(
				`${c.name} es un invitado directo y ya habla con ${other.owner_id === owner.id ? `«${other.name}»` : 'un agente de otra persona'}: habla con un solo agente. Apágalo ahí primero.`,
			);
	}
	await exec(
		`insert into whatsapp_agent_phones (agent_id, number_id, phone, enabled) values ($1, $2, $3, $4)
		 on conflict (agent_id, number_id, phone) do update set enabled = excluded.enabled, updated_at = now()`,
		[agentId, n.id, c.phone, !!input.enabled],
	);
	void syncGroups();
	return agentView(agentId, owner);
}

/** Whether its owner hears its scheduled and webhook work, in their own group. */
export async function setAgent(agentId: number, owner: Person, input: { notify?: unknown }) {
	await exec('update agents set whatsapp_notify = $2 where id = $1', [agentId, !!input.notify]);
	return agentView(agentId, owner);
}

// ---------- the groups ----------

type Reachable = { id: number; name: string; owner_id: number };
type InboundFile = { name: string; mime: string; data: string };
type GroupRow = {
	id: number;
	number_id: number;
	owner_id: number;
	phone: string;
	person_id: number | null;
	ref: string | null;
	title: string;
	status: 'creating' | 'open' | 'closed' | 'failed';
	last_agent_id: number | null;
	last_conversation_id: number | null;
	pending: { agents: number[]; text: string } | null;
	/** Out of the group, and why (Cuby's group.member_left); null: in it. */
	member_out: 'list' | 'integration' | 'self' | 'reopen' | null;
	error: string | null;
	updated_at: number;
};
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * The owner's agents this member may use in their group: all of them for the owner; for anyone else, those that
 * have them among their contacts (agent_contacts) or switched on. Sharing an agent does not count.
 */
const groupAgents = (g: Pick<GroupRow, 'number_id' | 'owner_id' | 'phone' | 'person_id'>) =>
	rows<Reachable>(
		`select a.id, a.name, a.person_id as owner_id from agents a
		 where a.person_id = $1 and a.deleted_at is null and a.whatsapp_enabled
		   and ($4::bigint is null or $4::bigint = $1
		        or exists (select 1 from agent_contacts k where k.agent_id = a.id and k.phone = $3))
		   and coalesce((select x.enabled from whatsapp_agent_phones x where x.agent_id = a.id and x.number_id = $2 and x.phone = $3),
		                $4::bigint is not null)
		 order by a.name, a.id`,
		[g.owner_id, g.number_id, g.phone, g.person_id],
	);

/** The 1:1 send (a phone) or into a group (a group's address): the ids of what went out. */
async function deliver(
	n: Pick<NumberRow, 'jid' | 'provider'>,
	to: { phone?: string; group?: string; resolve?: boolean },
	text: string,
	files: InboundFile[] = [],
	personId?: number,
): Promise<string[]> {
	if (n.provider === 'cuby')
		return to.group
			? cuby.sendGroup(to.group, text, files, personId)
			: (await cuby.send(to.phone!, text, files, { personId }), []);
	const r = await bridge<{ ids?: string[] }>(
		'POST',
		`/numbers/${encodeURIComponent(n.jid!)}/send`,
		to.group ? { group: to.group, text, files } : { phone: to.phone, text, files, resolve: !!to.resolve },
		180_000,
	);
	return r.ids ?? [];
}

/**
 * Into a person's group. An agent's message goes under its name, and it becomes who that group's next
 * message goes to (in `conversationId` when given); a reply quoting it goes back to it.
 */
async function sayInGroup(
	n: NumberRow,
	g: GroupRow,
	agent: Reachable | null,
	text: string,
	files: InboundFile[] = [],
	conversationId: number | null = null,
) {
	// Conversaciones simuladas: another person's group stays in the simulator (the real one is not touched).
	// Its owner's own group is always real: what the agent tells its owner reaches them.
	if (agent && g.person_id !== agent.owner_id && (await sim.on(agent.id)))
		return sim.out(agent.id, `g:${g.phone}`, agent.name, text, files, { conversationId });
	const body = agent && text.trim() ? `*${agent.name}:* ${text}` : text;
	const ids = await deliver(n, { group: g.ref! }, body, files, agent?.owner_id ?? g.owner_id);
	if (!agent) return ids;
	await log.record(agent.id, `g:${g.phone}`, 'out', agent.name, text, files, { conversationId });
	for (const id of ids)
		await exec(
			`insert into whatsapp_outbound (number_id, message_id, group_id, agent_id, conversation_id, text)
			 values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
			[n.id, id, g.id, agent.id, conversationId, text.slice(0, 500)],
		);
	await exec(
		'update whatsapp_groups set last_agent_id = $2, last_conversation_id = $3, pending = null, updated_at = now() where id = $1',
		[g.id, agent.id, conversationId],
	);
	return ids;
}

const names = (list: Reachable[]) => list.map((a, i) => `${i + 1}. ${a.name}`).join('\n');
const welcome = (g: GroupRow, owner: string, list: Reachable[]) =>
	`Aquí hablas con ${g.person_id === g.owner_id ? 'tus agentes' : `los agentes de ${owner}`}:\n${names(list)}\n\n` +
	`Te contesta el que te habló al último. Para hablarle a otro, empieza con su nombre («${list[0]?.name ?? 'Agente'}: …») o escribe /agente y su nombre; cita un mensaje para seguir esa conversación. /agentes muestra la lista, /terminar cierra la conversación con el agente actual y /ayuda explica todo.`;

let syncing: Promise<void> | null = null,
	again = false;
/**
 * Makes the groups match who may use whose agents: a group per (owner, member) with at least one agent,
 * created when it is missing, reopened when it comes back, closed (with a line) when nothing is left.
 */
export function syncGroups(): Promise<void> {
	if (syncing) {
		again = true;
		return syncing;
	}
	syncing = (async () => {
		do {
			again = false;
			await syncOnce().catch((err) => console.error('whatsapp groups:', (err as Error).message));
		} while (again);
	})().finally(() => (syncing = null));
	return syncing;
}

/**
 * When the owner adds (or changes) a contact of an agent with WhatsApp on and that phone is a person of Agents (on
 * the number's list), their group «Agentes <owner>» is made now; the reason when it could not be, null when there is
 * nothing to make (not a person: they are written one to one; channel off; simulated) or it is open.
 */
export async function ensureGroup(agentId: number, phone: string): Promise<{ error: string } | null> {
	const n = await groupNumber();
	if (!n?.jid) return null;
	const a = await row<{ person_id: number; whatsapp_enabled: boolean }>(
		'select person_id, whatsapp_enabled from agents where id = $1',
		[agentId],
	);
	if (!a?.whatsapp_enabled || (await sim.on(agentId))) return null;
	const person = await row(
		`select 1 from whatsapp_phones where number_id = $1 and phone = $2 and list = 'allow' and person_id is not null
		   and person_id <> $3 and not external and not direct`,
		[n.id, phone, a.person_id],
	);
	if (!person) return null;
	const find = () =>
		row<GroupRow>('select * from whatsapp_groups where number_id = $1 and owner_id = $2 and phone = $3', [
			n.id,
			a.person_id,
			phone,
		]);
	if ((await find())?.status === 'open') return null;
	// Asked for now: a recent failure does not wait its turn.
	await exec(
		"update whatsapp_groups set updated_at = now() - interval '1 hour' where number_id = $1 and owner_id = $2 and phone = $3 and status = 'failed'",
		[n.id, a.person_id, phone],
	);
	await syncGroups();
	const g = await find();
	if (g?.status === 'open') return null;
	return { error: g?.error ?? 'WhatsApp no confirmó el grupo' };
}

async function syncOnce() {
	const n = await groupNumber();
	if (!n?.jid) return;
	// Who should have a group with whose agents: the owner with theirs, a person their owner added as a contact of an
	// agent with WhatsApp on (agents#30: never by sharing it), a guest switched on.
	const want = await rows<{ owner_id: number; owner_name: string; phone: string; person_id: number | null }>(
		`select distinct a.person_id as owner_id, o.name as owner_name, w.phone, w.person_id
		 from whatsapp_phones w join agents a on a.deleted_at is null join people o on o.id = a.person_id
		 where w.number_id = $1 and w.list = 'allow' and not w.external and not w.direct
		   and (w.person_id is null or w.person_id = a.person_id
		        or (a.whatsapp_enabled and exists (select 1 from agent_contacts k where k.agent_id = a.id and k.phone = w.phone)))
		   and coalesce((select x.enabled from whatsapp_agent_phones x where x.agent_id = a.id and x.number_id = $1 and x.phone = w.phone),
		                w.person_id is not null)`,
		[n.id],
	);
	const have = await rows<GroupRow>('select * from whatsapp_groups where number_id = $1', [n.id]);
	let created = 0;
	for (const w of want) {
		const g = have.find((x) => x.owner_id === w.owner_id && x.phone === w.phone);
		if (g?.status === 'open') continue;
		// One being made (unless a restart left it half-way), or one that failed lately: not again yet.
		const age = g ? Date.now() - new Date(g.updated_at).getTime() : Infinity;
		if (g?.status === 'creating' && age < 5 * 60_000) continue;
		if (g?.status === 'failed' && age < 15 * 60_000) continue;
		if (created >= 5) break; // a few per pass: the number (shared with other integrations) has a pace
		const title = `Agentes ${w.owner_name}`;
		try {
			if (g?.ref && g.status === 'closed') {
				// Back: the group opens again, with who is in it now.
				await exec("update whatsapp_groups set status = 'open', person_id = $2, updated_at = now() where id = $1", [
					g.id,
					w.person_id,
				]);
				if (n.provider === 'bridge')
					await bridge('POST', `/numbers/${encodeURIComponent(n.jid)}/groups/${encodeURIComponent(g.ref)}/lock`, {
						locked: false,
					});
				const open = { ...g, status: 'open' as const, person_id: w.person_id };
				// Out of it, whatever Cuby said (it may report a list removal as `self`): reopening is a new
				// invitation, so they go back in before the welcome. In an open group, leaving is respected.
				// Marked `reopen` first: if WhatsApp refuses now (left_recently), it is tried again every 10
				// minutes below instead of keeping a `self` that is never retried.
				if (n.provider === 'cuby' && g.member_out) {
					await exec("update whatsapp_groups set member_out = 'reopen' where id = $1", [g.id]);
					await putBack(g);
				}
				await sayInGroup(n, open, null, welcome(open, w.owner_name, await groupAgents(open)));
				continue;
			}
			const id =
				g?.id ??
				(await row<{ id: number }>(
					`insert into whatsapp_groups (number_id, owner_id, phone, person_id, title) values ($1, $2, $3, $4, $5)
					 on conflict (number_id, owner_id, phone) do update set updated_at = now() returning id`,
					[n.id, w.owner_id, w.phone, w.person_id, title],
				))!.id;
			created++;
			const photo = await photoOf(w.owner_id);
			const b64 = photo?.jpeg.toString('base64');
			let ref: string,
				pictured = !!photo;
			if (n.provider === 'cuby') ref = await cuby.createGroup(title, w.phone, b64);
			else {
				const r = await bridge<{ jid: string; photo?: boolean }>(
					'POST',
					`/numbers/${encodeURIComponent(n.jid)}/groups`,
					{
						name: title,
						phones: [w.phone],
						...(b64 ? { photo: b64 } : {}),
					},
				);
				ref = r.jid;
				pictured = !!r.photo;
			}
			const open = (await row<GroupRow>(
				`update whatsapp_groups g set ref = $2, status = 'open', error = null, person_id = $3, updated_at = now(),
				   photo_at = (select p.updated_at from whatsapp_group_photos p where p.owner_id = g.owner_id and p.jpeg = $4)
				 where id = $1 returning *`,
				[id, ref, w.person_id, pictured ? photo!.jpeg : null],
			))!;
			await sayInGroup(n, open, null, welcome(open, w.owner_name, await groupAgents(open)));
		} catch (err) {
			const message = (err as Error).message;
			console.error(`whatsapp group ${title} (…${w.phone.slice(-4)}):`, message);
			await exec(
				"update whatsapp_groups set status = case when ref is null then 'failed' else status end, error = $4, updated_at = now() where number_id = $1 and owner_id = $2 and phone = $3",
				[n.id, w.owner_id, w.phone, message.slice(0, 300)],
			);
			if (/rate|overlimit|429|tope/i.test(message)) break; // WhatsApp says slow down: the next pass, later
		}
	}
	// Out of an open group that is still theirs (Cuby took them out with the list, or a reopening could not
	// put them back): back in, with the welcome. Not who left on their own; one try every 10 minutes when
	// WhatsApp refuses (left recently).
	if (n.provider === 'cuby') {
		const out = have.filter(
			(g) =>
				g.status === 'open' &&
				g.ref &&
				(g.member_out === 'list' || g.member_out === 'integration' || g.member_out === 'reopen') &&
				(!g.error || Date.now() - new Date(g.updated_at).getTime() > 10 * 60_000) &&
				want.some((w) => w.owner_id === g.owner_id && w.phone === g.phone),
		);
		for (const g of out.slice(0, 5)) {
			try {
				await putBack(g);
				const owner = want.find((w) => w.owner_id === g.owner_id)!.owner_name;
				await sayInGroup(n, g, null, welcome(g, owner, await groupAgents(g)));
			} catch {
				// said in its error; tried again later
			}
		}
	}
	// Its owner changed (or removed) the photo: the open groups follow, on Agents' own numbers.
	if (n.provider === 'bridge') {
		const stale = await rows<{ id: number; ref: string; jpeg: Buffer | null }>(
			`select g.id, g.ref, p.jpeg from whatsapp_groups g
			 left join whatsapp_group_photos p on p.owner_id = g.owner_id
			 where g.number_id = $1 and g.status = 'open' and g.ref is not null and g.photo_at is distinct from p.updated_at
			 order by g.id limit 10`,
			[n.id],
		);
		for (const g of stale) {
			await bridge('POST', `/numbers/${encodeURIComponent(n.jid)}/groups/${encodeURIComponent(g.ref)}/photo`, {
				photo: g.jpeg ? g.jpeg.toString('base64') : '',
			}).catch((err) => console.error(`whatsapp group photo ${g.id}:`, (err as Error).message));
			// Tried once per version (the one sent: it may have changed meanwhile), so a photo WhatsApp refuses
			// is not sent again every minute.
			await exec(
				`update whatsapp_groups g set photo_at = (select p.updated_at from whatsapp_group_photos p where p.owner_id = g.owner_id and p.jpeg = $2)
				 where g.id = $1`,
				[g.id, g.jpeg],
			);
		}
	}
	// Nothing left for that person there: one line, and the group is locked until something comes back.
	for (const g of have.filter((x) => x.status === 'open' && x.ref)) {
		if (want.some((w) => w.owner_id === g.owner_id && w.phone === g.phone)) continue;
		const owner = (await row<{ name: string }>('select name from people where id = $1', [g.owner_id]))?.name ?? '';
		const bye = `Ya no hay agentes de ${owner} aquí. Si vuelven, este grupo se abre otra vez.`;
		try {
			if (n.provider === 'cuby') await cuby.closeThread(g.ref!, bye);
			else {
				await deliver(n, { group: g.ref! }, bye);
				await bridge('POST', `/numbers/${encodeURIComponent(n.jid)}/groups/${encodeURIComponent(g.ref!)}/lock`, {
					locked: true,
				});
			}
			await exec(
				"update whatsapp_groups set status = 'closed', last_agent_id = null, last_conversation_id = null, pending = null, updated_at = now() where id = $1",
				[g.id],
			);
		} catch (err) {
			console.error(`whatsapp group close ${g.id}:`, (err as Error).message);
		}
	}
}

/** Cuby: the group's member back in it (added, or invited). Its error says why not. */
async function putBack(g: Pick<GroupRow, 'id' | 'ref' | 'phone'>) {
	try {
		const status = await cuby.addMember(g.ref!, g.phone);
		console.log(
			`whatsapp group ${g.id}: …${g.phone.slice(-4)} ${status === 'invited' ? 'invitado (debe aceptar)' : 'agregado'}`,
		);
		await exec('update whatsapp_groups set member_out = null, error = null, updated_at = now() where id = $1', [g.id]);
	} catch (err) {
		const message = (err as Error).message;
		console.error(`whatsapp group ${g.id}: no pude volver a meter …${g.phone.slice(-4)}:`, message);
		await exec('update whatsapp_groups set error = $2, updated_at = now() where id = $1', [
			g.id,
			message.slice(0, 300),
		]);
		throw err;
	}
}

// ---------- the photo of a person's groups ----------

const photoOf = (ownerId: number) =>
	row<{ jpeg: Buffer; updated_at: number }>('select jpeg, updated_at from whatsapp_group_photos where owner_id = $1', [
		ownerId,
	]);

/** Configuración → WhatsApp: the photo of my groups «Agentes <me>», and whether the open ones follow it. */
export async function groupPhotoView(me: Person) {
	const p = await photoOf(me.id);
	const n = await groupNumber();
	const open = n
		? (await row<{ n: number }>(
				"select count(*)::int as n from whatsapp_groups where number_id = $1 and owner_id = $2 and status = 'open'",
				[n.id, me.id],
			))!.n
		: 0;
	return {
		available: available() && !!n,
		photo: p ? `data:image/jpeg;base64,${p.jpeg.toString('base64')}` : null,
		updatedAt: p?.updated_at ?? null,
		groups: open,
		// Cuby WhatsApp takes a photo only when it creates a group.
		updatesOpen: n?.provider === 'bridge',
	};
}

/** A square JPEG (made in the browser), at most 1 MB; null removes it. Its groups follow (see syncOnce). */
export async function setGroupPhoto(me: Person, input: { jpeg?: unknown } | null) {
	const raw = typeof input?.jpeg === 'string' ? input.jpeg.replace(/^data:image\/jpeg;base64,/, '') : null;
	if (raw === null) await exec('delete from whatsapp_group_photos where owner_id = $1', [me.id]);
	else {
		const jpeg = Buffer.from(raw, 'base64');
		if (jpeg.length < 100 || jpeg.length > 1_048_576 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff)
			throw new Error('La foto debe ser un JPEG de hasta 1 MB.');
		await exec(
			`insert into whatsapp_group_photos (owner_id, jpeg) values ($1, $2)
			 on conflict (owner_id) do update set jpeg = excluded.jpeg, updated_at = now()`,
			[me.id, jpeg],
		);
	}
	void syncGroups();
	return groupPhotoView(me);
}

/** The groups of a person (as member), for their settings page. */
export async function myGroups(me: Person) {
	return rows<{ id: number; title: string; status: string; error: string | null }>(
		'select g.id, g.title, g.status, g.error from whatsapp_groups g where g.person_id = $1 order by g.title',
		[me.id],
	);
}

// ---------- inbound ----------

/**
 * Whether the bridge may take a message: in a group, only an open group of ours and only from its member;
 * one to one, only an allow-listed phone asking where its agents are (/agentes).
 */
/**
 * The agents that have this phone among their own contacts (agent_contacts), with their WhatsApp switch on, when it
 * writes to the number agents use (the groups number). Each of them gets what the contact writes, with no other
 * condition (Angel, 9-dic-2026); a phone that is nobody's contact keeps the number's own rules.
 */
async function contactAgents(jid: string, phone: string) {
	const n = await groupNumber();
	if (!n?.jid || n.jid !== jid) return [];
	return rows<{ agent_id: number; agent_name: string; name: string }>(
		`select k.agent_id, a.name as agent_name, k.name from agent_contacts k join agents a on a.id = k.agent_id
		 where k.phone = $1 and a.deleted_at is null and a.whatsapp_enabled
		   and not exists (select 1 from whatsapp_groups g where g.number_id = $2 and g.owner_id = a.person_id
		                   and g.phone = k.phone and g.status = 'open')
		 order by k.agent_id`,
		[phone, n.id],
	);
}

/**
 * A contact of one or more agents writes, one to one: each of those agents gets it, in its own conversation with
 * them (the one its last notice to them opened, else its WhatsApp chat with them), as an external contact's (no
 * authority). Nothing goes back on its own: each agent answers only with whatsapp_notify, and when several got it,
 * each one is told who else did, so they do not all answer the same.
 */
async function contactInbound(
	n: NumberRow,
	phone: string,
	id: string,
	text: string,
	m: Record<string, unknown>,
	list: { agent_id: number; agent_name: string; name: string }[],
) {
	const files = (Array.isArray(m.files) ? m.files : []).slice(0, 10).map((f: any) => ({
		name: String(f?.name ?? 'archivo'),
		mime: String(f?.mime ?? 'application/octet-stream'),
		data: String(f?.data ?? ''),
	}));
	if (!text && !files.length) return { ignored: true };
	const delivered: { agentId: number; messageId: unknown }[] = [];
	for (const c of list) {
		const t = await row<{ id: number; conversation_id: number | null }>(
			`select id, conversation_id from whatsapp_external_threads
			 where number_id = $1 and phone = $2 and agent_id = $3 and last_at > now() - make_interval(hours => $4)
			 order by last_at desc limit 1`,
			[n.id, phone, c.agent_id, EXTERNAL_HOURS],
		);
		const kept = t?.conversation_id
			? await row<{ id: number }>(
					"select id from conversations where id = $1 and agent_id = $2 and archived_at is null and deleted_at is null and status = 'open'",
					[t.conversation_id, c.agent_id],
				)
			: null;
		const conversationId =
			kept?.id ?? (await whatsappConversation(c.agent_id, `s:${n.id}:${phone}`, `WhatsApp · ${c.name}`));
		if (t)
			await exec('update whatsapp_external_threads set last_at = now(), conversation_id = $2 where id = $1', [
				t.id,
				conversationId,
			]);
		await log.record(c.agent_id, `e:${phone}`, 'in', c.name, text, files, { conversationId, ref: id });
		const others = list.filter((x) => x.agent_id !== c.agent_id).map((x) => x.agent_name);
		const shared = others.length
			? ` [también les llegó a ${others.join(', ')}: contesta sólo lo que te toca a ti]`
			: '';
		const r = await receive(
			{
				agentId: c.agent_id,
				conversationId,
				source: 'whatsapp',
				personId: null,
				// The role stays last: inbox.ts reads it to treat them as an external contact (no authority).
				sender: `${c.name} (+${phone}), tu contacto${shared}, ${EXTERNAL_ROLE}`,
				text,
				attachments: files,
				context: { whatsapp: { number: n.id, phone, contact: true } },
				dedupeKey: `wa:${n.id}:${id}`,
			},
			{ routeNow: false },
		);
		delivered.push({ agentId: c.agent_id, messageId: (r as { message_id?: unknown })?.message_id ?? null });
	}
	return { contact: true, delivered };
}

export async function allowed(e: { number?: unknown; phone?: unknown; text?: unknown; group?: unknown }) {
	const phone = canonical(e.phone);
	if (e.group) {
		const g = await row(
			`select 1 from whatsapp_groups g join whatsapp_numbers n on n.id = g.number_id
			 where n.jid = $1 and n.deleted_at is null and g.ref = $2 and g.status = 'open' and g.phone = $3`,
			[String(e.number ?? ''), String(e.group), phone],
		);
		return { allowed: !!g };
	}
	const hit = await row<{ external: boolean; asked: boolean; direct: boolean }>(
		`select w.external, exists (select 1 from whatsapp_external_threads t where t.number_id = n.id and t.phone = w.phone
		   and t.last_at > now() - make_interval(hours => $3)) as asked,
		   w.direct and exists (select 1 from whatsapp_agent_phones x join agents a on a.id = x.agent_id
		     where x.number_id = n.id and x.phone = w.phone and x.enabled and a.deleted_at is null) as direct
		 from whatsapp_phones w join whatsapp_numbers n on n.id = w.number_id
		 where n.jid = $1 and n.deleted_at is null and n.status = 'linked' and w.phone = $2 and w.list = 'allow'`,
		[String(e.number ?? ''), phone, EXTERNAL_HOURS],
	);
	// An external contact an agent wrote to lately: anything they answer is for that agent. A direct guest
	// with their agent, or anyone with an active encargo: anything they write is for it.
	if ((hit?.external && hit.asked) || hit?.direct) return { allowed: true };
	// A contact of an agent (its own list, switch on): always, whatever the number's list says.
	if ((await contactAgents(String(e.number ?? ''), phone)).length) return { allowed: true };
	if (
		hit &&
		(await row(
			"select 1 from delegations d join whatsapp_numbers n on n.id = d.number_id where n.jid = $1 and d.phone = $2 and d.status = 'active'",
			[String(e.number ?? ''), phone],
		))
	)
		return { allowed: true };
	return { allowed: !!hit && /^\/(agentes|agente|ayuda)\b/i.test(String(e.text ?? '').trim()) };
}

/** What the bridge saw: a message, a pairing that linked or a number WhatsApp logged out. */
export async function event(e: Record<string, unknown>) {
	if (e.type === 'linked') return linked(e);
	if (e.type === 'logged_out') return loggedOut(e);
	if (e.type === 'message') return inbound(e);
	if (e.type === 'vote') return { ignored: true }; // polls were the one-to-one menu
	throw new Error('Evento de WhatsApp desconocido.');
}

const COMMAND = /^\/(agentes|agente|terminar|ayuda|alias|actual)\b\s*([\s\S]*)$/i;

/** /ayuda in a group: the commands and how a message finds its agent, with who answers now. */
const help = (list: Reachable[], current: Reachable | undefined) =>
	[
		current ? `Ahora hablas con ${current.name}.` : 'Todavía no hablas con ningún agente.',
		'',
		'*Comandos*',
		'/agentes: la lista de agentes de este grupo; responde con el número para elegir.',
		'/agente <nombre o número>: cambia a ese agente.',
		'/actual: con qué agente hablas ahora.',
		'/terminar: cierra la conversación con el agente actual; la siguiente empieza de cero.',
		'/alias: tus alias; /alias <alias> se lo pone al agente actual; /alias quitar <alias> lo quita.',
		'/ayuda: esta ayuda.',
		'',
		'*A quién va tu mensaje*',
		`Empieza con su nombre o alias («${list[0]?.name ?? 'Agente'}: …» o «@alias …») para hablarle a uno.`,
		'Cita un mensaje de un agente para seguir esa conversación.',
		'Si no, te contesta el último que habló.',
	].join('\n');

/** What became of a message: ignored (and why), a command, or the message an agent received. */
export async function inbound(m: Record<string, unknown>): Promise<Record<string, unknown>> {
	const from = String(m.phone ?? '').replace(/\D/g, '');
	const phone = canonical(from);
	const id = String(m.id ?? '').slice(0, 200);
	if (!PHONE.test(phone) || !id) throw new Error('Mensaje de WhatsApp inválido.');
	const n = await row<NumberRow>(`${SELECT} where n.jid = $1 and n.deleted_at is null and n.status = 'linked'`, [
		String(m.number ?? ''),
	]);
	if (!n?.jid) return { ignored: true };
	const text = String(m.text ?? '')
		.trim()
		.slice(0, 20_000);
	if (m.group) return groupInbound(n, String(m.group), phone, from, id, text, m);

	// An active encargo with this phone takes everything it writes, and nothing else does.
	const delegated = await (await import('./delegations')).inbound(n, phone, id, text, m);
	if (delegated) return delegated;

	// One to one: only to say where the agents are.
	const reply = (t: string) => deliver(n, { phone: from }, t);
	// A contact of one or more agents: to each of them, no other condition.
	const theirs = await contactAgents(n.jid, phone);
	if (theirs.length) return contactInbound(n, phone, id, text, m, theirs);
	const entry = await row<{ external: boolean; direct: boolean; label: string }>(
		"select external, direct, label from whatsapp_phones where number_id = $1 and phone = $2 and list = 'allow'",
		[n.id, phone],
	);
	if (entry?.external) return externalInbound(n, phone, from, id, text, m, entry.label);
	if (entry?.direct) return directInbound(n, phone, from, id, text, m, entry.label);
	if (entry && /^\/(agentes|agente|ayuda)\b/i.test(text)) {
		await reply(
			'Los agentes están en tus grupos «Agentes …» de este número: escríbeles ahí. Dentro, /ayuda muestra los comandos.',
		);
		return { command: true };
	}
	return { ignored: true };
}

/**
 * A external's answer, one to one: to the agent that wrote to them (by Cuby's thread, else their latest chat
 * of the last days), in the conversation that asked. Nobody asked them, or the owner switched them off for
 * that agent: ignored. They never authorize anything (their messages are signed as an external contact's).
 */
async function externalInbound(
	n: NumberRow,
	phone: string,
	from: string,
	id: string,
	text: string,
	m: Record<string, unknown>,
	label: string,
) {
	const thread = typeof m.thread === 'string' && m.thread ? m.thread : null;
	type Chat = { id: number; agent_id: number; conversation_id: number | null };
	const t =
		(thread
			? await row<Chat>(
					'select id, agent_id, conversation_id from whatsapp_external_threads where number_id = $1 and thread_id = $2 and phone = $3',
					[n.id, thread, phone],
				)
			: null) ??
		(await row<Chat>(
			`select id, agent_id, conversation_id from whatsapp_external_threads
			 where number_id = $1 and phone = $2 and last_at > now() - make_interval(hours => $3) order by last_at desc limit 1`,
			[n.id, phone, EXTERNAL_HOURS],
		));
	if (!t) return { ignored: true, reason: 'nadie le escribió' };
	const on = await row(
		`select 1 from agents a where a.id = $1 and a.deleted_at is null and a.whatsapp_enabled and (
		   exists (select 1 from whatsapp_agent_phones x where x.agent_id = a.id and x.number_id = $2 and x.phone = $3 and x.enabled)
		   or exists (select 1 from agent_contacts k where k.agent_id = a.id and k.phone = $3))`,
		[t.agent_id, n.id, phone],
	);
	if (!on) return { ignored: true, reason: 'apagado para ese agente' };
	const files = (Array.isArray(m.files) ? m.files : []).slice(0, 10).map((f: any) => ({
		name: String(f?.name ?? 'archivo'),
		mime: String(f?.mime ?? 'application/octet-stream'),
		data: String(f?.data ?? ''),
	}));
	if (!text && !files.length) return { ignored: true };
	const who = label || String(m.name ?? '').slice(0, 80) || 'Contacto externo';
	const kept = t.conversation_id
		? await row<{ id: number }>(
				"select id from conversations where id = $1 and agent_id = $2 and archived_at is null and deleted_at is null and status = 'open'",
				[t.conversation_id, t.agent_id],
			)
		: null;
	const conversationId =
		kept?.id ?? (await whatsappConversation(t.agent_id, `s:${n.id}:${phone}`, `WhatsApp · ${who}`));
	await exec('update whatsapp_external_threads set last_at = now(), conversation_id = $2 where id = $1', [
		t.id,
		conversationId,
	]);
	await log.record(t.agent_id, `e:${phone}`, 'in', who, text, files, { conversationId, ref: id });
	return receive(
		{
			agentId: t.agent_id,
			conversationId,
			source: 'whatsapp',
			personId: null,
			sender: `${who} (+${phone}), ${EXTERNAL_ROLE}`,
			text,
			attachments: files,
			context: { whatsapp: { number: n.id, phone: from, external: t.id } },
			dedupeKey: `wa:${n.id}:${id}`,
		},
		{ routeNow: false },
	);
}

/**
 * A direct guest, one to one: to the single agent its owner switched them on for, in that chat's
 * conversation, signed as a guest's (no authority). /terminar closes it and the next message starts a new
 * one; /ayuda (and /agente…) says who answers. Nobody switched on: ignored.
 */
async function directInbound(
	n: NumberRow,
	phone: string,
	from: string,
	id: string,
	text: string,
	m: Record<string, unknown>,
	label: string,
) {
	const [agent] = await directAgents(n.id, phone);
	if (!agent) return { ignored: true, reason: 'sin agente' };
	const key = `d:${n.id}:${phone}`;
	// On Cuby, the thread it came in is where the answer goes.
	const thread = typeof m.thread === 'string' && m.thread ? m.thread : null;
	if (thread)
		await exec(
			`insert into whatsapp_direct_chats (number_id, phone, agent_id, thread_id) values ($1, $2, $3, $4)
			 on conflict (number_id, phone) do update set agent_id = excluded.agent_id, thread_id = excluded.thread_id, last_at = now()`,
			[n.id, phone, agent.id, thread],
		);
	const command = text.match(/^\/(terminar|ayuda|agentes|agente|actual)\b/i);
	if (command) {
		if (command[1].toLowerCase() === 'terminar') {
			const closed = await endJobs(agent.id, key, label || 'el contacto');
			await sayDirect(
				n,
				agent,
				phone,
				closed ? 'Terminé nuestra conversación; la próxima empieza de cero.' : 'No hay una conversación abierta.',
			);
			return { command: true, ended: !!closed };
		}
		await sayDirect(
			n,
			agent,
			phone,
			`Hablas con ${agent.name}, asistente de IA. /terminar cierra la conversación y la siguiente empieza de cero.`,
		);
		return { command: true };
	}
	const files = (Array.isArray(m.files) ? m.files : []).slice(0, 10).map((f: any) => ({
		name: String(f?.name ?? 'archivo'),
		mime: String(f?.mime ?? 'application/octet-stream'),
		data: String(f?.data ?? ''),
	}));
	if (!text && !files.length) return { ignored: true };
	const who = label || String(m.name ?? '').slice(0, 80);
	// A task of one of its trabajos waits for their reply: it lands there.
	const flows = await import('./flows');
	const awaited = await flows.waitingOn(agent.id, n.id, phone);
	if (awaited) await exec('update conversations set archived_at = null where id = $1', [awaited.conversation_id]);
	// The trabajo the agent last wrote to them from, while it is open: their reply goes on there.
	const followed = awaited
		? null
		: await row<{ id: number }>(
				`select c.id from whatsapp_direct_chats d join conversations c on c.id = d.conversation_id
				 where d.number_id = $1 and d.phone = $2 and d.agent_id = $3 and c.status = 'open' and c.deleted_at is null`,
				[n.id, phone, agent.id],
			);
	if (followed) await exec('update conversations set archived_at = null where id = $1', [followed.id]);
	const conversationId =
		awaited?.conversation_id ??
		followed?.id ??
		(await whatsappConversation(agent.id, key, `WhatsApp · ${who || `+${phone}`}`));
	// What the agent last told them from another conversation (a notice): their message answers it.
	const notice = await row<{ notice: string | null }>(
		'update whatsapp_direct_chats d set notice = null from (select notice from whatsapp_direct_chats where number_id = $1 and phone = $2) o where d.number_id = $1 and d.phone = $2 returning o.notice',
		[n.id, phone],
	);
	const busy = await row<{ other: boolean; waiting: boolean }>(
		`select r.conversation_id <> $2 as other,
		   exists (select 1 from messages w where w.conversation_id = $2 and w.routed_at is null and w.run_id is null) as waiting
		 from runs r
		 where r.agent_id = $1 and r.status in ('queued', 'starting', 'running', 'blocked') order by r.id limit 1`,
		[agent.id, conversationId],
	);
	await log.record(agent.id, `d:${phone}`, 'in', who || `+${phone}`, text, files, { conversationId, ref: id });
	const result = await receive(
		{
			agentId: agent.id,
			conversationId,
			source: 'whatsapp',
			personId: null,
			sender: `${who ? `${who} (+${phone})` : `+${phone}`}, invitado de tu dueño (no es tu dueño)`,
			text: notice?.notice ? `(En respuesta a tu mensaje: «${notice.notice}»)\n\n${text}` : text,
			attachments: files,
			context: { whatsapp: { number: n.id, phone: from, direct: true } },
			dedupeKey: `wa:${n.id}:${id}`,
		},
		{ routeNow: false },
	);
	if (awaited && !result.duplicate) await flows.heard(awaited, text || `[mandó ${files.length} archivo(s)]`);
	if (busy?.other && !busy.waiting)
		await sayDirect(n, agent, phone, 'Estoy terminando otra tarea; sigo con la tuya en cuanto acabe.').catch(() => {});
	return result;
}

/** The trabajo a direct guest's chat is in now (where their reply would go), for Conversaciones. */
async function directTrabajo(numberId: number, phone: string, agentId: number) {
	return (
		(
			await row<{ id: number }>(
				`select c.id from whatsapp_direct_chats d join conversations c on c.id = d.conversation_id
				 where d.number_id = $1 and d.phone = $2 and d.agent_id = $3 and c.deleted_at is null`,
				[numberId, phone, agentId],
			)
		)?.id ?? null
	);
}

/** The conversation, when it is an open trabajo of the agent (not its Principal): replies go back to it. */
async function trabajoOf(agentId: number, conversationId: number | null) {
	if (!conversationId) return null;
	return (
		(
			await row<{ id: number }>(
				"select id from conversations where id = $1 and agent_id = $2 and not is_default and status = 'open' and deleted_at is null",
				[conversationId, agentId],
			)
		)?.id ?? null
	);
}

/**
 * To a direct guest, one to one, under the agent's name. On Cuby, in the chat's thread with that agent
 * (opened with its name and renewed by each message; a closed one is opened again); on Agents' own
 * numbers, to the phone (`resolve`). `notice`: said from outside the chat's conversation.
 */
async function sayDirect(
	n: NumberRow,
	agent: { id: number; name: string; owner_id: number },
	phone: string,
	text: string,
	files: InboundFile[] = [],
	notice = false,
	/** Their reply goes to this trabajo (undefined: where it went before). */
	conversationId?: number | null,
) {
	if (await sim.on(agent.id)) {
		await sim.out(
			agent.id,
			`d:${phone}`,
			agent.name,
			text,
			files,
			conversationId === undefined ? {} : { conversationId },
		);
		return;
	}
	const chat = await row<{ agent_id: number; thread_id: string | null }>(
		'select agent_id, thread_id from whatsapp_direct_chats where number_id = $1 and phone = $2',
		[n.id, phone],
	);
	const body = text.trim() ? `*${agent.name}:* ${text}` : text;
	let threadId = chat?.agent_id === agent.id ? chat.thread_id : null;
	if (n.provider === 'cuby') {
		const opening = () =>
			cuby.send(phone, body, files, { personId: agent.owner_id, thread: agent.name, hours: EXTERNAL_HOURS });
		threadId = threadId
			? await cuby.send(phone, body, files, { personId: agent.owner_id, threadId }).catch(opening)
			: await opening();
	} else await deliver(n, { phone, resolve: true }, body, files, agent.owner_id);
	await log.record(agent.id, `d:${phone}`, 'out', agent.name, text, files, {
		conversationId: conversationId === undefined ? await directTrabajo(n.id, phone, agent.id) : conversationId,
	});
	await exec(
		`insert into whatsapp_direct_chats (number_id, phone, agent_id, thread_id, notice, conversation_id) values ($1, $2, $3, $4, $5, $6)
		 on conflict (number_id, phone) do update set agent_id = excluded.agent_id, thread_id = excluded.thread_id,
		   notice = excluded.notice, last_at = now(),
		   conversation_id = case when $7 then excluded.conversation_id else whatsapp_direct_chats.conversation_id end`,
		[
			n.id,
			phone,
			agent.id,
			threadId,
			notice ? text.slice(0, 300) : null,
			conversationId ?? null,
			conversationId !== undefined,
		],
	);
}

/**
 * To the agent's owner, in their own group «Agentes …», under the agent's name: a flow's question or how it
 * ended. Their reply there goes to `conversationId` (the flow's). False when they have no group.
 */
export async function tellOwner(
	agentId: number,
	text: string,
	conversationId: number | null,
	files: InboundFile[] = [],
) {
	const n = await groupNumber();
	if (!n?.jid) return false;
	const a = await row<{ id: number; name: string; owner_id: number }>(
		'select id, name, person_id as owner_id from agents where id = $1',
		[agentId],
	);
	if (!a) return false;
	const g = await row<GroupRow>(
		"select * from whatsapp_groups where number_id = $1 and owner_id = $2 and person_id = $2 and status = 'open'",
		[n.id, a.owner_id],
	);
	if (!g) return false;
	await sayInGroup(n, g, a, text, files, conversationId);
	return true;
}

/** /terminar by WhatsApp: the trabajo of that chat ends (and is evaluated); the next message opens another. */
async function endJobs(agentId: number, key: string, who: string) {
	const jobs = await import('./jobs');
	let n = 0;
	for (const c of await rows<{ id: number }>(
		"select id from conversations where agent_id = $1 and whatsapp_key = $2 and status = 'open' and deleted_at is null",
		[agentId, key],
	))
		if (await jobs.closeByPerson(c.id, who)) n++;
	return n;
}

/** A contact switched on for this agent, by its name as its owner sees it (also «dueño»). */
export async function contactFor(agentId: number, ownerId: number, name: string) {
	const n = await groupNumber();
	if (!n?.jid) return null;
	const enabled = (await contacts(agentId, { id: ownerId, admin: false } as Person, n)).filter((c) => c.enabled);
	const want = fold(name);
	const c =
		enabled.find((x) => fold(x.name) === want) ??
		(['dueño', 'dueno', 'yo', 'mi dueño'].includes(want) ? enabled.find((x) => x.kind === 'owner') : undefined) ??
		enabled.find((x) => fold(x.name).startsWith(want));
	return c ? { number: n, contact: c } : null;
}

/**
 * One to one and as it is: no agent's name, nothing added (encargos). On Cuby, inside `threadId` (or a new
 * thread titled `title`, open `hours`); on Agents' own numbers, to the phone. The thread it went in.
 */
export async function sendOneToOne(
	n: Pick<NumberRow, 'jid' | 'provider'>,
	phone: string,
	text: string,
	opts: { personId: number; threadId?: string | null; title: string; hours: number; files?: InboundFile[] },
): Promise<string | null> {
	const files = opts.files ?? [];
	if (n.provider !== 'cuby') {
		await deliver(n, { phone, resolve: true }, text, files, opts.personId);
		return null;
	}
	const opening = () =>
		cuby.send(phone, text, files, { personId: opts.personId, thread: opts.title, hours: opts.hours });
	return opts.threadId
		? cuby.send(phone, text, files, { personId: opts.personId, threadId: opts.threadId }).catch(opening)
		: opening();
}

/**
 * whatsapp_notify to an external contact: one to one, in this agent's chat with them (Cuby: its thread, open up to
 * 7 days and renewed by each message; a new chat introduces the agent as an AI assistant). Their answer
 * goes back to `conversationId`.
 */
async function toExternal(
	n: NumberRow,
	agent: { id: number; name: string; person_id: number },
	phone: string,
	text: string,
	files: InboundFile[],
	conversationId: number,
) {
	const open = await row<{ id: number; thread_id: string | null }>(
		`select id, thread_id from whatsapp_external_threads
		 where number_id = $1 and phone = $2 and agent_id = $3 and last_at > now() - make_interval(hours => $4)
		 order by last_at desc limit 1`,
		[n.id, phone, agent.id, EXTERNAL_HOURS],
	);
	const owner = (await row<{ name: string }>('select name from people where id = $1', [agent.person_id]))?.name ?? '';
	const hello = `Hola, soy ${agent.name}, asistente de IA${owner ? ` de ${owner}` : ''}.\n\n`;
	if (await sim.on(agent.id)) {
		// A new chat (none in its last 7 days) introduces the agent, as a real one would.
		const known = await row(
			`select 1 from whatsapp_sim_messages where agent_id = $1 and chat = $2 and direction = 'out'
			   and created_at > now() - make_interval(hours => $3)`,
			[agent.id, `e:${phone}`, EXTERNAL_HOURS],
		);
		await sim.out(agent.id, `e:${phone}`, agent.name, `${known ? '' : hello}${text}`, files, { conversationId });
		return;
	}
	let threadId: string | null = open?.thread_id ?? null;
	let fresh = !open;
	if (n.provider === 'cuby') {
		const opening = () =>
			cuby.send(phone, `${hello}${text}`, files, {
				personId: agent.person_id,
				thread: agent.name,
				hours: EXTERNAL_HOURS,
			});
		if (threadId)
			threadId = await cuby.send(phone, text, files, { personId: agent.person_id, threadId }).catch(() => {
				fresh = true; // the thread closed after all: a new one, introduced again
				return opening();
			});
		else threadId = await opening();
	} else await deliver(n, { phone, resolve: true }, `${fresh ? hello : ''}${text}`, files, agent.person_id);
	await log.record(agent.id, `e:${phone}`, 'out', agent.name, `${fresh ? hello : ''}${text}`, files, {
		conversationId,
	});
	if (open && !fresh)
		await exec('update whatsapp_external_threads set last_at = now(), conversation_id = $2 where id = $1', [
			open.id,
			conversationId,
		]);
	else
		await exec(
			`insert into whatsapp_external_threads (number_id, phone, agent_id, conversation_id, thread_id)
			 values ($1, $2, $3, $4, $5)`,
			[n.id, phone, agent.id, conversationId, threadId],
		);
}

async function groupInbound(
	n: NumberRow,
	ref: string,
	phone: string,
	from: string,
	id: string,
	raw: string,
	m: Record<string, unknown>,
) {
	const g = await row<GroupRow>("select * from whatsapp_groups where number_id = $1 and ref = $2 and status = 'open'", [
		n.id,
		ref,
	]);
	if (!g || g.phone !== phone) return { ignored: true }; // only its member writes for the agents
	const list = await groupAgents(g);
	if (!list.length) return { ignored: true }; // the next sync closes it
	const say = (t: string) => sayInGroup(n, g, null, t);
	const repairDecision = parseRepairDecision(raw);
	if (repairDecision) {
		const actor = await row<{ person_id: number | null }>(
			"select person_id from whatsapp_phones where number_id=$1 and phone=$2 and list='allow'",
			[n.id, phone],
		);
		try {
			if (!actor?.person_id || actor.person_id !== g.person_id)
				throw new Error('Sólo el dueño vinculado puede autorizar esta propuesta.');
			const repair = await (
				await import('./self-maintenance')
			).decideCode(
				repairDecision.code,
				actor.person_id,
				list.map((a) => a.id),
				repairDecision.approve,
			);
			await say(
				`${repair.code}: ${repair.status === 'rejected' ? 'rechazada' : 'decisión registrada; el servidor comprobará y aplicará la propuesta cuando corresponda'}.`,
			);
		} catch {
			await say(
				'No se pudo registrar la decisión: comprueba que eres el dueño y que la propuesta sigue vigente en este grupo. No se tomó el mensaje como autorización.',
			);
		}
		return { command: true };
	}
	let text = raw;
	// The member's own aliases pick agents too (a guest has none).
	const mine = await aliases.of(g.person_id);
	const find = (word: string) => aliases.resolve(word, list, mine);

	const command = text.match(COMMAND);
	if (command) {
		const verb = command[1].toLowerCase(),
			arg = fold(command[2]);
		const current = list.find((a) => a.id === g.last_agent_id);
		if (verb === 'ayuda') return say(help(list, current)).then(() => ({ command: true }));
		if (verb === 'actual') {
			if (!current)
				return say(
					`Todavía no hablas con ningún agente. Escribe /agente y su nombre, o empieza tu mensaje con él («${list[0]?.name ?? 'Agente'}: …»).`,
				).then(() => ({ command: true }));
			const open = g.last_conversation_id
				? await row(
						"select 1 from conversations where id = $1 and archived_at is null and deleted_at is null and status = 'open'",
						[g.last_conversation_id],
					)
				: null;
			const names = ['@' + aliases.handleOf(current.name), ...(mine.get(current.id) ?? []).map((x) => '@' + x)];
			await say(
				`Hablas con ${current.name}${open ? ', en una conversación abierta' : '; tu próximo mensaje empieza una conversación nueva'}. También le dices ${names.join(', ')}.`,
			);
			return { command: true };
		}
		if (verb === 'alias') {
			if (!g.person_id)
				return say(
					'Los alias son de las personas de Agents: pídele a un admin que ligue tu teléfono a tu cuenta.',
				).then(() => ({ command: true }));
			const words = command[2].trim().split(/\s+/).filter(Boolean);
			if (!words.length) {
				const lines = list.map(
					(a) =>
						`${a.name}: ${['@' + aliases.handleOf(a.name), ...(mine.get(a.id) ?? []).map((x) => '@' + x)].join(', ')}`,
				);
				return say(`Así les puedes decir:\n${lines.join('\n')}\n\n/alias <alias> le pone uno al agente actual.`).then(
					() => ({ command: true }),
				);
			}
			if (fold(words[0]) === 'quitar') {
				const gone = await aliases.remove(g.person_id, words[1] ?? '');
				return say(gone ? `Quité @${words[1].replace(/^@/, '')}.` : 'No tienes ese alias.').then(() => ({
					command: true,
				}));
			}
			if (!current)
				return say('Primero elige un agente (/agente …) y luego /alias <alias>.').then(() => ({ command: true }));
			try {
				const now = await aliases.add({ id: g.person_id, admin: false } as Person, current.id, words[0]);
				await say(`Listo: ${current.name} también responde a ${now.map((x) => '@' + x).join(', ')}.`);
			} catch (err) {
				await say((err as Error).message);
			}
			return { command: true };
		}
		if (verb === 'terminar') {
			if (!current) return say('No hay una conversación abierta con un agente.').then(() => ({ command: true }));
			await endJobs(current.id, `g:${g.id}`, g.person_id === g.owner_id ? 'su dueño' : 'quien escribe en el grupo');
			await exec('update whatsapp_groups set last_conversation_id = null, updated_at = now() where id = $1', [g.id]);
			await say(`Terminé la conversación con ${current.name}; la próxima empieza de cero.`);
			return { command: true, ended: true };
		}
		if (verb === 'agente' && arg) {
			const pick = /^\d+$/.test(arg) ? list[Number(arg) - 1] : find(command[2]);
			if (!pick)
				return say(`No encontré ese agente. Puedes hablar con:\n${names(list)}`).then(() => ({ command: true }));
			await exec(
				'update whatsapp_groups set last_agent_id = $2, last_conversation_id = null, pending = null, updated_at = now() where id = $1',
				[g.id, pick.id],
			);
			await say(`Ahora hablas con ${pick.name}.`);
			return { command: true, agent: pick.id };
		}
		await exec('update whatsapp_groups set pending = $2 where id = $1', [
			g.id,
			JSON.stringify({ agents: list.map((a) => a.id), text: '' }),
		]);
		await say(
			`${current ? `Hablas con ${current.name}. ` : ''}Puedes hablar con:\n${names(list)}\n\nResponde con el número.`,
		);
		return { command: true };
	}

	// «¿Para qué agente?» answered with a number: what was waiting goes to it.
	if (g.pending && /^\d{1,2}$/.test(text)) {
		const offered = g.pending.agents.map((a) => list.find((x) => x.id === a)).filter((a): a is Reachable => !!a);
		const pick = offered[Number(text) - 1];
		if (pick) {
			await exec(
				'update whatsapp_groups set last_agent_id = $2, last_conversation_id = null, pending = null, updated_at = now() where id = $1',
				[g.id, pick.id],
			);
			if (!g.pending.text)
				return say(`Ahora hablas con ${pick.name}. ¿En qué te ayudo?`).then(() => ({ command: true }));
			text = g.pending.text;
			g.last_agent_id = pick.id;
			g.last_conversation_id = null;
		}
	}

	// Who it is for: the agent of the quoted message (and its conversation), one named first, or the last one.
	let agent: Reachable | undefined,
		conversation: number | null = null,
		context = '';
	const quoted = String(m.quoted ?? '');
	if (quoted) {
		const o = await row<{ agent_id: number; conversation_id: number | null; text: string }>(
			'select agent_id, conversation_id, text from whatsapp_outbound where number_id = $1 and message_id = $2 and group_id = $3',
			[n.id, quoted, g.id],
		);
		agent = o ? list.find((a) => a.id === o.agent_id) : undefined;
		if (agent) {
			conversation = o!.conversation_id;
			if (!conversation && o!.text) context = o!.text;
		}
	}
	if (!agent) {
		// «@rd revisa…», or a name or alias first: «Radar: revisa…».
		const at = text.match(/^\s*@([\p{L}\p{N}_-]+)[\s,:]+([\s\S]+)$/u);
		const named = text.match(/^\s*@?([^:,\n]{2,40}?)\s*[:,]\s+([\s\S]+)$/);
		const hit = (at && find(at[1])) || (named && find(named[1]));
		if (hit) {
			agent = hit;
			text = ((at && find(at[1]) ? at[2] : named![2]) as string).trim();
		}
	}
	if (!agent && g.last_agent_id) {
		agent = list.find((a) => a.id === g.last_agent_id);
		if (agent) {
			conversation = g.last_conversation_id;
			// What it last said here, when it spoke from outside this group's conversation (a notice).
			if (!conversation) {
				const last = await row<{ text: string; conversation_id: number | null }>(
					'select text, conversation_id from whatsapp_outbound where group_id = $1 and agent_id = $2 order by at desc limit 1',
					[g.id, agent.id],
				);
				if (last && !last.conversation_id && last.text) context = last.text;
			}
		}
	}
	if (!agent && list.length === 1) agent = list[0];
	if (!agent) {
		await exec('update whatsapp_groups set pending = $2 where id = $1', [
			g.id,
			JSON.stringify({ agents: list.map((a) => a.id), text }),
		]);
		await say(`¿Para qué agente es?\n${names(list)}\n\nResponde con el número.`);
		return { needsAgent: true };
	}

	const files = (Array.isArray(m.files) ? m.files : []).slice(0, 10).map((f: any) => ({
		name: String(f?.name ?? 'archivo'),
		mime: String(f?.mime ?? 'application/octet-stream'),
		data: String(f?.data ?? ''),
	}));
	if (!text && !files.length) return { ignored: true };
	// A task of one of its trabajos waits for this person's reply: it lands there (unless they quoted another).
	const flows = await import('./flows');
	const awaited = quoted && conversation ? null : await flows.waitingOn(agent.id, n.id, phone);
	if (awaited) {
		conversation = awaited.conversation_id;
		await exec('update conversations set archived_at = null where id = $1', [conversation]);
	}
	// Its conversation: the one it wrote from (while open), or this group's with it.
	const kept = conversation
		? await row<{ id: number }>(
				"select id from conversations where id = $1 and agent_id = $2 and archived_at is null and deleted_at is null and status = 'open'",
				[conversation, agent.id],
			)
		: null;
	const entry = await row<{ person_id: number | null; person_name: string | null; label: string }>(
		`select w.person_id, p.name as person_name, w.label from whatsapp_phones w left join people p on p.id = w.person_id
		 where w.number_id = $1 and w.phone = $2`,
		[n.id, phone],
	);
	const who = entry?.label || entry?.person_name || String(m.name ?? '').slice(0, 80);
	const conversationId =
		kept?.id ?? (await whatsappConversation(agent.id, `g:${g.id}`, `WhatsApp · ${who || `+${phone}`}`));
	// A reply a task waited for does not move the group: what they write next goes on where it was.
	await exec(
		`update whatsapp_groups set last_agent_id = $2, last_conversation_id = case when $4 then last_conversation_id else $3 end,
		   pending = null, updated_at = now() where id = $1`,
		[g.id, agent.id, conversationId, !!awaited],
	);
	// Busy in another conversation: say so once, without saying whose.
	const busy = await row<{ other: boolean; waiting: boolean }>(
		`select r.conversation_id <> $2 as other,
		   exists (select 1 from messages w where w.conversation_id = $2 and w.routed_at is null and w.run_id is null) as waiting
		 from runs r
		 where r.agent_id = $1 and r.status in ('queued', 'starting', 'running', 'blocked') order by r.id limit 1`,
		[agent.id, conversationId],
	);
	const role =
		entry?.person_id === agent.owner_id
			? 'tu dueño'
			: entry?.person_id
				? 'contacto de tu dueño en Agents (no es tu dueño)'
				: 'invitado de tu dueño (no es tu dueño)';
	await log.record(agent.id, `g:${g.phone}`, 'in', who || `+${phone}`, text, files, { conversationId, ref: id });
	const result = await receive(
		{
			agentId: agent.id,
			conversationId,
			source: 'whatsapp',
			personId: entry?.person_id ?? null,
			// Who writes, for the agent: its owner may authorize what its contract asks of them; others may not.
			sender: `${who ? `${who} (+${phone})` : `+${phone}`}, ${role}`,
			text: context ? `(En respuesta a tu mensaje: «${context.slice(0, 300)}»)\n\n${text}` : text,
			attachments: files,
			context: { whatsapp: { number: n.id, group: g.id, phone: from, quoted: quoted || undefined } },
			dedupeKey: `wa:${n.id}:${id}`,
		},
		{ routeNow: false },
	);
	if (awaited && !result.duplicate) await flows.heard(awaited, text || `[mandó ${files.length} archivo(s)]`);
	if (busy?.other && !busy.waiting)
		await sayInGroup(
			n,
			g,
			agent,
			'Estoy terminando otra tarea; sigo con la tuya en cuanto acabe.',
			[],
			conversationId,
		).catch(() => {});
	return result;
}

/** «escribiendo…» in the groups whose agent works now (own numbers; Cuby shows its own for a minute). */
export async function keepTyping() {
	if (!enabled()) return;
	const groups = await rows<{ jid: string; ref: string }>(
		`select distinct n.jid, g.ref from runs r join messages m on m.run_id = r.id
		 join whatsapp_groups g on g.id = (m.context->'whatsapp'->>'group')::bigint
		 join whatsapp_numbers n on n.id = g.number_id
		 where r.status in ('starting', 'running') and n.provider = 'bridge' and g.status = 'open' and g.ref is not null`,
	);
	for (const g of groups)
		await bridge('POST', `/numbers/${encodeURIComponent(g.jid)}/typing`, { group: g.ref }, 5000).catch(() => {});
}
let ticker: ReturnType<typeof setInterval> | null = null,
	typer: ReturnType<typeof setInterval> | null = null;
/** The groups follow lists, shares and agents (a minute at most), and «escribiendo…» stays while it works. */
export function startSleeper() {
	ticker ??= setInterval(() => void syncGroups(), 60_000);
	ticker.unref?.();
	typer ??= setInterval(() => void keepTyping().catch(() => {}), 10_000);
	typer.unref?.();
	void syncGroups();
}

// ---------- outbound: answers and notices ----------

const OUT_FILES = 5;
const chunk = (text: string) => (text.length > 3500 ? `${text.slice(0, 3500)}\n\n… (sigue en la web de Agents)` : text);

/**
 * How a run ended (or that it is blocked), to WhatsApp: into the groups it was asked from; scheduled or
 * webhook work, into its owner's own group when the agent says so (Canales). Never throws: a failed send
 * must not change how the run ended.
 */
export async function onRun(
	runId: number,
	event: 'done' | 'incomplete' | 'cancelled' | 'error' | 'blocked',
	reason: string | null = null,
	/** Blocked: the last picture of its browser, sent with the question when it shows a page. */
	shot: { jpeg: string; url: string } | null = null,
) {
	if (!available()) return;
	try {
		const r = await row<{
			agent_id: number;
			conversation_id: number;
			name: string;
			answer: string | null;
			end_reason: string | null;
			owner_id: number;
			notify: boolean;
		}>(
			`select r.agent_id, r.conversation_id, a.name, r.answer, r.end_reason, a.person_id as owner_id, a.whatsapp_notify and a.whatsapp_enabled as notify
			 from runs r join agents a on a.id = r.agent_id where r.id = $1`,
			[runId],
		);
		if (!r) return;
		const n = await groupNumber();
		if (!n?.jid) return;
		const sources = await rows<{ source: string; group_id: string | null; direct: string | null; sim: string | null }>(
			`select source, context->'whatsapp'->>'group' as group_id, context->'whatsapp'->>'sim' as sim,
			   case when context->'whatsapp'->>'direct' = 'true' and (context->'whatsapp'->>'number')::bigint = $2
			     then context->'whatsapp'->>'phone' end as direct
			 from messages where run_id = $1`,
			[runId, n.id],
		);
		// Direct guests it was asked by, still switched on for this agent.
		const direct: string[] = [];
		for (const p of new Set(sources.map((s) => (s.direct ? canonical(s.direct) : '')).filter(Boolean)))
			if ((await directAgents(n.id, p))[0]?.id === r.agent_id) direct.push(p);
		const ids = [...new Set(sources.map((s) => s.group_id).filter((x): x is string => !!x))].map(Number);
		let groups = ids.length
			? await rows<GroupRow>("select * from whatsapp_groups where id = any($1::bigint[]) and status = 'open'", [ids])
			: [];
		if (!ids.length && r.notify && sources.some((s) => ['cron', 'hook', 'delegation'].includes(s.source)))
			groups = await rows<GroupRow>(
				"select * from whatsapp_groups where number_id = $1 and owner_id = $2 and person_id = $2 and status = 'open'",
				[n.id, r.owner_id],
			);
		// Conversaciones simuladas: the simulated chats it was asked from (its owner's group stays real).
		const simChats = (await sim.on(r.agent_id))
			? [...new Set(sources.map((s) => s.sim).filter((x): x is string => !!x))]
			: [];
		// A question for its owner (request_help para: dueño): it goes, whole, to its owner's group, even when
		// someone else asked for the work; they only hear that it is being asked. Only its owner unblocks it.
		let asking: { owner: string } | null = null;
		if (event === 'blocked' && decodeHelp(reason).para === 'dueño') {
			const own = await row<GroupRow>(
				"select * from whatsapp_groups where number_id = $1 and owner_id = $2 and person_id = $2 and status = 'open'",
				[n.id, r.owner_id],
			);
			const others = groups.filter((g) => g.person_id !== r.owner_id);
			if (others.length || direct.length || simChats.length) {
				const owner = (await row<{ name: string }>('select name from people where id = $1', [r.owner_id]))?.name;
				asking = { owner: owner ?? 'su dueño' };
				const agent = { id: r.agent_id, name: r.name, owner_id: r.owner_id };
				const wait = `Esto lo tiene que decidir ${asking.owner}: se lo consulto y sigo en cuanto responda.`;
				for (const g of others)
					await sayInGroup(n, g, agent, wait, [], r.conversation_id).catch((err) =>
						console.error(`whatsapp run ${runId} → grupo ${g.id}:`, (err as Error).message),
					);
				for (const phone of direct) await sayDirect(n, agent, phone, wait).catch(() => {});
				for (const chat of simChats)
					await sim.out(r.agent_id, chat, r.name, wait, [], { conversationId: r.conversation_id });
			}
			groups = own ? [own] : [];
			direct.length = 0;
			simChats.length = 0;
		}
		if (!groups.length && !direct.length && !simChats.length) return;
		let text: string;
		let files: InboundFile[] = [];
		if (event === 'blocked') {
			const help = decodeHelp(reason);
			const questions = help.questions
				.map((q, i) => `${i + 1}. ${q.title}\n${q.options.map((o) => `   - ${o.label}`).join('\n')}`)
				.join('\n\n');
			// In its own words: its question, and its options if it gave some.
			text = `${help.reason}${questions ? `\n\n${questions}` : ''}`;
			if (shot?.jpeg && shot.url && shot.url !== 'about:blank')
				files = [{ name: 'pantalla.jpg', mime: 'image/jpeg', data: shot.jpeg }];
		} else if (event === 'done') {
			text = r.answer ?? 'Terminé.';
			files = await outputs(runId);
		} else {
			text = event === 'cancelled' ? 'Se canceló el trabajo.' : `No pude terminar: ${r.end_reason ?? 'error'}`;
		}
		const agent = { id: r.agent_id, name: r.name, owner_id: r.owner_id };
		for (const g of groups) {
			// Only its owner takes control of its browser (from the web).
			const control =
				event === 'blocked' && files.length && g.person_id === r.owner_id
					? `\n\nSi hace falta que lo hagas tú en su navegador: ${PUBLIC_URL()}/#/agent/${r.agent_id}/browser`
					: '';
			await sayInGroup(n, g, agent, chunk(text) + control, files, r.conversation_id).catch((err) =>
				console.error(`whatsapp run ${runId} → grupo ${g.id}:`, (err as Error).message),
			);
		}
		for (const phone of direct)
			await sayDirect(n, agent, phone, chunk(text), files, false, r.conversation_id).catch((err) =>
				console.error(`whatsapp run ${runId} → directo …${phone.slice(-4)}:`, (err as Error).message),
			);
		for (const chat of simChats)
			await sim.out(r.agent_id, chat, r.name, chunk(text), files, { conversationId: r.conversation_id });
	} catch (err) {
		console.error(`whatsapp run ${runId}:`, (err as Error).message);
	}
}

// Repair notices are private to linked owner destinations that originated the run. No guest groups.
export async function maintenanceNotice(runId: number, text: string) {
	if (!available()) return;
	try {
		const a = await row<{ id: number; name: string; owner_id: number; conversation_id: number }>(
			`select a.id,a.name,a.person_id as owner_id,r.conversation_id from runs r join agents a on a.id=r.agent_id where r.id=$1`,
			[runId],
		);
		if (!a) return;
		const sources = await rows<{ number_id: string; group_id: string }>(
			"select context->'whatsapp'->>'number' as number_id,context->'whatsapp'->>'group' as group_id from messages where run_id=$1 and source='whatsapp'",
			[runId],
		);
		for (const source of [
			...new Map(
				sources
					.filter((s) => /^\d+$/.test(s.number_id ?? '') && /^\d+$/.test(s.group_id ?? ''))
					.map((s) => [`${s.number_id}:${s.group_id}`, s]),
			).values(),
		]) {
			const g = await row<GroupRow>(
				`select g.* from whatsapp_groups g join whatsapp_phones p on p.number_id=g.number_id and p.phone=g.phone
			 where g.id=$1 and g.number_id=$2 and g.person_id=$3 and g.owner_id=$3 and p.person_id=$3 and p.list='allow' and g.status='open'`,
				[Number(source.group_id), Number(source.number_id), a.owner_id],
			);
			const n = g
				? await row<NumberRow>(`${SELECT} where n.id=$1 and n.deleted_at is null and n.status='linked'`, [g.number_id])
				: null;
			if (!g || !n?.jid) continue;
			const chunks = text.match(/[\s\S]{1,3000}/g) ?? [];
			for (let i = 0; i < chunks.length; i++)
				await sayInGroup(
					n,
					g,
					a,
					`${chunks.length > 1 ? `Parte ${i + 1}/${chunks.length}\n` : ''}${chunks[i]}`,
					[],
					a.conversation_id,
				);
		}
	} catch {
		console.warn('No se pudo entregar el aviso privado de mantenimiento por WhatsApp.');
	}
}

// ---------- notices the agent sends on its own (whatsapp_notify) ----------

/** In the quiet hours (configured, the platform's time zone), when they end; otherwise null. */
export function quietUntil(now: Date) {
	const s = settings();
	const [h, m] = new Intl.DateTimeFormat('en-GB', {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone: TZ,
	})
		.format(now)
		.split(':')
		.map(Number);
	if (!inQuietHours(h, s)) return null;
	const minutes = h * 60 + m;
	const left = (s.quietTo * 60 - minutes + 1440) % 1440;
	return new Date(Math.floor(now.getTime() / 60_000) * 60_000 + left * 60_000);
}

/** The notices the quiet hours held: when they end they go out, each checked again as if sent then. */
export async function sendDeferred(now = new Date()) {
	let n = 0;
	for (;;) {
		const d = await row<{ id: number; run_id: number; input: Parameters<typeof notify>[1] }>(
			`update whatsapp_deferred set sent_at = now()
			 where id = (select id from whatsapp_deferred where sent_at is null and send_at <= $1 order by id limit 1 for update skip locked)
			 returning id, run_id, input`,
			[now],
		);
		if (!d) return n;
		const r = await notify(d.run_id, d.input, now).catch((err): NoticeResult => ({
			ok: false,
			error: (err as Error).message.slice(0, 300),
		}));
		await exec('update whatsapp_deferred set result = $2 where id = $1', [d.id, JSON.stringify(r)]);
		if (!r.enviado_a?.length) console.warn(`aviso programado ${d.id}: ${noticeLine(r)}`);
		n++;
	}
}

let deferredSweeper: ReturnType<typeof setInterval> | null = null;
export function startDeferredSweeper() {
	deferredSweeper ??= setInterval(
		() => void sendDeferred().catch((err) => console.error('avisos programados:', (err as Error).message)),
		60_000,
	);
	deferredSweeper.unref?.();
}

// Per recipient, not per trabajo (Angel 11-nov-2026: the 3 per trabajo went; a trabajo of days needs more),
// as the admin configured it (settings.noticesPerDay; 0 = no cap).
const overCap = (sentToday: number) => !!settings().noticesPerDay && sentToday >= settings().noticesPerDay;
const capReason = () => `ya recibió ${settings().noticesPerDay} avisos en las últimas 24 h`;

export type NoticeResult = {
	ok: boolean;
	error?: string;
	enviado_a?: string[];
	no_enviado?: { para: string; motivo: string }[];
	programado?: string;
	siguiente?: string;
};
/** One line for the run's activity: who got the notice and who did not. */
export function noticeLine(r: NoticeResult) {
	const missed = (r.no_enviado ?? []).map((f) => `${f.para} (${f.motivo})`).join('; ');
	if (r.programado) return `Programó el aviso por WhatsApp para el ${r.programado}: es horario de silencio.`;
	return r.enviado_a?.length
		? `Avisó por WhatsApp a ${r.enviado_a.join(', ')}.${missed ? ` No le llegó a: ${missed}.` : ''}`
		: `No mandó el aviso por WhatsApp: ${r.error ?? missed}`;
}
/**
 * whatsapp_notify: the agent tells contacts something, as its contract says, in each one's group
 * «Agentes <owner>»: only contacts its owner switched on, not past each one's daily cap nor at night unless urgent.
 * Says who got it and who did not, and why.
 */
export async function notify(
	runId: number,
	input: { to?: unknown; text?: unknown; urgent?: unknown; file?: { name?: unknown; data?: unknown } | null },
	now = new Date(),
): Promise<NoticeResult> {
	const a = await row<{
		id: number;
		name: string;
		person_id: number;
		role: string;
		conversation_id: number;
		whatsapp_enabled: boolean;
	}>(
		`select a.id, a.name, a.person_id, a.role, a.whatsapp_enabled, r.conversation_id from runs r join agents a on a.id = r.agent_id where r.id = $1`,
		[runId],
	);
	if (!a) return { ok: false, error: 'El trabajo ya no existe.' };
	if (!a.whatsapp_enabled)
		return { ok: false, error: 'Tu dueño apagó tu canal de WhatsApp: no mandes avisos; dile lo que haga falta aquí.' };
	// Its own contacts and its owner («Yo») need only the channel on; other people of the number's list, as before,
	// the contract's «Avisos por WhatsApp» section.
	const section = /^#{1,6}\s*avisos por whatsapp\b/im.test(a.role);
	const n = await groupNumber();
	if (!n?.jid) return { ok: false, error: 'No hay un número de WhatsApp para los grupos.' };
	const text = String(input.text ?? '')
		.trim()
		.slice(0, 3500);
	if (!text) return { ok: false, error: 'El aviso está vacío.' };
	// In the quiet hours it is not refused: it waits for their end and goes out by itself (unless urgent).
	const until = quietUntil(now);
	if (until && input.urgent !== true) {
		await exec('insert into whatsapp_deferred (agent_id, run_id, input, send_at) values ($1, $2, $3, $4)', [
			a.id,
			runId,
			JSON.stringify({ to: input.to, text, file: input.file ?? null }),
			until,
		]);
		const when = until.toLocaleString('es-MX', { timeZone: TZ, weekday: 'long', hour: 'numeric', minute: '2-digit' });
		return {
			ok: true,
			programado: when,
			siguiente: `Es horario de silencio (${quietHours()?.from} a ${quietHours()?.to}): el aviso quedó programado y sale solo el ${when}, con las mismas reglas. No lo repitas ni lo dejes pendiente.`,
		};
	}
	const wanted = (Array.isArray(input.to) ? input.to : [input.to])
		.map((x) => String(x ?? ''))
		.filter(Boolean)
		.slice(0, 10);
	if (!wanted.length) return { ok: false, error: 'Di a quién: el nombre de un contacto habilitado.' };
	const owner = { id: a.person_id, admin: false } as Person;
	const enabledList = (await contacts(a.id, owner, n)).filter((c) => c.enabled);
	const ownList = await rows<{ name: string; phone: string }>(
		'select name, phone from agent_contacts where agent_id = $1 order by lower(name), id',
		[a.id],
	);
	const file = input.file?.data
		? [
				{
					name: String(input.file.name ?? 'archivo'),
					mime: mimeOf(String(input.file.name ?? '')),
					data: String(input.file.data),
				},
			]
		: [];
	const agent = { id: a.id, name: a.name, owner_id: a.person_id };
	// Written from an open trabajo, whoever answers answers there (its saga); from the Principal, in their chat.
	const replyTo = await trabajoOf(a.id, a.conversation_id);
	const delivered: string[] = [],
		failed: { para: string; motivo: string }[] = [];
	for (const name of wanted) {
		const want = fold(name);
		// The agent's own contacts first (its list, Canales → Contactos): one to one, introduced as its assistant.
		const toOwner = ['dueño', 'dueno', 'yo', 'mi dueño'].includes(want);
		const mine = toOwner
			? undefined
			: (ownList.find((x) => fold(x.name) === want) ?? ownList.find((x) => fold(x.name).startsWith(want)));
		if (mine) {
			if (
				await row("select 1 from delegations where number_id = $1 and phone = $2 and status = 'active'", [
					n.id,
					mine.phone,
				])
			) {
				failed.push({
					para: mine.name,
					motivo: 'tiene un encargo activo: háblale por el encargo (delegation_message), no con un aviso',
				});
				continue;
			}
			const sent = (await row<{ n: number }>(
				"select count(*)::int as n from whatsapp_notices where number_id = $1 and phone = $2 and at > now() - interval '1 day'",
				[n.id, mine.phone],
			))!.n;
			if (overCap(sent)) {
				failed.push({ para: mine.name, motivo: capReason() });
				continue;
			}
			try {
				// A person of Agents has their group «Agentes <owner>» (made when they were added): it goes there.
				const g = await row<GroupRow>(
					"select * from whatsapp_groups where number_id = $1 and owner_id = $2 and phone = $3 and status = 'open'",
					[n.id, a.person_id, mine.phone],
				);
				if (g && (await sim.on(a.id)))
					await sim.out(a.id, `g:${g.phone}`, a.name, text, file, { conversationId: replyTo });
				else if (g) await sayInGroup(n, g, agent, text, file, replyTo);
				else await toExternal(n, a, mine.phone, text, file, a.conversation_id);
				await exec('insert into whatsapp_notices (agent_id, run_id, number_id, phone) values ($1, $2, $3, $4)', [
					a.id,
					runId,
					n.id,
					mine.phone,
				]);
				delivered.push(mine.name);
			} catch (err) {
				failed.push({ para: mine.name, motivo: (err as Error).message.slice(0, 200) });
			}
			continue;
		}
		const c =
			enabledList.find((x) => fold(x.name) === want) ??
			(['dueño', 'dueno', 'yo', 'mi dueño'].includes(want) ? enabledList.find((x) => x.kind === 'owner') : undefined) ??
			enabledList.find((x) => fold(x.name).startsWith(want));
		if (!c) {
			failed.push({
				para: name,
				motivo: 'no es un contacto habilitado para este agente ni uno de sus contactos (Canales → Contactos)',
			});
			continue;
		}
		if (c.kind !== 'owner' && !section) {
			failed.push({
				para: c.name,
				motivo:
					'tu contrato no tiene la sección «Avisos por WhatsApp» para avisar a otras personas de Agents; a tus contactos y a tu dueño sí puedes',
			});
			continue;
		}
		if (
			(c.kind === 'external' || c.kind === 'direct') &&
			(await row("select 1 from delegations where number_id = $1 and phone = $2 and status = 'active'", [
				n.id,
				c.phone,
			]))
		) {
			failed.push({
				para: c.name,
				motivo: 'tiene un encargo activo: háblale por el encargo (delegation_message), no con un aviso',
			});
			continue;
		}
		if (c.kind === 'external') {
			const sentToday = (await row<{ n: number }>(
				"select count(*)::int as n from whatsapp_notices where number_id = $1 and phone = $2 and at > now() - interval '1 day'",
				[n.id, c.phone],
			))!.n;
			if (overCap(sentToday)) {
				failed.push({ para: c.name, motivo: capReason() });
				continue;
			}
			try {
				await toExternal(n, a, c.phone, text, file, a.conversation_id);
				await exec('insert into whatsapp_notices (agent_id, run_id, number_id, phone) values ($1, $2, $3, $4)', [
					a.id,
					runId,
					n.id,
					c.phone,
				]);
				delivered.push(c.name);
			} catch (err) {
				failed.push({ para: c.name, motivo: (err as Error).message.slice(0, 200) });
			}
			continue;
		}
		if (c.kind === 'direct') {
			const sentToday = (await row<{ n: number }>(
				"select count(*)::int as n from whatsapp_notices where number_id = $1 and phone = $2 and at > now() - interval '1 day'",
				[n.id, c.phone],
			))!.n;
			if (overCap(sentToday)) {
				failed.push({ para: c.name, motivo: capReason() });
				continue;
			}
			try {
				// From another conversation (a schedule's), their reply carries what it said.
				const own = await row('select 1 from conversations where id = $1 and agent_id = $2 and whatsapp_key = $3', [
					a.conversation_id,
					a.id,
					`d:${n.id}:${c.phone}`,
				]);
				await sayDirect(n, agent, c.phone, text, file, !own, replyTo);
				await exec('insert into whatsapp_notices (agent_id, run_id, number_id, phone) values ($1, $2, $3, $4)', [
					a.id,
					runId,
					n.id,
					c.phone,
				]);
				delivered.push(c.name);
			} catch (err) {
				failed.push({ para: c.name, motivo: (err as Error).message.slice(0, 200) });
			}
			continue;
		}
		if (c.kind !== 'owner' && (await sim.on(a.id))) {
			// Simulated: no real group needed (its owner's notices stay real).
			await sim.out(a.id, `g:${c.phone}`, a.name, text, file, { conversationId: replyTo });
			delivered.push(c.name);
			continue;
		}
		const find = () =>
			row<GroupRow>(
				"select * from whatsapp_groups where number_id = $1 and owner_id = $2 and phone = $3 and status = 'open'",
				[n.id, a.person_id, c.phone],
			);
		const g = (await find()) ?? (await syncGroups().then(find));
		if (!g) {
			failed.push({ para: c.name, motivo: `todavía no tiene su grupo «Agentes …» con este agente` });
			continue;
		}
		const today = (await row<{ n: number }>(
			"select count(*)::int as n from whatsapp_notices where number_id = $1 and phone = $2 and at > now() - interval '1 day'",
			[n.id, c.phone],
		))!.n;
		if (overCap(today)) {
			failed.push({ para: c.name, motivo: capReason() });
			continue;
		}
		try {
			// The owner's reply goes on in this run's conversation; anyone else's, in the trabajo it was written from
			// (from the Principal, in their group's with it).
			await sayInGroup(n, g, agent, text, file, c.kind === 'owner' ? a.conversation_id : replyTo);
			await exec('insert into whatsapp_notices (agent_id, run_id, number_id, phone) values ($1, $2, $3, $4)', [
				a.id,
				runId,
				n.id,
				c.phone,
			]);
			delivered.push(c.name);
		} catch (err) {
			failed.push({ para: c.name, motivo: (err as Error).message.slice(0, 200) });
		}
	}
	return { ok: delivered.length > 0, enviado_a: delivered, no_enviado: failed };
}
const mimeOf = (name: string) =>
	({
		pdf: 'application/pdf',
		png: 'image/png',
		jpg: 'image/jpeg',
		jpeg: 'image/jpeg',
		webp: 'image/webp',
		csv: 'text/csv',
		txt: 'text/plain',
		html: 'text/html',
	})[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/** The files the run left in ~/work/out, the first few and only those WhatsApp takes (10 MB). */
async function outputs(runId: number) {
	const files = await rows<{ name: string; mime: string; path: string; size: number }>(
		"select name, mime, path, size from files where run_id = $1 and direction = 'out' and size <= 10485760 order by id limit $2",
		[runId, OUT_FILES],
	);
	return files.flatMap((f) => {
		try {
			return [{ name: f.name, mime: f.mime, data: readFileSync(join(DATA_DIR, f.path)).toString('base64') }];
		} catch {
			return [];
		}
	});
}

// ---------- Conversaciones simuladas: the owner writes as one of the agent's contacts ----------

export type SimChat = {
	chat: string;
	kind: 'group' | 'direct' | 'external';
	/** Who it is, as its owner sees them (its owner: «owner»). */
	role: 'person' | 'guest' | 'direct' | 'external';
	name: string;
	shown: string;
};

/**
 * The chats of its simulator: each contact switched on for it, as Canales lists them, but its owner: what the
 * agent tells its owner is always real (they talk to it from their own WhatsApp).
 */
export async function simChats(agentId: number, owner: Person): Promise<SimChat[]> {
	const n = await groupNumber();
	if (!n) return [];
	return (await contacts(agentId, owner, n))
		.filter((c) => c.enabled && c.kind !== 'owner')
		.map((c) => ({
			chat: c.kind === 'external' ? `e:${c.phone}` : c.kind === 'direct' ? `d:${c.phone}` : `g:${c.phone}`,
			kind: c.kind === 'external' ? 'external' : c.kind === 'direct' ? 'direct' : 'group',
			role: c.kind as SimChat['role'],
			name: c.name,
			shown: c.shown,
		}));
}

/**
 * Its owner writes as one of its contacts (Conversaciones simuladas on). It goes the way a real message of
 * theirs would: to an active simulated encargo with them, to a task waiting for their reply, or to the
 * conversation the agent last spoke to them from (else a new one). Real groups and chats are not touched.
 */
export async function simulate(
	agentId: number,
	owner: Person,
	chat: string,
	input: { text?: unknown; files?: unknown },
	/** Written by the simulator's AI actor, not by its owner. */
	actor = false,
): Promise<Record<string, unknown>> {
	if (!(await sim.on(agentId)))
		throw new Error('Enciende «Conversaciones simuladas» para escribir como sus contactos.');
	const n = await groupNumber();
	if (!n) throw new Error('No hay un número de WhatsApp para sus contactos.');
	const c = (await simChats(agentId, owner)).find((x) => x.chat === chat);
	if (!c) throw new Error('Ese contacto no está habilitado para este agente.');
	const a = (await row<{ id: number; name: string; owner_id: number }>(
		'select id, name, person_id as owner_id from agents where id = $1',
		[agentId],
	))!;
	const text = String(input.text ?? '')
		.trim()
		.slice(0, 4000);
	const files = (Array.isArray(input.files) ? input.files : []).slice(0, 10).map((f: any) => ({
		name: String(f?.name ?? 'archivo').slice(0, 100),
		mime: String(f?.mime ?? 'application/octet-stream'),
		data: String(f?.data ?? ''),
	}));
	if (!text && !files.length) throw new Error('Escribe un mensaje.');
	const phone = chat.slice(2);
	const id = await sim.inbound(agentId, chat, c.name, text, files, actor);
	const key = `sim:${chat}`;
	if (/^\/terminar\b/i.test(text)) {
		const closed = await endJobs(agentId, key, c.name);
		await sim.follow(agentId, chat, null);
		await sim.out(
			agentId,
			chat,
			a.name,
			closed ? 'Terminé nuestra conversación; la próxima empieza de cero.' : 'No hay una conversación abierta.',
		);
		return { command: true };
	}
	// An external contact with an active simulated encargo: it is for that encargo.
	if (c.kind === 'external' || c.kind === 'direct') {
		const delegated = await (await import('./delegations')).inbound(n, phone, `sim:${id}`, text, { files }, true);
		if (delegated) {
			await exec(
				'update whatsapp_sim_messages s set delegation_id = d.id, conversation_id = d.conversation_id from delegations d where s.id = $1 and d.id = $2',
				[id, delegated.delegation],
			);
			return delegated;
		}
	}
	const flows = await import('./flows');
	const awaited = await flows.waitingOn(agentId, n.id, phone, true);
	if (awaited) await exec('update conversations set archived_at = null where id = $1', [awaited.conversation_id]);
	const conversationId =
		awaited?.conversation_id ??
		(await sim.followed(agentId, chat)) ??
		(await whatsappConversation(agentId, key, `WhatsApp · ${c.name} (simulación)`));
	if (!awaited) await sim.follow(agentId, chat, conversationId);
	await sim.tag(id, conversationId);
	const role =
		c.role === 'person'
			? 'contacto de tu dueño en Agents (no es tu dueño)'
			: c.role === 'external'
				? EXTERNAL_ROLE
				: 'invitado de tu dueño (no es tu dueño)';
	const personId =
		c.role === 'person'
			? ((
					await row<{ person_id: number }>(
						"select person_id from whatsapp_phones where number_id = $1 and phone = $2 and list = 'allow'",
						[n.id, phone],
					)
				)?.person_id ?? null)
			: null;
	const result = await receive(
		{
			agentId,
			conversationId,
			source: 'whatsapp',
			personId,
			sender: `${c.name} (+${phone}), ${role}`,
			text,
			attachments: files,
			context: { whatsapp: { number: n.id, phone, sim: chat } },
			dedupeKey: `sim:${id}`,
		},
		{ routeNow: false },
	);
	if (awaited && !result.duplicate) await flows.heard(awaited, text || `[mandó ${files.length} archivo(s)]`);
	return result;
}
