// Backward-compatible, bounded UI metadata in request_help.reason. Never executable authority.
import { validateQuestions, type Question } from './interview';
import { cleanSecrets } from './design-format';
/**
 * Who unblocks it (Angel 10-nov-2026): its owner (taking over its computer, or what its contract keeps for them),
 * or whoever asked for the work, in their own context (the default).
 */
export type HelpFor = 'dueño' | 'quien_escribio';
/** `para` only when it is for its owner; without it, whoever asked for the work. */
export type Help = {
	reason: string;
	questions: Question[];
	structured: boolean;
	para?: HelpFor;
	secrets?: SecretAsk[];
	/** Groups of items (a key's name, a question's id) that are alternatives: settling one makes the rest unnecessary. */
	alternatives?: string[][];
};
/** An API key the agent asks for: its owner pastes it in a card in the web chat, never in the chat itself. */
export type SecretAsk = { name: string; description: string; domains: string[] };
/** Only keys with a domain: the egress proxy swaps them only towards it, so one without a domain is useless. */
const asks = (raw: unknown) => cleanSecrets(raw).filter((s) => s.domains.length);
const withSecrets = (h: Help, secrets: SecretAsk[]): Help => (secrets.length ? { ...h, secrets } : h);
/** Each thing its person settles on its own card: the keys it asked for, then its questions. */
export function helpItems(h: Help): { id: string; kind: 'secret' | 'question'; title: string }[] {
	return [
		...(h.secrets ?? []).map((k) => ({ id: k.name, kind: 'secret' as const, title: k.name })),
		...h.questions.map((q) => ({ id: q.id, kind: 'question' as const, title: q.title })),
	];
}
/** Up to 4 groups of at least two known items; an unknown id is dropped, never guessed. */
function cleanAlternatives(raw: unknown, ids: string[], alias: (id: string) => string = (id) => id): string[][] {
	return (Array.isArray(raw) ? raw : []).slice(0, 4).flatMap((g) => {
		const group = [
			...new Set((Array.isArray(g) ? g : []).map((id) => alias(String(id))).filter((id) => ids.includes(id))),
		];
		return group.length > 1 ? [group] : [];
	});
}
const withAlternatives = (h: Help, raw: unknown, alias?: (id: string) => string): Help => {
	const alternatives = cleanAlternatives(
		raw,
		helpItems(h).map((i) => i.id),
		alias,
	);
	return alternatives.length ? { ...h, alternatives } : h;
};
const forWhom = (v: unknown): HelpFor =>
	['dueño', 'dueno', 'owner'].includes(String(v ?? '').toLowerCase()) ? 'dueño' : 'quien_escribio';
const fallback = 'El agente necesita tu ayuda. Escribe cómo quieres que continúe.';
export function decodeHelp(value: unknown): Help {
	const raw = String(value ?? '').slice(0, 2000);
	const candidate = raw
		.trim()
		.replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, '$1')
		.trim();
	let reason = /^[\s]*[[{]/.test(candidate) || /^\s*```/.test(raw) ? fallback : raw;
	let para: HelpFor = 'quien_escribio';
	try {
		const v = JSON.parse(candidate);
		para = forWhom(v?.para);
		if (typeof v?.reason === 'string' && v.reason.trim() && !/^[\s]*[[{`]/.test(v.reason))
			reason = v.reason.trim().slice(0, 2000);
		if (
			v?.version === 1 &&
			Object.keys(v).every((k) => ['version', 'reason', 'questions', 'para', 'secrets', 'alternatives'].includes(k)) &&
			typeof v.reason === 'string' &&
			v.reason.trim() &&
			v.reason.length <= 2000 &&
			(Array.isArray(v.questions) || (v.questions === undefined && Array.isArray(v.secrets)))
		) {
			const secrets = asks(v.secrets);
			// Only fresh model metadata: missing presentation fields are harmless. Never repair human answers.
			const questions = validateQuestions(
				(v.questions ?? []).map((q: any) =>
					q && typeof q === 'object'
						? {
								...q,
								description: q.description === undefined ? '' : q.description,
								recommended: q.recommended === undefined ? null : q.recommended,
								options: Array.isArray(q.options)
									? q.options.map((o: any) =>
											o && typeof o === 'object'
												? { ...o, description: o.description === undefined ? '' : o.description }
												: o,
										)
									: q.options,
							}
						: q,
				),
			);
			// Its questions' ids may have been repaired: an alternative names the model's own id.
			const raw = new Map<string, string>(
				(v.questions ?? []).map((q: any, i: number) => [String(q?.id), questions[i]?.id] as [string, string]),
			);
			const alias = (id: string) => raw.get(id) ?? id.trim().toUpperCase();
			// Only its owner can hand it a key (it becomes theirs): a request for one is always for them.
			if (secrets.length)
				return withAlternatives({ reason, questions, structured: true, para: 'dueño', secrets }, v.alternatives, alias);
			if (questions.length)
				return withAlternatives(
					{ reason, questions, structured: true, ...(para === 'dueño' ? { para } : {}) },
					v.alternatives,
					alias,
				);
		}
	} catch {
		/* Render human text, never transport JSON or invented decisions. */
	}
	return { reason: reason || fallback, questions: [], structured: false, ...(para === 'dueño' ? { para } : {}) };
}
export function helpData(data: any, preserveQuestions = false, answeredQuestions?: Question[]): Help {
	return withAlternatives(
		withSecrets(roundData(data, preserveQuestions, answeredQuestions), asks(data?.secrets)),
		data?.alternatives,
	);
}
function roundData(data: any, preserveQuestions: boolean, answeredQuestions?: Question[]): Help {
	const decoded = decodeHelp(data?.reason);
	if (answeredQuestions)
		return {
			reason: data?.structured === true ? data.reason : decoded.reason,
			questions: answeredQuestions,
			structured: data?.structured === true || decoded.structured,
		};
	// A saved valid round or an answered legacy fallback keeps its exact original question IDs/options.
	if (data?.questions?.length && typeof data.reason === 'string' && (data.structured === true || preserveQuestions))
		return {
			reason: data.structured === true ? data.reason : decoded.reason,
			questions: data.questions,
			structured: data.structured === true,
		};
	return decoded;
}
