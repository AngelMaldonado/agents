import { row, rows, exec, tx, type Exec } from './db';
import { jobRef, JOB_SORTS, type JobRef, type JobRequester, type JobSort, type JobsPage } from '../../shared/jobs';
export type Conversation = {
	id: number;
	agent_id: number;
	title: string;
	/** Where a trabajo came from: web, whatsapp, cron, hook… (null: unknown). */
	origin: string | null;
	started_at: number;
	archived_at: number | null;
	is_default: boolean;
	runs: number;
	last_at: number;
	/** It has a run in the queue or working now. */
	live: boolean;
	/** As a trabajo (jobs.ts): its objective and state; the Principal is not one. */
	goal: string | null;
	status: 'open' | 'done' | 'closed';
	closed_at: number | null;
	end_reason: string | null;
	/** Its evaluation, 0 to 100, once it has one. */
	score: number | null;
	/** Its evaluation's state (pending while another agent evaluates it), null without one. */
	evaluation: 'pending' | 'done' | 'failed' | null;
	/** How many of its agent's notes and procedures came from it and are in use (Aprendizajes). */
	learned: number;
	/** Its list of tasks (the latest): how many, how many over, and the one going on now. */
	tasks: number;
	tasks_done: number;
	task_now: string | null;
	/** Its trabajo (itself, unless it is the Principal): the short id the chat shows on each message. */
	job: JobRef | null;
	/** «Quién lo pidió» (null in the Principal). */
	requester: JobRequester | null;
};
export const requestKey = (value: unknown) => {
	if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
		throw new Error('Falta una identidad válida para esta petición.');
	return value;
};
// Caller holds the agent lock. Channels never depend on the UI's active tab.
export async function defaultConversation(agentId: number, c: Exec) {
	let conv = await row<{ id: number }>('select id from conversations where agent_id=$1 and is_default', [agentId], c);
	if (!conv) {
		conv = await row<{ id: number }>(
			'select id from conversations where agent_id=$1 order by archived_at is not null,id desc limit 1',
			[agentId],
			c,
		);
		if (conv) await exec('update conversations set is_default=true where id=$1', [conv.id], c);
		else
			conv = await row<{ id: number }>(
				'insert into conversations(agent_id,pi_session_id,is_default) values($1,gen_random_uuid()::text,true) returning id',
				[agentId],
				c,
			);
	}
	return conv!;
}
/** A conversation's title, for a query that has it as `c`. */
export const titleSql = `coalesce(c.title,case when c.is_default then 'Principal' else (select left(m.text,60) from messages m left join runs r on r.id=m.run_id where m.conversation_id=c.id and (r.kind is null or r.kind<>'initialize') order by m.id limit 1) end,'Nueva conversación')`;
// Its latest list of tasks: counts, and the task in progress (else the blocked or awaited one).
const LIST = `(select max(f.id) from flows f where f.conversation_id=c.id)`;
const TASKS = `(select count(*)::int from flow_steps s where s.flow_id=${LIST} and s.status<>'removed') as tasks,(select count(*)::int from flow_steps s where s.flow_id=${LIST} and s.status in ('done','skipped')) as tasks_done,(select s.title from flow_steps s where s.flow_id=${LIST} and s.status in ('working','blocked','waiting') order by case s.status when 'working' then 0 when 'blocked' then 1 else 2 end,s.position limit 1) as task_now`;
// last_at: its latest message or run, for «Recientes» (the hub's history).
const COLUMNS = `c.id,c.agent_id,${titleSql} as title,c.origin,c.started_at,c.archived_at,c.is_default,c.goal,c.status,c.closed_at,c.end_reason,(select e.overall from job_evaluations e where e.conversation_id=c.id and e.status='done') as score,(select e.status from job_evaluations e where e.conversation_id=c.id) as evaluation,(select count(*) from agent_lessons l where l.conversation_id=c.id and l.archived_at is null)::int as learned,(select count(*) from runs r where r.conversation_id=c.id) as runs,greatest(c.started_at,(select max(r.created_at) from runs r where r.conversation_id=c.id),(select max(m.received_at) from messages m where m.conversation_id=c.id)) as last_at,exists(select 1 from runs r where r.conversation_id=c.id and r.status in ('queued','starting','running','blocked')) as live,${TASKS}`;
// Who started it (its first message, else what the trabajo kept: origin, person), as `rk.kind` and `rn.name`, for a
// query that has the conversation as `c`. A WhatsApp sender reads «Nombre (+52…), rol»: its name.
const REQUESTER_JOIN = `join agents ra on ra.id=c.agent_id left join people ro on ro.id=ra.person_id
  left join lateral (select coalesce(m.source,c.origin) as source,m.schedule_name,coalesce(m.person_id,c.person_id) as pid,
    btrim(regexp_replace(regexp_replace(coalesce(m.sender,''),'\\s*\\(\\+?\\d[\\d\\s]*\\).*$',''),',.*$','')) as who
    from (select 1) one left join lateral (select x.source,x.schedule_name,x.person_id,x.sender from messages x
      where x.conversation_id=c.id order by x.id limit 1) m on true) rf on true
  left join people rp on rp.id=rf.pid
  left join lateral (select case when rf.source='cron' then 'schedule' when rf.source='hook' then 'webhook'
    when rf.source in ('delegation','flow') then 'agent' when rf.pid is not null and rf.pid=ra.person_id then 'owner'
    when rf.pid is not null then 'person' when rf.who<>'' or rf.source='whatsapp' then 'contact' else 'owner' end as kind) rk on true
  left join lateral (select case rk.kind
    when 'schedule' then coalesce(nullif(regexp_replace(coalesce(rf.schedule_name,''),'^agent:\\d+:',''),''),'Horario')
    when 'webhook' then coalesce(nullif(rf.who,''),'Webhook') when 'agent' then ra.name
    when 'person' then coalesce(rp.name,nullif(rf.who,''),'Persona') when 'contact' then coalesce(nullif(rf.who,''),'Contacto')
    else coalesce(rp.name,ro.name,'Dueño') end as name) rn on true`;
