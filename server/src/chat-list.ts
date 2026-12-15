// Chat (agents#30 M2): the agent's conversations with people from every channel in one list, as WhatsApp or
// Telegram list them, the latest first: its WhatsApp chats (whatsapp-log.ts) and the web conversations of the
// people it is shared with (its owner's own are trabajos, in Trabajos). Paged by a time cursor, filtered by channel,
// state and person, searched by name; and its messages searched across all of them, accents aside.
import { row, rows } from './db';
import * as waLog from './whatsapp-log';
import * as waSim from './whatsapp-sim';
import type { Person } from './people';

export type Who = { key: string; name: string };
export type ListRow = Omit<waLog.ChatRow, 'kind' | 'role' | 'shown'> & {
	kind: waLog.ChatRow['kind'] | 'web' | 'schedule';
	role: waLog.ChatRow['role'] | 'web' | 'schedule';
	/** A schedule's: its cron. */
	shown: string;
	/** cron: one of its schedules (h:<stem>), its latest firing's trabajo in `conversation_id`. */
	channel: 'whatsapp' | 'web' | 'cron';
	/** Who it is with: a person of Agents (p:<id>) or a contact (t:<phone>); the Persona filter. */
	who: Who | null;
	/** A web conversation's id (its row id is c:<id>). */
	conversation_id?: number;
	/** Where it goes in the list: a contact's latest line on either side (real or simulated), so switching its
	 * chat does not move it; else its last line's. */
	order?: number;
};
/** Its place in the list (and the pages' cursor). */
const orderOf = (r: ListRow) => r.order ?? r.last?.at ?? 0;
export type Filter = 'all' | 'whatsapp' | 'web' | 'live' | 'sim';
export const FILTERS: Filter[] = ['all', 'whatsapp', 'web', 'live', 'sim'];
const PAGE = 30;

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Every row, the latest first, with who each is with. */
async function all(agentId: number, owner: Person, conversationId?: number): Promise<ListRow[]> {
	const chats = await waLog.chats(agentId, owner, conversationId);
	// A phone's person of Agents (their group, or a contact who is one); the owner's own, them.
	const people = new Map(
		(
			await rows<{ phone: string; id: number; name: string }>(
				`select distinct on (w.phone) w.phone, p.id::int, p.name from whatsapp_phones w join people p on p.id = w.person_id
				 where w.person_id is not null order by w.phone, w.created_at desc`,
			)
		).map((p) => [p.phone, p]),
	);
	const out: ListRow[] = chats.map((c) => {
		const phone = c.id.replace(/^s?[gde]:/, '');
		const p = c.role === 'owner' ? { id: owner.id, name: owner.name } : people.get(phone);
		return {
			...c,
			// A chat known only by its number reads as the person of Agents it is with.
			name: p && c.name === `+${phone}` ? p.name : c.name,
			channel: 'whatsapp',
			who: p ? { key: `p:${p.id}`, name: p.name } : { key: `t:${phone}`, name: c.name },
		};
	});
	const grouped = await withSim(agentId, owner, out, !conversationId);
	if (conversationId) return grouped; // A trabajo's chats are its WhatsApp ones.
	out.length = 0;
	out.push(...grouped);
	const web = await rows<{
		id: number;
		title: string | null;
		person_id: number;
		person: string;
		live: boolean;
		last_text: string | null;
		last_dir: 'in' | 'out' | null;
		last_at: number | null;
		started_at: number;
	}>(
		`select c.id, c.title, c.person_id::int, p.name as person, c.started_at,
		   exists(select 1 from runs r where r.conversation_id = c.id and r.status in ('queued','starting','running','blocked')) as live,
		   l.text as last_text, l.dir as last_dir, l.at as last_at
		 from conversations c join agents a on a.id = c.agent_id join people p on p.id = c.person_id
		 left join lateral (
		   select * from (
		     select m.text, 'in' as dir, m.received_at as at from messages m
		      where m.conversation_id = c.id and m.source = 'web' and m.routed_as is distinct from 'clear'
		     union all
		     select r.answer, 'out', r.ended_at from runs r where r.conversation_id = c.id and r.answer is not null
		   ) x order by at desc nulls last limit 1
		 ) l on true
		 where c.agent_id = $1 and not c.is_default and c.deleted_at is null and c.archived_at is null
		   and coalesce(c.origin, 'web') = 'web' and c.person_id <> a.person_id`,
		[agentId],
	);
	for (const c of web)
		out.push({
			id: `c:${c.id}`,
			kind: 'web',
			role: 'web',
			name: c.person,
			shown: c.title || 'Conversación web',
			simulated: false,
			count: 0,
			last: c.last_text
				? {
						direction: c.last_dir ?? 'in',
						author: c.last_dir === 'out' ? '' : c.person,
						text: c.last_text,
						at: c.last_at ?? c.started_at,
						actor: false,
					}
				: null,
			active: c.live,
			channel: 'web',
			who: { key: `p:${c.person_id}`, name: c.person },
			conversation_id: c.id,
		});
	out.push(...(await scheduleRows(agentId)));
	return out.sort((a, b) => orderOf(b) - orderOf(a));
}

