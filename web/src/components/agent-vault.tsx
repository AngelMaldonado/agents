// An agent's Bóveda (owner only): the site logins and API Keys granted to it, as a list beside the
// selected item's detail. Values are write-only on the server (vault.ts, accesses.ts): nothing here
// ever reads a username, password or key back; editing writes them again.
import { forwardRef, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { AlertDialog as AlertPrimitive } from 'radix-ui';
import { toast } from 'sonner';
import {
	Check,
	Copy,
	ExternalLink,
	KeyRound,
	LogIn,
	UserPlus,
	type LucideIcon,
	Pencil,
	Plus,
	Search,
	TriangleAlert,
} from 'lucide-react';
import { api, ago, type AccessKey, type AccessView, type Agent, type Credential } from '@/api';
import { APP_CATALOG } from '../../../shared/apps';
import { useAccess } from '@/Access';
import { FormDialog } from '@/components/access-ui';
import { FormActions, IconButton, useSaving } from '@/components/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import '@/vault-channels.css';

type Use = {
	id: number;
	credential_id: number | null;
	agent_id: number;
	at: number | string;
	ok: boolean;
	task_id: number | null;
};
type Conflict = { name: string; updated_at: number };
type Item = { kind: 'site'; id: number; c: Credential } | { kind: 'key'; id: number; k: AccessKey };
const keyOf = (i: Item) => `${i.kind}:${i.id}`;

// ---------- logos: a catalog app's bundled logo, else the site's favicon (the server falls back to a generic one) ----------

const hostOf = (url: string) => {
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return url.replace(/^\*\./, '').toLowerCase();
	}
};
const covers = (domain: string, host: string) =>
	domain.startsWith('*.') ? host.endsWith(domain.slice(1)) : host === domain || host.endsWith(`.${domain}`);
export function logoUrl(host: string) {
	const app = APP_CATALOG.find((a) => a.logo && a.domains.some((d) => covers(d, host)));
	return app ? `/api/apps/logos/${app.slug}` : `/api/apps/icon?url=${encodeURIComponent(`https://${host}`)}`;
}
const itemHost = (i: Item) =>
	i.kind === 'site' ? hostOf(i.c.origin) : (i.k.domains.find((d) => !d.startsWith('*.')) ?? i.k.domains[0] ?? null);

function ItemLogo({ item, large }: { item: Item; large?: boolean }) {
	const host = itemHost(item);
	return (
		<span className={cn('vault-logo', large && 'is-large')} aria-hidden="true">
			{host ? <img src={logoUrl(host.replace(/^\*\./, ''))} alt="" loading="lazy" /> : <KeyRound />}
			{item.kind === 'key' && host && (
				<span className="vault-logo-badge">
					<KeyRound />
				</span>
			)}
		</span>
	);
}

// ---------- confirmation for a destructive action (AlertDialog) ----------

export function ConfirmAction({
	trigger,
	title,
	description,
	action,
	onConfirm,
}: {
	trigger: ReactNode;
	title: string;
	description: ReactNode;
	action: string;
	onConfirm: () => void;
}) {
	return (
		<AlertPrimitive.Root>
			<AlertPrimitive.Trigger asChild>{trigger}</AlertPrimitive.Trigger>
			<AlertPrimitive.Portal>
				<AlertPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
				<AlertPrimitive.Content className="fixed top-1/2 left-1/2 z-50 grid w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border bg-background p-5 shadow-lg data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
					<div className="grid gap-2">
						<AlertPrimitive.Title className="text-base font-medium">{title}</AlertPrimitive.Title>
						<AlertPrimitive.Description className="text-sm text-muted-foreground">
							{description}
						</AlertPrimitive.Description>
					</div>
					<div className="flex justify-end gap-2">
						<AlertPrimitive.Cancel asChild>
							<Button variant="outline">Cancelar</Button>
						</AlertPrimitive.Cancel>
						<AlertPrimitive.Action asChild>
							<Button variant="destructive" onClick={onConfirm}>
								{action}
							</Button>
						</AlertPrimitive.Action>
					</div>
				</AlertPrimitive.Content>
			</AlertPrimitive.Portal>
		</AlertPrimitive.Root>
	);
}