type Row = Omit<Conversation, 'job' | 'requester'> & { req_kind: JobRequester['kind']; req_name: string };
const withJob = ({ req_kind, req_name, ...c }: Row): Conversation => ({
	...c,
	job: jobRef(c),
	requester: c.is_default ? null : { kind: req_kind, name: req_name },
});
const SELECT = `select ${COLUMNS},rk.kind as req_kind,rn.name as req_name from conversations c ${REQUESTER_JOIN}`;
/**
 * Its conversations; with `job`, those of that trabajo. A trabajo is one conversation, so that is it alone (its
 * WhatsApp chats are listed by whatsapp-log.chats with the same filter).
 */
export async function list(agentId: number, opts: { job?: number | null; person?: number | null } = {}) {
	return (
		await rows<Row>(
			`${SELECT} where c.agent_id=$1 and c.deleted_at is null
			   and ($2::bigint is null or (c.id=$2 and not c.is_default))
			   and ($3::bigint is null or c.person_id=$3) order by c.is_default desc,c.id desc`,
			[agentId, opts.job ?? null, opts.person ?? null],
		)
	).map(withJob);
}
export async function get(agentId: number, id: number, on?: Exec) {
	const c = await row<Row>(`${SELECT} where c.agent_id=$1 and c.id=$2 and c.deleted_at is null`, [agentId, id], on);
	return c && withJob(c);
}

// ---------- the Trabajos table, paged (shared/jobs.ts) ----------

// Each trabajo's sort and filter keys, computed for the agent's trabajos only (a person's list: hundreds, not
// millions); the page's full rows are read afterwards by id.
const KEYS = `with k as (select c.id,lower(${titleSql}) as title_key,c.started_at,c.updated_at,
  greatest(c.started_at,(select max(r.created_at) from runs r where r.conversation_id=c.id),
    (select max(m.received_at) from messages m where m.conversation_id=c.id)) as last_at,
  case when exists(select 1 from runs r where r.conversation_id=c.id and r.status in ('queued','starting','running','blocked'))
    then 'live' else c.status end as state,
  coalesce(c.origin,'') as origin,lower(coalesce(c.goal,'')) as goal_key,rk.kind as req_kind,lower(rn.name) as req_key
  from conversations c ${REQUESTER_JOIN}
  where c.agent_id=$1 and c.deleted_at is null and not c.is_default)`;
// Every sort key as text (dates and numbers exact, as numeric) so a cursor carries it as a string.
const SORT_SQL: Record<JobSort, { sql: string; type: 'numeric' | 'text' }> = {
	lastActivity: { sql: 'extract(epoch from k.last_at)', type: 'numeric' },
	started: { sql: 'extract(epoch from k.started_at)', type: 'numeric' },
	title: { sql: 'k.title_key', type: 'text' },
	id: { sql: 'k.id::numeric', type: 'numeric' },
	state: { sql: `array_position(array['live','open','done','closed'],k.state)::numeric`, type: 'numeric' },
	origin: { sql: 'k.origin', type: 'text' },
	requester: { sql: 'k.req_key', type: 'text' },
};
export type PageQuery = {
	limit?: unknown;
	cursor?: unknown;
	sort?: unknown;
	dir?: unknown;
	q?: unknown;
	state?: unknown;
	origin?: unknown;
	requester?: unknown;
	since?: unknown;
};
const csv = (v: unknown) =>
	typeof v === 'string'
		? v
				.split(',')
				.map((x) => x.trim())
				.slice(0, 20)
		: [];
