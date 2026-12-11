// Trabajos: the agent's trabajos as a table, paged by the server (GET /agents/:id/conversations with `limit`:
// sort, filters and search go to the server; a keyset cursor brings the next page as the end comes into view).
// Every 5 s, and when one of its runs ends, `since` brings what changed: loaded rows are patched in place and new
// ones prepended, never the whole list again. A row opens its trabajo (#/agent/:id/job/:jobId).
import { useCallback, useEffect, useRef, useState } from 'react';
import {
	ArrowDown,
	ArrowUp,
	ArrowUpDown,
	BookMarked,
	Bot,
	BriefcaseBusiness,
	CalendarClock,
	Circle,
	CircleCheck,
	CircleSlash,
	Contact,
	Globe,
	LoaderCircle,
	MessageCircle,
	MessageSquare,
	Search,
	SlidersHorizontal,
	User,
	UserRound,
	Webhook,
	type LucideIcon,
} from 'lucide-react';
import { api, ago, isLive, type Conversation } from '@/api';
import type { JobRequester, JobSort, JobState, JobsPage } from '../../../shared/jobs';
import { onTask } from '@/live';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import '@/sections.css';

type Job = Conversation & { requester?: JobRequester | null };
type Kind = JobRequester['kind'];
const PAGE = 40;

const STATES: Record<JobState, { label: string; icon: LucideIcon; spin?: boolean; tone: string }> = {
	live: { label: 'Trabajando', icon: LoaderCircle, spin: true, tone: 'text-primary' },
	open: { label: 'Abierto', icon: Circle, tone: 'text-muted-foreground' },
	done: { label: 'Terminado', icon: CircleCheck, tone: 'text-success' },
	closed: { label: 'Cerrado', icon: CircleSlash, tone: 'text-muted-foreground' },
};
// The origins the server knows (its codes); '' is none (the Principal's, or before 042).
const ORIGINS: Record<string, { label: string; icon: LucideIcon }> = {
	web: { label: 'Chat', icon: MessageSquare },
	whatsapp: { label: 'WhatsApp', icon: MessageCircle },
	cron: { label: 'Horario', icon: CalendarClock },
	hook: { label: 'Webhook', icon: Webhook },
};
const KINDS: Record<Kind, { label: string; icon: LucideIcon }> = {
	owner: { label: 'Tú', icon: User },
	person: { label: 'Personas', icon: UserRound },
	contact: { label: 'Contactos', icon: Contact },
	schedule: { label: 'Horarios', icon: CalendarClock },
	webhook: { label: 'Webhooks', icon: Webhook },
	agent: { label: 'El agente', icon: Bot },
};
const originOf = (c: Job) => ORIGINS[c.origin ?? ''] ?? { label: c.origin ? c.origin : 'Otro', icon: Globe };
const stateOf = (c: Job): JobState => (c.live ? 'live' : (c.status ?? 'open'));

/** «45 min», «3 h 10 min», «2 d 4 h». */
function duration(ms: number) {
	const m = Math.max(0, Math.round(ms / 60000));
	if (m < 60) return `${m} min`;
	const h = Math.floor(m / 60);
	if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
	return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}
const startText = (ms: number) =>
	new Date(ms).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// `sort`: the server's key for the column (duration is not one: it is not sortable).
const COLUMNS: { label: string; sort?: JobSort; className?: string }[] = [
	{ label: '#', sort: 'id', className: 'w-16' },
	{ label: 'Título', sort: 'title' },
	{ label: 'Estado', sort: 'state' },
	{ label: 'Origen', sort: 'origin' },
	{ label: 'Quién lo pidió', sort: 'requester' },
	{ label: 'Aprendió' },
	{ label: 'Inicio', sort: 'started' },
	{ label: 'Duración' },
	{ label: 'Última actividad', sort: 'lastActivity' },
];
// Text columns sort A→Z first; numbers and dates, newest or largest first.
const TEXT_SORTS: JobSort[] = ['title', 'origin', 'requester'];