export function CopyButton({ value, label }: { value: string; label: string }) {
	const [done, setDone] = useState(false);
	return (
		<IconButton
			icon={done ? Check : Copy}
			label={done ? 'Copiado' : label}
			onClick={() =>
				void navigator.clipboard.writeText(value).then(() => {
					setDone(true);
					setTimeout(() => setDone(false), 1500);
				})
			}
		/>
	);
}

// ---------- the section ----------

export function AgentVault({ agent }: { agent: Agent }) {
	const access = useAccess();
	const [creds, setCreds] = useState<Credential[] | null>(null);
	const [uses, setUses] = useState<Use[]>([]);
	const [conflicts, setConflicts] = useState<Conflict[]>([]);
	const [error, setError] = useState('');
	const [query, setQuery] = useState('');
	const [selected, setSelected] = useState<string | null>(null);
	const [siteForm, setSiteForm] = useState<{ edit: Credential | null } | null>(null);
	const [keyForm, setKeyForm] = useState<{ edit: AccessKey | null } | null>(null);

	const loadVault = () =>
		api<{ credentials: Credential[]; uses: Use[] }>('/vault').then(
			(r) => {
				setCreds(r.credentials);
				setUses(r.uses);
			},
			(e: Error) => setError(e.message),
		);
	const loadConflicts = () =>
		api<{ conflicts: Conflict[] }>(`/agents/${agent.id}/access`).then(
			(r) => setConflicts(r.conflicts),
			(e: Error) => setError(e.message),
		);
	useEffect(() => {
		void loadVault();
	}, [agent.id]);
	useEffect(() => {
		void loadConflicts();
	}, [agent.id, access.view]);

	const mine = (agents: number[]) => agents.includes(agent.id);
	const items: Item[] = useMemo(
		() =>
			[
				...(creds ?? []).filter((c) => mine(c.agents)).map((c): Item => ({ kind: 'site', id: c.id, c })),
				...(access.view?.keys ?? []).filter((k) => mine(k.agents)).map((k): Item => ({ kind: 'key', id: k.id, k })),
			].sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'es')),
		[creds, access.view, agent.id],
	);
	const q = query.trim().toLowerCase();
	const shown = items.filter(
		(i) =>
			!q ||
			nameOf(i).toLowerCase().includes(q) ||
			(itemHost(i) ?? '').includes(q) ||
			subOf(i).toLowerCase().includes(q),
	);
	const current = items.find((i) => keyOf(i) === selected) ?? shown[0] ?? null;

	// Variables the approved MCP servers need (${NAME} in their headers or environment) and this agent lacks.
	const used = new Set(
		(agent.harness?.mcp ?? []).flatMap((s) =>
			[...s.headers, ...s.env].flatMap((p) => [...p.value.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)].map((m) => m[1])),
		),
	);
	const missing = [...used].filter(
		(n) =>
			!(access.view?.keys ?? []).some((k) => k.name === n && mine(k.agents)) && !conflicts.some((s) => s.name === n),
	);

	const run = async (fn: () => Promise<unknown>, done: string) => {
		setError('');
		try {
			await fn();
			toast.success(done);
			return true;
		} catch (e) {
			setError((e as Error).message);
			return false;
		}
	};
	const grantSite = (c: Credential, on: boolean) =>
		api<{ credentials: Credential[] }>(`/vault/${c.id}/grants`, {
			method: 'PUT',
			body: { agents: on ? [...new Set([...c.agents, agent.id])] : c.agents.filter((a) => a !== agent.id) },
		}).then((r) => setCreds(r.credentials));
	const grantKey = (k: AccessKey, on: boolean) =>
		access.act(() =>
			api<AccessView>(`/access/keys/${k.id}/grants`, {
				method: 'PUT',
				body: { agents: on ? [...new Set([...k.agents, agent.id])] : k.agents.filter((a) => a !== agent.id) },
			}),
		);
	const remove = (i: Item) => {
		const others = (i.kind === 'site' ? i.c.agents : i.k.agents).some((a) => a !== agent.id);
		const name = nameOf(i);
		if (i.kind === 'site')
			return run(
				() =>
					others
						? grantSite(i.c, false)
						: api<{ credentials: Credential[] }>(`/vault/${i.id}`, { method: 'DELETE' }).then((r) =>
								setCreds(r.credentials),
							),
				others ? `Se le quitó ${name} a este agente.` : `Se eliminó ${name}.`,
			);
		return run(
			async () => {
				const ok = others
					? await grantKey(i.k, false)
					: await access.act(() => api<AccessView>(`/access/keys/${i.id}`, { method: 'DELETE' }));
				if (!ok) throw new Error(access.error || 'No se pudo.');
			},
			others ? `Se le quitó ${name} a este agente.` : `Se eliminó ${name}.`,
		);
	};

	const otherSites = (creds ?? []).filter((c) => !mine(c.agents));
	const otherKeys = (access.view?.keys ?? []).filter((k) => !mine(k.agents));
	const loading = creds === null || access.view === null;
	// The person's own logins and keys this agent does not have yet, to give it one.
	const existingItems = (
		<>
			{otherSites.map((c) => (
				<DropdownMenuItem
					key={`s${c.id}`}
					onSelect={() =>
						void run(() => grantSite(c, true), `${c.name} ya es de este agente.`).then(
							(ok) => ok && setSelected(`site:${c.id}`),
						)
					}
				>
					<VaultMenuRow item={{ kind: 'site', id: c.id, c }} />
				</DropdownMenuItem>
			))}
			{otherKeys.map((k) => (
				<DropdownMenuItem
					key={`k${k.id}`}
					onSelect={() =>
						void run(async () => {
							if (!(await grantKey(k, true))) throw new Error(access.error || 'No se pudo.');
						}, `${k.name} ya es de este agente.`).then((ok) => ok && setSelected(`key:${k.id}`))
					}
				>
					<VaultMenuRow item={{ kind: 'key', id: k.id, k }} />
				</DropdownMenuItem>
			))}
		</>
	);

	return (
		<section className="vault-page" aria-labelledby="vault-title">
			<header className="vault-head">
				<h1 id="vault-title" className="vault-title">
					Bóveda
				</h1>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button className="ml-auto">
							<Plus aria-hidden="true" />
							Agregar
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-72">
						<DropdownMenuItem onSelect={() => setSiteForm({ edit: null })}>Inicio de sesión</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => setKeyForm({ edit: null })}>API Key</DropdownMenuItem>
						{otherSites.length + otherKeys.length > 0 && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuLabel className="text-xs text-muted-foreground">Darle uno que ya tienes</DropdownMenuLabel>
								{existingItems}
							</>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			</header>

			{(error || access.error) && (
				<p role="alert" className="error">
					{error || access.error}
				</p>
			)}
			{conflicts.length > 0 && (
				<Conflicts
					agentId={agent.id}
					list={conflicts}
					onDone={() => {
						void loadConflicts();
						void access.act(() => api<AccessView>('/access'));
					}}
					run={run}
				/>
			)}
			{missing.map((n) => (
				<p key={n} className="vault-alert">
					<TriangleAlert aria-hidden="true" />
					<span>
						Falta <code>{n}</code>: la usa un servidor MCP aprobado. Agrega o dale una API Key con ese nombre.
					</span>
				</p>
			))}

			{!loading && !items.length ? (
				<div className="vault-empty">
					<p>
						Este agente aún no tiene <strong>inicios de sesión</strong> ni <strong>API keys</strong>.
					</p>
					<div className="vault-cards">
						<EmptyCard
							icon={LogIn}
							title="Agregar inicio de sesión"
							line="El agente inicia sesión cuando una tarea lo necesita."
							onClick={() => setSiteForm({ edit: null })}
						/>
						<EmptyCard
							icon={KeyRound}
							title="Agregar API Key"
							line="Para usar la API de un servicio."
							onClick={() => setKeyForm({ edit: null })}
						/>
						{otherSites.length + otherKeys.length > 0 && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<EmptyCard icon={UserPlus} title="Darle uno que ya tienes" line="De tus otros agentes o accesos." />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start" className="w-72">
									{existingItems}
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
				</div>
			) : (
				<div className="vault-split">
					<div className="vault-list-col">
						<label className="vault-search">
							<Search aria-hidden="true" />
							<Input
								type="search"
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder="Buscar"
								aria-label="Buscar en la bóveda"
							/>
						</label>
						{loading ? (
							<p role="status" className="muted small px-2">
								Cargando…
							</p>
						) : !shown.length ? (
							<p className="muted small px-2">Nada coincide.</p>
						) : (
							<ul className="vault-list" aria-label="Accesos y API Keys">
								{shown.map((i) => {
									const on = current !== null && keyOf(i) === keyOf(current);
									return (
										<li key={keyOf(i)}>
											<button
												type="button"
												className={cn('vault-row', on && 'is-selected')}
												aria-current={on || undefined}
												onClick={() => setSelected(keyOf(i))}
											>
												<ItemLogo item={i} />
												<span className="vault-row-text">
													<span className="vault-row-name">{nameOf(i)}</span>
													<span className="vault-row-sub">{subOf(i)}</span>
												</span>
											</button>
										</li>
									);
								})}
							</ul>
						)}
					</div>
					<div className="vault-detail-col">
						{current && (
							<Detail
								key={keyOf(current)}
								item={current}
								agentId={agent.id}
								uses={uses}
								onEdit={() =>
									current.kind === 'site' ? setSiteForm({ edit: current.c }) : setKeyForm({ edit: current.k })
								}
								onRemove={() => void remove(current)}
							/>
						)}
					</div>
				</div>
			)}

			<SiteDialog
				state={siteForm}
				onClose={() => setSiteForm(null)}
				names={(creds ?? []).map((c) => c.name)}
				onSave={async (form) => {
					let list = (await api<{ credentials: Credential[] }>('/vault', { body: form })).credentials;
					// A new access made here is granted to this agent (and only to it).
					const c = list.find((x) => x.name.toLowerCase() === form.name.trim().toLowerCase());
					if (c && !mine(c.agents))
						list = (
							await api<{ credentials: Credential[] }>(`/vault/${c.id}/grants`, {
								method: 'PUT',
								body: { agents: [...c.agents, agent.id] },
							})
						).credentials;
					setCreds(list);
					const saved = list.find((x) => x.name.toLowerCase() === form.name.trim().toLowerCase());
					if (saved) setSelected(`site:${saved.id}`);
					toast.success(siteForm?.edit ? 'Acceso guardado.' : 'Acceso agregado.');
				}}
			/>
			<KeyDialog
				state={keyForm}
				onClose={() => setKeyForm(null)}
				onSave={async (form) => {
					let view = await api<AccessView>('/access/keys', { body: form });
					const k = view.keys.find((x) => x.name.toUpperCase() === form.name.trim().toUpperCase());
					if (k && !mine(k.agents))
						view = await api<AccessView>(`/access/keys/${k.id}/grants`, {
							method: 'PUT',
							body: { agents: [...k.agents, agent.id] },
						});
					await access.act(async () => view);
					if (k) setSelected(`key:${k.id}`);
					toast.success(keyForm?.edit ? 'API Key guardada.' : 'API Key agregada.');
				}}
			/>
		</section>
	);
}

