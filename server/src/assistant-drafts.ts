// The new-agent wizard (M11 + M12, agents#30): an Asistente draft that lives in «Borradores» until its agent is
// created. ① Pedido → ② Detalles → ③ Apps → ④ WhatsApp → ⑤ Revisar y crear. The model calls and the agent itself are
// assistant.ts's (the same as POST /api/assistant/questions and /agents); grants are the designer's, contacts are
// agent-contacts.ts's. Secrets never live in the draft: each is saved at once as the person's key. Owner only.
import { exec, row, rows, tx, type Exec } from './db';
import * as assistant from './assistant';
import * as designs from './designs';
import * as agentContacts from './agent-contacts';
import { newSeed } from './agents';
import * as whatsappStatus from './whatsapp-status';
import * as pocketbase from './pocketbase';
import { listKeys, saveKey } from './accesses';
import {
	ASSISTANT_OTHER_CHARS,
	ASSISTANT_STEPS,
	type AssistantAccess,
	type AssistantAnswer,
	type AssistantAppSuggestion,
	type AssistantCreateResponse,
	type AssistantDraft,
	type AssistantPocketBase,
	type AssistantQuestion,
	type AssistantSecretRequest,
	type AssistantStep,
	type IdeaCard,
	type SidebarDraft,
} from '../../shared/assistant';
import { PB_SLUG_RE } from '../../shared/pocketbase';
import { MAX_AGENT_CONTACTS, type AgentContactInput } from '../../shared/agent-contacts';

/** Not there, or not the person's: HTTP 404 (nobody learns whether someone else's exists). */
export class NotFound extends Error {}

const MAX_OPEN_DRAFTS = 50,
	MAX_ACCESSES = 40,
	NAME_CHARS = 40,
	SEED_CHARS = 64,
	SIDEBAR_DRAFTS = 20;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

type Row = {
	id: string;
	person_id: number;
	step: AssistantStep;
	prompt: string;
	questions: AssistantQuestion[] | null;
	answers: AssistantAnswer[];
	secrets: AssistantSecretRequest[];
	saved_secrets: string[];
	accesses: AssistantAccess[];
	pocketbase: AssistantPocketBase;
	whatsapp: { enabled: boolean };
	contacts: AgentContactInput[];
	name: string;
	avatar_seed: string;
	contract: string | null;
	contract_edited: boolean;
	ideas: IdeaCard[];
	problem_statement: string | null;
	suggestions: AssistantAppSuggestion[];
	created_agent_id: number | null;
	setup_at: number | null;
	problems: string[];
	updated_at: number;
};

function view(r: Row): AssistantDraft {
	return {
		id: r.id,
		step: r.step,
		prompt: r.prompt,
		questions: r.questions,
		answers: r.answers,
		secrets: r.secrets,
		savedSecrets: r.saved_secrets,
		accesses: r.accesses,
		pocketbase: {
			enabled: r.pocketbase?.enabled === true,
			reason: r.pocketbase?.reason ?? null,
			slug: r.pocketbase?.slug ?? null,
			...(r.pocketbase?.edited ? { edited: true } : {}),
		},
		whatsapp: { enabled: r.whatsapp?.enabled !== false },
		contacts: r.contacts,
		name: r.name,
		avatarSeed: r.avatar_seed,
		contract: r.contract,
		contractEdited: r.contract_edited,
		problemStatement: r.problem_statement,
		suggestions: r.suggestions,
		ideas: r.ideas,
		createdAgentId: r.created_agent_id,
		updatedAt: r.updated_at,
	};
}

async function own(personId: number, id: string) {
	const r = UUID.test(id)
		? await row<Row>('select * from assistant_drafts where id = $1 and person_id = $2', [id, personId])
		: null;
	if (!r) throw new NotFound('Ese borrador no existe o no es tuyo.');
	return r;
}
async function open(personId: number, id: string) {
	const r = await own(personId, id);
	if (r.created_agent_id) throw new Error('Este agente ya se creó: cámbialo desde su chat.');
	return r;
}

