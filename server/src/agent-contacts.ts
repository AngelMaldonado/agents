// WhatsApp per agent, simplified (agents#30): its channel switch (agents.whatsapp_enabled) and its own contacts
// (agent_contacts), apart from the number's global allow list. Owner only. The owner's own phone is global (their
// WhatsApp link, whatsapp_phones) and shows here as a read-only «Yo». whatsapp.notify sends to these by name.
import { row, rows, exec } from './db';
import { available, canonical, ensureGroup, groupNumber, syncGroups } from './whatsapp';
import {
	MAX_AGENT_CONTACTS,
	OWNER_CONTACT_NAME,
	type AgentContact,
	type AgentContactsResponse,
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

export async function view(agent: { id: number; person_id: number }): Promise<AgentContactsResponse> {
	const a = await row<{ whatsapp_enabled: boolean }>('select whatsapp_enabled from agents where id = $1', [agent.id]);
	const list = await rows<{ id: number; name: string; phone: string; note: string }>(
		'select id, name, phone, note from agent_contacts where agent_id = $1 order by lower(name), id',
		[agent.id],
	);
	const mine = await ownerPhone(agent.person_id);
	const contacts: AgentContact[] = [
		...(mine ? [{ id: null, name: OWNER_CONTACT_NAME, phone: `+${mine}`, note: '', readOnly: true }] : []),
		...list.map((c) => ({ ...c, phone: `+${c.phone}`, readOnly: false })),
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

export async function add(agent: { id: number; person_id: number }, input: Record<string, unknown>) {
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
	if (failed) {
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

/** The agent's WhatsApp channel on or off: off, nothing goes in or out for it. */
export async function setChannel(agent: { id: number; person_id: number }, input: { enabled?: unknown }) {
	if (typeof input.enabled !== 'boolean') throw new Error('Indica si el canal queda encendido o apagado.');
	await exec('update agents set whatsapp_enabled = $2 where id = $1', [agent.id, input.enabled]);
	void syncGroups(); // its contacts' groups follow the switch
	return view(agent);
}
