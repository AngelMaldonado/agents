// Apps: a gallery of the apps an agent can use (its logo, its name, connected or not), «Conectadas»
// first and the rest by category. The data is the server's catalog (GET /api/agents/:id/apps).
import { useEffect, useRef, useState } from 'react';
import { Check, CircleCheck, CircleDashed, Lock, Plus, Search, Settings2 } from 'lucide-react';
import { api, type Agent } from '@/api';
import type { AppEntry, AppsResponse } from '../../../shared/apps';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { IconButton } from '@/components/actions';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import '@/sections.css';

export type AppTile = AppEntry & { harness?: boolean };

const GENERIC = '/api/apps/logos/generic';

/** The agent's gallery: the server's catalog plus its harness' own MCP servers (they come with it). */
export function useAgentApps(agent: Agent) {
	const [data, setData] = useState<AppsResponse | null>(null),
		[error, setError] = useState(''),
		[version, setVersion] = useState(0);
	useEffect(() => {
		let alive = true;
		setError('');
		api<AppsResponse>(`/agents/${agent.id}/apps`).then(
			(r) => alive && setData(r),
			(e: Error) => alive && setError(e.message),
		);
		return () => {
			alive = false;
		};
	}, [agent.id, version]);
	const names = new Set(data?.apps.map((a) => a.name.toLowerCase()));
	const harness: AppTile[] = (agent.harness?.mcp ?? [])
		.filter((s) => !names.has(s.name.toLowerCase()))
		.map((s) => ({
			slug: `harness-${s.name}`,
			name: s.name,
			category: 'otras',
			logoUrl: s.transport === 'http' && s.url ? `/api/apps/icon?url=${encodeURIComponent(s.url)}` : GENERIC,
			kind: 'mcp',
			connected: true,
			custom: true,
			harness: true,
		}));
	return {
		categories: data?.categories ?? [],
		apps: data ? [...data.apps, ...harness] : null,
		/** The MCP servers it holds an OAuth sign-in for, by name. */
		signedIn: new Set(data?.signedIn ?? []),
		/** Its owner may define internal services (an admin's «dev» flag). */
		dev: !!data?.dev,
		error,
		reload: () => setVersion((v) => v + 1),
	};
}

function Logo({ url }: { url: string }) {
	const [broken, setBroken] = useState(false);
	return (
		<span className="app-logo" aria-hidden="true">
			<img src={broken ? GENERIC : url} alt="" loading="lazy" onError={() => setBroken(true)} />
		</span>
	);
}

/** A little more than the switch's slide (150 ms), so it ends before its tile moves. */
const SLIDE_MS = 250;