export async function create(personId: number, input: { prompt?: unknown }) {
	const prompt = assistant.prompt(input.prompt);
	const n = (await row<{ n: number }>(
		'select count(*)::int as n from assistant_drafts where person_id = $1 and created_agent_id is null',
		[personId],
	))!.n;
	if (n >= MAX_OPEN_DRAFTS) throw new Error(`Tienes ${MAX_OPEN_DRAFTS} borradores: descarta alguno antes.`);
	return view(
		(await row<Row>(
			'insert into assistant_drafts (person_id, prompt, avatar_seed, whatsapp) values ($1, $2, $3, $4) returning *',
			// Its WhatsApp starts on only when WhatsApp works here (the header's green check).
			[personId, prompt, newSeed(), JSON.stringify({ enabled: await whatsappStatus.healthy() })],
		))!,
	);
}

export async function get(personId: number, id: string) {
	return view(await own(personId, id));
}

export async function remove(personId: number, id: string) {
	if (!UUID.test(id) || !(await exec('delete from assistant_drafts where id = $1 and person_id = $2', [id, personId])))
		throw new NotFound('Ese borrador no existe o no es tuyo.');
}

// ---------- validation of a patch ----------

function step(v: unknown): AssistantStep {
	if (!ASSISTANT_STEPS.includes(v as AssistantStep)) throw new Error('Ese paso no existe.');
	return v as AssistantStep;
}
/** Checked against the questions the draft has (assistant.answersText refuses unknown or repeated chips). */
function answers(questions: AssistantQuestion[] | null, v: unknown): AssistantAnswer[] {
	if (!Array.isArray(v)) throw new Error('Las respuestas no tienen un formato válido.');
	if (!v.length) return [];
	if (!questions) throw new Error('Todavía no hay preguntas que contestar.');
	assistant.answersText(questions, v);
	return (v as AssistantAnswer[]).map((a) => {
		const other =
			typeof a.other === 'string' ? a.other.replace(/\s+/g, ' ').trim().slice(0, ASSISTANT_OTHER_CHARS) : '';
		return {
			questionId: a.questionId,
			selected: Array.isArray(a.selected) ? [...a.selected] : [],
			...(other ? { other } : {}),
		};
	});
}
/** Only the person's own site logins, MCP servers and API keys. */
async function accesses(personId: number, v: unknown): Promise<AssistantAccess[]> {
	if (!Array.isArray(v) || v.length > MAX_ACCESSES) throw new Error('Los accesos no tienen un formato válido.');
	const mine = await designs.personAccesses(personId);
	const out: AssistantAccess[] = [];
	for (const a of v) {
		const kind = a?.kind,
			id = Number(a?.id);
		if (!['mcp', 'key', 'site'].includes(kind) || !Number.isSafeInteger(id))
			throw new Error('Los accesos no tienen un formato válido.');
		if (!mine.some((m) => m.kind === kind && m.id === id)) throw new Error('Ese acceso no existe o no es tuyo.');
		if (!out.some((x) => x.kind === kind && x.id === id)) out.push({ kind, id });
	}
	return out;
}
/** agent-contacts' own validation, plus no repeats and not the owner's phone («Yo» is implicit). */
async function contacts(personId: number, v: unknown): Promise<AgentContactInput[]> {
	if (!Array.isArray(v)) throw new Error('Los contactos no tienen un formato válido.');
	if (v.length > MAX_AGENT_CONTACTS) throw new Error(`Hasta ${MAX_AGENT_CONTACTS} contactos por agente.`);
	const mine = v.length ? await agentContacts.ownerPhone(personId) : null;
	const out: AgentContactInput[] = [];
	for (const raw of v) {
		const c = agentContacts.clean(raw && typeof raw === 'object' ? raw : {}, false);
		if (c.phone === mine) throw new Error('Ese es tu propio número: ya está en la lista como «Yo».');
		const taken = out.find((x) => x.phone === `+${c.phone}` || x.name.toLowerCase() === c.name!.toLowerCase());
		if (taken)
			throw new Error(
				taken.phone === `+${c.phone}`
					? `Ese teléfono ya es de «${taken.name}».`
					: `Ya tienes un contacto «${taken.name}».`,
			);
		out.push({ name: c.name!, phone: `+${c.phone}`, note: c.note ?? '' });
	}
	return out;
}