/** One way to start, on the empty Bóveda: a large card. Forwards its ref and props to sit under a menu trigger. */
const EmptyCard = forwardRef<
	HTMLButtonElement,
	ComponentProps<'button'> & { icon: LucideIcon; title: string; line: string }
>(({ icon: Icon, title, line, ...props }, ref) => (
	<button ref={ref} type="button" className="vault-card" {...props}>
		<span className="vault-card-icon" aria-hidden="true">
			<Icon />
		</span>
		<span className="vault-card-title">{title}</span>
		<span className="vault-card-line">{line}</span>
	</button>
));

const nameOf = (i: Item) => (i.kind === 'site' ? i.c.name : i.k.name);
const subOf = (i: Item) =>
	i.kind === 'site'
		? hostOf(i.c.origin)
		: i.k.domains.length
			? i.k.domains.join(', ')
			: i.k.expose_real
				? 'API Key · valor real'
				: 'API Key';

function VaultMenuRow({ item }: { item: Item }) {
	return (
		<span className="flex min-w-0 items-center gap-2">
			<ItemLogo item={item} />
			<span className="grid min-w-0">
				<span className="truncate text-xs">{nameOf(item)}</span>
				<span className="truncate text-2xs text-muted-foreground">{subOf(item)}</span>
			</span>
		</span>
	);
}

