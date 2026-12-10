// Ajustes desde el chat (M5, agents#30): from a task its owner asked for, the agent changes its own contract and
// schedules directly (agents-self), with no approval. Each change is kept (agent_changes) with what was before and
// after; its owner sees it in the chat and in Ajustes → Historial and can undo exactly that change («Deshacer»),
// refused if something changed it since. Installs and grants stay in self-maintenance, with approval.
import { row, rows, exec, tx } from './db';
import * as agents from './agents';
import * as channels from './channels';
import * as tasks from './tasks';
import { saveRevision } from './harnesses';
import { runIdentity } from './self-maintenance';
import { validateContract, validateSchedules, MAX_SCHEDULES } from './design-format';
import type { AgentChange, AgentChangeKind, ScheduleSnapshot, RoleSnapshot } from '../../shared/agent-changes';

/** Where a change comes from: the agent, in a run for its owner (null outside a run: tests, scripts). */
export type Origin = {
	agentId: number;
	personId: number;
	runId: number | null;
	conversationId: number | null;
	/** Who made it: the agent (agents-self, the default) or its owner (Configuración → Horarios). */
	actor?: 'agent' | 'owner';
};

/** Its schedules (DBOS through channels.ts); swappable in tests, where DBOS is not launched. */
export type ScheduleStore = {
	list(agentId: number): Promise<{ name: string; cron: string; message: string; status: string }[]>;
	/** `like`: the schedule it replaces, whose place in the list it keeps. */
	add(agentId: number, cron: string, message: string, like?: string): Promise<unknown>;
	remove(agentId: number, name: string): Promise<unknown>;
	pause(agentId: number, name: string, paused: boolean): Promise<unknown>;
};
const DBOS_STORE: ScheduleStore = {
	list: channels.schedules,
	add: channels.addSchedule,
	remove: channels.deleteSchedule,
	pause: channels.pauseSchedule,
};

type Row = {
	id: number;
	agent_id: number;
	person_id: number | null;
	run_id: number | null;
	conversation_id: number | null;
	actor: 'agent' | 'owner';
	kind: AgentChangeKind;
	summary: string;
	before: any;
	after: any;
	created_at: number;
	undone_at: number | null;
	undone_by: number | null;
};

// Sections of a contract with effect on the platform (prompt.ts: purchases; whatsapp.ts: notices). They are the
// owner's to grant: the agent's own edits must leave them exactly as they are.
const GUARDED = /^#{1,6}\s*(compras autorizadas|avisos por whatsapp)\b/i;
function guardedSections(role: string) {
	const out: string[] = [];
	let current: string[] | null = null;
	for (const line of role.split('\n')) {
		if (/^#{1,6}\s/.test(line)) {
			if (current) out.push(current.join('\n').trim());
			current = GUARDED.test(line) ? [line.trim().toLowerCase()] : null;
		} else if (current) current.push(line);
	}
	if (current) out.push(current.join('\n').trim());
	return out.sort().join('\n\n');
}

const short = (id: string) => id.split(':').pop()!;
const key = (s: { cron: string; message: string }) => `${s.cron.trim().split(/\s+/).join(' ')}\n${s.message.trim()}`;
const view = (s: { name: string; cron: string; message: string; status: string }) => ({
	id: short(s.name),
	cron: s.cron,
	message: s.message,
	paused: s.status === 'PAUSED',
});

/** What the agent sees of itself: its contract and its schedules (ids are the short ones it edits by). */
export async function current(agentId: number, store: ScheduleStore = DBOS_STORE) {
	const a = await agents.get(agentId);
	if (!a) throw new Error('El agente ya no existe.');
	return { role: a.role, schedules: (await store.list(agentId)).map(view) };
}