const LIVE = ['queued', 'starting', 'running', 'blocked'];
/**
 * Its schedules at work (angel 11-dic-2026): one row per schedule once it has fired, up top when it fires, with
 * its latest firing: it opens that trabajo, read-only (nobody writes in a scheduled trabajo; it can be stopped).
 */
async function scheduleRows(agentId: number): Promise<ListRow[]> {
	const channels = await import('./channels');
	const [list, fired] = await Promise.all([channels.schedulesIfRunning(agentId), channels.scheduleRuns(agentId, 1)]);
	const out: ListRow[] = [];
	for (const s of list) {
		const stem = s.name.slice(s.name.lastIndexOf(':') + 1).split('.')[0];
		const f = fired.get(stem)?.[0];
		if (!f?.conversation_id) continue;
		const live = LIVE.includes(f.status);
		const text =
			f.status === 'blocked'
				? 'Espera tu respuesta'
				: live
					? 'Trabajando…'
					: f.status === 'done'
						? f.answer?.trim() || 'Terminó'
						: f.status === 'cancelled'
							? 'Se detuvo'
							: 'No pudo terminar';
		out.push({
			id: `h:${stem}`,
			kind: 'schedule',
			role: 'schedule',
			name: s.message.split('\n')[0].trim().slice(0, 120) || 'Horario',
			shown: s.cron,
			simulated: false,
			count: 0,
			// Its answer's links as their words (the list shows plain text).
			last: {
				direction: 'out',
				author: '',
				text: text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').slice(0, 300),
				at: f.at,
				actor: false,
			},
			active: live,
			channel: 'cron',
			who: null,
			conversation_id: f.conversation_id,
		});
	}
	return out;
}

/**
 * Simulación junto a los reales (angel 11-dic-2026): a contact's real and simulated chats are one row (its id
 * without the s), and the row shows the side its chat's switch picks (per chat, by its contact's phone). Simulated:
 * its simulated side (its last line, `simulated`). Real: its real side. Its contacts with no chat yet are listed
 * too (on their switch's side), so its owner can open them and switch them. A simulated chat whose contact is gone
 * stays while simulated. Its owner's group and web conversations have no simulated side.
 */
