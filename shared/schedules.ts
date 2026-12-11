// Horarios (agents#30 M4): each schedule's latest runs, and the answer of a run that found nothing new.
// A scheduled run with nothing its owner must know answers starting with QUIET (inbox.ts tells the agent):
// it goes to no one (whatsapp.ts) and its tile says «Revisado — nada que enviar» (angel, 10-dic-2026).

export const QUIET = '[nada que enviar]';

/** What the agent said after QUIET («Revisé 3 fuentes»), '' when only the mark; null when it is not quiet. */
export function quietNote(answer: string | null | undefined): string | null {
	const text = (answer ?? '').trim();
	if (!text.toLowerCase().startsWith(QUIET)) return null;
	return text
		.slice(QUIET.length)
		.replace(/^[\s.:—-]+/, '')
		.trim();
}

/** One firing of a schedule (GET /api/agents/:id/channels, on each schedule). */
export type ScheduleRun = {
	/** Null while its message waits for the agent. */
	run_id: number | null;
	/** Its trabajo: #/agent/:id/chat/:conversation_id. */
	conversation_id: number | null;
	/** Epoch ms of the firing. */
	at: number;
	/** The run's status (done, error, cancelled, blocked, running…); «queued» before it starts. */
	status: string;
	answer: string | null;
	quiet: boolean;
};
