// WhatsApp per agent, simplified (agents#30): its channel switch (agents.whatsapp_enabled) and its own contacts
// (agent_contacts), apart from the number's global allow list. Owner only. The owner's own phone is global (their
// WhatsApp link, whatsapp_phones) and shows here as a read-only «Yo». whatsapp.notify sends to these by name.
import { row, rows, exec } from './db';
import { available, canonical, ensureGroup, groupNumber, retryGroup, syncGroups } from './whatsapp';
import {
	MAX_AGENT_CONTACTS,
	OWNER_CONTACT_NAME,
	type AgentContact,
	type AgentContactsResponse,
	type ContactGroup,
} from '../../shared/agent-contacts';

const PHONE = /^[0-9]{8,15}$/;
/** A contact who is a person of Agents could not get their WhatsApp group: nothing was saved. HTTP 422. */
export class GroupError extends Error {
	readonly code = 'whatsapp_group';
}
const groupError = (name: string, reason: string) =>
	new GroupError(
		`No se pudo crear el grupo de WhatsApp con ${name}, así que no se agregó. Revisa que su número tenga WhatsApp y vuelve a intentarlo. (${reason})`,
	);
/** Names the agent uses for its owner («avísale a mi dueño»): not available for a contact. */
export const OWNER_NAMES = ['yo', 'dueño', 'dueno', 'mi dueño', 'mi dueno'];
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** The owner's own phone on the agents' WhatsApp number, if they linked it (digits), else null. */
export async function ownerPhone(ownerId: number) {
	const n = await groupNumber();
	if (!n) return null;
	return (
		(
			await row<{ phone: string }>(
				"select phone from whatsapp_phones where number_id = $1 and person_id = $2 and list = 'allow'",
				[n.id, ownerId],
			)
		)?.phone ?? null
	);
}

/** Why a member is out of their open group (whatsapp_groups.member_out). */
const OUT: Record<string, string> = {
	self: 'Salió del grupo por su cuenta.',
	list: 'WhatsApp lo sacó del grupo al quitar su número de la lista de la integración.',
	integration: 'La integración de WhatsApp lo sacó del grupo.',
	reopen: 'El grupo se reabrió, pero no se le pudo volver a meter.',
};

type GroupFacts = { person: boolean; status: string | null; error: string | null; member_out: string | null };
/** A contact's group, as the list shows it: only for a person of Agents (the only ones with a group). */
function groupOf(f: GroupFacts): ContactGroup | null {
	if (!f.person) return null;
	if (f.status === 'open' && f.member_out) {
		const why = OUT[f.member_out] ?? 'No está en el grupo.';
		return { state: 'out', problem: f.error ? `${why} (${f.error})` : why, retry: f.member_out !== 'self' };
	}
	if (f.status === 'open') return { state: 'open', problem: null, retry: false };
	if (f.status === 'creating') return { state: 'creating', problem: null, retry: false };
	if (f.status === 'failed')
		return { state: 'failed', problem: f.error || 'WhatsApp no confirmó el grupo.', retry: true };
	return { state: 'missing', problem: 'Todavía no tiene su grupo «Agentes …».', retry: true };
}

export async function view(agent: { id: number; person_id: number }): Promise<AgentContactsResponse> {
	const a = await row<{ whatsapp_enabled: boolean }>('select whatsapp_enabled from agents where id = $1', [agent.id]);
	const n = await groupNumber();
	// Their group, when they should have one: a person of Agents on the number's allow list (not the owner), while
	// the agent's WhatsApp is on (off, nobody has a group for it).
	const list = await rows<{ id: number; name: string; phone: string; note: string } & GroupFacts>(
		`select k.id, k.name, k.phone, k.note, (w.phone is not null and $4::boolean) as person, g.status, g.error, g.member_out
		 from agent_contacts k
		 left join whatsapp_phones w on w.number_id = $2 and w.phone = k.phone and w.list = 'allow'
		   and w.person_id is not null and w.person_id <> $3
		 left join whatsapp_groups g on g.number_id = $2 and g.owner_id = $3 and g.phone = k.phone
		 where k.agent_id = $1 order by lower(k.name), k.id`,
		[agent.id, n?.jid ? n.id : null, agent.person_id, !!a?.whatsapp_enabled],
	);
	const mine = await ownerPhone(agent.person_id);
	const contacts: AgentContact[] = [
		...(mine ? [{ id: null, name: OWNER_CONTACT_NAME, phone: `+${mine}`, note: '', readOnly: true, group: null }] : []),
		...list.map((c) => ({
			id: c.id,
			name: c.name,
			phone: `+${c.phone}`,
			note: c.note,
			readOnly: false,
			group: groupOf(c),
		})),
	];
	return { enabled: !!a?.whatsapp_enabled, available: available(), contacts };
}