/**
 * Changing the prompt clears its questions, answers, secrets (keys already saved stay the person's) and the mini
 * contract with its ideas, even one the owner edited; changing the answers clears the contract unless the owner edited it. Patches of
 * one draft run one after another (row lock), each over the latest: two quick saves never undo each other's fields.
 */
export async function patch(personId: number, id: string, input: Record<string, unknown>) {
	await open(personId, id);
	return tx(async (c) => {
		const d = await row<Row>(
			'select * from assistant_drafts where id = $1 and person_id = $2 for update',
			[id, personId],
			c,
		);
		if (!d) throw new NotFound('Ese borrador no existe o no es tuyo.');
		if (d.created_agent_id) throw new Error('Este agente ya se creó: cámbialo desde su chat.');
		return view(await apply(d, personId, input, c));
	});
}
async function apply(d: Row, personId: number, input: Record<string, unknown>, c: Exec) {
	const next = { ...d };
	if (input.step !== undefined) next.step = step(input.step);
	if (input.prompt !== undefined) {
		const p = assistant.prompt(input.prompt);
		if (p !== d.prompt) Object.assign(next, { prompt: p, questions: null, answers: [] });
	}
	if (input.answers !== undefined) next.answers = answers(next.questions, input.answers);
	if (input.accesses !== undefined) next.accesses = await accesses(personId, input.accesses);
	if (input.pocketbase !== undefined) {
		const pb = input.pocketbase as { enabled?: unknown; slug?: unknown } | null;
		if (typeof pb?.enabled !== 'boolean') throw new Error('Indica si PocketBase queda encendido o apagado.');
		const rawSlug = typeof pb.slug === 'string' ? pb.slug.trim().toLowerCase() : '';
		if (rawSlug && !PB_SLUG_RE.test(rawSlug)) {
			throw new Error('El subdominio de PocketBase debe tener 3 a 40 caracteres (minúsculas, números y guiones).');
		}
		next.pocketbase = {
			enabled: pb.enabled,
			reason: d.pocketbase?.reason ?? null,
			slug: rawSlug || null,
			edited: true,
		};
	}
	if (input.whatsapp !== undefined) {
		const enabled = (input.whatsapp as { enabled?: unknown } | null)?.enabled;
		if (typeof enabled !== 'boolean') throw new Error('Indica si su WhatsApp queda encendido o apagado.');
		next.whatsapp = { enabled };
	}
	if (input.contacts !== undefined) next.contacts = await contacts(personId, input.contacts);
	if (input.name !== undefined) {
		const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : null;
		if (name === null || name.length > NAME_CHARS) throw new Error(`El nombre va hasta ${NAME_CHARS} caracteres.`);
		next.name = name;
	}
	if (input.avatarSeed !== undefined) {
		const seed = typeof input.avatarSeed === 'string' ? input.avatarSeed.trim() : '';
		if (!seed || seed.length > SEED_CHARS) throw new Error(`El avatar va de 1 a ${SEED_CHARS} caracteres.`);
		next.avatar_seed = seed;
	}
	if (input.contract !== undefined) {
		next.contract = assistant.checkMiniContract(input.contract);
		next.contract_edited = true;
	}
	// What «afinar» wrote from no longer fits: gone, except a contract the owner wrote (with its ideas) and the keys
	// already saved (they are the person's, and stay in its accesses).
	const changed = next.prompt !== d.prompt || JSON.stringify(next.answers) !== JSON.stringify(d.answers);
	if (changed) {
		Object.assign(next, {
			problem_statement: null,
			suggestions: [],
			secrets: next.secrets.filter((x) => next.saved_secrets.includes(x.name)),
		});
		// A new problem is a new contract, even one the owner edited; new answers keep the owner's edit.
		if (next.prompt !== d.prompt) next.contract_edited = false;
		if (!next.contract_edited) Object.assign(next, { contract: null, ideas: [] });
	}
	return (await row<Row>(
		`update assistant_drafts set step = $2, prompt = $3, questions = $4, answers = $5, secrets = $6, saved_secrets = $7,
		   accesses = $8, whatsapp = $9, contacts = $10, name = $11, avatar_seed = $12, contract = $13,
		   contract_edited = $14, ideas = $15, problem_statement = $16, suggestions = $17, pocketbase = $18, updated_at = now()
		 where id = $1 returning *`,
		[
			d.id,
			next.step,
			next.prompt,
			next.questions === null ? null : JSON.stringify(next.questions),
			JSON.stringify(next.answers),
			JSON.stringify(next.secrets),
			next.saved_secrets,
			JSON.stringify(next.accesses),
			JSON.stringify(next.whatsapp),
			JSON.stringify(next.contacts),
			next.name,
			next.avatar_seed,
			next.contract,
			next.contract_edited,
			JSON.stringify(next.ideas),
			next.problem_statement,
			JSON.stringify(next.suggestions),
			JSON.stringify(next.pocketbase ?? { enabled: false, reason: null, slug: null }),
		],
		c,
	))!;
}

