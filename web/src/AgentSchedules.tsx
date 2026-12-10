// Programado: the agent's schedules as alarm tiles (time, days, what it does, a switch to pause it),
// and the same schedules as an agenda. DBOS remains authoritative for schedule execution.
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { DateTime } from 'luxon';
import { CalendarClock, Pause, Plus, Repeat, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAgentChannels } from './Channels';
import { api, type Agent, type Harness } from './api';
import { keepOpenForMiniEditor, type SlashItem } from '@/components/markdown-mini';
import { cronPhrase, describeCron, withWeekdays } from '@/lib/cron-human';
import { nextRuns, zoneLabel, type Schedule } from '@/lib/schedules';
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

/**
 * The «/» menu of a schedule's message: the agent's skills, as the chat's (slash-commands.tsx), each
 * leaving «/skill:<name> » (the harness tells the agent that prefix applies the skill). Its skills come
 * from the mount when given, else from the list of agents.
 */
function useSlashCommands(agentId: number, given?: Harness['skills']): SlashItem[] {
	const [fetched, setFetched] = useState<Harness['skills']>([]);
	useEffect(() => {
		if (given) return;
		let alive = true;
		api<{ agents: Agent[] }>('/agents').then(
			(r) => alive && setFetched(r.agents.find((a) => a.id === agentId)?.harness?.skills ?? []),
			() => {},
		);
		return () => {
			alive = false;
		};
	}, [agentId, given]);
	const skills = given ?? fetched;
	return useMemo(
		() =>
			skills.map((s) => ({
				id: `skill:${s.name}`,
				label: `/skill:${s.name}`,
				description: s.description,
				insert: `/skill:${s.name} `,
			})),
		[skills],
	);
}

/** Owner-only content; DBOS remains authoritative for schedule execution. */
export function AgentSchedules({ agentId, skills }: { agentId: number; skills?: Harness['skills'] }) {
	const { v, error, call } = useAgentChannels(agentId);
	const commands = useSlashCommands(agentId, skills);
	const [creating, setCreating] = useState(false);
	const [tab, setTab] = useState('horarios');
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
	schedules,
	timezone,
	toggle,
	remove,
	edit,
	setDays,
	commands,
}: {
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
								{h.time && h.label && <span className="text-2xs text-muted-foreground">{h.label}</span>}
								<span className="schedule-tile-label">{s.message}</span>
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
								<Switch
									checked={!paused}
									disabled={busy === s.name}
									aria-label={`${paused ? 'Reanudar' : 'Pausar'}: ${s.message}`}
									onCheckedChange={() => void run(s, toggle)}
								/>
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
												Eliminar
											</Button>
											<Button
												type="button"
												variant="outline"
												disabled={busy === selected.name}
												onClick={() => void run(selected, toggle)}
											>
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