// ---------- the selected item ----------

function Field({ label, children, actions }: { label: string; children: ReactNode; actions?: ReactNode }) {
	return (
		<div className="vault-field">
			<div className="min-w-0 flex-1">
				<div className="vault-field-label">{label}</div>
				<div className="vault-field-value">{children}</div>
			</div>
			{actions && <div className="vault-field-actions">{actions}</div>}
		</div>
	);
}

const MASK = '••••••••••••';

function Detail({
	item,
	agentId,
	uses,
	onEdit,
	onRemove,
}: {
	item: Item;
	agentId: number;
	uses: Use[];
	onEdit: () => void;
	onRemove: () => void;
}) {
	const name = nameOf(item);
	const agents = item.kind === 'site' ? item.c.agents : item.k.agents;
	const others = agents.filter((a) => a !== agentId).length;
	const removeLabel = others ? 'Quitar a este agente' : 'Eliminar';
	const lastUse =
		item.kind === 'site' ? uses.find((u) => u.credential_id === item.id && u.agent_id === agentId) : undefined;
	return (
		<article className="vault-detail" aria-label={name}>
			<header className="vault-detail-head">
				<ItemLogo item={item} large />
				<div className="min-w-0 flex-1">
					<h2 className="vault-detail-name">{name}</h2>
					<p className="vault-detail-sub">{subOf(item)}</p>
				</div>
				<Button variant="outline" onClick={onEdit}>
					<Pencil aria-hidden="true" />
					Editar
				</Button>
			</header>

			{item.kind === 'site' ? (
				<div className="vault-fields">
					<Field label="Contraseña">
						<span className="vault-mask" aria-label="Contraseña guardada, oculta">
							{MASK}
						</span>
					</Field>
					<Field
						label="Inicio de sesión"
						actions={
							<>
								<CopyButton value={item.c.login_url} label="Copiar URL" />
								<IconButton
									icon={ExternalLink}
									label="Abrir"
									onClick={() => window.open(item.c.login_url, '_blank', 'noopener')}
								/>
							</>
						}
					>
						<span className="break-all">{item.c.login_url}</span>
					</Field>
				</div>
			) : (
				<div className="vault-fields">
					<Field label="Variable" actions={<CopyButton value={item.k.name} label="Copiar nombre" />}>
						<code>{item.k.name}</code>
					</Field>
					<Field label="Valor">
						<span className="vault-mask" aria-label="Valor guardado, oculto">
							{MASK}
						</span>
					</Field>
					<Field label="Dónde se usa">
						{item.k.expose_real ? (
							<span className="inline-flex flex-wrap items-center gap-2">
								<Badge variant="outline" className="border-danger/40 text-danger">
									valor real
								</Badge>
								<span className="text-muted-foreground">El agente lee el valor.</span>
							</span>
						) : (
							<span className="text-muted-foreground">
								Sólo en peticiones HTTPS a sus dominios; el agente no la ve.
							</span>
						)}
						{item.k.domains.length > 0 && <span className="mt-1 block break-all">{item.k.domains.join(', ')}</span>}
					</Field>
				</div>
			)}

			<p className="vault-meta">
				{item.kind === 'site' &&
					(lastUse
						? `${lastUse.ok ? 'Lo usó' : 'Se le negó'} ${ago(new Date(lastUse.at).getTime())}${lastUse.task_id ? ` en la tarea #${lastUse.task_id}` : ''}. `
						: 'El agente aún no lo ha usado. ')}
				Actualizado {ago(item.kind === 'site' ? item.c.updated_at : item.k.updated_at)}
				{others ? ` · también lo usan ${others} agente${others === 1 ? '' : 's'} más` : ''}.
			</p>

			<ConfirmAction
				trigger={
					<Button variant="danger-ghost" className="vault-remove">
						{removeLabel}
					</Button>
				}
				title={others ? `¿Quitarle ${name} a este agente?` : `¿Eliminar ${name}?`}
				description={
					others
						? `Sigue en tu bóveda y en los otros ${others === 1 ? 'agente' : `${others} agentes`} que lo usan. Para borrarlo de todos, ve a Configuración → Accesos.`
						: item.kind === 'site'
							? 'Se borra de tu bóveda y el navegador del agente olvida la sesión de ese sitio. No se puede deshacer.'
							: 'Se borra de tu bóveda; el agente la pierde desde su siguiente tarea. No se puede deshacer.'
				}
				action={others ? 'Quitar' : 'Eliminar'}
				onConfirm={onRemove}
			/>
		</article>
	);
}

