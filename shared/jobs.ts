// Trabajos (jobs.ts): a trabajo is one objective in one conversation (not the Principal), so its id is that
// conversation's id. The chat shows it on each message as a short id («#123»); clicking it filters the chats to the
// trabajo: GET /api/agents/:id/conversations?job=<id> (its conversation) and GET /api/agents/:id/chats?job=<id>
// (its WhatsApp chats, encargos included).

export type JobRef = { id: number; ref: string };

/** The trabajo of a conversation, or null for the Principal. */
export function jobRef(conversation: { id: number; is_default: boolean } | null | undefined): JobRef | null {
	return conversation && !conversation.is_default ? { id: conversation.id, ref: `#${conversation.id}` } : null;
}

/**
 * «Quién lo pidió»: whoever started a trabajo (its first message), on each item of
 * GET /api/agents/:id/conversations (null in the Principal). person: someone it is shared with; contact: someone
 * from WhatsApp who is not a person of Agents; agent: the agent itself (its encargos, its own flows).
 */
export type JobRequester = {
	kind: 'owner' | 'person' | 'contact' | 'schedule' | 'webhook' | 'agent';
	name: string;
};

/**
 * The Trabajos table, paged (GET /api/agents/:id/conversations with `limit`, or `since`): only trabajos (never the
 * Principal). `?limit=1..100&cursor=<next>&sort=<JobSort>&dir=asc|desc&q=<title, #id, goal or requester name>
 * &state=<csv JobState>&origin=<csv; '' is none>&requester=<csv JobRequester['kind']>`. Each page is a stable keyset
 * (the sort, then the id); a cursor is only valid with the same sort, dir and filters.
 * `?since=<at of the last response>` (same filters, no paging): the trabajos that changed since then, to patch the
 * loaded rows and prepend new ones; `next` is then null.
 */
export const JOB_SORTS = ['lastActivity', 'started', 'title', 'id', 'state', 'origin', 'requester'] as const;
export type JobSort = (typeof JOB_SORTS)[number];
/** live: a run of it is queued or working; else its status. */
export type JobState = 'live' | 'open' | 'done' | 'closed';
export type JobsPage<T> = {
	items: T[];
	next: string | null;
	/** How many trabajos match the filters (all pages). */
	total: number;
	/** The server's time of this answer (ISO): the next `since`. */
	at: string;
};