/** Mounted by the agent's page for «Trabajos». */
export function AgentJobsTable({ agentId }: { agentId: number }) {
	const [rows, setRows] = useState<Job[] | null>(null),
		[total, setTotal] = useState(0),
		[next, setNext] = useState<string | null>(null),
		[error, setError] = useState(''),
		[moreError, setMoreError] = useState(''),
		[loading, setLoading] = useState(false),
		[version, setVersion] = useState(0),
		[query, setQuery] = useState(''),
		[term, setTerm] = useState(''),
		[states, setStates] = useState<JobState[]>([]),
		[origins, setOrigins] = useState<string[]>([]),
		[kinds, setKinds] = useState<Kind[]>([]),
		[sort, setSort] = useState<{ key: JobSort; desc: boolean }>({ key: 'lastActivity', desc: true }),
		[now, setNow] = useState(() => Date.now()),
		// Whether the agent has any trabajo at all (not: none match), from the first unfiltered answer.
		[none, setNone] = useState(false);
	// The search goes to the server ~250 ms after typing stops.
	useEffect(() => {
		const t = setTimeout(() => setTerm(query.trim()), 250);
		return () => clearTimeout(t);
	}, [query]);

	const filtering = !!term || states.length > 0 || origins.length > 0 || kinds.length > 0;
	const params = useCallback(
		(extra: Record<string, string>) => {
			const p = new URLSearchParams({
				sort: sort.key,
				dir: sort.desc ? 'desc' : 'asc',
				...(term ? { q: term } : {}),
				...(states.length ? { state: states.join(',') } : {}),
				...(origins.length ? { origin: origins.join(',') } : {}),
				...(kinds.length ? { requester: kinds.join(',') } : {}),
				...extra,
			});
			return `/agents/${agentId}/conversations?${p}`;
		},
		[agentId, sort, term, states, origins, kinds],
	);
	// A new sort, filter or search starts over; anything still on its way for the old one is dropped.
	const generation = useRef(0);
	const at = useRef<string | null>(null);
	useEffect(() => {
		let alive = true;
		const gen = ++generation.current;
		setError('');
		setMoreError('');
		setLoading(false);
		setRows(null);
		at.current = null;
		api<JobsPage<Job>>(params({ limit: String(PAGE) })).then(
			(r) => {
				if (!alive || gen !== generation.current) return;
				setRows(r.items);
				setTotal(r.total);
				setNext(r.next);
				at.current = r.at;
				setNow(Date.now());
				if (!filtering) setNone(r.total === 0);
			},
			(e: Error) => alive && setError(e.message),
		);
		return () => {
			alive = false;
		};
	}, [params, version]);

	const more = async () => {
		if (next === null || loading || moreError) return;
		const gen = generation.current;
		setLoading(true);
		try {
			const r = await api<JobsPage<Job>>(params({ limit: String(PAGE), cursor: next }));
			if (gen !== generation.current) return;
			setRows((old) => {
				const seen = new Set((old ?? []).map((c) => c.id));
				return [...(old ?? []), ...r.items.filter((c) => !seen.has(c.id))];
			});
			setTotal(r.total);
			setNext(r.next);
		} catch (e) {
			if (gen === generation.current) setMoreError((e as Error).message);
		} finally {
			if (gen === generation.current) setLoading(false);
		}
	};
	const moreRef = useRef(more);
	moreRef.current = more;
	const sentinel = useRef<HTMLTableRowElement>(null);
	useEffect(() => {
		const el = sentinel.current;
		if (!el || next === null) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) void moreRef.current();
			},
			{ rootMargin: '0px 0px 400px 0px' },
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, [next, rows?.length, moreError]);

	// What changed since the last answer: patch the loaded rows by id, prepend the new ones.
	const refresh = useRef<() => Promise<void>>(async () => {});
	refresh.current = async () => {
		const since = at.current,
			gen = generation.current;
		if (!since) return;
		try {
			const r = await api<JobsPage<Job>>(params({ since }));
			if (gen !== generation.current) return;
			at.current = r.at;
			setTotal(r.total);
			setNow(Date.now());
			if (!r.items.length) return;
			setRows((old) => {
				const list = old ?? [];
				const changed = new Map(r.items.map((c) => [c.id, c]));
				const patched = list.map((c) => changed.get(c.id) ?? c);
				const loaded = new Set(list.map((c) => c.id));
				const added = r.items.filter((c) => !loaded.has(c.id));
				return [...added, ...patched];
			});
			if (!filtering) setNone(false);
		} catch {
			/* the next tick tries again */
		}
	};
	useEffect(() => {
		const timer = setInterval(() => void refresh.current(), 5000);
		const off = onTask((t) => {
			if (t.agent_id === agentId && !isLive(t)) void refresh.current();
		});
		return () => {
			clearInterval(timer);
			off();
		};
	}, [agentId]);

	const end = (c: Job) => (c.status === 'done' || c.status === 'closed' ? (c.closed_at ?? now) : now);
	const filters = states.length + origins.length + kinds.length;
	const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
	const open = (c: Job) => {
		location.hash = `#/agent/${agentId}/job/${c.id}`;
	};

	if (error && !rows)
		return (
			<p role="alert" className="error">
				{error}{' '}
				<Button variant="outline" size="sm" onClick={() => setVersion((v) => v + 1)}>
					Reintentar
				</Button>
			</p>
		);
	if (none && !filtering)
		return (
			<div className="artifacts-empty">
				<BriefcaseBusiness className="artifacts-empty-icon" aria-hidden="true" />
				<p className="font-semibold">Aún no hay trabajos</p>
				<p className="text-muted-foreground">Cuando el agente empiece uno, aparece aquí.</p>
			</div>
		);
	return (
		<section className="jobs-page" aria-label="Trabajos">
			<div className="artifacts-bar">
				<label className="artifacts-search">
					<Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<Input
						type="search"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Buscar por título, # o quién lo pidió"
						aria-label="Buscar trabajos"
					/>
				</label>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant={filters ? 'outline' : 'ghost'}
							size="sm"
							aria-label={filters ? `Filtros: ${filters} activos` : 'Filtrar'}
						>
							<SlidersHorizontal aria-hidden="true" />
							{filters ? <span className="tabular-nums">{filters}</span> : null}
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="max-h-[70svh] w-60 overflow-y-auto">
						<DropdownMenuLabel className="text-xs text-muted-foreground">Estado</DropdownMenuLabel>
						{(Object.keys(STATES) as JobState[]).map((s) => {
							const S = STATES[s];
							return (
								<DropdownMenuCheckboxItem
									key={s}
									checked={states.includes(s)}
									onSelect={(e) => e.preventDefault()}
									onCheckedChange={() => setStates((l) => toggle(l, s))}
								>
									<S.icon className={cn('size-3.5', S.tone)} aria-hidden="true" />
									{S.label}
								</DropdownMenuCheckboxItem>
							);
						})}
						<DropdownMenuSeparator />
						<DropdownMenuLabel className="text-xs text-muted-foreground">Origen</DropdownMenuLabel>
						{Object.entries(ORIGINS).map(([id, o]) => (
							<DropdownMenuCheckboxItem
								key={id}
								checked={origins.includes(id)}
								onSelect={(e) => e.preventDefault()}
								onCheckedChange={() => setOrigins((l) => toggle(l, id))}
							>
								<o.icon className="size-3.5" aria-hidden="true" />
								{o.label}
							</DropdownMenuCheckboxItem>
						))}
						<DropdownMenuSeparator />
						<DropdownMenuLabel className="text-xs text-muted-foreground">Quién lo pidió</DropdownMenuLabel>
						{(Object.keys(KINDS) as Kind[]).map((k) => {
							const K = KINDS[k];
							return (
								<DropdownMenuCheckboxItem
									key={k}
									checked={kinds.includes(k)}
									onSelect={(e) => e.preventDefault()}
									onCheckedChange={() => setKinds((l) => toggle(l, k))}
								>
									<K.icon className="size-3.5" aria-hidden="true" />
									{K.label}
								</DropdownMenuCheckboxItem>
							);
						})}
						{filters > 0 && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem
									variant="destructive"
									onSelect={() => {
										setStates([]);
										setOrigins([]);
										setKinds([]);
									}}
								>
									Quitar filtros
								</DropdownMenuItem>
							</>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			<p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
				{rows ? `${total.toLocaleString('es-MX')} ${total === 1 ? 'trabajo' : 'trabajos'}` : ' '}
			</p>
			<div className="jobs-table">
				<Table>
					<TableHeader>
						<TableRow>
							{COLUMNS.map((col) => {
								const key = col.sort,
									on = !!key && sort.key === key;
								return (
									<TableHead
										key={col.label}
										className={col.className}
										aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : key ? 'none' : undefined}
									>
										{key ? (
											<button
												type="button"
												className={cn('jobs-sort', on && 'is-on')}
												onClick={() =>
													setSort(on ? { key, desc: !sort.desc } : { key, desc: !TEXT_SORTS.includes(key) })
												}
											>
												{col.label}
												{on ? (
													sort.desc ? (
														<ArrowDown aria-hidden="true" />
													) : (
														<ArrowUp aria-hidden="true" />
													)
												) : (
													<ArrowUpDown aria-hidden="true" className="opacity-40" />
												)}
											</button>
										) : (
											col.label
										)}
									</TableHead>
								);
							})}
						</TableRow>
					</TableHeader>
					<TableBody>
						{!rows ? (
							<TableRow>
								<TableCell colSpan={COLUMNS.length} className="py-8 text-center text-muted-foreground">
									Cargando trabajos…
								</TableCell>
							</TableRow>
						) : (
							rows.map((c) => {
								const S = STATES[stateOf(c)],
									O = originOf(c),
									R = c.requester ? KINDS[c.requester.kind] : null;
								return (
									<TableRow key={c.id} className="jobs-row" onClick={() => open(c)}>
										<TableCell className="tabular-nums text-muted-foreground">#{c.id}</TableCell>
										<TableCell className="max-w-80">
											{/* The link: keyboard and middle-click open it too. */}
											<a
												href={`#/agent/${agentId}/job/${c.id}`}
												className="block truncate font-medium text-foreground no-underline hover:underline"
												onClick={(e) => e.stopPropagation()}
											>
												{c.title || 'Sin título'}
											</a>
											{c.tasks ? (
												<span className="block truncate text-2xs text-muted-foreground">
													{c.tasks_done ?? 0}/{c.tasks} tareas{c.task_now ? ` · ${c.task_now}` : ''}
												</span>
											) : null}
										</TableCell>
										<TableCell>
											<span className={cn('inline-flex items-center gap-1.5', S.tone)}>
												<S.icon className={cn('size-3.5', S.spin && 'animate-spin')} aria-hidden="true" />
												{S.label}
											</span>
										</TableCell>
										<TableCell>
											<span className="inline-flex items-center gap-1.5">
												<O.icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
												{O.label}
											</span>
										</TableCell>
										<TableCell className="max-w-48">
											<span
												className={cn('flex min-w-0 items-center gap-1.5', !c.requester && 'text-muted-foreground')}
											>
												{R && <R.icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
												<span className="truncate">
													{c.requester ? (c.requester.kind === 'owner' ? 'Tú' : c.requester.name) : '—'}
												</span>
											</span>
										</TableCell>
										<TableCell className="whitespace-nowrap tabular-nums">
											{c.learned ? (
												<a
													href={`#/agent/${agentId}/job/${c.id}/aprendizajes`}
													className="inline-flex items-center gap-1 text-foreground no-underline hover:underline"
													title="Notas y procedimientos que salieron de este trabajo"
													onClick={(e) => e.stopPropagation()}
												>
													<BookMarked className="size-3.5 text-muted-foreground" aria-hidden="true" />
													{c.learned}
												</a>
											) : (
												<span className="text-muted-foreground">—</span>
											)}
										</TableCell>
										<TableCell className="whitespace-nowrap">{startText(c.started_at)}</TableCell>
										<TableCell className="whitespace-nowrap tabular-nums">{duration(end(c) - c.started_at)}</TableCell>
										<TableCell className="whitespace-nowrap text-muted-foreground">
											{ago(c.last_at ?? c.started_at)}
										</TableCell>
									</TableRow>
								);
							})
						)}
						{rows && !rows.length && (
							<TableRow>
								<TableCell colSpan={COLUMNS.length} className="py-8 text-center text-muted-foreground">
									Ningún trabajo coincide.
								</TableCell>
							</TableRow>
						)}
						{rows && next !== null && (
							<TableRow ref={sentinel} className="hover:bg-transparent">
								<TableCell colSpan={COLUMNS.length}>
									<div className="list-more" role="status">
										{moreError ? (
											<>
												<span className="error">{moreError}</span>
												<Button variant="outline" size="sm" onClick={() => setMoreError('')}>
													Reintentar
												</Button>
											</>
										) : (
											<span className="muted small">Cargando más…</span>
										)}
									</div>
								</TableCell>
							</TableRow>
						)}
						{rows && next === null && rows.length > PAGE && (
							<TableRow className="hover:bg-transparent">
								<TableCell colSpan={COLUMNS.length}>
									<p className="list-more muted small">Son todos.</p>
								</TableCell>
							</TableRow>
						)}
					</TableBody>
				</Table>
			</div>
		</section>
	);
}