// ---------- what the migration could not move ----------

function Conflicts({
	agentId,
	list,
	onDone,
	run,
}: {
	agentId: number;
	list: Conflict[];
	onDone: () => void;
	run: (fn: () => Promise<unknown>, done: string) => Promise<boolean>;
}) {
	return (
		<div className="vault-alert is-block">
			<p className="flex items-center gap-2 font-medium">
				<TriangleAlert aria-hidden="true" />
				Por resolver
			</p>
			<p className="muted small">
				Estas API Keys tenían otro valor en otro de tus agentes. Este agente sigue usando el suyo hasta que decidas cuál
				queda como tuyo.
			</p>
			<ul className="grid gap-2">
				{list.map((s) => (
					<li key={s.name} className="flex flex-wrap items-center gap-2">
						<code>{s.name}</code>
						<span className="muted small">actualizada {ago(s.updated_at)}</span>
						<span className="ml-auto flex gap-1">
							<Button
								size="sm"
								variant="outline"
								onClick={() =>
									void run(
										() => api(`/agents/${agentId}/secrets/${s.name}/resolve`, { method: 'POST' }),
										`${s.name} quedó como tuya.`,
									).then(onDone)
								}
							>
								Quedarme con éste
							</Button>
							<ConfirmAction
								trigger={
									<Button size="sm" variant="danger-ghost">
										Borrar
									</Button>
								}
								title={`¿Borrar el ${s.name} de este agente?`}
								description="Se queda con tu API Key de ese nombre, si se la diste."
								action="Borrar"
								onConfirm={() =>
									void run(
										() => api(`/agents/${agentId}/secrets/${s.name}`, { method: 'DELETE' }),
										`Se borró ${s.name}.`,
									).then(onDone)
								}
							/>
						</span>
					</li>
				))}
			</ul>
		</div>
	);
}