// ---------- «afinar»: leaving ② Detalles ----------

/**
 * One model call (assistant.compose) from the prompt and the answers writes the problem statement, the mini
 * contract, the idea cards, the catalog apps that fit, the API keys it needs and a name (kept only if the draft has
 * none). A contract the owner edited (with its ideas) is kept unless `regenerate` («Regenerar») replaces it too. Keys already saved stay saved (and in
 * its accesses); a requested key the person already has counts as saved and goes into its accesses.
 */
export async function refine(
	personId: number,
	id: string,
	input: { regenerate?: unknown } = {},
	deps?: assistant.Deps,
) {
	const d = await open(personId, id);
	const x = await assistant.compose(
		personId,
		{ prompt: d.prompt, questions: d.questions ?? [], answers: d.answers },
		deps,
	);
	const secrets = x.secrets ?? [];
	const have = (await listKeys(personId)).filter((k) => secrets.some((s) => s.name === k.name));
	return tx(async (c) => {
		const r = await row<Row>(
			'select * from assistant_drafts where id = $1 and person_id = $2 for update',
			[id, personId],
			c,
		);
		if (!r) throw new NotFound('Ese borrador no existe o no es tuyo.');
		if (r.created_agent_id) throw new Error('Este agente ya se creó: cámbialo desde su chat.');
		if (r.prompt !== d.prompt || JSON.stringify(r.answers) !== JSON.stringify(d.answers))
			throw new Error('El pedido o las respuestas cambiaron mientras se afinaba. Vuelve a intentarlo.');
		const keep = input.regenerate !== true && r.contract_edited && !!r.contract;
		const saved = [...new Set([...r.saved_secrets, ...have.map((k) => k.name)])];
		const accesses = [...r.accesses];
		for (const k of have)
			if (!accesses.some((a) => a.kind === 'key' && a.id === k.id)) accesses.push({ kind: 'key', id: k.id });
		const nextPb: AssistantPocketBase = r.pocketbase?.edited
			? {
					enabled: r.pocketbase.enabled,
					slug: r.pocketbase.slug ?? x.pocketbase?.slug ?? null,
					reason: x.pocketbase?.reason ?? r.pocketbase.reason ?? null,
					edited: true,
				}
			: (x.pocketbase ?? { enabled: false, reason: null, slug: null });
		return view(
			(await row<Row>(
				`update assistant_drafts set problem_statement = $2, contract = $3, contract_edited = $10, ideas = $4,
				   suggestions = $5, secrets = $6, saved_secrets = $7, accesses = $8,
				   name = case when name = '' then $9 else name end, pocketbase = $11, updated_at = now()
				 where id = $1 returning *`,
				[
					id,
					x.problemStatement || null,
					keep ? r.contract : x.role,
					JSON.stringify(keep ? r.ideas : x.ideas),
					JSON.stringify(x.suggestions ?? []),
					// The new requests, plus earlier ones already saved (their names stay in savedSecrets).
					JSON.stringify([
						...secrets,
						...r.secrets.filter((o) => saved.includes(o.name) && !secrets.some((s) => s.name === o.name)),
					]),
					saved,
					JSON.stringify(accesses),
					x.name,
					keep,
					JSON.stringify(nextPb),
				],
				c,
			))!,
		);
	});
}