export function AppGallery({
	agent,
	categories,
	apps,
	busy,
	oauth,
	signedIn = () => false,
	onGrant,
	onLogin,
	onAddMcp,
	onEdit,
}: {
	agent: Agent;
	categories: { slug: string; name: string }[];
	apps: AppTile[];
	busy: boolean;
	/** Whether the person's MCP server with this id signs in with OAuth (the agent's browser). */
	oauth: (app: AppTile) => boolean;
	/** Its OAuth sign-in is held (the agent's computer has its tokens). */
	signedIn?: (app: AppTile) => boolean;
	/** Grants or takes away the access behind it; true when the server took it. */
	onGrant: (app: AppTile, on: boolean) => Promise<boolean>;
	onLogin: (app: AppTile) => void;
	onAddMcp: (app: AppTile) => void;
	/** A connected access' gear: its edit dialog (MCP server, API key or site login). */
	onEdit: (app: AppTile) => void;
}) {
	const [query, setQuery] = useState(''),
		[filter, setFilter] = useState('all');
	// A toggled tile: its switch shows the new value at once (`shown`, until the gallery has it) and the tile
	// keeps its place (`kept`) until the switch has slid and the server answered; then it moves to its group
	// with a short fade (`arrived`). Refused, the switch slides back and the tile never moves. Each tile on its
	// own: toggling one never blocks the others.
	const [shown, setShown] = useState<Record<string, boolean>>({}),
		[kept, setKept] = useState<Record<string, boolean>>({}),
		[arrived, setArrived] = useState<Record<string, boolean>>({});
	const without = (slug: string) => (r: Record<string, boolean>) => {
		const { [slug]: _gone, ...rest } = r;
		return rest;
	};
	useEffect(() => {
		setShown((r) => {
			const left = Object.fromEntries(
				Object.entries(r).filter(([slug, on]) => apps.find((a) => a.slug === slug)?.connected !== on),
			);
			return Object.keys(left).length === Object.keys(r).length ? r : left;
		});
	}, [apps]);
	const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
	useEffect(() => () => timers.current.forEach(clearTimeout), []);
	const toggle = async (a: AppTile, on: boolean) => {
		const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
		setShown((r) => ({ ...r, [a.slug]: on }));
		setKept((r) => ({ ...r, [a.slug]: a.connected }));
		// The switch's thumb slides in 150 ms (shadcn's transition-transform): a little more, then it moves.
		const [ok] = await Promise.all([onGrant(a, on), new Promise((done) => setTimeout(done, still ? 0 : SLIDE_MS))]);
		if (!ok) setShown(without(a.slug));
		else if (!still) {
			setArrived((r) => ({ ...r, [a.slug]: on }));
			timers.current.push(setTimeout(() => setArrived(without(a.slug)), 1500));
		}
		setKept(without(a.slug));
	};
	// Where a tile is: where it was while its switch slides, then where its switch says (until the
	// gallery, reloading, has it too).
	const placed = (a: AppTile) => kept[a.slug] ?? shown[a.slug] ?? a.connected;
	const q = query.trim().toLowerCase();
	// The search and a filter (all, connected, or one category) narrow the gallery; its groups stay.
	const visible = apps.filter(
		(a) =>
			(!q || a.name.toLowerCase().includes(q)) &&
			(filter === 'all' || (filter === 'connected' ? placed(a) : a.category === filter)),
	);
	const groups = [
		{ slug: 'conectadas', name: 'Conectadas', apps: visible.filter((a) => placed(a)) },
		...categories.map((c) => ({ ...c, apps: visible.filter((a) => !placed(a) && a.category === c.slug) })),
	].filter((g) => g.apps.length);
	const filters = [
		{ slug: 'all', name: 'Todas', count: apps.length },
		{ slug: 'connected', name: 'Conectadas', count: apps.filter((a) => a.connected).length },
		...categories.map((c) => ({ ...c, count: apps.filter((a) => a.category === c.slug).length })),
	].filter((f) => f.count || f.slug === filter);
	return (
		<div className="grid min-w-0 gap-6">
			<div className="grid min-w-0 gap-3">
				<label className="artifacts-search">
					<Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<Input
						type="search"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Buscar apps"
						aria-label="Buscar apps por nombre"
					/>
				</label>
				<div className="artifact-chips" role="group" aria-label="Filtrar apps">
					{filters.map((f) => (
						<Button
							key={f.slug}
							type="button"
							size="sm"
							variant={filter === f.slug ? 'default' : 'outline'}
							aria-pressed={filter === f.slug}
							className="artifact-chip"
							onClick={() => setFilter(f.slug)}
						>
							{filter === f.slug && <Check aria-hidden="true" />}
							{f.name}
							<span className="artifact-chip-count">{f.count}</span>
						</Button>
					))}
				</div>
			</div>
			{!groups.length && <p className="muted small">Ninguna app coincide.</p>}
			{groups.map((g) => (
				<section key={g.slug} className="grid min-w-0 gap-2" aria-labelledby={`apps-${g.slug}`}>
					<h3 id={`apps-${g.slug}`} className="!m-0 text-xs font-medium text-muted-foreground">
						{g.name} <span className="tabular-nums">· {g.apps.length}</span>
					</h3>
					<ul className="app-gallery">
						{g.apps.map((a) => (
							<AppCard
								key={a.slug}
								// Its switch, status and look follow the toggle at once; its place, `placed`.
								app={a.slug in shown ? { ...a, connected: shown[a.slug] } : a}
								agent={agent}
								busy={busy}
								pending={a.slug in kept}
								// It just moved here: it fades in.
								arrived={a.slug in arrived && !(a.slug in kept)}
								oauth={oauth(a)}
								signedIn={signedIn(a)}
								onGrant={(app, on) => void toggle(app, on)}
								onLogin={onLogin}
								onAddMcp={onAddMcp}
								onEdit={onEdit}
							/>
						))}
					</ul>
				</section>
			))}
		</div>
	);
}

