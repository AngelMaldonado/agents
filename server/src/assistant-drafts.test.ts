// The new-agent wizard's drafts (M11 + M12): create → questions (one model call, with the keys it needs) → patch →
// a secret saved as the person's key (never in the draft) → create once (grants, WhatsApp, contacts) → a second
// create returns the same agent → out of «Borradores». The model is stubbed; against the throwaway database.
import { beforeAll, expect, test } from 'bun:test';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
const tag = crypto.randomUUID().slice(0, 8);
const digits = () => `52${String(Math.floor(Math.random() * 1e10)).padStart(10, '1')}`;
let ana = 0,
	beto = 0;

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	await db.migrate();
	const person = async (name: string) =>
		(await db.row<{ id: number }>('insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id', [
			`${name}-${tag}`,
			`ad-${name}-${tag}`,
			's',
		]))!.id;
	ana = await person('ana');
	beto = await person('beto');
});

const chips = (...labels: string[]) => labels.map((label) => ({ id: label.toLowerCase(), label }));
const QUESTIONS = [
	{
		id: 'donde',
		title: '¿Dónde quieres ayuda?',
		selectionMode: 'single',
		options: chips('Trabajo', 'Personal'),
		other: false,
	},
	{ id: 'fuente', title: '¿De dónde salen?', selectionMode: 'multi', options: chips('Correo', 'Carpeta'), other: true },
	{ id: 'cuando', title: '¿Cada cuánto?', selectionMode: 'single', options: chips('Diario', 'Semanal'), other: false },
];
const REFINED = {
	problemStatement: '  Necesito   ordenar mis notas de Notion. ',
	name: 'Notas',
	contract: 'Ordenas las notas de Ana en Notion.',
	now: { title: 'Ordena mis notas de hoy', description: 'Una lista limpia.' },
	recurring: [
		{ title: 'Resume cada lunes mis notas', description: 'Un resumen.' },
		{ title: 'Limpia cada mes lo viejo', description: 'Menos ruido.' },
	],
	suggestions: [
		{ slug: 'notion', reason: 'Donde viven tus notas.' },
		{ slug: 'no-existe', reason: 'x' },
		{ slug: 'notion', reason: 'repetida' },
		{ slug: 'github', reason: 'Tus repos.' },
	],
	secrets: [
		{ name: 'notion_token', description: 'Tu token de Notion.', domains: ['api.notion.com'] },
		{ name: 'GITHUB_TOKEN', description: 'Para leer tus repos.', domains: ['api.github.com'] },
	],
};