async function record(
	o: Origin,
	kind: AgentChangeKind,
	summary: string,
	before: RoleSnapshot | ScheduleSnapshot | null,
	after: RoleSnapshot | ScheduleSnapshot | null,
	on?: Parameters<typeof row>[2],
) {
	const r = (await row<Row>(
		`insert into agent_changes (agent_id, person_id, run_id, conversation_id, kind, summary, before, after, actor)
		 values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
		[
			o.agentId,
			o.personId,
			o.runId,
			o.conversationId,
			kind,
			summary.slice(0, 300),
			JSON.stringify(before),
			JSON.stringify(after),
			o.actor ?? 'agent',
		],
		on,
	))!;
	return r;
}
async function announce(r: Row, store: ScheduleStore) {
	if (r.run_id)
		await tasks.recordEvent(r.run_id, 'self_change', { id: r.id, kind: r.kind, summary: r.summary }).catch(() => {});
	return publicChange(r, store);
}

function summaryOf(input: unknown, fallback: string) {
	const s = typeof input === 'string' ? input.replace(/\s+/g, ' ').trim() : '';
	return (s || fallback).slice(0, 300);
}

/** Its new contract, in full. The owner's guarded sections (purchases, WhatsApp notices) must stay as they are. */
export async function setRole(o: Origin, input: { role?: unknown; summary?: unknown }, store = DBOS_STORE) {
	const r = await tx(async (c) => {
		const a = await row<agents.Agent>(
			'select * from agents where id=$1 and deleted_at is null for update',
			[o.agentId],
			c,
		);
		if (!a) throw new Error('El agente ya no existe.');
		const role = validateContract({ name: a.name, prompt: input.role }).prompt;
		if (role === a.role.trim()) throw new Error('Tu contrato ya dice eso: no hay nada que cambiar.');
		if (guardedSections(role) !== guardedSections(a.role))
			throw new Error(
				'Las secciones «Compras autorizadas» y «Avisos por WhatsApp» las concede tu dueño: déjalas como están (se cambian en Automejora).',
			);
		await exec('update agents set role=$2, config_revision=config_revision+1 where id=$1', [a.id, role], c);
		await saveRevision((await agents.get(a.id, c))!, c);
		return record(o, 'role', summaryOf(input.summary, 'Contrato actualizado'), { role: a.role }, { role }, c);
	});
	return announce(r, store);
}

function schedule(input: { cron?: unknown; message?: unknown; when?: unknown }, needsWhen = true) {
	const [s] = validateSchedules([{ cron: input.cron, message: input.message }])!;
	const when = typeof input.when === 'string' ? input.when.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
	// Its owner edits the cron itself (Configuración → Horarios): the cron is what they read.
	if (!when && !needsWhen) return { ...s, when: s.cron };
	if (!when) throw new Error('Di cuándo corre, en palabras («cada lunes a las 9:00»): es lo que ve tu dueño.');
	return { ...s, when };
}
async function find(agentId: number, id: unknown, store: ScheduleStore) {
	const list = await store.list(agentId);
	// The agent goes by the short id; its owner's page by the full schedule name.
	const s = list.find((x) => typeof id === 'string' && (short(x.name) === id || x.name === id));
	if (!s) throw new Error('No tienes un horario con ese id: revisa `agents-self`.');
	return { s, list };
}

export async function addSchedule(
	o: Origin,
	input: { cron?: unknown; message?: unknown; when?: unknown },
	store = DBOS_STORE,
) {
	const s = schedule(input);
	const list = await store.list(o.agentId);
	if (list.length >= MAX_SCHEDULES) throw new Error(`Ya tienes ${MAX_SCHEDULES} horarios: quita uno antes.`);
	if (list.some((x) => key(x) === key(s))) throw new Error('Ya tienes ese horario con ese mensaje.');
	await store.add(o.agentId, s.cron, s.message);
	return announce(
		await record(o, 'schedule_add', `Horario nuevo: ${s.when} · «${s.message.slice(0, 80)}»`, null, s),
		store,
	);
}

export async function editSchedule(
	o: Origin,
	id: unknown,
	input: { cron?: unknown; message?: unknown; when?: unknown },
	store = DBOS_STORE,
) {
	const { s: old, list } = await find(o.agentId, id, store);
	const next = schedule(
		{ cron: input.cron ?? old.cron, message: input.message ?? old.message, when: input.when },
		o.actor !== 'owner',
	);
	if (key(next) === key(old)) throw new Error('Ese horario ya es así: no hay nada que cambiar.');
	if (list.some((x) => x !== old && key(x) === key(next))) throw new Error('Ya tienes otro horario igual.');
	const before = { cron: old.cron, message: old.message, paused: old.status === 'PAUSED' };
	// DBOS has no update: the new one replaces it (paused if it was).
	await store.add(o.agentId, next.cron, next.message, old.name);
	if (before.paused) {
		const made = (await store.list(o.agentId)).find((x) => key(x) === key(next));
		if (made) await store.pause(o.agentId, made.name, true);
	}
	await store.remove(o.agentId, old.name);
	return announce(
		await record(o, 'schedule_edit', `Horario cambiado: ${next.when} · «${next.message.slice(0, 80)}»`, before, {
			...next,
			paused: before.paused,
		}),
		store,
	);
}

export async function deleteSchedule(o: Origin, id: unknown, input: { when?: unknown }, store = DBOS_STORE) {
	const { s } = await find(o.agentId, id, store);
	await store.remove(o.agentId, s.name);
	const when = typeof input.when === 'string' && input.when.trim() ? input.when.trim().slice(0, 120) : s.cron;
	return announce(
		await record(
			o,
			'schedule_delete',
			`Horario quitado: ${when} · «${s.message.slice(0, 80)}»`,
			{ cron: s.cron, message: s.message, when, paused: s.status === 'PAUSED' },
			null,
		),
		store,
	);
}

/** Whether its current state is still exactly what the change left (so undoing it reverts only that). */
async function stillAsLeft(r: Row, role: string | null, list: { cron: string; message: string }[]) {
	if (r.undone_at) return false;
	if (r.kind === 'role') return role !== null && role.trim() === String(r.after?.role ?? '').trim();
	const has = (s: ScheduleSnapshot) => list.some((x) => key(x) === key(s));
	if (r.kind === 'schedule_add') return has(r.after);
	if (r.kind === 'schedule_edit') return has(r.after) && !has(r.before);
	return !has(r.before); // schedule_delete: it is still gone
}

async function publicChange(
	r: Row,
	store: ScheduleStore,
	state?: { role: string | null; list: any[] },
): Promise<AgentChange> {
	const s = state ?? {
		role: (await agents.get(r.agent_id))?.role ?? null,
		list: r.kind === 'role' ? [] : await store.list(r.agent_id),
	};
	return {
		id: r.id,
		agentId: r.agent_id,
		kind: r.kind,
		summary: r.summary,
		before: r.before,
		after: r.after,
		personId: r.person_id,
		actor: r.actor,
		runId: r.run_id,
		conversationId: r.conversation_id,
		createdAt: r.created_at,
		undoneAt: r.undone_at,
		undoneBy: r.undone_by,
		undoable: await stillAsLeft(r, s.role, s.list),
	};
}

/** Its history, newest first (Ajustes → Historial). */
export async function history(agentId: number, store: ScheduleStore = DBOS_STORE) {
	const list = await rows<Row>('select * from agent_changes where agent_id=$1 order by id desc limit 200', [agentId]);
	const state = {
		role: (await agents.get(agentId))?.role ?? null,
		list: list.some((r) => r.kind !== 'role') ? await store.list(agentId) : [],
	};
	return Promise.all(list.map((r) => publicChange(r, store, state)));
}

/** Its owner undoes exactly this change; refused if it was undone, or if something changed it since. */
export async function undo(agentId: number, changeId: number, by: number, store: ScheduleStore = DBOS_STORE) {
	const r = await row<Row>('select * from agent_changes where id=$1 and agent_id=$2', [changeId, agentId]);
	if (!r) throw new Error('Ese cambio no existe.');
	if (r.undone_at) throw new Error('Ese cambio ya se deshizo.');
	const changed =
		'Algo cambió después de este cambio: deshaz primero los más recientes (Ajustes → Historial) o pídeselo a tu agente.';
	let done: Row | null;
	if (r.kind === 'role') {
		done = await tx(async (c) => {
			const a = await row<agents.Agent>(
				'select * from agents where id=$1 and deleted_at is null for update',
				[agentId],
				c,
			);
			if (!a) throw new Error('El agente ya no existe.');
			const locked = (await row<Row>('select * from agent_changes where id=$1 for update', [r.id], c))!;
			if (!(await stillAsLeft(locked, a.role, [])))
				throw new Error(locked.undone_at ? 'Ese cambio ya se deshizo.' : changed);
			await exec('update agents set role=$2, config_revision=config_revision+1 where id=$1', [a.id, r.before.role], c);
			await saveRevision((await agents.get(a.id, c))!, c);
			return row<Row>('update agent_changes set undone_at=now(), undone_by=$2 where id=$1 returning *', [r.id, by], c);
		});
	} else {
		const list = await store.list(agentId);
		if (!(await stillAsLeft(r, null, list))) throw new Error(changed);
		// Claim it first: two clicks never undo twice.
		done = await row<Row>(
			'update agent_changes set undone_at=now(), undone_by=$2 where id=$1 and undone_at is null returning *',
			[r.id, by],
		);
		if (!done) throw new Error('Ese cambio ya se deshizo.');
		const made = r.kind === 'schedule_delete' ? undefined : list.find((x) => key(x) === key(r.after));
		if (made) await store.remove(agentId, made.name);
		if (r.kind !== 'schedule_add') {
			await store.add(agentId, r.before.cron, r.before.message, made?.name);
			if (r.before.paused) {
				const back = (await store.list(agentId)).find((x) => key(x) === key(r.before));
				if (back) await store.pause(agentId, back.name, true);
			}
		}
	}
	if (r.run_id) await tasks.recordEvent(r.run_id, 'self_change_undone', { id: r.id }).catch(() => {});
	return publicChange(done!, store);
}

/**
 * agents-self, relayed by its computer's supervisor over the run's socket (authenticated by its session token;
 * the LLM token only serves /llm/*). Only in a live task its owner asked for (self-maintenance's rule).
 */
export async function handle(
	runId: number,
	op: string,
	args: Record<string, unknown>,
	store: ScheduleStore = DBOS_STORE,
): Promise<{ ok: true; [k: string]: unknown } | { ok: false; error: string }> {
	try {
		const r = await runIdentity(runId).catch(() => {
			throw new Error('Tus ajustes se cambian sólo en una tarea de tu dueño (no de un contacto ni de un subagente).');
		});
		const o: Origin = { agentId: r.agent_id, personId: r.person_id, runId, conversationId: r.conversation_id };
		if (op === 'show') return { ok: true, ...(await current(o.agentId, store)) };
		if (op === 'role') return { ok: true, change: await setRole(o, args, store) };
		if (op === 'add') return { ok: true, change: await addSchedule(o, args, store) };
		if (op === 'edit') return { ok: true, change: await editSchedule(o, args.id, args, store) };
		if (op === 'delete') return { ok: true, change: await deleteSchedule(o, args.id, args, store) };
		return { ok: false, error: 'Operación desconocida: usa show, role, add, edit o delete.' };
	} catch (err) {
		return { ok: false, error: (err as Error).message };
	}
}
