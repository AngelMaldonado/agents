// Ajustes desde el chat (M5): what the agent changed of itself (its contract, its schedules) and what its owner
// changed in its schedules. In the chat, one line per change with «Deshacer» (a `self_change` run event, see
// lib/work-transcript.ts); in Ajustes → Historial, the whole list. «Deshacer» reverts exactly that change; the
// server refuses it when it was undone already or something changed it since, and says why (a toast).
import { useEffect, useState } from 'react';
import { CalendarClock, CalendarMinus, CalendarPlus, History, ScrollText, Undo2, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { api, ago } from '@/api';
import { Button } from '@/components/ui/button';
import {
	UNDO_LABEL,
	type AgentChange,
	type AgentChangeKind,
	type AgentChangesResponse,
	type UndoChangeResponse,
} from '../../../shared/agent-changes';

const ICON: Record<AgentChangeKind, LucideIcon> = {
	role: ScrollText,
	schedule_add: CalendarPlus,
	schedule_edit: CalendarClock,
	schedule_delete: CalendarMinus,
};

/** Undoes one change; its refusal (or a network error) is a toast. */
async function undo(agentId: number, changeId: number): Promise<AgentChange | null> {
	try {
		return (await api<UndoChangeResponse>(`/agents/${agentId}/changes/${changeId}/undo`, { method: 'POST' })).change;
	} catch (err) {
		toast.error((err as Error).message);
		return null;
	}
}

/**
 * The chat's line for a change the agent made: its icon and summary, and «Deshacer» for its owner. Undone (here,
 * in Ajustes or before), it says «Deshecho»; refused, the button stays off (the toast said why).
 */
export function SelfChangeLine({
	agentId,
	mine,
	id,
	kind,
	summary,
	undone,
	onChanged,
}: {
	agentId: number;
	mine: boolean;
	id: number;
	kind: AgentChangeKind;
	summary: string;
	undone: boolean;
	/** After undoing: the transcript refetches (its `self_change_undone` arrives). */
	onChanged: () => Promise<void>;
}) {
	const [state, setState] = useState<'idle' | 'busy' | 'done' | 'refused'>('idle');
	const Icon = ICON[kind] ?? History;
	const done = undone || state === 'done';
	return (
		<div
			className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/30 px-3 py-1.5 text-xs"
			data-undone={done || undefined}
		>
			<Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			<span className={`min-w-0 flex-1 truncate ${done ? 'text-muted-foreground line-through' : ''}`} title={summary}>
				{summary}
			</span>
			{done ? (
				<span className="shrink-0 text-muted-foreground">Deshecho</span>
			) : (
				mine && (
					<Button
						type="button"
						size="xs"
						variant="ghost"
						className="shrink-0"
						disabled={state !== 'idle'}
						onClick={async () => {
							setState('busy');
							const change = await undo(agentId, id);
							setState(change ? 'done' : 'refused');
							if (change) await onChanged().catch(() => {});
						}}
					>
						<Undo2 aria-hidden="true" />
						{UNDO_LABEL}
					</Button>
				)
			)}
		</div>
	);
}

/** Ajustes → Historial de cambios: newest first (the server keeps the last 200), «Deshacer» where it still applies. */
export function AgentChangesHistory({ agentId }: { agentId: number }) {
	const [changes, setChanges] = useState<AgentChange[] | null>(null);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState<number | null>(null);
	const [version, setVersion] = useState(0);
	useEffect(() => {
		let gone = false;
		api<AgentChangesResponse>(`/agents/${agentId}/changes`)
			.then((r) => {
				if (gone) return;
				setChanges(r.changes);
				setError('');
			})
			.catch((e) => !gone && setError((e as Error).message));
		return () => void (gone = true);
	}, [agentId, version]);
	return (
		<section className="panel" aria-label="Historial de cambios">
			<h2>Historial de cambios</h2>
			<p className="mt-2 mb-3 text-xs text-muted-foreground">
				Lo que el agente cambió de sí mismo desde el chat (su contrato y sus horarios) y lo que tú cambiaste en sus
				horarios. «Deshacer» revierte exactamente ese cambio; si algo lo cambió después, deshaz primero los más
				recientes.
			</p>
			{error ? (
				<p role="alert" className="error">
					{error}{' '}
					<Button variant="outline" size="sm" onClick={() => setVersion((v) => v + 1)}>
						Reintentar
					</Button>
				</p>
			) : !changes ? (
				<p role="status" className="text-sm text-muted-foreground">
					Cargando historial…
				</p>
			) : !changes.length ? (
				<p className="text-sm text-muted-foreground">Todavía no hay cambios.</p>
			) : (
				<ul className="grid divide-y rounded-lg border">
					{changes.map((c) => {
						const Icon = ICON[c.kind] ?? History;
						return (
							<li key={c.id} className="flex min-w-0 items-center gap-3 px-3 py-2">
								<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
								<span className="grid min-w-0 flex-1 gap-0.5">
									<span className={`text-sm break-words ${c.undoneAt ? 'text-muted-foreground line-through' : ''}`}>
										{c.summary}
									</span>
									<span className="text-2xs text-muted-foreground">
										{c.actor === 'agent' ? 'El agente' : 'Tú'} ·{' '}
										<time
											dateTime={new Date(c.createdAt).toISOString()}
											title={new Date(c.createdAt).toLocaleString('es-MX')}
										>
											{ago(c.createdAt)}
										</time>
										{c.undoneAt && ` · deshecho ${ago(c.undoneAt)}`}
									</span>
								</span>
								{c.undoable && (
									<Button
										type="button"
										size="sm"
										variant="outline"
										className="shrink-0"
										disabled={busy !== null}
										onClick={async () => {
											setBusy(c.id);
											await undo(agentId, c.id);
											setBusy(null);
											// Undoing one may make others (older ones) undoable again: the list comes back whole.
											setVersion((v) => v + 1);
										}}
									>
										<Undo2 aria-hidden="true" />
										{UNDO_LABEL}
									</Button>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
