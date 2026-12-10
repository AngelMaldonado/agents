// What is left of the agent designer (agents#30): new agents come from the Asistente (assistant-drafts.ts) and an
// agent is adjusted from its chat (agent-changes.ts). Left: the person's accesses (the Asistente suggests and grants
// them), an agent's configuration, and the initialization of an agent the designer already approved (its data stays;
// tasks.checkRunnable waits for that initialization to finish).
import { row, rows, exec, tx, type Exec } from './db';
import type { Person } from './people';
import * as agents from './agents';
import * as tasks from './tasks';
import { grantedNames, list as vaultList, grant as grantSite } from './vault';
import { grantedTo, listKeys, listMcp, grantKey, grantMcp } from './accesses';
import { systemPrompt } from './prompt';
import { INIT_STEPS } from './design-format';
import { validateHarness, effectiveTools, withHarnessPrompt } from './harnesses';

/** The columns of agent_designs this module still reads. */
type Design = {
	id: string;
	person_id: number;
	agent_id: number | null;
	applied_agent_id: number | null;
	status: 'draft' | 'approved';
	init_run_id: number | null;
	last_error: string | null;
};

export type PersonAccess = {
	kind: 'site' | 'mcp' | 'key';
	id: number;
	name: string;
	detail: string;
	agents: number[];
};
/** The person's site logins, MCP servers and API keys: what the Asistente may suggest (names, never values). */
export async function personAccesses(personId: number): Promise<PersonAccess[]> {
	const [sites, mcp, keys] = await Promise.all([vaultList(personId), listMcp(personId), listKeys(personId)]);
	return [
		...sites.map((c) => ({ kind: 'site' as const, id: c.id, name: c.name, detail: c.origin, agents: c.agents })),
		...mcp.map((m) => ({
			kind: 'mcp' as const,
			id: m.id,
			name: m.name,
			detail: m.transport === 'http' ? (m.url ?? '') : [m.command, ...(m.args ?? [])].join(' '),
			agents: m.agents,
		})),
		...keys.map((k) => ({
			kind: 'key' as const,
			id: k.id,
			name: k.name,
			detail: (k.domains ?? []).join(', '),
			agents: k.agents,
		})),
	];
}

/** The owner grants one of their accesses to an agent. */
export async function grantAccess(personId: number, access: PersonAccess, target: number) {
	if (access.agents.includes(target)) return;
	const agents = [...access.agents, target];
	if (access.kind === 'site') await grantSite(personId, access.id, agents);
	else if (access.kind === 'mcp') await grantMcp(personId, access.id, agents);
	else await grantKey(personId, access.id, agents);
}

async function own(personId: number, id: string, on?: Exec) {
	if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id))
		throw new Error('Ese borrador no existe.');
	const d = await row<Design>('select * from agent_designs where id = $1 and person_id = $2', [id, personId], on);
	if (!d) throw new Error('Ese borrador no existe o no es tuyo.');
	return d;
}
/** An approved new agent's design: its initialization, step by step. */
export async function get(personId: number, id: string) {
	const d = await own(personId, id);
	let initialization = null;
	if (d.status === 'approved' && !d.agent_id) {
		const task = d.init_run_id ? await tasks.getTask(d.init_run_id) : null;
		const events = task ? await tasks.events(task.id) : [];
		const done = new Set(
			events.filter((e) => e.kind === 'initialization').map((e) => (e.data as { step: string }).step),
		);
		done.add('contract');
		if (events.some((e) => e.kind === 'status' && (e.data as { status: string }).status === 'running'))
			done.add('computer');
		if (task?.status === 'done') done.add('ready');
		initialization = {
			task: task ? tasks.publicTask(task) : null,
			check: (events.find((e) => e.kind === 'access_check')?.data as tasks.AccessCheck | undefined) ?? null,
			error: task?.end_reason ?? d.last_error,
			steps: INIT_STEPS.map((s) => ({ ...s, done: done.has(s.id) })),
		};
	}
	return {
		id: d.id,
		status: d.status,
		agent_id: d.agent_id,
		applied_agent_id: d.applied_agent_id,
		init_run_id: d.init_run_id,
		last_error: d.last_error,
		initialization,
	};
}

/** Safe to retry after a lost HTTP response or server restart: recover the run before enqueueing. */
export async function initialize(
	personId: number,
	id: string,
	admin: boolean,
	opts: { retry?: boolean; previousRunId?: number | null } = {},
) {
	await own(personId, id);
	await tx(async (c) => {
		const d = (await row<Design>(
			'select * from agent_designs where id=$1 and person_id=$2 for update',
			[id, personId],
			c,
		))!;
		if (d.status !== 'approved' || d.agent_id || !d.applied_agent_id)
			throw new Error('Primero aprueba el contrato del agente nuevo.');
		if (opts.previousRunId !== undefined && opts.previousRunId !== d.init_run_id) return;
		const existing = await row<tasks.Task>(
			`select ${tasks.RUN_SELECT} where r.agent_id=$1 and r.kind='initialize' order by r.id desc limit 1`,
			[d.applied_agent_id],
			c,
		);
		if (
			existing &&
			(opts.retry === false || ['queued', 'starting', 'running', 'blocked', 'done'].includes(existing.status))
		) {
			await exec('update agent_designs set init_run_id=$2, last_error=null where id=$1', [id, existing.id], c);
			return;
		}
		const agent = await agents.get(d.applied_agent_id);
		if (!agent || agent.person_id !== personId) throw new Error('Ese agente ya no existe.');
		try {
			const run = await tasks.enqueue(agent, 'Inicializar y comprobar el entorno del agente.', {
				admin,
				kind: 'initialize',
			});
			await exec('update agent_designs set init_run_id=$2, last_error=null where id=$1', [id, run.id], c);
		} catch (err) {
			await exec('update agent_designs set last_error=$2 where id=$1', [id, (err as Error).message.slice(0, 500)], c);
		}
	});
	return get(personId, id);
}

export async function configuration(viewer: Person, agentId: number) {
	const agent = await agents.seeable(viewer, agentId);
	// Its prompt, harness and accesses are the owner's (and admins'): not for whom it is shared with.
	if (!agent || (!viewer.admin && agent.person_id !== viewer.id))
		throw new Error('Ese agente no existe o no puedes ver su configuración.');
	const names = await grantedNames(agent.id);
	const revisions = await rows<{ revision: number; name: string; model: string; created_at: number }>(
		'select revision,name,model,created_at from agent_revisions where agent_id=$1 order by revision desc limit 20',
		[agentId],
	);
	return {
		agent,
		tools: effectiveTools(validateHarness(agent.harness)),
		harness: agent.harness,
		revisions,
		credentialNames: names,
		effectivePrompt: withHarnessPrompt(systemPrompt(agent, names, await grantedTo(agent.id)), agent.harness),
	};
}
