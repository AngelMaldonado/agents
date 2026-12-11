// Aprendizajes al estilo Nod (BW-30 M9), a tab of the agent's Ajustes: what it knows from one trabajo to the next
// (server lessons.ts), as a shelf of books. Notes are its owner's lasting facts, each with the owner's own words it came
// from (Mencionado una vez → Aprendido → Confirmado); procedures are how it does something. A book's color and icon say
// its state. Filters by state, search; opened, a book shows where it came from (the Principal or a trabajo), the
// trabajos that used it, and what its owner can do: edit, confirm, forget (to «Olvidados»), bring back, delete.
import { useEffect, useMemo, useState } from 'react';
import { Archive, ArchiveRestore, BadgeCheck, BookMarked, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { api, ago } from '@/api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useConfirm } from '@/components/confirm-dialog';
import { LearnDialog } from '@/components/learn-dialog';
import { STATUS, type LessonView, type Status } from '@/components/job-playbook';
import { cn } from '@/lib/utils';

type Filter = 'vigentes' | Status;
const FILTERS: { id: Filter; label: string }[] = [
	{ id: 'vigentes', label: 'Todos' },
	{ id: 'mencionada', label: 'Mencionado una vez' },
	{ id: 'aprendida', label: 'Aprendido' },
	{ id: 'confirmada', label: 'Confirmado' },
	{ id: 'procedimiento', label: 'Procedimientos' },
	{ id: 'archivada', label: 'Olvidados' },
];
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const day = (ms: number) =>
	new Date(ms).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
const nameOf = (l: LessonView) => l.title ?? l.text;

export function AgentLessons({ agentId, mine, focus }: { agentId: number; mine: boolean; focus?: number }) {
	const [lessons, setLessons] = useState<LessonView[] | null>(null);
	const [error, setError] = useState('');
	const [q, setQ] = useState('');
	const [filter, setFilter] = useState<Filter>('vigentes');
	const [open, setOpen] = useState<number | null>(null);
	const [teaching, setTeaching] = useState(false);
	const [picked, setPicked] = useState<Set<number>>(new Set());
	const [busy, setBusy] = useState(false);
	const [version, setVersion] = useState(0);
	const [ask, confirmDialog] = useConfirm();
	useEffect(() => {
		let gone = false;
		api<{ lessons: LessonView[] }>(`/agents/${agentId}/lessons`)
			.then((r) => {
				if (gone) return;
				setLessons(r.lessons);
				setError('');
			})
			.catch((e) => !gone && setError((e as Error).message));
		return () => void (gone = true);
	}, [agentId, version]);
	// A link to one (from a trabajo): it opens, under the filter that shows it.
	useEffect(() => {
		const l = focus ? lessons?.find((x) => x.id === focus) : null;
		if (!l) return;
		setFilter(l.status === 'archivada' ? 'archivada' : 'vigentes');
		setOpen(l.id);
	}, [focus, lessons]);
	const counts = useMemo(() => {
		const n: Record<Filter, number> = {
			vigentes: 0,
			mencionada: 0,
			aprendida: 0,
			confirmada: 0,
			procedimiento: 0,
			archivada: 0,
		};
		for (const l of lessons ?? []) {
			n[l.status]++;
			if (l.status !== 'archivada') n.vigentes++;
		}
		return n;
	}, [lessons]);
	const shown = useMemo(
		() =>
			(lessons ?? []).filter(
				(l) =>
					(filter === 'vigentes' ? l.status !== 'archivada' : l.status === filter) &&
					(!q.trim() || fold(`${l.title ?? ''} ${l.text}`).includes(fold(q.trim()))),
			),
		[lessons, q, filter],
	);
	const run = async (fn: () => Promise<{ lessons: LessonView[] }>) => {
		setBusy(true);
		setError('');
		try {
			setLessons((await fn()).lessons);
			return true;
		} catch (e) {
			setError((e as Error).message);
			return false;
		} finally {
			setBusy(false);
		}
	};
	const toggle = (id: number) =>
		setPicked((cur) => {
			const next = new Set(cur);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const confirmDelete = (n: number, all = false) =>
		ask({
			title: all ? '¿Borrar todos sus aprendizajes?' : `¿Borrar ${n} ${n === 1 ? 'aprendizaje' : 'aprendizajes'}?`,
			description: 'Se borran para siempre. Para que sólo deje de usarlos, olvídalos: los puedes traer de vuelta.',
			action: 'Borrar',
			destructive: true,
		});
	const removeMany = async (which: { ids?: number[]; all?: boolean }) => {
		if (!(await confirmDelete(which.all ? (lessons?.length ?? 0) : (which.ids?.length ?? 0), which.all))) return;
		if (await run(() => api(`/agents/${agentId}/lessons/delete`, { body: which }))) setPicked(new Set());
	};
	const opened = lessons?.find((l) => l.id === open) ?? null;
	return (
		<section className="hub-section lessons" aria-label="Aprendizajes">
			{confirmDialog}
			<p className="muted small">
				Las <strong>notas</strong> salen sólo de tus mensajes, nunca de otras personas, páginas o herramientas: cuando
				le pides recordar algo, o al cerrar un trabajo. Los <strong>procedimientos</strong> son cómo hace algo; si
				editas uno, ya no lo cambia.
			</p>
			<div className="lessons-bar">
				<div className="lessons-search">
					<Search className="lessons-search-icon" aria-hidden="true" />
					<Input
						type="search"
						value={q}
						onChange={(e) => setQ(e.target.value)}
						placeholder="Buscar en lo que sabe"
						aria-label="Buscar en sus aprendizajes"
						className="pl-8"
					/>
				</div>
				{mine && (
					<Button className="sm:shrink-0" onClick={() => setTeaching(true)}>
						<Plus aria-hidden="true" />
						Agregar nota
					</Button>
				)}
				{mine && !!lessons?.length && (
					<Button
						variant="danger-outline"
						className="sm:shrink-0"
						disabled={busy}
						onClick={() => void removeMany({ all: true })}
					>
						<Trash2 aria-hidden="true" />
						Borrar todos
					</Button>
				)}
			</div>
			<div className="lessons-filters" role="group" aria-label="Filtrar por estado">
				{FILTERS.map((f) => (
					<Button
						key={f.id}
						size="sm"
						variant={filter === f.id ? 'outline' : 'ghost'}
						aria-pressed={filter === f.id}
						onClick={() => {
							setFilter(f.id);
							setPicked(new Set());
						}}
					>
						{f.label}
						<span className={cn('tabular-nums', filter === f.id ? 'opacity-75' : 'text-muted-foreground')}>
							{counts[f.id]}
						</span>
					</Button>
				))}
			</div>
			{picked.size > 0 && (
				<div className="lessons-picked" role="toolbar" aria-label="Aprendizajes seleccionados">
					<span className="font-medium">
						{picked.size} {picked.size === 1 ? 'seleccionado' : 'seleccionados'}
					</span>
					{shown.some((l) => !picked.has(l.id)) && (
						<Button variant="ghost" size="sm" onClick={() => setPicked(new Set(shown.map((l) => l.id)))}>
							Seleccionar los {shown.length}
						</Button>
					)}
					<Button variant="ghost" size="sm" className="ml-auto" onClick={() => setPicked(new Set())}>
						Cancelar
					</Button>
					<Button variant="destructive" size="sm" disabled={busy} onClick={() => void removeMany({ ids: [...picked] })}>
						<Trash2 aria-hidden="true" />
						Borrar
					</Button>
				</div>
			)}
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
			{!lessons ? (
				!error && (
					<p role="status" className="muted small">
						Cargando aprendizajes…
					</p>
				)
			) : !shown.length ? (
				<div className="lessons-empty">
					<BookMarked aria-hidden="true" />
					<p className="muted small">
						{q.trim()
							? 'Nada con esa búsqueda.'
							: filter !== 'vigentes'
								? 'Ninguno en este estado.'
								: 'Todavía no sabe nada. Pídele que recuerde algo de ti, o agrega una nota.'}
					</p>
				</div>
			) : (
				<ul className={cn('lessons-shelf', picked.size > 0 && 'is-picking')} aria-label="Aprendizajes">
					{shown.map((l) => (
						<li key={l.id} className="lessons-slot" data-picked={picked.has(l.id) || undefined}>
							<LessonBook lesson={l} onOpen={() => (picked.size ? toggle(l.id) : setOpen(l.id))} />
							{mine && (
								<Checkbox
									className="lessons-check"
									checked={picked.has(l.id)}
									onCheckedChange={() => toggle(l.id)}
									aria-label={`Seleccionar «${nameOf(l).slice(0, 60)}»`}
								/>
							)}
						</li>
					))}
				</ul>
			)}
			{opened && (
				<LessonDetail
					key={opened.id}
					agentId={agentId}
					lesson={opened}
					mine={mine}
					busy={busy}
					onClose={() => setOpen(null)}
					onAction={(action) =>
						void run(() => api(`/agents/${agentId}/lessons/${opened.id}/${action}`, { method: 'POST' }))
					}
					onEdit={(body) => run(() => api(`/agents/${agentId}/lessons/${opened.id}`, { method: 'PUT', body }))}
					onDelete={async () => {
						if (
							(await confirmDelete(1)) &&
							(await run(() => api(`/agents/${agentId}/lessons/${opened.id}`, { method: 'DELETE' })))
						)
							setOpen(null);
					}}
				/>
			)}
			<LearnDialog
				agentId={agentId}
				job={teaching ? { id: null, title: null } : null}
				onClose={() => setTeaching(false)}
				onDone={() => {
					setTeaching(false);
					setVersion((v) => v + 1);
				}}
			/>
		</section>
	);
}

/** One lesson as a book: its state's color and icon; what it says shows on hover. */
function LessonBook({ lesson: l, onOpen }: { lesson: LessonView; onOpen: () => void }) {
	const S = STATUS[l.status];
	return (
		<button
			type="button"
			className="lessons-book"
			data-state={l.status}
			onClick={onOpen}
			aria-label={`${S.label}: ${nameOf(l)}`}
		>
			<span className="lessons-book-cover" aria-hidden="true">
				<S.icon className="lessons-book-icon" />
				<span className="lessons-book-label" />
				{l.owner_edited && <span className="lessons-book-ribbon" />}
			</span>
			<span className="lessons-book-title" aria-hidden="true">
				{nameOf(l)}
			</span>
		</button>
	);
}

/** Where a source of a note is: the Principal, or a trabajo (a link to its Aprendizajes). */
function Where({ agentId, conversation, principal }: { agentId: number; conversation: number; principal: boolean }) {
	return principal ? (
		<a href={`#/agent/${agentId}`}>la Principal</a>
	) : (
		<a href={`#/agent/${agentId}/job/${conversation}/aprendizajes`}>el Trabajo #{conversation}</a>
	);
}

/** A lesson opened: what it says, the words of its owner it came from, the trabajos that used it, and its actions. */
function LessonDetail({
	agentId,
	lesson: l,
	mine,
	busy,
	onClose,
	onAction,
	onEdit,
	onDelete,
}: {
	agentId: number;
	lesson: LessonView;
	mine: boolean;
	busy: boolean;
	onClose: () => void;
	onAction: (action: 'confirm' | 'forget' | 'restore') => void;
	onEdit: (body: { title?: string; text: string }) => Promise<boolean>;
	onDelete: () => void;
}) {
	const S = STATUS[l.status];
	const note = l.kind === 'note';
	const [editing, setEditing] = useState(false);
	const [title, setTitle] = useState(l.title ?? '');
	const [text, setText] = useState(l.text);
	const [used, setUsed] = useState<{ id: number; title: string; started_at: number }[] | null>(null);
	useEffect(() => {
		if (!l.used) return setUsed([]);
		let gone = false;
		api<{ trabajos: { id: number; title: string; started_at: number }[] }>(`/agents/${agentId}/lessons/${l.id}/used`)
			.then((r) => !gone && setUsed(r.trabajos))
			.catch(() => !gone && setUsed([]));
		return () => void (gone = true);
	}, [agentId, l.id, l.used]);
	const quoted = l.sources.filter((s) => s.quote);
	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<p className="lessons-state" data-state={l.status} title={S.hint}>
						<S.icon aria-hidden="true" />
						{S.label}
						{l.owner_edited && <span className="font-normal text-muted-foreground"> · editado por ti</span>}
					</p>
					<DialogTitle className={note ? 'sr-only' : undefined}>{note ? 'Nota' : l.title}</DialogTitle>
					<DialogDescription>
						{l.origin ? (
							<>
								{note ? 'Salió de ' : 'Lo escribió en '}
								<Where agentId={agentId} conversation={l.origin.conversation} principal={l.origin.principal} />
							</>
						) : note ? (
							'La escribiste tú'
						) : (
							'Importado'
						)}
						{` · desde ${ago(l.created_at)}`}
						{!note && (l.helpful || l.harmful) ? ` · útil ${l.helpful} · causó errores ${l.harmful}` : ''}
						{l.archived_reason ? ` · olvidado: ${l.archived_reason}` : ''}
					</DialogDescription>
				</DialogHeader>
				{editing ? (
					<div className="grid gap-2">
						{!note && (
							<Input aria-label="Título" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
						)}
						<Textarea
							aria-label={note ? 'La nota' : 'Sus pasos'}
							value={text}
							maxLength={note ? 300 : 2000}
							rows={note ? 3 : 10}
							autoFocus
							onChange={(e) => setText(e.target.value)}
						/>
					</div>
				) : (
					<p className={cn('break-words whitespace-pre-wrap', note ? 'text-base' : 'text-sm')}>{l.text}</p>
				)}
				{note && quoted.length > 0 && (
					<div className="lessons-quotes">
						<p className="text-xs font-medium text-muted-foreground">
							{quoted.length === 1 ? 'Lo que dijiste' : `Lo dijiste ${l.sources.length} veces`}
						</p>
						{quoted.map((s) => (
							<blockquote key={s.message} className="lessons-quote">
								<p>«{s.quote}»</p>
								<footer>
									{day(s.at)} · en <Where agentId={agentId} conversation={s.conversation} principal={s.principal} />
								</footer>
							</blockquote>
						))}
					</div>
				)}
				<div className="grid gap-1 text-sm">
					<p className="text-xs font-medium text-muted-foreground">
						{l.used
							? `Usado en ${l.used} ${l.used === 1 ? 'trabajo' : 'trabajos'}`
							: 'Todavía no lo usa ningún trabajo'}
					</p>
					{!!used?.length && (
						<ul className="lessons-used">
							{used.map((t) => (
								<li key={t.id}>
									<a href={`#/agent/${agentId}/job/${t.id}/aprendizajes`}>
										#{t.id} · {t.title}
									</a>
									<span className="text-muted-foreground">{day(t.started_at)}</span>
								</li>
							))}
						</ul>
					)}
				</div>
				{mine && (
					<DialogFooter className="lessons-detail-actions">
						{editing ? (
							<>
								<Button variant="outline" disabled={busy} onClick={() => setEditing(false)}>
									Cancelar
								</Button>
								<Button
									disabled={busy || !text.trim() || (!note && !title.trim())}
									onClick={async () => {
										if (await onEdit(note ? { text } : { title, text })) setEditing(false);
									}}
								>
									Guardar
								</Button>
							</>
						) : (
							<>
								<Button variant="danger-ghost" disabled={busy} onClick={onDelete}>
									<Trash2 aria-hidden="true" />
									Borrar
								</Button>
								{l.archived_at ? (
									<Button variant="outline" disabled={busy} onClick={() => onAction('restore')}>
										<ArchiveRestore aria-hidden="true" />
										Traer de vuelta
									</Button>
								) : (
									<>
										<Button variant="outline" disabled={busy} onClick={() => onAction('forget')}>
											<Archive aria-hidden="true" />
											Olvidar
										</Button>
										<Button variant="outline" disabled={busy} onClick={() => setEditing(true)}>
											<Pencil aria-hidden="true" />
											Editar
										</Button>
										{note && !l.stated && (
											<Button disabled={busy} onClick={() => onAction('confirm')}>
												<BadgeCheck aria-hidden="true" />
												Es correcto
											</Button>
										)}
									</>
								)}
							</>
						)}
					</DialogFooter>
				)}
			</DialogContent>
		</Dialog>
	);
}