/**
 * A page of its trabajos for the Trabajos table: sorted (ties by id), filtered, with a keyset cursor; or, with
 * `since`, those that changed after it (5 s of overlap, so a write in flight is not missed).
 */
export async function page(agentId: number, query: PageQuery): Promise<JobsPage<Conversation>> {
	const sort: JobSort = JOB_SORTS.includes(query.sort as JobSort) ? (query.sort as JobSort) : 'lastActivity';
	const desc = query.dir !== 'asc';
	const dir = desc ? 'desc' : 'asc';
	const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit)) || 50));
	const key = SORT_SQL[sort];
	const params: unknown[] = [agentId];
	const where: string[] = [];
	const q = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 200) : '';
	if (q) {
		params.push(`%${q.replace(/[\\%_]/g, (x) => `\\${x}`)}%`);
		const n = `$${params.length}`;
		where.push(`(k.title_key like ${n} or ('#'||k.id) like ${n} or k.goal_key like ${n} or k.req_key like ${n})`);
	}
	for (const [field, column] of [
		['state', 'k.state'],
		['origin', 'k.origin'],
		['requester', 'k.req_kind'],
	] as const) {
		const values = csv(query[field]);
		if (!values.length) continue;
		params.push(values);
		where.push(`${column} = any($${params.length}::text[])`);
	}
	const total = (await row<{ n: number }>(
		`${KEYS} select count(*)::int as n from k ${where.length ? `where ${where.join(' and ')}` : ''}`,
		params,
	))!.n;
	const at = (await row<{ at: string }>('select now()::text as at'))!.at;
	const order = `order by ${key.sql} ${dir},k.id ${dir}`;
	let ids: { id: number; s: string }[];
	let next: string | null = null;
	if (query.since !== undefined) {
		const since = new Date(String(query.since));
		if (Number.isNaN(since.getTime())) throw new Error('`since` no es una fecha.');
		const changed = [...params, since.toISOString()];
		const conditions = [...where, `k.updated_at > $${changed.length}::timestamptz - interval '5 seconds'`];
		ids = await rows<{ id: number; s: string }>(
			`${KEYS} select k.id,(${key.sql})::text as s from k where ${conditions.join(' and ')} ${order} limit 500`,
			changed,
		);
	} else {
		const keyset = [...params];
		const conditions = [...where];
		if (query.cursor !== undefined && query.cursor !== '') {
			let c: { k?: string; d?: string; v?: string; i?: number };
			try {
				c = JSON.parse(Buffer.from(String(query.cursor), 'base64url').toString());
			} catch {
				throw new Error('Ese cursor no es válido.');
			}
			if (c.k !== sort || c.d !== dir || typeof c.v !== 'string' || !Number.isSafeInteger(c.i))
				throw new Error('Ese cursor es de otro orden: empieza de nuevo.');
			keyset.push(c.v, c.i);
			conditions.push(
				`(${key.sql},k.id) ${desc ? '<' : '>'} ($${keyset.length - 1}::${key.type},$${keyset.length}::bigint)`,
			);
		}
		keyset.push(limit + 1);
		ids = await rows<{ id: number; s: string }>(
			`${KEYS} select k.id,(${key.sql})::text as s from k ${conditions.length ? `where ${conditions.join(' and ')}` : ''}
			 ${order} limit $${keyset.length}`,
			keyset,
		);
		if (ids.length > limit) {
			ids = ids.slice(0, limit);
			const last = ids[ids.length - 1];
			next = Buffer.from(JSON.stringify({ k: sort, d: dir, v: last.s, i: last.id })).toString('base64url');
		}
	}
	const full = await rows<Row>(`${SELECT} where c.agent_id=$1 and c.id = any($2::bigint[])`, [
		agentId,
		ids.map((x) => x.id),
	]);
	const byId = new Map(full.map((r) => [r.id, withJob(r)]));
	return {
		items: ids.map((x) => byId.get(x.id)).filter((x): x is Conversation => !!x),
		next,
		total,
		at: new Date(at).toISOString(),
	};
}
/** A new tab, already of whoever opens it: someone the agent is shared with sees only their own (agents.onlyTheirs). */
export async function create(agentId: number, key: unknown, personId: number) {
	const requestId = requestKey(key);
	const id = await tx(async (c) => {
		if (!(await row('select id from agents where id=$1 and deleted_at is null for update', [agentId], c)))
			throw new Error('El agente ya no existe.');
		const conv = await row<{ id: number }>(
			`insert into conversations(agent_id,pi_session_id,client_key,person_id) values($1,gen_random_uuid()::text,$2,$3) on conflict(agent_id,client_key) do update set client_key=excluded.client_key returning id`,
			[agentId, requestId, personId],
			c,
		);
		return conv!.id;
	});
	return (await get(agentId, id))!;
}
/**
 * The conversation of one WhatsApp chat (number and phone) with an agent, opened on its first message
 * with the title of who writes. Closed or deleted, the next message opens a new one.
 */
