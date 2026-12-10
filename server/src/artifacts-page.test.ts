// «Archivos»: counts by type over ALL of an agent's files (not just the latest page), a type filter and a cursor.
// Plus its owner's in-place schedule edit, kept in Historial as the owner's. Against the throwaway database.
import { beforeAll, expect, test } from 'bun:test';

const url = process.env.AGENTS_TEST_DATABASE_URL;
const run = url ? test : test.skip;
process.env.AGENTS_DATA ??= '/tmp';
process.env.AGENTS_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
const db = url ? await import('./db') : null;
const tag = crypto.randomUUID().slice(0, 8);
let ana = 0,
	model = '';

beforeAll(async () => {
	if (!db || !url) return;
	const { assertTestDatabase } = await import('./test-database');
	assertTestDatabase(url, db.DATABASE_URL);
	await db.migrate();
	model = (await import('./settings')).settings().models[0].id;
	ana = (await db.row<{ id: number }>('insert into people (name, key, avatar_seed) values ($1, $2, $3) returning id', [
		`ana-${tag}`,
		`ap-ana-${tag}`,
		's',
	]))!.id;
});

run('files: counts over all, filter by type, cursor; owner schedule edit recorded as the owner', async () => {
	const agents = await import('./agents');
	const tasks = await import('./tasks');
	const agent = await agents.create(ana, { name: `files-${tag}`, model });
	const conv = (await db!.row<{ id: number }>('select id from conversations where agent_id = $1', [agent.id]))!;
	const runId = (await db!.row<{ id: number }>(
		`insert into runs (agent_id, person_id, conversation_id, workflow_id, model, status) values ($1,$2,$3,$4,$5,'done') returning id`,
		[agent.id, ana, conv.id, `files-${crypto.randomUUID()}`, model],
	))!.id;
	// 60 PDFs (more than one 50-file page), then a few of other types.
	const names = [
		...Array.from({ length: 60 }, (_, i) => `reporte-${i}.pdf`),
		'a.DOCX',
		'b.xlsx',
		'c.pptx',
		'foto.jpg',
		'captura',
		'p.html',
		'n.md',
		'd.csv',
		'x.zip',
	];
	for (const name of names)
		await db!.exec("insert into files (run_id, direction, name, path, mime, size) values ($1, 'out', $2, 'x', $3, 1)", [
			runId,
			name,
			name === 'captura' ? 'image/png' : 'application/octet-stream',
		]);

	const first = await tasks.artifactsPage(agent.id, { limit: 50 });
	expect(first.counts).toEqual({
		pdf: 60,
		docx: 1,
		xlsx: 1,
		pptx: 1,
		image: 2,
		html: 1,
		md: 1,
		csv: 1,
		other: 1,
		all: 69,
	});
	expect(first.files[0]).toMatchObject({ name: 'x.zip', type: 'other' });

	const pdfs = await tasks.artifactsPage(agent.id, { limit: 50, type: 'pdf' });
	expect(pdfs.files.length).toBe(50);
	expect(pdfs.files.every((f) => f.type === 'pdf')).toBe(true);
	const rest = await tasks.artifactsPage(agent.id, { limit: 50, type: 'pdf', before: pdfs.next });
	expect(rest.files.length).toBe(10);
	expect(rest.next).toBeNull();
	expect(rest.files.at(-1)!.name).toBe('reporte-0.pdf');

	// q: case- and accent-insensitive on the name; the counts follow the search; combinable with type and before.
	await db!.exec(
		"insert into files (run_id, direction, name, path, mime, size) values ($1, 'out', 'Cotización Año.PDF', 'x', 'application/pdf', 1), ($1, 'out', 'cotizacion.csv', 'x', 'text/csv', 1)",
		[runId],
	);
	const found = await tasks.artifactsPage(agent.id, { limit: 1, q: 'COTIZACIÓN' });
	expect(found.counts).toMatchObject({ all: 2, pdf: 1, csv: 1, docx: 0 });
	expect(found.files.map((f) => f.name)).toEqual(['cotizacion.csv']);
	const older = await tasks.artifactsPage(agent.id, { limit: 1, q: 'cotizacion', before: found.next });
	expect(older.files.map((f) => f.name)).toEqual(['Cotización Año.PDF']);
	expect((await tasks.artifactsPage(agent.id, { limit: 50, q: 'año', type: 'pdf' })).files.length).toBe(1);
	expect((await tasks.artifactsPage(agent.id, { limit: 50, q: 'runs' })).counts.all).toBe(0); // not the stored path

	// Its owner edits a schedule by its full name; no «cuándo» needed, and Historial says it was the owner.
	const ch = await import('./agent-changes');
	const list: { name: string; cron: string; message: string; status: string }[] = [
		{ name: `agent:${agent.id}:aa11`, cron: '0 9 * * 1', message: 'Reporte', status: 'ACTIVE' },
	];
	let n = 0;
	const store = {
		list: async () => list.map((s) => ({ ...s })),
		add: async (id: number, cron: string, message: string) =>
			list.push({ name: `agent:${id}:n${++n}`, cron, message, status: 'ACTIVE' }),
		remove: async (_: number, name: string) =>
			list.splice(
				list.findIndex((s) => s.name === name),
				1,
			),
		pause: async () => {},
	};
	const owner = { agentId: agent.id, personId: ana, runId: null, conversationId: null, actor: 'owner' as const };
	const edit = await ch.editSchedule(owner, `agent:${agent.id}:aa11`, { cron: '0 10 * * 1' }, store);
	expect(list.map((s) => [s.cron, s.message])).toEqual([['0 10 * * 1', 'Reporte']]);
	expect(edit).toMatchObject({ actor: 'owner', kind: 'schedule_edit', undoable: true });
});