async function withSim(agentId: number, owner: Person, rows: ListRow[], contacts: boolean): Promise<ListRow[]> {
	const on = await waSim.phones(agentId);
	const simulated = (id: string) => on.has(id.slice(2));
	// Each contact's latest line, real or simulated, of any of its chats: its place whichever side shows.
	const latest = new Map<string, number>();
	for (const r of rows) {
		const phone = r.id.replace(/^s?[gde]:/, '');
		latest.set(phone, Math.max(latest.get(phone) ?? 0, r.last?.at ?? 0));
	}
	const real = rows.filter((r) => !r.simulated);
	const simOf = new Map(rows.filter((r) => r.simulated).map((r) => [r.id.slice(1), r]));
	const contact = (r: ListRow) => r.channel === 'whatsapp' && r.role !== 'owner';
	const out: ListRow[] = real.map((r) => {
		if (!contact(r) || !simulated(r.id)) return { ...r, simulated: false };
		const s = simOf.get(r.id);
		simOf.delete(r.id);
		return { ...r, simulated: true, count: s?.count ?? 0, last: s?.last ?? null, active: s?.active ?? false };
	});
	for (const [id, s] of simOf) if (simulated(id)) out.push({ ...s, id });
	// One row per contact: a phone's chats (its old group and its one to one chat, when a person of Agents became
	// an external contact) are one, its latest line, their counts together (whatsapp-log reads them all).
	const byPhone = new Map<string, ListRow>();
	const merged: ListRow[] = [];
	for (const r of out) {
		const phone = r.id.slice(2);
		const cur = contact(r) ? byPhone.get(phone) : undefined;
		if (!cur) {
			if (contact(r)) byPhone.set(phone, r);
			merged.push(r);
			continue;
		}
		const newer = (r.last?.at ?? 0) > (cur.last?.at ?? 0) ? r : cur;
		Object.assign(cur, { ...newer, id: cur.id, count: cur.count + r.count, active: cur.active || r.active });
	}
	out.length = 0;
	out.push(...merged);
	if (contacts) {
		const whatsapp = await import('./whatsapp');
		for (const c of await whatsapp.simChats(agentId, owner)) {
			const phone = c.chat.slice(2);
			// Its row is its contact's current chat (what is written as them goes there).
			const known = byPhone.get(phone);
			if (known) {
				Object.assign(known, { id: c.chat, kind: c.kind, role: c.role, name: c.name, shown: c.shown });
				continue;
			}
			out.push({
				id: c.chat,
				kind: c.kind,
				role: c.role,
				name: c.name,
				shown: c.shown,
				simulated: on.has(phone),
				count: 0,
				last: null,
				active: false,
				channel: 'whatsapp',
				who: { key: `t:${phone}`, name: c.name },
			});
		}
	}
	for (const r of out) if (contact(r)) r.order = latest.get(r.id.slice(2)) ?? 0;
	return out.sort((a, b) => orderOf(b) - orderOf(a));
}

/** The same row: the same chat, or another of the same contact's (an old link, a search result in its old group). */
const sameContact = (a: string, b: string) =>
	a === b || (/^s?[gde]:/.test(a) && /^s?[gde]:/.test(b) && a.replace(/^s?[gde]:/, '') === b.replace(/^s?[gde]:/, ''));

/** Case and accents aside, keeping each character where it was (only combining marks go, not «·»). */
const fold = (s: string) =>
	s
		.normalize('NFC')
		.split('')
		.map(
			(ch) =>
				ch
					.normalize('NFD')
					.replace(/[\u0300-\u036f]/g, '')
					.toLowerCase()
					.slice(0, 1) || ch,
		)
		.join('');

const asFilter = (f?: string): Filter => ((FILTERS as string[]).includes(f ?? '') ? (f as Filter) : 'all');
/** A row under a chip (channel, state, simulated) and a person. */
const passes = (r: ListRow, filter: Filter, who?: string) =>
	(filter === 'all' ||
		(filter === 'whatsapp' && r.channel === 'whatsapp') ||
		(filter === 'web' && r.channel === 'web') ||
		(filter === 'live' && r.active) ||
		(filter === 'sim' && r.simulated)) &&
	(!who || r.who?.key === who);

/**
 * One page of the list: rows older than `before` (the previous page's cursor), filtered and searched by name
 * (or what it is with: a web conversation's title). `next` is the cursor of the following page, null at its end;
 * `people` everyone the whole list is with, for the Persona filter; `sim` whether any chat is simulated.
 */