// ---------- add / edit ----------

type SiteForm = { name: string; loginUrl: string; username: string; password: string };
function SiteDialog({
	state,
	onClose,
	onSave,
	names,
}: {
	state: { edit: Credential | null } | null;
	onClose: () => void;
	onSave: (form: SiteForm) => Promise<void>;
	names: string[];
}) {
	const empty: SiteForm = { name: '', loginUrl: '', username: '', password: '' };
	const [form, setForm] = useState(empty);
	const [error, setError] = useState('');
	const saving = useSaving();
	useEffect(() => {
		if (state) {
			setError('');
			setForm(state.edit ? { ...empty, name: state.edit.name, loginUrl: state.edit.login_url } : empty);
		}
	}, [state]);
	const replacing = !state?.edit && names.includes(form.name.trim().toLowerCase());
	return (
		<FormDialog
			open={!!state}
			onOpenChange={(o) => !o && onClose()}
			title={state?.edit ? `Editar ${state.edit.name}` : 'Agregar un inicio de sesión'}
			description={
				state?.edit
					? 'El usuario y la contraseña no se muestran: escríbelos de nuevo para guardar.'
					: 'El agente lo usa sin ver el usuario ni la contraseña, y sólo en el dominio del acceso.'
			}
		>
			<form
				className="form"
				onSubmit={async (e) => {
					e.preventDefault();
					setError('');
					try {
						await saving.run(() => onSave(form), { hold: true });
						onClose();
					} catch (err) {
						setError((err as Error).message);
					}
				}}
			>
				<div className="field-list">
					<label className="field">
						<span>Nombre</span>
						<Input
							placeholder="p. ej. proveedor"
							value={form.name}
							disabled={!!state?.edit}
							onChange={(e) => setForm({ ...form, name: e.target.value })}
						/>
					</label>
					<label className="field">
						<span>URL de inicio de sesión</span>
						<Input
							placeholder="https://sitio.com/login"
							value={form.loginUrl}
							onChange={(e) => setForm({ ...form, loginUrl: e.target.value })}
						/>
					</label>
					<label className="field">
						<span>Usuario o correo</span>
						<Input
							value={form.username}
							onChange={(e) => setForm({ ...form, username: e.target.value })}
							autoComplete="off"
						/>
					</label>
					<label className="field">
						<span>Contraseña</span>
						<Input
							type="password"
							value={form.password}
							onChange={(e) => setForm({ ...form, password: e.target.value })}
							autoComplete="new-password"
						/>
					</label>
				</div>
				{replacing && <p className="muted small">Ya tienes uno con ese nombre: guardarlo lo reemplaza.</p>}
				{error && (
					<p role="alert" className="error">
						{error}
					</p>
				)}
				<FormActions
					submitLabel="Guardar"
					disabled={!form.name.trim() || !form.loginUrl.trim() || !form.username || !form.password}
					state={saving.state}
					onCancel={onClose}
				/>
			</form>
		</FormDialog>
	);
}