run('wizard draft: 3+ questions, «afinar», secrets as keys, create once with grants and contacts', async () => {
	const drafts = await import('./assistant-drafts');
	const accesses = await import('./accesses');
	const calls: string[] = [];
	let refined: Record<string, unknown> = REFINED;
	const deps = {
		check: async () => {},
		ask: (async (_p: number, _m: string, _i: string, _t: string, _s: unknown, opts: { name: string }) => {
			calls.push(opts.name);
			return { value: opts.name === 'assistant_questions' ? { questions: QUESTIONS } : refined, tokens: 1 };
		}) as any,
	};
	// A key Ana already has: requested again, it counts as saved and goes into her accesses.
	await accesses.saveKey(ana, { name: 'GITHUB_TOKEN', value: 'gh-old', domains: ['api.github.com'] });
	const github = (await accesses.listKeys(ana)).find((k) => k.name === 'GITHUB_TOKEN')!;
	await accesses.saveKey(beto, { name: 'BETO_KEY', value: 'b', domains: ['api.beto.com'] });
	const betoKey = (await accesses.listKeys(beto))[0];

	let d = await drafts.create(ana, { prompt: '  Ordena mis notas de Notion\ny mis repos  ' });
	expect(d).toMatchObject({ step: 'pedido', questions: null, secrets: [], contract: null, createdAgentId: null });
	expect(d).toMatchObject({ problemStatement: null, suggestions: [] });
	expect(d.avatarSeed).toMatch(/^[0-9a-f]{12}$/);
	// Its WhatsApp starts on only when WhatsApp works here (no bridge nor Cuby number in tests: off).
	const whatsappStatus = await import('./whatsapp-status');
	expect(d.whatsapp.enabled).toBe(await whatsappStatus.healthy());
	if (!(await import('./whatsapp')).available()) expect(d.whatsapp.enabled).toBe(false);
	await expect(drafts.get(beto, d.id)).rejects.toBeInstanceOf(drafts.NotFound);
	await expect(drafts.patch(beto, d.id, { name: 'x' })).rejects.toBeInstanceOf(drafts.NotFound);

	// ② Questions only (secrets come with «afinar»); none again while the prompt is the same.
	d = await drafts.questions(ana, d.id, deps);
	expect(d.questions!.map((q) => q.id)).toEqual(['donde', 'fuente', 'cuando']);
	expect(d.secrets).toEqual([]);
	await drafts.questions(ana, d.id, deps);
	expect(calls).toEqual(['assistant_questions']);

	const luis = digits();
	d = await drafts.patch(ana, d.id, {
		step: 'whatsapp',
		answers: [{ questionId: 'donde', selected: ['personal'] }],
		whatsapp: { enabled: false },
		contacts: [{ name: 'Luis', phone: `+${luis}`, note: 'Mi hermano' }],
		name: 'Notas de Ana',
	});
	expect(d).toMatchObject({ step: 'whatsapp', name: 'Notas de Ana', whatsapp: { enabled: false } });
	expect(d.contacts).toEqual([{ name: 'Luis', phone: `+${luis}`, note: 'Mi hermano' }]);
	await expect(drafts.patch(ana, d.id, { step: 'nope' })).rejects.toThrow('paso');
	await expect(drafts.patch(ana, d.id, { accesses: [{ kind: 'key', id: betoKey.id }] })).rejects.toThrow('no es tuyo');
	await expect(drafts.patch(ana, d.id, { answers: [{ questionId: 'donde', selected: ['otro'] }] })).rejects.toThrow(
		'desconocidas',
	);
	await expect(
		drafts.patch(ana, d.id, {
			contacts: [
				{ name: 'Luis', phone: `+${luis}` },
				{ name: 'Otro', phone: `+${luis}` },
			],
		}),
	).rejects.toThrow('ya es de');

	// «Afinar»: the problem, the contract (the owner's name stays), ideas, catalog apps only, and the keys it needs.
	d = await drafts.refine(ana, d.id, {}, deps);
	expect(d).toMatchObject({
		problemStatement: 'Necesito ordenar mis notas de Notion.',
		contract: 'Ordenas las notas de Ana en Notion.',
		contractEdited: false,
		name: 'Notas de Ana',
	});
	expect(d.suggestions).toEqual([
		{ slug: 'notion', reason: 'Donde viven tus notas.' },
		{ slug: 'github', reason: 'Tus repos.' },
	]);
	expect(d.ideas.map((i) => i.kind)).toEqual(['now', 'recurring', 'recurring']);
	expect(d.secrets.map((s) => s.name)).toEqual(['NOTION_TOKEN', 'GITHUB_TOKEN']);
	expect(d.savedSecrets).toEqual(['GITHUB_TOKEN']);
	expect(d.accesses).toEqual([{ kind: 'key', id: github.id }]);

	// ③ The secret becomes Ana's key; only its name stays in the draft.
	d = await drafts.saveSecret(ana, d.id, { name: 'NOTION_TOKEN', value: 'ntn-secret-value' });
	const notion = (await accesses.listKeys(ana)).find((k) => k.name === 'NOTION_TOKEN')!;
	expect(notion.domains).toEqual(['api.notion.com']);
	expect(d.savedSecrets).toEqual(['GITHUB_TOKEN', 'NOTION_TOKEN']);
	expect(d.accesses).toEqual([
		{ kind: 'key', id: github.id },
		{ kind: 'key', id: notion.id },
	]);
	const raw = await db!.row<{ t: string }>('select d::text as t from assistant_drafts d where id = $1', [d.id]);
	expect(raw!.t).not.toContain('ntn-secret-value');
	await expect(drafts.saveSecret(ana, d.id, { name: 'OTHER_KEY', value: 'x' })).rejects.toThrow('no está');

	const { sidebar } = await import('./assistant-drafts');
	expect((await sidebar(ana)).find((x) => x.id === d.id)).toMatchObject({ kind: 'assistant', name: 'Notas de Ana' });
	// Only the wizard's drafts: a designer draft of a new agent is no longer listed (its row stays).
	await db!.exec(
		'insert into agent_designs (person_id, model, messages) values ($1, \'openai/x\', \'[{"role":"user","content":"hola"}]\')',
		[ana],
	);
	expect((await sidebar(ana)).every((x) => x.kind === 'assistant')).toBe(true);

	// New answers clear what «afinar» wrote, except the keys already saved; regenerating writes it all again.
	refined = { ...REFINED, secrets: [REFINED.secrets[1], { name: 'SHEETS_KEY', description: 'x', domains: [] }] };
	d = await drafts.patch(ana, d.id, { answers: [{ questionId: 'donde', selected: ['trabajo'] }] });
	expect(d).toMatchObject({ problemStatement: null, contract: null, ideas: [], suggestions: [] });
	expect(d.secrets.map((s) => s.name)).toEqual(['NOTION_TOKEN', 'GITHUB_TOKEN']); // both saved: they stay
	d = await drafts.refine(ana, d.id, {}, deps);
	expect(d.secrets.map((s) => s.name)).toEqual(['GITHUB_TOKEN', 'SHEETS_KEY', 'NOTION_TOKEN']);
	expect(d.savedSecrets).toEqual(['GITHUB_TOKEN', 'NOTION_TOKEN']);

	// ⑤ The mini contract: the owner's edits are checked, and survive new answers (with its ideas).
	for (const [bad, why] of [
		['## Rol\nOrdenas notas.', 'encabezados'],
		['Ordenas notas:\n- de Notion', 'listas'],
		['Uno.\n\nDos.\n\nTres.', 'párrafos'],
		['x'.repeat(901), 'caracteres'],
		['  ', 'Escribe'],
	])
		await expect(drafts.patch(ana, d.id, { contract: bad })).rejects.toThrow(why);
	const mini = 'Ordenas las notas de Ana en Notion cada mañana.\n\nEntrega una lista corta; nunca borres notas.';
	d = await drafts.patch(ana, d.id, { contract: `  ${mini}\n\n\n`, avatarSeed: '  mi-avatar ' });
	expect(d).toMatchObject({ contract: mini, contractEdited: true, avatarSeed: 'mi-avatar' });
	d = await drafts.patch(ana, d.id, { answers: [{ questionId: 'donde', selected: ['personal'] }] });
	expect(d).toMatchObject({ contract: mini, problemStatement: null, suggestions: [] });
	expect(d.ideas).toHaveLength(3);
	// «Afinar» again keeps the owner's contract and refreshes the rest; «Regenerar» replaces it.
	d = await drafts.refine(ana, d.id, {}, deps);
	expect(d).toMatchObject({
		contract: mini,
		contractEdited: true,
		problemStatement: 'Necesito ordenar mis notas de Notion.',
	});
	expect(d.suggestions).toHaveLength(2);
	d = await drafts.refine(ana, d.id, { regenerate: true }, deps);
	expect(d).toMatchObject({ contract: 'Ordenas las notas de Ana en Notion.', contractEdited: false });
	d = await drafts.patch(ana, d.id, { contract: mini });
	await expect(drafts.patch(ana, d.id, { avatarSeed: 'x'.repeat(65) })).rejects.toThrow('avatar');

	// ⑥ Created once: its name, its WhatsApp switch, both keys granted, Luis in its contacts.
	const made = await drafts.createAgent(ana, d.id, deps);
	expect(made.agent).toMatchObject({ name: 'Notas de Ana', role: mini }); // its role IS the mini contract
	expect(made.ideas).toEqual(d.ideas);
	expect((await db!.row<{ seed: string }>('select seed from agents where id = $1', [made.agent.id]))!.seed).toBe(
		'mi-avatar',
	);
	expect(made.problems).toEqual([]);
	const agent = await db!.row<{ whatsapp_enabled: boolean }>('select whatsapp_enabled from agents where id = $1', [
		made.agent.id,
	]);
	expect(agent!.whatsapp_enabled).toBe(false);
	for (const k of (await accesses.listKeys(ana)).filter((k) => ['GITHUB_TOKEN', 'NOTION_TOKEN'].includes(k.name)))
		expect(k.agents).toContain(made.agent.id);
	const contacts = await db!.rows<{ name: string; phone: string }>(
		'select name, phone from agent_contacts where agent_id = $1',
		[made.agent.id],
	);
	expect(contacts).toEqual([{ name: 'Luis', phone: luis }]);

	const again = await drafts.createAgent(ana, d.id, deps);
	expect(again.agent.id).toBe(made.agent.id);
	expect(again.conversationId).toBe(made.conversationId);
	expect(calls).toEqual(['assistant_questions', ...Array(4).fill('assistant_refine')]); // create called nothing
	const n = await db!.row<{ n: number }>('select count(*)::int as n from agents where person_id = $1', [ana]);
	expect(n!.n).toBe(1);
	expect((await sidebar(ana)).some((x) => x.id === d.id)).toBe(false);
	await expect(drafts.patch(ana, d.id, { step: 'revisar' })).rejects.toThrow('ya se creó');

	// Never «afinado»: create runs it first. A new prompt clears the questions; a discarded draft is gone.
	let other = await drafts.create(ana, { prompt: 'Otra cosa con Notion' });
	const quick = await drafts.createAgent(ana, other.id, deps);
	expect(quick.agent).toMatchObject({ name: 'Notas', role: 'Ordenas las notas de Ana en Notion.' });
	expect(calls.at(-1)).toBe('assistant_refine');
	other = await drafts.create(ana, { prompt: 'Otra más' });
	other = await drafts.questions(ana, other.id, deps);
	other = await drafts.patch(ana, other.id, { prompt: 'Algo distinto' });
	expect(other).toMatchObject({ questions: null, answers: [], secrets: [], contract: null, ideas: [] });
	await drafts.remove(ana, other.id);
	await expect(drafts.get(ana, other.id)).rejects.toBeInstanceOf(drafts.NotFound);
});

