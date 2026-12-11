import { isLive, type Conversation, type Task, type TaskEvent } from '@/api';

/** Owners may intervene; shared users only direct the task they requested. */
export const directsTask = (task: Pick<Task, 'person_id' | 'requested_by'>, viewerId: number) =>
	task.person_id === viewerId || task.requested_by === viewerId;

/** A different person's help request must not capture a new task typed in the shared chat. */
export function helpReplyTarget(task: Task | null, events: TaskEvent[], mayDirect: boolean) {
	if (!task || !isLive(task) || !mayDirect || task.kind === 'browser') return null;
	const control = [...events].reverse().find((e) => ['blocked', 'steer', 'unblocked'].includes(e.kind));
	return control?.kind === 'blocked' &&
		!events.some((e) => ['help_answer', 'help_reply'].includes(e.kind) && e.data.round === control.id)
		? { runId: task.id, round: control.id }
		: null;
}

/**
 * A trabajo, for its owner: a conversation other than the Principal that no other person started (a person's own
 * conversation with a shared agent is a chat, theirs to write in). It lives under Trabajos and is read-only
 * (angel, 10-dic-2026). Whoever the agent is shared with sees no trabajos: their conversations are chats.
 */
export const isTrabajo = (c: Pick<Conversation, 'is_default' | 'requester'> | null | undefined, owns: boolean) =>
	!!c && owns && !c.is_default && c.requester?.kind !== 'person';