function AppCard({
	app: a,
	agent,
	busy,
	pending,
	arrived,
	oauth,
	signedIn,
	onGrant,
	onLogin,
	onAddMcp,
	onEdit,
}: {
	app: AppTile;
	agent: Agent;
	busy: boolean;
	/** Its toggle is on its way: only its own switch waits. */
	pending: boolean;
	arrived: boolean;
	oauth: boolean;
	signedIn: boolean;
	onGrant: (app: AppTile, on: boolean) => void;
	onLogin: (app: AppTile) => void;
	onAddMcp: (app: AppTile) => void;
	onEdit: (app: AppTile) => void;
}) {
	const session = a.connected && oauth && signedIn;
	// Comes with the agent (its harness' MCP servers and CLIs): nothing to switch.
	const fixed = a.harness || a.kind === 'cli';
	const grantable = !fixed && a.accessId !== undefined;
	// Connected through one of the person's accesses: its gear edits it (as a schedule tile's).
	const editable = grantable && a.connected;
	return (
		<li className={cn('app-tile', !a.connected && 'is-off', editable && 'has-gear', arrived && 'is-arrived')}>
			{editable && (
				<IconButton
					icon={Settings2}
					label={`Configurar ${a.name}`}
					className="schedule-tile-gear"
					disabled={busy}
					onClick={(e) => {
						e.stopPropagation();
						onEdit(a);
					}}
				/>
			)}
			<div className="flex min-w-0 items-center gap-3">
				<Logo url={a.logoUrl} />
				<div className="grid min-w-0 flex-1">
					{/* Beside its switch and gear a tile is narrow: a long name takes two lines before it is cut. */}
					<span className="line-clamp-2 text-sm leading-snug font-medium break-words" title={a.name}>
						{a.name}
					</span>
					<span
						className={cn('flex items-center gap-1 text-2xs', a.connected ? 'text-success' : 'text-muted-foreground')}
					>
						{a.connected ? (
							<CircleCheck className="size-3" aria-hidden="true" />
						) : (
							<CircleDashed className="size-3" aria-hidden="true" />
						)}
						{session
							? 'Sesión iniciada'
							: a.connected
								? 'Conectada'
								: a.accessId !== undefined
									? 'No conectada'
									: 'Sin configurar'}
					</span>
				</div>
				{grantable && (
					<Switch
						checked={a.connected}
						disabled={pending}
						aria-label={`${a.name} para este agente`}
						onCheckedChange={(on) => onGrant(a, on)}
					/>
				)}
				{fixed && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Viene con el agente" />}
				{!fixed &&
					a.accessId === undefined &&
					(a.kind === 'mcp' ? (
						<IconButton icon={Plus} label={`Agregar ${a.name}`} disabled={busy} onClick={() => onAddMcp(a)} />
					) : (
						// An API key or a site login: they live in Bóveda.
						<Tooltip>
							<TooltipTrigger asChild>
								<Button asChild size="icon-sm" variant="ghost">
									<a href={`#/agent/${agent.id}/boveda`} aria-label={`Agregar ${a.name} en Bóveda`}>
										<Plus aria-hidden="true" />
									</a>
								</Button>
							</TooltipTrigger>
							<TooltipContent side="top">Agregar en Bóveda</TooltipContent>
						</Tooltip>
					))}
			</div>
			{a.connected && oauth && (
				// Signed in: only a quiet way to sign in again (another account, or an expired session).
				<Button
					size="sm"
					variant={session ? 'ghost' : 'outline'}
					className={cn('self-end', session && 'text-muted-foreground')}
					disabled={busy}
					onClick={() => onLogin(a)}
				>
					{session ? 'Volver a iniciar sesión' : 'Iniciar sesión'}
				</Button>
			)}
		</li>
	);
}
