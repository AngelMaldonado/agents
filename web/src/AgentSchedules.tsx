// Programado: the agent's schedules as alarm tiles (time, days, what it does, a switch to pause it),
// and the same schedules as an agenda. DBOS remains authoritative for schedule execution.
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { DateTime } from 'luxon';
import { CalendarClock, Pause, Play, Plus, Repeat, Settings2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAgentChannels } from './Channels';
import { api, type Harness } from './api';
import { keepOpenForMiniEditor } from '@/components/markdown-mini';
import { useAgentCommands, type SlashItem } from '@/lib/agent-commands';
import { cronPhrase, describeCron, withWeekdays } from '@/lib/cron-human';
import { nextRuns, zoneLabel, type Schedule, type ScheduleRun } from '@/lib/schedules';
import { quietNote } from '../../shared/schedules';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useConfirm } from '@/components/confirm-dialog';
import { IconButton } from '@/components/actions';
import './sections.css';

const ScheduleCalendar = lazy(() =>
	import('@/components/schedule-calendar').then((module) => ({ default: module.ScheduleCalendar })),
);
const ScheduleForm = lazy(() =>
	import('@/components/schedule-calendar').then((module) => ({ default: module.ScheduleForm })),
);

// Monday first, as the calendar.
const WEEK = [
	{ id: 1, short: 'L', name: 'lunes' },
	{ id: 2, short: 'M', name: 'martes' },
	{ id: 3, short: 'M', name: 'miércoles' },
	{ id: 4, short: 'J', name: 'jueves' },
	{ id: 5, short: 'V', name: 'viernes' },
	{ id: 6, short: 'S', name: 'sábado' },
	{ id: 0, short: 'D', name: 'domingo' },
];
const when = (d: Date, timezone: string) =>
	d.toLocaleString('es-MX', {
		timeZone: timezone,
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		hour: '2-digit',
		minute: '2-digit',
	});

/** What a tile shows: a big time (or an interval), the weekdays, and a phrase; never the cron. */
function human(cron: string, timezone: string) {
	const d = describeCron(cron);
	if (d) return d;
	const next = nextRuns(cron, 1, timezone)[0];
	return {
		time: null,
		days: null,
		label: next ? `Próxima: ${when(next, timezone)}` : 'Regla no válida',
	};
}

const LIVE = new Set(['queued', 'starting', 'running']);
/** «10 dic · », «10 de diciembre de 2026: », «2026-12-10 — » at the start of an answer. */
const LEADING_DATE =
	/^(?:\d{1,2}(?:\s+de)?\s+(?:ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)[a-záéíóú]*\.?(?:\s+(?:de\s+)?\d{4})?|\d{4}-\d{2}-\d{2})\s*[·:,—–-]\s*/i;
const ago = new Intl.RelativeTimeFormat('es-MX', { numeric: 'auto' });
/** «hace 5 min», «ayer»… */
function since(at: number) {
	const s = (at - Date.now()) / 1000;
	for (const [unit, size] of [
		['day', 86400],
		['hour', 3600],
		['minute', 60],
	] as const)
		if (Math.abs(s) >= size) return ago.format(Math.round(s / size), unit);
	return 'ahora';
}
/** What one firing did, in a line: its answer, «Revisado — nada que enviar», or how it is going. */
function outcome(r: ScheduleRun) {
	if (r.quiet) {
		const note = quietNote(r.answer);
		return `Revisado — nada que enviar${note ? `. ${note}` : ''}`;
	}
	// Its first line, as text: links keep their words, no markdown marks, and no leading date («10 dic · …»):
	// «hace …» already says when.
	const first = (r.answer ?? '')
		.trim()
		.split('\n')[0]
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/\*\*|__|`/g, '')
		.replace(/^[#>\-\s]+/, '')
		.replace(LEADING_DATE, '');
	const by: Record<string, string> = {
		queued: 'En espera…',
		starting: 'Corriendo…',
		running: 'Corriendo…',
		blocked: 'Espera tu respuesta',
		cancelled: 'Se canceló',
		incomplete: first || 'No terminó',
		error: 'Falló',
	};
	return by[r.status] ?? (first || 'Terminó');
}

function RunLine({ agentId, run, className }: { agentId: number; run: ScheduleRun; className?: string }) {
	const text = `${since(run.at)} · ${outcome(run)}`;
	const tone = cn('schedule-run', run.quiet && 'is-quiet', run.status === 'error' && 'is-error', className);
	return run.conversation_id ? (
		<a
			href={`#/agent/${agentId}/job/${run.conversation_id}/conversaciones`}
			className={tone}
			onClick={(e) => e.stopPropagation()}
			title="Abrir este trabajo"
		>
			{text}
		</a>
	) : (
		<span className={tone}>{text}</span>
	);
}