export async function whatsappConversation(agentId: number, key: string, title: string) {
	return tx(async (c) => {
		if (!(await row('select id from agents where id=$1 and deleted_at is null for update', [agentId], c)))
			throw new Error('El agente ya no existe.');
		// Its open trabajo, even if its tab was closed in the web: a message shows it again.
		const open = await row<{ id: number; archived_at: number | null }>(
			"select id, archived_at from conversations where agent_id=$1 and whatsapp_key=$2 and deleted_at is null and status='open'",
			[agentId, key],
			c,
		);
		if (open?.archived_at) await exec('update conversations set archived_at=null where id=$1', [open.id], c);
		if (open) return open.id;
		return (await row<{ id: number }>(
			"insert into conversations(agent_id,pi_session_id,whatsapp_key,title,origin) values($1,gen_random_uuid()::text,$2,$3,'whatsapp') returning id",
			[agentId, key, title.replace(/\s+/g, ' ').trim().slice(0, 80)],
			c,
		))!.id;
	});
}
export async function archive(agentId: number, id: number, archived: boolean) {
	const n = await exec(
		'update conversations set archived_at=case when $3 then coalesce(archived_at,now()) else null end where agent_id=$1 and id=$2',
		[agentId, id, archived],
	);
	if (!n) throw new Error('La conversación no pertenece a este agente.');
	return (await get(agentId, id))!;
}
/** A title of its own; an empty one goes back to the derived title (Principal, or its first message). */
export async function rename(agentId: number, id: number, title: string) {
	const clean = title.replace(/\s+/g, ' ').trim();
	if (clean.length > 80) throw new Error('El título puede tener hasta 80 caracteres.');
	const n = await exec('update conversations set title=$3 where agent_id=$1 and id=$2', [agentId, id, clean || null]);
	if (!n) throw new Error('La conversación no pertenece a este agente.');
	return (await get(agentId, id))!;
}
/**
 * Out of every view; its messages, runs and files stay. Principal stays (webhooks and schedules
 * land there), and so does a conversation the agent is working in.
 */
export async function remove(agentId: number, id: number) {
	await tx(async (c) => {
		const conv = await row<{ is_default: boolean }>(
			'select is_default from conversations where agent_id=$1 and id=$2 and deleted_at is null for update',
			[agentId, id],
			c,
		);
		if (!conv) throw new Error('La conversación no pertenece a este agente.');
		if (conv.is_default) throw new Error('Principal no se elimina: ahí llegan los webhooks y los horarios.');
		if (
			await row(
				`select 1 from runs where conversation_id=$1 and status in ('queued','starting','running','blocked') limit 1`,
				[id],
				c,
			)
		)
			throw new Error('El agente está trabajando en esta conversación. Espera a que termine o cancela la tarea.');
		await exec(
			'update conversations set deleted_at=now(), archived_at=coalesce(archived_at,now()) where id=$1',
			[id],
			c,
		);
		await exec(`delete from pins where kind='conversation' and ref_id=$1`, [id], c);
	});
}
export async function transcript(agentId: number, id: number, before?: number) {
	const conversation = await get(agentId, id);
	if (!conversation) throw new Error('La conversación no pertenece a este agente.');
	const tasks = await import('./tasks');
	const runs = await rows<import('./tasks').Task>(
		`select ${tasks.RUN_SELECT} where r.agent_id=$1 and r.conversation_id=$2 and ($3::bigint is null or r.id<$3) order by r.id desc limit 11`,
		[agentId, id, before ?? null],
	);
	const hasEarlier = runs.length > 10;
	const page = runs.slice(0, 10).reverse();
	const inputs = await rows(
		`select id,text,source,received_at,run_id,routed_as,routed_at,context,
  coalesce((select json_agg(json_build_object('name',f.name,'mime',f.mime,'size',f.size) order by f.id) from files f where f.direction='in' and f.message_id=messages.id),'[]') as files
  from messages where conversation_id=$1 and (run_id=any($2::bigint[]) or (run_id is null and $3::bigint is null)) order by id`,
		[id, page.map((r) => r.id), before ?? null],
	);
	// Every message and record of a trabajo's conversation is that trabajo's.
	const job = conversation.job;
	const records = [];
	for (const r of page)
		records.push({
			job,
			task: tasks.publicTask(r),
			events: await tasks.events(r.id, 0, true),
			artifacts: await tasks.artifacts(r.id),
		});
	return {
		conversation,
		records,
		inputs: inputs.map((m) => ({ ...m, job })),
		hasEarlier,
		before: page[0]?.id ?? null,
	};
}
