// An agent's Apps (its MCP servers) and Bóveda (site logins and API Keys), owner only. Its
// command-line tools are listed in Ajustes → Avanzado → Harness. Apps connects a new MCP server from its
// header («Conectar MCP», a dialog, as Nod); editing or testing a saved one is in Configuración → Accesos.
// Accesses are the person's (#24): site logins, MCP servers and API Keys, each granted to the agent
// with a switch, or added from here and granted to this agent alone. The harness' own MCP servers
// are asked for by the agent in the chat and approved there by the owner; what the migration could not move (conflicts) is resolved here.
import { useEffect, useState } from 'react';
import {
	api,
	ago,
	isLive,
	type AccessKey,
	type AccessMcp,
	type AccessView,
	type Agent,
	type Credential,
	type Task,
} from './api';
import { onTask } from './live';
import { Button } from '@/components/ui/button';
import { DeleteButton } from '@/components/actions';
import { KeyDialog, KeysSection, McpServerDialog, useAccess } from './Access';
import { Vault, VaultDialog } from './Settings';
import { Network, Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { AppGallery, useAgentApps, type AppTile } from '@/components/app-gallery';
import { ComputerLoginDialog } from '@/components/computer-login-dialog';
import { ConnectOtherDialog } from '@/components/connect-other-dialog';
import { InternalServiceDialog, type InternalService } from '@/components/internal-service-dialog';

type Secret = { name: string; updated_at: number };
type AgentAccess = AccessView & { conflicts: Secret[] };

/** Apps: the MCP servers the agent may call (the person's, granted to it, and its harness'). */
export function AgentApps({ agent, onBrowser }: { agent: Agent; onBrowser: () => void }) {
	const access = useAccess();
	const [error, setError] = useState(''),
		// An MCP server's sign-in: the browser run it started, shown in the computer's wide modal.
		[signingIn, setSigningIn] = useState<{ task: Task; server: string } | null>(null),
		// «Conectar MCP» (empty) or an app's «Agregar» (its name and URL): the MCP server dialog.
		[connecting, setConnecting] = useState<{ name: string; url?: string } | null>(null),
		// «Otra herramienta»: what is not in the catalog, asked of the agent (M6).
		[other, setOther] = useState(false),
		// «Servicio interno» (076, dev only): a new one (null) or a tile's gear.
		[internal, setInternal] = useState<{ editing: InternalService | null } | null>(null),
		// A connected app's gear: the edit dialog of the access behind it.
		[editing, setEditing] = useState<
			| { kind: 'mcp'; mcp: AccessMcp }
			| { kind: 'key'; key: AccessKey }
			| { kind: 'site'; credentials: Credential[]; site: Credential }
			| null
		>(null);
	const mcp = agent.harness?.mcp ?? [];
	const gallery = useAgentApps(agent);
	// The person's access behind an app (MCP server, API key or site login), granted to this agent or
	// taken away; the grants endpoints take the whole list of agents. True when the server took it (the
	// tile then moves to its group); each tile on its own, so toggles never wait for one another.
	const grant = async (a: AppTile, on: boolean) => {
		const id = a.accessId;
		if (id === undefined) return false;
		setError('');
		try {
			if (a.kind === 'internal') {
				const { services } = await api<{ services: InternalService[] }>('/internal-services');
				const holders = services.find((s) => s.id === id)?.agents;
				if (!holders) throw new Error('No se encontró ese servicio; recarga la página.');
				const agents = on ? [...new Set([...holders, agent.id])] : holders.filter((x) => x !== agent.id);
				await api(`/internal-services/${id}/grants`, { method: 'PUT', body: { agents } });
				gallery.reload();
				return true;
			}
			const base = a.kind === 'mcp' ? `/access/mcp/${id}` : a.kind === 'key' ? `/access/keys/${id}` : `/vault/${id}`;
			const holders =
				a.kind === 'site'
					? (await api<{ credentials: Credential[] }>('/vault')).credentials.find((c) => c.id === id)?.agents
					: (a.kind === 'mcp' ? access.view?.mcp : access.view?.keys)?.find((x) => x.id === id)?.agents;
			if (!holders) throw new Error('No se encontró ese acceso; recarga la página.');
			const agents = on ? [...new Set([...holders, agent.id])] : holders.filter((x) => x !== agent.id);
			// A key or MCP server changes the access view, which reloads the gallery (below).
			if (a.kind !== 'site')
				return await access.act(() => api<AccessView>(`${base}/grants`, { method: 'PUT', body: { agents } }));
			await api(`${base}/grants`, { method: 'PUT', body: { agents } });
			gallery.reload();
			return true;
		} catch (e) {
			setError((e as Error).message);
			return false;
		}
	};
	useEffect(() => {
		if (access.view) gallery.reload();
	}, [access.view]);
	const edit = async (a: AppTile) => {
		setError('');
		const id = a.accessId;
		const mcp = a.kind === 'mcp' ? access.view?.mcp.find((m) => m.id === id) : undefined;
		const key = a.kind === 'key' ? access.view?.keys.find((k) => k.id === id) : undefined;
		if (mcp) return setEditing({ kind: 'mcp', mcp });
		if (key) return setEditing({ kind: 'key', key });
		if (a.kind === 'internal')
			try {
				const { services } = await api<{ services: InternalService[] }>('/internal-services');
				const service = services.find((s) => s.id === id);
				if (service) return setInternal({ editing: service });
			} catch (e) {
				return setError((e as Error).message);
			}
		if (a.kind === 'site')
			try {
				const { credentials } = await api<{ credentials: Credential[] }>('/vault');
				const site = credentials.find((c) => c.id === id);
				if (site) return setEditing({ kind: 'site', credentials, site });
			} catch (e) {
				return setError((e as Error).message);
			}
		setError('No se encontró ese acceso; recarga la página.');
	};
	// The agent's run as it goes (its page's copy, then the live updates): a sign-in left on reopens.
	const [running, setRunning] = useState(agent.task);
	useEffect(() => setRunning(agent.task), [agent.task]);
	useEffect(() => onTask((t) => t.agent_id === agent.id && setRunning(t)), [agent.id]);
	const mcpOf = (a: AppTile) => (a.kind === 'mcp' ? access.view?.mcp.find((m) => m.id === a.accessId) : undefined);
	// It starts a browser run that goes to the server's sign-in; the person signs in in the modal.
	const login = async (server: string) => {
		setError('');
		// That server's sign-in still on (its prompt, as the server words it): the same run, reopened. Any
		// other run on the computer can't sign it in (only a sign-in run starts its OAuth), so the server's
		// answer stands.
		if (
			running &&
			isLive(running) &&
			running.kind === 'browser' &&
			running.prompt === `Iniciar sesión en el servidor MCP «${server}».`
		)
			return setSigningIn({ task: running, server });
		try {
			const { task } = await api<{ task: Task }>(`/agents/${agent.id}/mcp/${encodeURIComponent(server)}/login`, {
				method: 'POST',
			});
			setSigningIn({ task, server });
			onBrowser();
		} catch (e) {
			setError((e as Error).message);
		}
	};
	return (
		<div className="min-w-0">
			<header className="mb-4 flex min-w-0 items-center justify-between gap-3">
				<h2 className="!m-0 text-lg font-semibold">Apps</h2>
				<div className="flex shrink-0 flex-wrap justify-end gap-2">
					{gallery.dev && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="rounded-full"
							onClick={() => setInternal({ editing: null })}
						>
							<Network aria-hidden="true" />
							Servicio interno
						</Button>
					)}
					<Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => setOther(true)}>
						<Sparkles aria-hidden="true" />
						Otra herramienta
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="rounded-full"
						onClick={() => setConnecting({ name: '' })}
					>
						<Plus aria-hidden="true" />
						Conectar MCP
					</Button>
				</div>
			</header>
			<ConnectOtherDialog agent={agent} open={other} onOpenChange={setOther} />
			<InternalServiceDialog
				agent={agent}
				open={!!internal}
				onOpenChange={(open) => !open && setInternal(null)}
				editing={internal?.editing ?? null}
				onSaved={(message) => {
					gallery.reload();
					toast.success(message);
				}}
			/>
			{(error || access.error || gallery.error) && (
				<p role="alert" className="error mb-4">
					{error || access.error || gallery.error}
				</p>
			)}
			{signingIn && (
				<ComputerLoginDialog
					agentId={agent.id}
					task={signingIn.task}
					current={running}
					server={signingIn.server}
					// Back in Apps: the tile shows how the sign-in went.
					onClose={() => {
						setSigningIn(null);
						gallery.reload();
						onBrowser();
					}}
				/>
			)}
			{gallery.apps ? (
				<AppGallery
					agent={agent}
					categories={gallery.categories}
					apps={gallery.apps}
					busy={access.busy}
					oauth={(a) => (a.harness ? !!mcp.find((s) => s.name === a.name)?.oauth : !!mcpOf(a)?.oauth)}
					signedIn={(a) => gallery.signedIn.has(a.harness ? a.name : (mcpOf(a)?.name ?? ''))}
					onGrant={grant}
					onLogin={(a) => void login(a.harness ? a.name : (mcpOf(a)?.name ?? a.slug))}
					onAddMcp={(a) => setConnecting({ name: a.slug, url: a.mcpUrl })}
					onEdit={(a) => void edit(a)}
				/>
			) : (
				!gallery.error && (
					<p role="status" className="muted small">
						Cargando apps…
					</p>
				)
			)}
			<McpServerDialog
				open={!!connecting}
				onOpenChange={(open) => !open && setConnecting(null)}
				access={access}
				scope={agent}
				initial={connecting}
				title="Conectar un servidor MCP"
				submitLabel="Conectar"
				// The access view changes with it, which reloads the gallery: it shows as connected.
				onSaved={(name) => toast.success(`«${name}» conectado a ${agent.name}.`)}
			/>
			<McpServerDialog
				open={editing?.kind === 'mcp'}
				onOpenChange={(open) => !open && setEditing(null)}
				access={access}
				scope={agent}
				editing={editing?.kind === 'mcp' ? editing.mcp : null}
				onSaved={(name) => toast.success(`«${name}» guardado.`)}
			/>
			<KeyDialog
				open={editing?.kind === 'key'}
				onOpenChange={(open) => !open && setEditing(null)}
				access={access}
				scope={agent}
				editing={editing?.kind === 'key' ? editing.key : null}
				onSaved={(name) => toast.success(`«${name}» guardada.`)}
			/>
			<VaultDialog
				open={editing?.kind === 'site'}
				onOpenChange={(open) => !open && setEditing(null)}
				scope={agent}
				names={editing?.kind === 'site' ? editing.credentials.map((c) => c.name) : []}
				initial={editing?.kind === 'site' ? { name: editing.site.name, loginUrl: editing.site.login_url } : null}
				// A site login is not in the access view: the gallery reloads itself.
				onSaved={() => {
					setEditing(null);
					gallery.reload();
					toast.success('Acceso guardado.');
				}}
			/>
		</div>
	);
}