/** Owner-only content; DBOS remains authoritative for schedule execution. */
export function AgentSchedules({ agentId, harness }: { agentId: number; harness?: Harness }) {
	const { v, error, call } = useAgentChannels(agentId);
	// The «/» menu of a schedule's message (lib/agent-commands.ts).
	const commands = useAgentCommands(agentId, harness);
	const [creating, setCreating] = useState(false);
	const [tab, setTab] = useState('horarios');
	// While a firing waits or runs, its tile follows it.
	const live = !!v?.schedules.some((s) => s.runs?.some((r) => LIVE.has(r.status)));
	useEffect(() => {
		if (!live) return;
		const t = setInterval(() => void call('/channels', 'GET'), 4000);
		return () => clearInterval(t);
	}, [live, agentId]);
	if (!v)
		return (
			<div className="py-4">
				{error ? (
					<p role="alert" className="error">
						{error}{' '}
						<Button variant="outline" size="sm" onClick={() => void call('/channels', 'GET')}>
							Reintentar horarios
						</Button>
					</p>
				) : (
					<p role="status" className="muted">
						Cargando horarios…
					</p>
				)}
			</div>
		);
	const add = (cron: string, message: string) => call('/schedules', 'POST', { cron, message });
	const toggle = (schedule: Schedule) =>
		call(
			`/schedules/${encodeURIComponent(schedule.name)}/${schedule.status === 'PAUSED' ? 'resume' : 'pause'}`,
			'POST',
		);
	const remove = (schedule: Schedule) => call(`/schedules/${encodeURIComponent(schedule.name)}`, 'DELETE');
	const runNow = (schedule: Schedule) => call(`/schedules/${encodeURIComponent(schedule.name)}/run`, 'POST');
	// `when`: the phrase the tiles show, for the agent's history of changes.
	const edit = (schedule: Schedule, cron: string, message: string) =>
		call(`/schedules/${encodeURIComponent(schedule.name)}`, 'PUT', {
			cron,
			message,
			when: cronPhrase(cron) || undefined,
		});
	// A tile's days, changed in place: its own error is a toast (the tile rolls back), not the section's.
	const setDays = async (schedule: Schedule, cron: string) => {
		await api(`/agents/${agentId}/schedules/${encodeURIComponent(schedule.name)}`, {
			method: 'PUT',
			body: { cron, when: cronPhrase(cron) || undefined },
		});
		await call('/channels', 'GET');
	};
	return (
		<Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<TabsList>
					<TabsTrigger value="horarios">
						<Repeat aria-hidden="true" />
						Horarios
					</TabsTrigger>
					<TabsTrigger value="agenda">
						<CalendarClock aria-hidden="true" />
						Agenda
					</TabsTrigger>
				</TabsList>
				<span className="min-w-0 flex-1 text-2xs text-muted-foreground">{zoneLabel(v.timezone)}</span>
				<Button size="sm" onClick={() => setCreating(true)}>
					<Plus aria-hidden="true" />
					Nuevo horario
				</Button>
			</div>
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
			<TabsContent value="horarios" className="min-w-0">
				<ScheduleTiles
					agentId={agentId}
					runNow={runNow}
					schedules={v.schedules}
					timezone={v.timezone}
					toggle={toggle}
					remove={remove}
					edit={edit}
					setDays={setDays}
					commands={commands}
				/>
			</TabsContent>
			<TabsContent value="agenda" className="min-w-0">
				<Suspense
					fallback={
						<p role="status" className="muted">
							Cargando agenda…
						</p>
					}
				>
					<ScheduleCalendar
						embedded
						height="auto"
						schedules={v.schedules}
						timezone={v.timezone}
						add={add}
						toggle={toggle}
						remove={remove}
					/>
				</Suspense>
			</TabsContent>
			<Dialog open={creating} onOpenChange={setCreating}>
				<DialogContent className="sm:max-w-2xl" onEscapeKeyDown={keepOpenForMiniEditor}>
					<DialogHeader>
						<DialogTitle>Nuevo horario</DialogTitle>
						<DialogDescription>
							Se repite en {zoneLabel(v.timezone)}. Si el agente está ocupado, entra como seguimiento.
						</DialogDescription>
					</DialogHeader>
					{creating && (
						<Suspense fallback={<p className="muted">Cargando…</p>}>
							<ScheduleForm
								commands={commands}
								date={DateTime.now().setZone(v.timezone).set({ hour: 9, minute: 0 }).toISO()!}
								fromCalendar={false}
								timezone={v.timezone}
								add={add}
								onBusy={() => {}}
								onDone={() => setCreating(false)}
							/>
						</Suspense>
					)}
				</DialogContent>
			</Dialog>
		</Tabs>
	);
}