export async function list(
	agentId: number,
	owner: Person,
	opts: {
		conversationId?: number;
		filter?: string;
		who?: string;
		q?: string;
		before?: number;
		limit?: number;
		/** Only this row (a chat opened from a search result or a link, maybe not on a loaded page). */
		id?: string;
	},
) {
	const rowsAll = await all(agentId, owner, opts.conversationId);
	const filter = asFilter(opts.filter);
	const q = fold((opts.q ?? '').trim());
	const limit = Math.min(Math.max(1, opts.limit ?? PAGE), 200);
	const kept = rowsAll.filter(
		(r) =>
			(!opts.id || sameContact(r.id, opts.id)) &&
			passes(r, filter, opts.who) &&
			// Its name, who it is with as a person of Agents (WhatsApp may show them by another) and a web one's title.
			(!q || fold(`${r.name} ${r.who?.name ?? ''} ${r.channel === 'web' ? r.shown : ''}`).includes(q)),
	);
	const at = orderOf;
	const from = opts.before ? kept.filter((r) => at(r) < opts.before!) : kept;
	const page = from.slice(0, limit);
	const people = new Map<string, Who>();
	for (const r of rowsAll) if (r.who && !people.has(r.who.key)) people.set(r.who.key, r.who);
	return {
		chats: page,
		next: from.length > limit ? at(page[page.length - 1]) : null,
		people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'es')),
		sim: rowsAll.some((r) => r.simulated),
	};
}

export type Hit = {
	/** Unique in the results: its source and id. */
	id: string;
	/** The row it opens: a WhatsApp chat, c:<conversation> (a web one, a trabajo or the Principal). */
	chat: string;
	/** What to show it under: the chat's name, or the conversation's. */
	title: string;
	direction: 'in' | 'out';
	author: string;
	text: string;
	at: number;
	/** Where it is in its chat: a WhatsApp line's id, or the web chat's message id (input:<id>, run:<id>:…). */
	anchor: string;
};

/**
 * Its messages that say `q` (accents and case aside), the latest first, older than `before`: its WhatsApp lines
 * (real and simulated), what people wrote it on the web and what it answered there. The text is cut around the
 * match. A person who sees only their own chats searches only those (the owner sees all).
 */