// ---------- ② the questions and ③ the secrets ----------

/** One model call (assistant.ask) fills 3–5 questions; none while the prompt is unchanged. */
export async function questions(personId: number, id: string, deps?: assistant.Deps) {
	const d = await open(personId, id);
	if (d.questions !== null) return view(d);
	const asked = await assistant.ask(personId, { prompt: d.prompt }, deps);
	const updated = await row<Row>(
		`update assistant_drafts set questions = $4, updated_at = now()
		 where id = $1 and person_id = $2 and prompt = $3 and questions is null and created_agent_id is null returning *`,
		[id, personId, d.prompt, JSON.stringify(asked.questions)],
	);
	// Its prompt changed meanwhile, or another call filled it first: what is there now stands.
	return view(updated ?? (await own(personId, id)));
}

/** Saves one requested secret as the person's API key (the value never touches the draft) and grants it on create. */
export async function saveSecret(
	personId: number,
	id: string,
	input: { name?: unknown; value?: unknown; domains?: unknown },
) {
	const d = await open(personId, id);
	const name = String(input.name ?? '')
		.trim()
		.toUpperCase();
	const request = d.secrets.find((s) => s.name === name);
	if (!request) throw new Error('Esa key no está entre las que pide este agente.');
	const keys = await saveKey(personId, {
		name: request.name,
		value: input.value,
		domains: input.domains === undefined ? request.domains : input.domains,
	});
	const key = keys.find((k) => k.name === request.name)!;
	const updated = await row<Row>(
		`update assistant_drafts set
		   saved_secrets = case when $3 = any(saved_secrets) then saved_secrets else saved_secrets || $3 end,
		   accesses = case when accesses @> $4::jsonb then accesses else accesses || $4::jsonb end,
		   updated_at = now()
		 where id = $1 and person_id = $2 and created_agent_id is null returning *`,
		[id, personId, request.name, JSON.stringify([{ kind: 'key', id: key.id }])],
	);
	if (!updated) throw new NotFound('Ese borrador no existe o no es tuyo.');
	return view(updated);
}

// ---------- ⑤ create ----------

/**
 * Creates the agent with the draft's mini contract, name, avatar and ideas («afinar» runs first only if it has no
 * contract yet). Once (the draft row is locked and keeps `created_agent_id`): a second call returns the same
 * agent. Then, once, grants its accesses and adds its contacts; what fails there does not undo the agent and comes
 * back in `problems` (kept in the draft, so a repeated call returns them too).
 */