type KeyForm = { name: string; value: string; domains: string; exposeReal: boolean };
function KeyDialog({
	state,
	onClose,
	onSave,
}: {
	state: { edit: AccessKey | null } | null;
	onClose: () => void;
	onSave: (form: KeyForm) => Promise<void>;
}) {
	const empty: KeyForm = { name: '', value: '', domains: '', exposeReal: false };
	const [form, setForm] = useState(empty);
	const [error, setError] = useState('');
	const saving = useSaving();
	const edit = state?.edit ?? null;
	useEffect(() => {
		if (state) {
			setError('');
			setForm(
				edit ? { name: edit.name, value: '', domains: edit.domains.join(', '), exposeReal: edit.expose_real } : empty,
			);
		}
	}, [state]);
	return (
		<FormDialog
			open={!!state}
			onOpenChange={(o) => !o && onClose()}
			title={edit ? `Editar ${edit.name}` : 'Agregar una API Key'}
			description="El valor se guarda cifrado y no se vuelve a mostrar."
		>
			<form
				className="form"
				onSubmit={async (e) => {
					e.preventDefault();
					setError('');
					try {
						await saving.run(() => onSave(form), { hold: true });
						onClose();
					} catch (err) {
						setError((err as Error).message);
					}
				}}
			>
				<div className="field-list">
					<label className="field">
						<span>Variable</span>
						<Input
							value={form.name}
							disabled={!!edit}
							onChange={(e) => setForm({ ...form, name: e.target.value.toUpperCase() })}
							placeholder="GITHUB_TOKEN"
							autoComplete="off"
							spellCheck={false}
						/>
					</label>
					<label className="field">
						<span>
							Valor
							{edit && <span className="muted small block font-normal">Vacío: conserva el guardado</span>}
						</span>
						<Input
							type="password"
							value={form.value}
							onChange={(e) => setForm({ ...form, value: e.target.value })}
							placeholder={edit ? 'Sin cambios' : 'ghp_…'}
							autoComplete="new-password"
						/>
					</label>
					<label className="field">
						<span>
							Dominios
							<span className="muted small block font-normal">Separados por comas; *.ejemplo.com para subdominios</span>
						</span>
						<Input
							value={form.domains}
							onChange={(e) => setForm({ ...form, domains: e.target.value })}
							placeholder="api.github.com, github.com"
							spellCheck={false}
						/>
					</label>
					<div className="field">
						<span>Valor real</span>
						<label className="flex items-center gap-2 text-sm">
							<Checkbox
								checked={form.exposeReal}
								onCheckedChange={(on) => setForm({ ...form, exposeReal: on === true })}
							/>
							<span className={form.exposeReal ? 'danger' : 'muted'}>Entregar el valor real (el agente lo lee)</span>
						</label>
					</div>
				</div>
				{error && (
					<p role="alert" className="error">
						{error}
					</p>
				)}
				<FormActions
					submitLabel="Guardar"
					disabled={!form.name.trim() || (!edit && !form.value)}
					state={saving.state}
					onCancel={onClose}
				/>
			</form>
		</FormDialog>
	);
}
