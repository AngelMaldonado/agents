// A sign-in through the agent's browser (an MCP server's OAuth), right where it was asked for: the
// agent's computer in the work's wide modal, the same live view as the header's «Computadora».
import { useEffect, useState } from 'react';
import { Power, Square, X } from 'lucide-react';
import { toast } from 'sonner';
import { api, isLive, type Task } from '@/api';
import { onTask } from '@/live';
import { Browser } from '@/Browser';
import { IconButton } from '@/components/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

/** What closing it may do besides closing: turn the computer off (a browser run) or end its trabajo. */
type Ask = { holder: Task; job: boolean };

export function ComputerLoginDialog({
	agentId,
	task: started,
	current,
	server,
	onClose,
}: {
	agentId: number;
	/** The browser run the login started (its page already goes to the sign-in). */
	task: Task;
	/** The agent's run as its page last knew it: a turn may already hold the computer. */
	current?: Task | null;
	server: string;
	onClose: () => void;
}) {
	const [task, setTask] = useState(started);
	// Another run of the agent on its computer (a turn of a trabajo, another browser session).
	const [other, setOther] = useState<Task | null>(
		current && current.id !== started.id && isLive(current) ? current : null,
	);
	useEffect(
		() =>
			onTask((t) => {
				if (t.id === started.id) setTask(t);
				else if (t.agent_id === agentId) setOther((o) => (isLive(t) ? t : o?.id === t.id ? null : o));
			}),
		[started.id, agentId],
	);
	const [ask, setAsk] = useState<Ask | null>(null),
		[busy, setBusy] = useState(false),
		// Its own sign-in run, closed with it: shown while the computer turns off.
		[closing, setClosing] = useState(false);
	const on = ['running', 'blocked'].includes(task.status);
	const navigate = (action: 'open' | 'back' | 'forward' | 'reload', url?: string) =>
		void api(`/tasks/${task.id}/navigate`, { body: { action, url } }).catch((e: Error) => toast.error(e.message));
	// Closing it: its own sign-in run turns off with it, as the Computadora menu's «Apagar» (Chrome saves the
	// session). Anything else on the computer (another session, a turn, a trabajo) is not its to end: it asks
	// (leaving it on is the default); with the computer off, it just closes. Asked already, closing again
	// leaves it on.
	const requestClose = async () => {
		if (ask || busy) return void (!busy && onClose());
		const holder = other && isLive(other) && other.status !== 'queued' ? other : isLive(task) ? task : null;
		if (!holder) return onClose();
		if (holder.id === task.id) {
			setClosing(true);
			return act(() => api(`/tasks/${task.id}/close`, { method: 'POST' })).finally(() => setClosing(false));
		}
		if (holder.kind === 'browser') return setAsk({ holder, job: false });
		// A turn: it can be stopped (the computer turns off); a trabajo (not the agent's everyday chat) ended too.
		setBusy(true);
		const job = await api<{ job: { status: string; is_default: boolean }; canManage: boolean }>(
			`/agents/${agentId}/conversations/${holder.conversation_id}/job`,
		)
			.then((v) => v.canManage && v.job.status === 'open' && !v.job.is_default)
			.catch(() => false);
		setBusy(false);
		setAsk({ holder, job });
	};
	const act = async (fn: () => Promise<unknown>) => {
		setBusy(true);
		try {
			await fn();
			onClose();
		} catch (e) {
			toast.error((e as Error).message);
			setBusy(false);
		}
	};
	// A browser session, as the Computadora menu's «Apagar»: Chrome saves the session (this sign-in's too).
	// A turn, as the work's «Detener el turno»: it stops, its computer turns off, its trabajo stays open.
	const shutdown = () =>
		act(async () => {
			const { holder } = ask!;
			await api(`/tasks/${holder.id}/${holder.kind === 'browser' ? 'close' : 'cancel'}`, { method: 'POST' });
			if (ask!.holder.id !== task.id && isLive(task)) await api(`/tasks/${task.id}/close`, { method: 'POST' });
		});
	// As the trabajo's «Terminar trabajo»: if the agent is working, it stops.
	const endJob = () =>
		act(() => api(`/agents/${agentId}/conversations/${ask!.holder.conversation_id}/job/close`, { body: {} }));
	const state = closing
		? 'Apagando la computadora…'
		: on
			? `Inicia sesión en «${server}» aquí abajo; al cerrar, la sesión queda guardada.`
			: isLive(task)
				? task.status === 'queued'
					? 'Esperando turno: la computadora está ocupada.'
					: 'Encendiendo la computadora del agente…'
				: 'La computadora se apagó.';
	return (
		<Dialog open onOpenChange={(open) => !open && void requestClose()}>
			<DialogContent
				showCloseButton={false}
				className="work-dialog flex h-[min(56rem,calc(100svh-2rem))] w-[calc(100vw-2rem)] max-w-7xl flex-col gap-0 overflow-hidden p-0 sm:max-w-7xl"
			>
				<DialogTitle className="sr-only">Iniciar sesión en {server}</DialogTitle>
				<DialogDescription className="sr-only">
					La computadora del agente, abierta en el inicio de sesión del servidor MCP.
				</DialogDescription>
				<div className="flex min-w-0 shrink-0 items-center gap-3 px-3 pt-3 pb-2">
					<p className="m-0 min-w-0 flex-1 truncate text-sm" role="status">
						{state}
					</p>
					<IconButton icon={X} label="Cerrar" disabled={busy} onClick={() => void requestClose()} />
				</div>
				<div className="flex min-h-0 flex-1 px-3 pb-3">
					{on || !isLive(task) ? (
						<div className="agent-browser" role="region" aria-label="Navegador del agente">
							<Browser
								fit
								agentId={agentId}
								taskId={task.id}
								live={on}
								control={on && !!task.control}
								onNavigate={navigate}
							/>
						</div>
					) : (
						<div className="grid flex-1 place-items-center text-center" role="status">
							<p className="muted">
								{task.status === 'queued' ? 'Esperando turno…' : 'Encendiendo la computadora del agente…'}
							</p>
						</div>
					)}
				</div>
				{ask && (
					<div
						className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-3"
						role="group"
						aria-label="Al cerrar"
					>
						<p className="m-0 min-w-0 flex-1 text-sm">
							{ask.job
								? 'El agente sigue en un trabajo en su computadora.'
								: ask.holder.kind === 'browser'
									? 'La computadora del agente sigue encendida.'
									: 'El agente sigue trabajando en su computadora.'}
						</p>
						{ask.job && (
							<Button type="button" variant="danger-outline" disabled={busy} onClick={() => void endJob()}>
								<Square aria-hidden="true" />
								Terminar trabajo
							</Button>
						)}
						<Button type="button" variant="outline" disabled={busy} onClick={() => void shutdown()}>
							<Power aria-hidden="true" />
							Apagar computadora
						</Button>
						<Button type="button" autoFocus disabled={busy} onClick={onClose}>
							Dejar encendida
						</Button>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