run('questions: fewer than 3 usable ones are asked once more, then refused', async () => {
	const assistant = await import('./assistant');
	let n = 0;
	const deps = {
		check: async () => {},
		ask: (async () => {
			n++;
			return { value: { questions: n === 1 ? QUESTIONS.slice(0, 2) : QUESTIONS }, tokens: 1 };
		}) as any,
	};
	expect((await assistant.ask(ana, { prompt: 'Auditoría de documentos de importación' }, deps)).questions).toHaveLength(
		3,
	);
	expect(n).toBe(2);
	const few = { check: async () => {}, ask: (async () => ({ value: { questions: [] }, tokens: 1 })) as any };
	await expect(assistant.ask(ana, { prompt: 'x' }, few)).rejects.toThrow('preguntas suficientes');
});

run('wizard draft: a new problem drops the mini contract even if the owner edited it', async () => {
	const drafts = await import('./assistant-drafts');
	const deps = {
		check: async () => {},
		ask: (async (_p: number, _m: string, _i: string, _t: string, _s: unknown, opts: { name: string }) => ({
			value: opts.name === 'assistant_questions' ? { questions: QUESTIONS } : REFINED,
			tokens: 1,
		})) as any,
	};
	let d = await drafts.create(ana, { prompt: 'Ordena mis notas' });
	d = await drafts.questions(ana, d.id, deps);
	d = await drafts.refine(ana, d.id, {}, deps);
	d = await drafts.patch(ana, d.id, { contract: 'Ordenas mis notas a mi manera.' });
	expect(d.contractEdited).toBe(true);
	d = await drafts.patch(ana, d.id, { prompt: 'Ayúdame con mis compras del súper' });
	expect(d).toMatchObject({ contract: null, contractEdited: false, ideas: [], problemStatement: null });
	await drafts.remove(ana, d.id);
});