/** A contact's fields, validated (phone as canonical digits); the wizard's drafts use it too. */
export function clean(input: { name?: unknown; phone?: unknown; note?: unknown }, partial: boolean) {
	const out: { name?: string; phone?: string; note?: string } = {};
	if (!partial || input.name !== undefined) {
		const name = String(input.name ?? '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 80);
		if (!name) throw new Error('Falta el nombre del contacto.');
		if (OWNER_NAMES.includes(fold(name))) throw new Error('«Yo» es tu propio número: usa otro nombre.');
		out.name = name;
	}
	if (!partial || input.phone !== undefined) {
		const phone = canonical(input.phone);
		if (
			!String(input.phone ?? '')
				.trim()
				.startsWith('+') ||
			!PHONE.test(phone)
		)
			throw new Error('Escribe el teléfono con + y lada, p. ej. +52 55 1234 5678.');
		out.phone = phone;
	}
	if (input.note !== undefined)
		out.note = String(input.note ?? '')
			.trim()
			.slice(0, 500);
	return out;
}

async function checkFree(agent: { id: number; person_id: number }, c: { name?: string; phone?: string }, id?: number) {
	if (c.phone && c.phone === (await ownerPhone(agent.person_id)))
		throw new Error('Ese es tu propio número: ya está en la lista como «Yo».');
	const taken = await row<{ name: string; phone: string }>(
		'select name, phone from agent_contacts where agent_id = $1 and id is distinct from $2 and (phone = $3 or lower(name) = lower($4))',
		[agent.id, id ?? null, c.phone ?? '', c.name ?? ''],
	);
	if (taken)
		throw new Error(
			taken.phone === c.phone ? `Ese teléfono ya es de «${taken.name}».` : `Ya tienes un contacto «${taken.name}».`,
		);
}

/**
 * A new contact. A person of Agents gets their group «Agentes <owner>» now: if it fails, the contact is not added
 * (GroupError), unless `onGroupError` is given (an imported .cubyagent): then it stays, its group shown as failed
 * in the list with «Reintentar», and the callback hears WhatsApp's reason.
 */
export async function add(
	agent: { id: number; person_id: number },
	input: Record<string, unknown>,
	onGroupError?: (message: string) => void,
) {
	const c = clean(input, false);
	const n = (await row<{ n: number }>('select count(*)::int as n from agent_contacts where agent_id = $1', [agent.id]))!
		.n;
	if (n >= MAX_AGENT_CONTACTS) throw new Error(`Hasta ${MAX_AGENT_CONTACTS} contactos por agente.`);
	await checkFree(agent, c);
	const { id } = (await row<{ id: number }>(
		'insert into agent_contacts (agent_id, name, phone, note) values ($1, $2, $3, $4) returning id',
		[agent.id, c.name, c.phone, c.note ?? ''],
	))!;
	// A person of Agents talks with the owner's agents in their group «Agentes <owner>»: made now, or not added.
	const failed = await ensureGroup(agent.id, c.phone!);
	if (failed && onGroupError) onGroupError(failed.error);
	else if (failed) {
		await exec('delete from agent_contacts where id = $1', [id]);
		throw groupError(c.name!, failed.error);
	}
	return view(agent);
}

export async function update(agent: { id: number; person_id: number }, id: number, input: Record<string, unknown>) {
	const c = clean(input, true);
	await checkFree(agent, c, id);
	const before = await row<{ name: string; phone: string; note: string }>(
		'select name, phone, note from agent_contacts where id = $1 and agent_id = $2',
		[id, agent.id],
	);
	const done = await exec(
		`update agent_contacts set name = coalesce($3, name), phone = coalesce($4, phone), note = coalesce($5, note),
		   updated_at = now() where id = $1 and agent_id = $2`,
		[id, agent.id, c.name ?? null, c.phone ?? null, c.note ?? null],
	);
	if (!done || !before) throw new Error('Ese contacto ya no existe.');
	if (c.phone && c.phone !== before.phone) {
		const failed = await ensureGroup(agent.id, c.phone);
		if (failed) {
			await exec('update agent_contacts set name = $2, phone = $3, note = $4 where id = $1', [
				id,
				before.name,
				before.phone,
				before.note,
			]);
			throw groupError(c.name ?? before.name, failed.error);
		}
		void syncGroups(); // the old phone's group closes if nothing is left there
	}
	return view(agent);
}

export async function remove(agent: { id: number; person_id: number }, id: number) {
	if (!(await exec('delete from agent_contacts where id = $1 and agent_id = $2', [id, agent.id])))
		throw new Error('Ese contacto ya no existe.');
	void syncGroups(); // their group closes if no agent of the owner has them any more
	return view(agent);
}

/** «Reintentar»: the contact's group asked for again (whatsapp.retryGroup); the list shows how it went. */
export async function retry(agent: { id: number; person_id: number }, id: number) {
	const c = await row<{ phone: string }>('select phone from agent_contacts where id = $1 and agent_id = $2', [
		id,
		agent.id,
	]);
	if (!c) throw new Error('Ese contacto ya no existe.');
	await retryGroup(agent.id, c.phone);
	return view(agent);
}

/** The agent's WhatsApp channel on or off: off, nothing goes in or out for it. */
export async function setChannel(agent: { id: number; person_id: number }, input: { enabled?: unknown }) {
	if (typeof input.enabled !== 'boolean') throw new Error('Indica si el canal queda encendido o apagado.');
	await exec('update agents set whatsapp_enabled = $2 where id = $1', [agent.id, input.enabled]);
	void syncGroups(); // its contacts' groups follow the switch
	return view(agent);
}
