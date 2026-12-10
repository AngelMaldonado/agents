// Pure validation: neither a model's answer nor a browser draft is trusted as configuration.
export type Contract = { name: string; prompt: string };
// A schedule wakes the agent with its message (cron, America/Mexico_City). null: keep what there is.
export type ScheduleProposal = { cron: string; message: string };
export const MAX_SCHEDULES = 10;
const CRON_RANGES = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 7],
] as const;
function cronField(field: string, [lo, hi]: readonly [number, number]) {
	return field.split(',').every((part) => {
		const m = part.match(/^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
		if (!m) return false;
		const from = m[1] ? lo : Number(m[2]),
			to = m[1] ? hi : m[3] !== undefined ? Number(m[3]) : from,
			step = m[4] !== undefined ? Number(m[4]) : 1;
		return from >= lo && to <= hi && from <= to && step >= 1;
	});
}
/** Five numeric cron fields, at most every 15 minutes, a message each, no duplicates. */
export function validateSchedules(value: unknown): ScheduleProposal[] | null {
	if (value === null || value === undefined) return null;
	if (!Array.isArray(value) || value.length > MAX_SCHEDULES)
		throw new Error(`Hasta ${MAX_SCHEDULES} horarios por agente.`);
	const seen = new Set<string>();
	return value.map((s) => {
		const cron = String(s?.cron ?? '')
				.trim()
				.split(/\s+/)
				.join(' '),
			message = String(s?.message ?? '').trim();
		const fields = cron.split(' ');
		if (fields.length !== 5 || !fields.every((f, i) => cronField(f, CRON_RANGES[i])))
			throw new Error(
				`Horario inválido «${cron}»: usa cron de 5 campos numéricos (minuto hora día mes día-de-semana).`,
			);
		const minute = fields[0].match(/^\*(?:\/(\d+))?$/);
		if (minute && Number(minute[1] ?? 1) < 15)
			throw new Error(`«${cron}» despierta al agente demasiado seguido: como máximo cada 15 minutos.`);
		if (!message || message.length > 2000)
			throw new Error('Cada horario necesita un mensaje de hasta 2000 caracteres.');
		const key = `${cron}\n${message}`;
		if (seen.has(key)) throw new Error(`Horario repetido: «${cron}».`);
		seen.add(key);
		return { cron, message };
	});
}
export const INIT_STEPS = [
	{ id: 'contract', label: 'Guardar el contrato aprobado' },
	{ id: 'computer', label: 'Obtener turno y arrancar la computadora' },
	{ id: 'workspace', label: 'Preparar espacio de trabajo' },
	{ id: 'tools', label: 'Comprobar las herramientas' },
	{ id: 'browser', label: 'Abrir y comprobar Chrome' },
	{ id: 'ready', label: 'Cerrar la comprobación y dejarlo listo' },
] as const;
/** API keys of the owner's a model may ask for (names only; the owner types the value in a secure card). */
export const SECRETS_SCHEMA = {
	type: 'array',
	maxItems: 4,
	items: {
		type: 'object',
		additionalProperties: false,
		required: ['name', 'description', 'domains'],
		properties: {
			name: { type: 'string' },
			description: { type: 'string' },
			domains: { type: 'array', maxItems: 5, items: { type: 'string' } },
		},
	},
};
/** Names only (env-var style), up to 4; a broken one is dropped. */
export function cleanSecrets(raw: unknown): { name: string; description: string; domains: string[] }[] {
	return (Array.isArray(raw) ? raw : []).slice(0, 4).flatMap((x: any) =>
		typeof x?.name === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(x.name.trim().toUpperCase())
			? [
					{
						name: x.name.trim().toUpperCase(),
						description: String(x.description ?? '')
							.trim()
							.slice(0, 300),
						domains: (Array.isArray(x.domains) ? x.domains : [])
							.map((d: unknown) => String(d).trim().toLowerCase())
							.filter((d: string) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))
							.slice(0, 5),
					},
				]
			: [],
	);
}
export function validateContract(value: unknown): Contract {
	const c = value as Contract;
	if (!c || typeof c.name !== 'string' || !c.name.trim() || c.name.trim().length > 40)
		throw new Error('El contrato necesita un nombre de hasta 40 caracteres.');
	// No length limit (Angel, 2-nov-2026): past 16 000 characters the panel only warns.
	if (typeof c.prompt !== 'string' || !c.prompt.trim()) throw new Error('El contrato necesita un prompt.');
	return { name: c.name.trim(), prompt: c.prompt.trim() };
}