export async function createAgent(
	personId: number,
	id: string,
	deps?: assistant.Deps,
): Promise<AssistantCreateResponse> {
	let d = await own(personId, id);
	if (!d.created_agent_id) {
		const composed = d.contract
			? await assistant.composed(personId, { contract: d.contract, name: d.name, ideas: d.ideas }, deps)
			: await assistant.compose(personId, { prompt: d.prompt, questions: d.questions ?? [], answers: d.answers }, deps);
		if (d.name) composed.name = d.name;
		composed.seed = d.avatar_seed;
		// What the agent was made from must still be what the draft says when it is stored.
		const basis = (r: Row) =>
			JSON.stringify([r.prompt, r.questions, r.answers, r.name, r.contract, r.ideas, r.avatar_seed]);
		const read = basis(d);
		d = await tx(async (c) => {
			const locked = await row<Row>(
				'select * from assistant_drafts where id = $1 and person_id = $2 for update',
				[id, personId],
				c,
			);
			if (!locked) throw new NotFound('Ese borrador no existe o no es tuyo.');
			if (locked.created_agent_id) return locked; // another call created it while this one composed
			if (basis(locked) !== read)
				throw new Error('El borrador cambió mientras se creaba el agente. Revisa y vuelve a intentarlo.');
			const made = await assistant.insert(personId, composed, c);
			await exec('update agents set whatsapp_enabled = $2 where id = $1', [made.agent.id, locked.whatsapp.enabled], c);
			return (await row<Row>(
				'update assistant_drafts set created_agent_id = $2, updated_at = now() where id = $1 returning *',
				[id, made.agent.id],
				c,
			))!;
		});
	}
	if (!d.setup_at) d = await setup(personId, d);
	return { ...(await assistant.created(d.created_agent_id!)), problems: d.problems };
}

/** Claimed first, so the grants and contacts are tried at most once even if two calls race. */
async function setup(personId: number, d: Row) {
	const claimed = await row<Row>(
		'update assistant_drafts set setup_at = now() where id = $1 and setup_at is null returning *',
		[d.id],
	);
	if (!claimed) return (await own(personId, d.id))!;
	const agent = { id: claimed.created_agent_id!, person_id: personId };
	const problems: string[] = [];
	const mine = claimed.accesses.length ? await designs.personAccesses(personId) : [];
	for (const a of claimed.accesses) {
		const access = mine.find((m) => m.kind === a.kind && m.id === a.id);
		if (!access) {
			problems.push('Uno de los accesos elegidos ya no existe, así que no se le concedió.');
			continue;
		}
		await designs
			.grantAccess(personId, access, agent.id)
			.catch((err) => problems.push(`No se le concedió «${access.name}»: ${(err as Error).message}`));
	}
	for (const c of claimed.contacts)
		await agentContacts
			.add(agent, { ...c })
			.catch((err) =>
				problems.push(
					err instanceof agentContacts.GroupError
						? err.message
						: `No se agregó a «${c.name}» a sus contactos: ${(err as Error).message}`,
				),
			);
	if (claimed.pocketbase?.enabled) {
		await pocketbase
			.enable(agent.id, { slug: claimed.pocketbase.slug || undefined })
			.catch((err) => problems.push(`No se pudo habilitar PocketBase: ${(err as Error).message}`));
	}
	return (await row<Row>('update assistant_drafts set problems = $2 where id = $1 returning *', [
		d.id,
		JSON.stringify(problems),
	]))!;
}

// ---------- the sidebar ----------

/**
 * «Borradores»: the wizard's drafts not created yet, newest first. All new agents are made with the wizard: the
 * designer's old drafts stay in their table but are no longer listed.
 */
export async function sidebar(personId: number): Promise<SidebarDraft[]> {
	const mine = await rows<{ id: string; name: string; updated_at: number }>(
		`select id, coalesce(nullif(name, ''), left(regexp_replace(trim(prompt), '\\s+', ' ', 'g'), 60)) as name, updated_at
		 from assistant_drafts where person_id = $1 and created_agent_id is null
		 order by updated_at desc limit ${SIDEBAR_DRAFTS}`,
		[personId],
	);
	return mine.map((d) => ({ ...d, kind: 'assistant' as const }));
}