export async function search(
	agentId: number,
	owner: Person,
	opts: { q: string; before?: number; limit?: number; filter?: string; who?: string },
) {
	const q = opts.q.trim().slice(0, 200);
	if (q.length < 2) return { hits: [] as Hit[], next: null as number | null };
	const limit = Math.min(Math.max(1, opts.limit ?? PAGE), 100);
	const before = opts.before ? new Date(opts.before).toISOString() : null;
	const pattern = like(q);
	const match = (col: string) => `unaccent(lower(${col})) like unaccent(lower($2))`;
	const window = (col: string) => `($3::timestamptz is null or ${col} < $3::timestamptz)`;
	// Under a chip or a person, only their chats' messages; the owner's web ones (its Principal and trabajos) under
	// Todos or Web, and with no person or the owner. Null: all of them.
	const filter = asFilter(opts.filter);
	const scoped = filter !== 'all' || !!opts.who;
	const inScope = scoped ? (await all(agentId, owner)).filter((r) => passes(r, filter, opts.who)) : [];
	const scope = scoped
		? {
				wa: inScope.filter((r) => r.channel === 'whatsapp').map((r) => r.id),
				sim: inScope.filter((r) => r.simulated).map((r) => r.id),
				ownWeb: (filter === 'web' || filter === 'all') && (!opts.who || opts.who === `p:${owner.id}`),
				web: inScope.filter((r) => r.conversation_id).map((r) => r.conversation_id!),
			}
		: null;
	const base = [agentId, pattern, before, limit + 1];
	const webParams = [...base, scope ? scope.ownWeb : null, scope?.web ?? null];
	const webScope = `($5::boolean is null or c.id = any($6::bigint[]) or ($5 and (c.is_default or c.person_id is null
	   or c.person_id = (select person_id from agents where id = $1))))`;
	const wa = await rows<{
		id: number;
		chat: string;
		direction: 'in' | 'out';
		author: string;
		text: string;
		at: number;
	}>(
		`select id, chat, direction, author, text, at from whatsapp_log
		 where agent_id = $1 and ${match('text')} and ${window('at')} and ($5::text[] is null or chat = any($5))
		 order by at desc, id desc limit $4`,
		[...base, scope?.wa ?? null],
	);
	const sim = await rows<{
		id: number;
		chat: string;
		direction: 'in' | 'out';
		author: string;
		text: string;
		at: number;
	}>(
		`select id, 's' || chat as chat, direction, author, text, created_at as at from whatsapp_sim_messages
		 where agent_id = $1 and chat <> 'g:owner' and ${match('text')} and ${window('created_at')}
		   and ($5::text[] is null or chat = any($5)) order by created_at desc, id desc limit $4`,
		[...base, scope?.sim ?? null],
	);
	// The web: what people wrote (not a /clear mark) and what it answered (its messages in the chat).
	const said = await rows<{
		id: number;
		conversation_id: number;
		title: string;
		author: string;
		text: string;
		at: number;
	}>(
		`select m.id, m.conversation_id, ${TITLE} as title, coalesce(p.name, m.sender, '') as author, m.text, m.received_at as at
		 from messages m join conversations c on c.id = m.conversation_id left join people p on p.id = m.person_id
		 where m.agent_id = $1 and m.source = 'web' and m.routed_as is distinct from 'clear' and c.deleted_at is null
		   and ${match('m.text')} and ${window('m.received_at')} and ${webScope}
		 order by m.received_at desc, m.id desc limit $4`,
		webParams,
	);
	const answered = await rows<{
		run_id: number;
		seq: number;
		conversation_id: number;
		title: string;
		text: string;
		at: number;
	}>(
		`select e.run_id, e.seq, r.conversation_id, ${TITLE} as title, e.data->>'text' as text, e.at
		 from run_events e join runs r on r.id = e.run_id join conversations c on c.id = r.conversation_id
		 where r.agent_id = $1 and e.kind = 'text' and c.deleted_at is null
		   and ${match("(e.data->>'text')")} and ${window('e.at')} and ${webScope} order by e.at desc limit $4`,
		webParams,
	);
	const names = new Map((await waLog.chats(agentId, owner)).map((c) => [c.id, c.name]));
	const agent = (await row<{ name: string }>('select name from agents where id = $1', [agentId]))?.name ?? 'El agente';
	const hits: Hit[] = [
		...[...wa, ...sim].map((l) => ({
			id: `${l.chat.startsWith('s') ? 'sim' : 'wa'}:${l.id}`,
			chat: l.chat,
			title: names.get(l.chat) ?? `+${l.chat.replace(/^s?[gde]:/, '')}`,
			direction: l.direction,
			author: l.direction === 'out' ? agent : l.author,
			text: cut(l.text, q),
			at: l.at,
			anchor: `line:${l.id}`,
		})),
		...said.map((m) => ({
			id: `msg:${m.id}`,
			chat: `c:${m.conversation_id}`,
			title: m.title,
			direction: 'in' as const,
			author: m.author,
			text: cut(m.text, q),
			at: m.at,
			anchor: `input:${m.id}`,
		})),
		...answered.map((e) => ({
			id: `ev:${e.run_id}:${e.seq}`,
			chat: `c:${e.conversation_id}`,
			title: e.title,
			direction: 'out' as const,
			author: agent,
			text: cut(e.text, q),
			at: e.at,
			anchor: `run:${e.run_id}:event:${e.seq}`,
		})),
	].sort((a, b) => b.at - a.at);
	const page = hits.slice(0, limit);
	return { hits: page, next: hits.length > limit ? page[page.length - 1].at : null };
}
const TITLE = `case when c.is_default then 'Conversación principal' else coalesce(nullif(c.title, ''), 'Trabajo #' || c.id) end`;

/** Up to ~140 characters around the first match, with «…» where it was cut. */
function cut(text: string, q: string) {
	const flat = text.replace(/\s+/g, ' ').trim();
	const i = fold(flat).indexOf(fold(q));
	if (i < 0 || flat.length <= 140) return flat.slice(0, 140) + (flat.length > 140 ? '…' : '');
	const start = Math.max(0, i - 40);
	const end = Math.min(flat.length, start + 140);
	return `${start ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}