type Op = (schedule: Schedule) => Promise<string | null>;

function ScheduleTiles({
	agentId,
	runNow,
	schedules,
	timezone,
	toggle,
	remove,
	edit,
	setDays,
	commands,
}: {
	agentId: number;
	runNow: Op;
	schedules: Schedule[];
	timezone: string;
	toggle: Op;
	remove: Op;
	edit: (schedule: Schedule, cron: string, message: string) => Promise<string | null>;
	setDays: (schedule: Schedule, cron: string) => Promise<void>;
	commands: SlashItem[];
}) {
	const [busy, setBusy] = useState<string | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	// Days changed on a tile before the server confirms them (optimistic), by schedule name.
	const [pending, setPending] = useState<Record<string, string>>({});
	// The tile that refused to drop its last day: it shakes and says why for a moment.
	const [refused, setRefused] = useState<string | null>(null);
	const refusedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const [ask, confirmDialog] = useConfirm();
	useEffect(() => () => clearTimeout(refusedTimer.current), []);
	// A failure shows above the tabs (the section's error).
	const run = async (schedule: Schedule, op: Op) => {
		setBusy(schedule.name);
		const message = await op(schedule);
		setBusy(null);
		return !message;
	};
	const toggleDay = async (s: Schedule, days: number[], day: number) => {
		const next = days.includes(day) ? days.filter((d) => d !== day) : [...days, day];
		if (!next.length) {
			setRefused(s.name);
			clearTimeout(refusedTimer.current);
			refusedTimer.current = setTimeout(() => setRefused(null), 1800);
			return;
		}
		const cron = withWeekdays(pending[s.name] ?? s.cron, next);
		if (!cron) return;
		setPending((p) => ({ ...p, [s.name]: cron }));
		try {
			await setDays(s, cron);
		} catch (e) {
			toast.error(`No se cambiaron los días: ${(e as Error).message}`);
		} finally {
			setPending(({ [s.name]: _, ...rest }) => rest);
		}
	};
	const selected = schedules.find((s) => s.name === open);
	if (!schedules.length)
		return (
			<p className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
				Sin horarios todavía.
			</p>
		);
	return (
		<>
			<ul className="schedule-tiles" aria-label="Horarios">
				{schedules.map((s) => {
					const cron = pending[s.name] ?? s.cron,
						tz = s.timezone || timezone,
						h = human(cron, tz),
						paused = s.status === 'PAUSED',
						// Only a rule of weekdays alone has chips to change here.
						editable = !!h.days && withWeekdays(cron, h.days) !== null,
						saving = s.name in pending;
					return (
						<li key={s.name} className={cn('schedule-tile', paused && 'is-paused')}>
							<IconButton
								icon={Settings2}
								label="Ajustar horario"
								className="schedule-tile-gear"
								onClick={() => setOpen(s.name)}
							/>
							{/* A click anywhere on it opens it too; from the keyboard, its gear does. */}
							<div className="schedule-tile-body" onClick={() => setOpen(s.name)}>
								<span className={cn('schedule-tile-time', !h.time && 'is-phrase')}>{h.time ?? h.label}</span>
								{h.days && (
									<div
										className={cn('schedule-days', refused === s.name && 'is-refused')}
										role="group"
										aria-label="Días de la semana"
										onClick={(e) => e.stopPropagation()}
									>
										{WEEK.map((d) => {
											const on = h.days!.includes(d.id);
											return editable ? (
												<button
													key={d.id}
													type="button"
													className={cn('schedule-day', on && 'is-on')}
													aria-pressed={on}
													aria-label={d.name}
													disabled={saving}
													onClick={() => void toggleDay(s, h.days!, d.id)}
												>
													{d.short}
												</button>
											) : (
												<span
													key={d.id}
													className={cn('schedule-day', on && 'is-on')}
													aria-label={`${d.name}${on ? '' : ' (no)'}`}
												>
													{d.short}
												</span>
											);
										})}
									</div>
								)}
								{refused === s.name && (
									<span role="status" className="text-2xs text-destructive">
										Debe quedar al menos un día
									</span>
								)}
								{/* The day chips already say which days: the phrase only when there are none. */}
								{h.time && h.label && !h.days && <span className="text-2xs text-muted-foreground">{h.label}</span>}
								<span className="schedule-tile-label">{s.message}</span>
								{s.runs?.[0] && <RunLine agentId={agentId} run={s.runs[0]} />}
							</div>
							<div className="schedule-tile-foot">
								<span className="flex items-center gap-1 text-2xs text-muted-foreground">
									{paused ? (
										<>
											<Pause className="size-3" aria-hidden="true" />
											En pausa
										</>
									) : (
										'Activo'
									)}
								</span>
								<span className="flex items-center gap-1">
									<IconButton
										icon={Play}
										label="Correr ahora"
										disabled={busy === s.name || LIVE.has(s.runs?.[0]?.status ?? '')}
										onClick={() => void run(s, runNow)}
									/>
									<Switch
										checked={!paused}
										disabled={busy === s.name}
										aria-label={`${paused ? 'Reanudar' : 'Pausar'}: ${s.message}`}
										onCheckedChange={() => void run(s, toggle)}
									/>
								</span>
							</div>
						</li>
					);
				})}
			</ul>
			<Dialog open={!!selected} onOpenChange={(value) => !value && setOpen(null)}>
				<DialogContent className="sm:max-w-2xl" onEscapeKeyDown={keepOpenForMiniEditor}>
					{selected && (
						<>
							<DialogHeader>
								<DialogTitle>
									{human(selected.cron, selected.timezone || timezone).time ??
										human(selected.cron, selected.timezone || timezone).label}
								</DialogTitle>
								<DialogDescription>
									{[
										human(selected.cron, selected.timezone || timezone).time &&
											human(selected.cron, selected.timezone || timezone).label,
										zoneLabel(selected.timezone || timezone),
									]
										.filter(Boolean)
										.join(' · ')}
								</DialogDescription>
							</DialogHeader>
							<Suspense fallback={<p className="muted">Cargando…</p>}>
								<ScheduleForm
									commands={commands}
									key={selected.name}
									date={DateTime.now().setZone(timezone).toISO()!}
									fromCalendar={false}
									timezone={selected.timezone || timezone}
									initial={{ cron: selected.cron, message: selected.message }}
									add={(cron, message) => edit(selected, cron, message)}
									onBusy={() => {}}
									onDone={() => setOpen(null)}
									below={
										!!selected.runs?.length && (
											<section className="grid gap-1" aria-label="Últimas corridas">
												<h3 className="text-xs font-medium text-muted-foreground">Últimas corridas</h3>
												<ul className="grid gap-0.5">
													{selected.runs.slice(0, 3).map((r, i) => (
														<li key={r.run_id ?? `q${i}`} className="min-w-0">
															<RunLine agentId={agentId} run={r} className="is-listed" />
														</li>
													))}
												</ul>
											</section>
										)
									}
									actions={
										<>
											<Button
												type="button"
												variant="danger-ghost"
												disabled={busy === selected.name}
												onClick={async () => {
													if (
														await ask({
															title: '¿Eliminar este horario?',
															description: 'Se cancelan todos sus próximos disparos.',
															action: 'Eliminar',
															destructive: true,
														})
													)
														if (await run(selected, remove)) setOpen(null);
												}}
											>
												<Trash2 aria-hidden="true" />
												Eliminar
											</Button>
											<Button
												type="button"
												variant="outline"
												disabled={busy === selected.name}
												onClick={() => void run(selected, toggle)}
											>
												{selected.status === 'PAUSED' ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
												{selected.status === 'PAUSED' ? 'Reanudar' : 'Pausar'}
											</Button>
										</>
									}
								/>
							</Suspense>
						</>
					)}
				</DialogContent>
			</Dialog>
			{confirmDialog}
		</>
	);
}
