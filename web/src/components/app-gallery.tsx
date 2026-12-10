// Apps: a gallery of the apps an agent can use (its logo, its name, connected or not), «Conectadas»
// first and the rest by category. The data is the server's catalog (GET /api/agents/:id/apps).
import { useEffect, useState } from 'react';
import { Check, CircleCheck, CircleDashed, Lock, Plus, Search } from 'lucide-react';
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

export function AppGallery({
	agent,
	categories,
	apps,
	busy,
	oauth,
	onGrant,
	onLogin,
	onAddMcp,
}: {
	agent: Agent;
	categories: { slug: string; name: string }[];
	apps: AppTile[];
	busy: boolean;
	/** Whether the person's MCP server with this id signs in with OAuth (the agent's browser). */
	oauth: (app: AppTile) => boolean;
	onGrant: (app: AppTile, on: boolean) => void;
	onLogin: (app: AppTile) => void;
	onAddMcp: (app: AppTile) => void;
}) {
	const [query, setQuery] = useState(''),
		[filter, setFilter] = useState('all');
	const q = query.trim().toLowerCase();
	// The search and a filter (all, connected, or one category) narrow the gallery; its groups stay.
	const visible = apps.filter(
		(a) =>
			(!q || a.name.toLowerCase().includes(q)) &&
			(filter === 'all' || (filter === 'connected' ? a.connected : a.category === filter)),
	);
	const groups = [
		{ slug: 'conectadas', name: 'Conectadas', apps: visible.filter((a) => a.connected) },
		...categories.map((c) => ({ ...c, apps: visible.filter((a) => !a.connected && a.category === c.slug) })),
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
								app={a}
								agent={agent}
								busy={busy}
								oauth={oauth(a)}
								onGrant={onGrant}
								onLogin={onLogin}
								onAddMcp={onAddMcp}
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
	oauth,
	onGrant,
	onLogin,
	onAddMcp,
}: {
	app: AppTile;
	agent: Agent;
	busy: boolean;
	oauth: boolean;
	onGrant: (app: AppTile, on: boolean) => void;
	onLogin: (app: AppTile) => void;
	onAddMcp: (app: AppTile) => void;
}) {
	// Comes with the agent (its harness' MCP servers and CLIs): nothing to switch.
	const fixed = a.harness || a.kind === 'cli';
	const grantable = !fixed && a.accessId !== undefined;
	return (
		<li className={cn('app-tile', !a.connected && 'is-off')}>
			<div className="flex min-w-0 items-center gap-3">
				<Logo url={a.logoUrl} />
				<div className="grid min-w-0 flex-1">
					<span className="truncate text-sm font-medium">{a.name}</span>
					<span
						className={cn('flex items-center gap-1 text-2xs', a.connected ? 'text-success' : 'text-muted-foreground')}
					>
						{a.connected ? (
							<CircleCheck className="size-3" aria-hidden="true" />
						) : (
							<CircleDashed className="size-3" aria-hidden="true" />
						)}
						{a.connected ? 'Conectada' : a.accessId !== undefined ? 'No conectada' : 'Sin configurar'}
					</span>
				</div>
				{grantable && (
					<Switch
						checked={a.connected}
						disabled={busy}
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
				<Button size="sm" variant="outline" className="self-end" disabled={busy} onClick={() => onLogin(a)}>
					Iniciar sesión
				</Button>
			)}
		</li>
	);
}