/** Bóveda: the site logins and API Keys the agent may use, inherited from the person or added for it. */
export function AgentVault({ agent }: { agent: Agent }) {
	const access = useAccess();
	const [own, setOwn] = useState<AgentAccess | null>(null);
	const [error, setError] = useState(''),
		[busy, setBusy] = useState(false);
	const mcp = agent.harness?.mcp ?? [];
	const load = () => api<AgentAccess>(`/agents/${agent.id}/access`).then(setOwn, (e: Error) => setError(e.message));
	useEffect(() => {
		void load();
	}, [agent.id, access.view]);
	const call = async (fn: () => Promise<unknown>) => {
		setBusy(true);
		setError('');
		try {
			await fn();
			await load();
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	// Variables the approved MCP servers need (${NAME} in their headers or environment).
	const used = new Set(
		mcp.flatMap((s) =>
			[...s.headers, ...s.env].flatMap((p) => [...p.value.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)].map((m) => m[1])),
		),
	);
	const keys = access.view?.keys ?? [];
	const missing = [...used].filter(
		(n) => !keys.some((k) => k.name === n && k.agents.includes(agent.id)) && !own?.conflicts.some((s) => s.name === n),
	);
	return (
		<div className="min-w-0">
			{(error || access.error) && (
				<p role="alert" className="error mb-4">
					{error || access.error}
				</p>
			)}
			<Vault agents={[]} scope={agent} />
			<KeysSection agents={[]} access={access} scope={agent}>
				{own?.conflicts.length ? (
					<div className="mt-4 grid gap-2 rounded-md border border-warning/40 p-3">
						<h3 className="!m-0 text-sm">Por resolver</h3>
						<p className="muted small">
							Al pasar las credenciales de cada agente a tus API Keys, estas tenían otro valor en otro de tus agentes.
							Este agente sigue usando el suyo hasta que decidas cuál queda como tuyo (el elegido se concede a los
							agentes que la tenían).
						</p>
						<ul className="grid gap-1 text-sm">
							{own.conflicts.map((s) => (
								<li key={s.name} className="row wrap items-center gap-3">
									<code>{s.name}</code>
									<span className="muted small">actualizada {ago(s.updated_at)}</span>
									<Button
										size="sm"
										variant="outline"
										disabled={busy}
										onClick={() =>
											confirm(
												`¿Quedarte con el ${s.name} de este agente como tuyo? Los demás agentes que la tenían usarán este valor.`,
											) && void call(() => api(`/agents/${agent.id}/secrets/${s.name}/resolve`, { method: 'POST' }))
										}
									>
										Quedarme con éste
									</Button>
									<DeleteButton
										disabled={busy}
										onClick={() =>
											confirm(`¿Borrar el ${s.name} de este agente?`) &&
											void call(() => api(`/agents/${agent.id}/secrets/${s.name}`, { method: 'DELETE' }))
										}
									/>
								</li>
							))}
						</ul>
					</div>
				) : null}
				{missing.map((n) => (
					<p key={n} className="error small mt-2">
						Falta {n}: la usa un servidor MCP aprobado. Activa o agrega una API Key con ese nombre.
					</p>
				))}
			</KeysSection>
		</div>
	);
}
