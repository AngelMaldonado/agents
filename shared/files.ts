// «Archivos» of an agent (GET /api/agents/:id/files): what its runs produced, newest first, with counts per type
// over ALL its files and a cursor to page through one type.

/** By extension (and image/* mime): see FILE_TYPE_SQL in server/src/tasks.ts. */
export const FILE_TYPES = ['pdf', 'docx', 'xlsx', 'pptx', 'image', 'html', 'md', 'csv', 'other'] as const;
export type FileType = (typeof FILE_TYPES)[number];

export type AgentFile = {
	id: number;
	name: string;
	mime: string;
	size: number;
	run_id: number;
	created_at: number;
	type: FileType;
};

/**
 * GET /api/agents/:id/files?limit=1..50 (default 12)&type=<FileType>&before=<file id>&q=<search>
 * `files` as before (newest first, now filtered by `type` and `q`, paged by `before`); `next`: the `before` for the
 * next page (null at the end); `counts`: its files matching `q` (all of them without it) by type, and `all`.
 * `q` matches the file name, case- and accent-insensitive.
 */
export type AgentFilesResponse = {
	files: AgentFile[];
	next: number | null;
	counts: Record<FileType | 'all', number>;
};
