// Ajustes desde el chat (M5, agents#30): the agent changes its own contract (role) and schedules from chat, with
// no approval; each change is confirmed in the chat with «Deshacer» and kept in a history (Ajustes → Historial).
// Installs and access grants still go through self-maintenance, with the owner's approval.

export type AgentChangeKind = 'role' | 'schedule_add' | 'schedule_edit' | 'schedule_delete';

/** A schedule as a change saw it: 5-field cron in America/Mexico_City, the message it sends, a human «cuándo». */
export type ScheduleSnapshot = { cron: string; message: string; when?: string; paused?: boolean };
export type RoleSnapshot = { role: string };

export type AgentChange = {
	id: number;
	agentId: number;
	kind: AgentChangeKind;
	/** One line, Spanish: what changed («Horario nuevo: cada lunes a las 9:00»). */
	summary: string;
	/** null: nothing before (a new schedule) / nothing after (a deleted one). */
	before: RoleSnapshot | ScheduleSnapshot | null;
	after: RoleSnapshot | ScheduleSnapshot | null;
	/** Who made it: the agent from chat, or its owner (Configuración → Horarios; no run or conversation). */
	actor: 'agent' | 'owner';
	/** Whom the run was for (its owner), the run and the conversation the change came from. */
	personId: number | null;
	runId: number | null;
	conversationId: number | null;
	createdAt: number;
	undoneAt: number | null;
	undoneBy: number | null;
	/** Not undone, and nothing changed it since: «Deshacer» would revert exactly this. */
	undoable: boolean;
};

export const AGENT_CHANGE_LABEL: Record<AgentChangeKind, string> = {
	role: 'Contrato',
	schedule_add: 'Horario nuevo',
	schedule_edit: 'Horario cambiado',
	schedule_delete: 'Horario quitado',
};
export const UNDO_LABEL = 'Deshacer';

/** GET /api/agents/:id/changes (owner only), newest first. */
export type AgentChangesResponse = { changes: AgentChange[] };
/** POST /api/agents/:id/changes/:change/undo (owner only): the change, now undone. */
export type UndoChangeResponse = { change: AgentChange };

/**
 * Run events (in the conversation's transcript, like self_repair): `self_change` when the agent changes something
 * (render one line with «Deshacer»), `self_change_undone` when its owner undid it.
 */
export type SelfChangeEvent = { id: number; kind: AgentChangeKind; summary: string };
export type SelfChangeUndoneEvent = { id: number };
