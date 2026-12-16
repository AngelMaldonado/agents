import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Database, Globe, KeyRound, Plug, Plus, Sparkles } from 'lucide-react';
import { api, type AccessView, type Credential } from '@/api';
import { KeyDialog, McpServerDialog, useAccess } from '@/Access';
import { VaultDialog } from '@/Settings';
import { logoUrl } from '@/components/agent-vault';
import { SecretCard } from '@/components/design-findings';
import { StepNav } from '@/components/assistant-steps';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { AppEntry, AppsResponse } from '../../../shared/apps';
import type {
	AssistantAccess,
	AssistantAppSuggestion,
	AssistantDraft,
	AssistantPocketBase,
} from '../../../shared/assistant';
import '@/sections.css';

// The wizard's ③ Apps: the catalog apps suggested for the problem (pick the access you have, or connect it), the
// secrets it needs (each saved at once as the person's key, or «Ahora no»), then the person's own accesses (MCP
// servers, API keys, site logins) to grant it on create.

/** The person's accesses and site logins, shared by ③ Apps and ⑤ Revisar. */
export function useAccessCatalog() {
	const access = useAccess();
	const [sites, setSites] = useState<Credential[] | null>(null);
	const loadSites = () =>
		api<{ credentials: Credential[] }>('/vault').then(
			(r) => setSites(r.credentials),
			() => setSites((s) => s ?? []),
		);
	useEffect(() => {
		void loadSites();
	}, []);
	return {
		access,
		sites,
		setSites,
		reload: () => {
			void access.act(() => api<AccessView>('/access'));
			void loadSites();
		},
	};
}
export type AccessCatalog = ReturnType<typeof useAccessCatalog>;

/** The person's app gallery (GET /api/apps): which catalog apps one of their accesses already reaches. */
function usePersonApps(catalog: AccessCatalog) {
	const [apps, setApps] = useState<AppEntry[] | null>(null);
	useEffect(() => {
		let alive = true;
		api<AppsResponse>('/apps').then(
			(r) => alive && setApps(r.apps),
			() => alive && setApps((a) => a ?? []),
		);
		return () => {
			alive = false;
		};
	}, [catalog.access.view, catalog.sites]);
	return apps;
}

/** The access of the person's that a catalog app entry stands for, when they have one. */
const accessOf = (app: AppEntry): AssistantAccess | null =>
	app.accessId !== undefined && app.kind !== 'cli' && app.kind !== 'internal'
		? { kind: app.kind, id: app.accessId }
		: null;

/** The person's accesses that reach the suggested apps: chosen for the new agent when the problem is refined. */
export async function suggestedAccesses(suggestions: AssistantAppSuggestion[]): Promise<AssistantAccess[]> {
	if (!suggestions.length) return [];
	const { apps } = await api<AppsResponse>('/apps');
	return suggestions
		.map((s) => apps.find((a) => a.slug === s.slug))
		.map((a) => (a ? accessOf(a) : null))
		.filter((a): a is AssistantAccess => !!a);
}

type Tile = AssistantAccess & { name: string; detail: string; host: string | null };
const hostOf = (url: string | null | undefined) => {
	if (!url) return null;
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return null;
	}
};

/** Every access of the person's as a tile: MCP servers, then keys, then site logins. */
export function accessTiles(catalog: AccessCatalog): Tile[] {
	const view = catalog.access.view;
	return [
		...(view?.mcp ?? []).map((m) => ({
			kind: 'mcp' as const,
			id: m.id,
			name: m.name,
			detail: m.description || m.url || m.command || 'Servidor MCP',
			host: hostOf(m.url),
		})),
		...(view?.keys ?? []).map((k) => ({
			kind: 'key' as const,
			id: k.id,
			name: k.name,
			detail: k.domains.join(', ') || 'API key',
			host: k.domains.find((d) => !d.startsWith('*.')) ?? k.domains[0]?.replace(/^\*\./, '') ?? null,
		})),
		...(catalog.sites ?? []).map((c) => ({
			kind: 'site' as const,
			id: c.id,
			name: c.name,
			detail: c.origin,
			host: hostOf(c.origin),
		})),
	];
}

/** A connect dialog, with the suggested app's first fields when it comes from one. */
type Dialog =
	| { kind: 'mcp'; initial?: { name: string; url?: string } }
	| { kind: 'key' }
	| { kind: 'site'; initial?: { name: string; loginUrl: string } };

const siteOf = (app: AppEntry) => {
	const host = (app.domains ?? []).find((d) => !d.startsWith('*.'));
	return host ? `https://${host}` : '';
};

const GROUPS = [
	{ kind: 'mcp', title: 'Servidores MCP', icon: Plug },
	{ kind: 'key', title: 'API keys', icon: KeyRound },
	{ kind: 'site', title: 'Accesos a sitios', icon: Globe },
] as const;

export function AppsStep({
	draft,
	catalog,
	skipped,
	onSkipSecret,
	onSaveSecret,
	onToggle,
	onPocketBase,
	onBack,
	onNext,
	error,
}: {
	draft: AssistantDraft;
	catalog: AccessCatalog;
	skipped: Set<string>;
	onSkipSecret: (name: string, on: boolean) => void;
	onSaveSecret: (name: string, value: string, domains: string[]) => Promise<void>;
	onToggle: (access: AssistantAccess, on: boolean) => void;
	onPocketBase: (pb: AssistantPocketBase) => void;
	onBack: () => void;
	onNext: () => void;
	error?: ReactNode;
}) {
	const { access, sites } = catalog;
	const [dialog, setDialog] = useState<Dialog | null>(null);
	const apps = usePersonApps(catalog);
	const tiles = accessTiles(catalog);
	const selected = (t: AssistantAccess) => draft.accesses.some((a) => a.kind === t.kind && a.id === t.id);
	// A new access from a dialog is chosen for this agent too (once the view has it).
	const viewRef = useRef(access.view);
	viewRef.current = access.view;
	const want = useRef<{ kind: 'mcp' | 'key'; name: string } | null>(null);
	const pick = () => {
		const w = want.current,
			view = viewRef.current;
		if (!w || !view) return;
		const found = (w.kind === 'mcp' ? view.mcp : view.keys).find((x) => x.name === w.name);
		if (!found) return;
		want.current = null;
		onToggle({ kind: w.kind, id: found.id }, true);
	};
	useEffect(pick, [access.view]);
	const loading = !access.view && !access.error;
	return (
		<>
			<div className="assistant-head">
				<h1>Apps y accesos</h1>
				<p className="muted">Opcional. Elige lo que podrá usar este agente; también se lo puedes dar después.</p>
			</div>
			<section className="assistant-section" aria-labelledby="assistant-pocketbase">
				<h2 id="assistant-pocketbase" className="assistant-review-title flex items-center gap-1.5">
					<Database className="size-3.5 text-primary" aria-hidden="true" />
					Backend propio (PocketBase)
					{draft.pocketbase?.reason && (
						<span className="ml-1 inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary">
							<Sparkles className="size-3" aria-hidden="true" />
							Solicitado por el agente
						</span>
					)}
				</h2>
				<div className="grid gap-3 rounded-lg border p-3 text-sm">
					<div className="flex items-start justify-between gap-3">
						<div className="min-w-0">
							<p className="font-medium">Instancia persistente de PocketBase</p>
							<p className="text-xs text-muted-foreground">
								{draft.pocketbase?.reason
									? draft.pocketbase.reason
									: 'Base de datos SQLite, archivos, rutas HTTPS/SSE y frontend estático siempre en línea, incluso mientras el agente duerme.'}
							</p>
						</div>
						<Button
							type="button"
							size="sm"
							variant={draft.pocketbase?.enabled ? 'default' : 'outline'}
							aria-pressed={!!draft.pocketbase?.enabled}
							onClick={() =>
								onPocketBase({
									enabled: !draft.pocketbase?.enabled,
									reason: draft.pocketbase?.reason ?? null,
									slug: draft.pocketbase?.slug ?? null,
									edited: true,
								})
							}
						>
							{draft.pocketbase?.enabled ? (
								<>
									<Check className="size-3.5" aria-hidden="true" />
									Habilitar al crear
								</>
							) : (
								'Habilitar'
							)}
						</Button>
					</div>
					{draft.pocketbase?.enabled && (
						<div className="grid gap-1.5 border-t pt-2.5">
							<Label htmlFor="assistant-pb-slug" className="text-xs">
								Subdominio <span className="font-normal text-muted-foreground">(opcional)</span>
							</Label>
							<Input
								id="assistant-pb-slug"
								value={draft.pocketbase.slug ?? ''}
								maxLength={40}
								placeholder="Se genera con el nombre del agente"
								onChange={(e) =>
									onPocketBase({
										enabled: true,
										reason: draft.pocketbase?.reason ?? null,
										slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') || null,
										edited: true,
									})
								}
							/>
						</div>
					)}
				</div>
			</section>
			{draft.suggestions.length > 0 && (
				<section className="assistant-section" aria-labelledby="assistant-suggested">
					<h2 id="assistant-suggested" className="assistant-review-title flex items-center gap-1.5">
						<Sparkles className="size-3.5 text-primary" aria-hidden="true" />
						Sugeridas para tu problema
					</h2>
					{!apps ? (
						<p role="status" className="muted small">
							Buscando tus accesos…
						</p>
					) : (
						<ul className="assistant-tiles assistant-suggestions">
							{draft.suggestions.map((sug) => {
								const app = apps.find((a) => a.slug === sug.slug);
								if (!app) return null;
								const mine = accessOf(app);
								const oauth = mine?.kind === 'mcp' && !!access.view?.mcp.find((m) => m.id === mine.id)?.oauth;
								const body = (
									<>
										<span className="assistant-tile-logo" aria-hidden="true">
											<img src={app.logoUrl} alt="" loading="lazy" />
										</span>
										<span className="min-w-0 flex-1">
											<span className="assistant-tile-name">{app.name}</span>
											<span className="assistant-tile-detail">{sug.reason}</span>
											{oauth && (
												<span className="assistant-tile-detail">Inicia sesión después de crearlo, en sus Apps.</span>
											)}
										</span>
									</>
								);
								if (mine) {
									const on = selected(mine);
									return (
										<li key={sug.slug}>
											<button
												type="button"
												className="assistant-tile"
												aria-pressed={on}
												onClick={() => onToggle(mine, !on)}
											>
												{body}
												<span className="assistant-tile-check" aria-hidden="true">
													{on && <Check />}
												</span>
											</button>
										</li>
									);
								}
								// Not connected yet: its own way to connect (a secret card below may already ask its key).
								const asked = !!app.keyName && draft.secrets.some((x) => x.name === app.keyName);
								return (
									<li key={sug.slug}>
										<div className="assistant-tile" data-static="">
											{body}
											{app.kind === 'mcp' ? (
												<Button
													variant="outline"
													size="sm"
													onClick={() => setDialog({ kind: 'mcp', initial: { name: app.slug, url: app.mcpUrl } })}
												>
													<Plug aria-hidden="true" />
													Conectar
												</Button>
											) : app.kind === 'key' ? (
												asked ? (
													<span className="muted small shrink-0">Agrega su key abajo</span>
												) : (
													<Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'key' })}>
														<KeyRound aria-hidden="true" />
														API key
													</Button>
												)
											) : (
												<Button
													variant="outline"
													size="sm"
													onClick={() =>
														setDialog({ kind: 'site', initial: { name: app.name, loginUrl: siteOf(app) } })
													}
												>
													<Globe aria-hidden="true" />
													Acceso
												</Button>
											)}
										</div>
									</li>
								);
							})}
						</ul>
					)}
					{draft.suggestions.some((sug) =>
						apps?.find((a) => a.slug === sug.slug && a.kind === 'mcp' && !accessOf(a)),
					) && (
						<p className="muted small">
							Si una app pide iniciar sesión (OAuth), se conecta después de crearlo, en las Apps del agente.
						</p>
					)}
				</section>
			)}
			{draft.secrets.length > 0 && (
				<section className="assistant-section" aria-labelledby="assistant-secrets">
					<h2 id="assistant-secrets" className="assistant-review-title">
						Lo que necesita esta tarea
					</h2>
					{draft.secrets.map((s) => {
						const saved = draft.savedSecrets.includes(s.name);
						if (!saved && skipped.has(`s:${s.name}`))
							return (
								<div key={s.name} className="assistant-secret-skipped">
									<span className="muted small">
										<code>{s.name}</code> · {s.description || 'API key'} · ahora no
									</span>
									<Button variant="ghost" size="xs" onClick={() => onSkipSecret(s.name, false)}>
										Agregarla
									</Button>
								</div>
							);
						return (
							<SecretCard
								key={s.name}
								request={{ ...s, saved }}
								blocked={false}
								onSave={onSaveSecret}
								note="Se guarda cifrada como tu API key y se le concede a este agente al crearlo. La IA nunca ve el valor."
								actions={
									<Button type="button" variant="ghost" size="sm" onClick={() => onSkipSecret(s.name, true)}>
										Ahora no
									</Button>
								}
							/>
						);
					})}
				</section>
			)}
			<section className="assistant-section" aria-labelledby="assistant-accesses">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 id="assistant-accesses" className="assistant-review-title">
						Tus apps y accesos
					</h2>
					<div className="flex flex-wrap gap-1.5">
						<Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'mcp' })}>
							<Plus aria-hidden="true" />
							Conectar MCP
						</Button>
						<Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'key' })}>
							<Plus aria-hidden="true" />
							API key
						</Button>
						<Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'site' })}>
							<Plus aria-hidden="true" />
							Acceso a sitio
						</Button>
					</div>
				</div>
				{access.error && (
					<p role="alert" className="error small">
						{access.error}
					</p>
				)}
				{loading ? (
					<p role="status" className="muted small">
						Cargando tus accesos…
					</p>
				) : !tiles.length ? (
					<p className="muted small">
						Aún no tienes apps ni accesos guardados. Agrega uno arriba si esta tarea lo usa.
					</p>
				) : (
					GROUPS.map((g) => {
						const list = tiles.filter((t) => t.kind === g.kind);
						if (!list.length) return null;
						return (
							<div key={g.kind} className="grid gap-2">
								<h3 className="muted small">{g.title}</h3>
								<ul className="assistant-tiles">
									{list.map((t) => {
										const on = selected(t);
										return (
											<li key={`${t.kind}:${t.id}`}>
												<button
													type="button"
													className="assistant-tile"
													aria-pressed={on}
													onClick={() => onToggle({ kind: t.kind, id: t.id }, !on)}
												>
													<span className="assistant-tile-logo" aria-hidden="true">
														{t.host ? <img src={logoUrl(t.host)} alt="" loading="lazy" /> : <g.icon />}
													</span>
													<span className="min-w-0 flex-1">
														<span className="assistant-tile-name">{t.name}</span>
														<span className="assistant-tile-detail">{t.detail}</span>
													</span>
													<span className="assistant-tile-check" aria-hidden="true">
														{on && <Check />}
													</span>
												</button>
											</li>
										);
									})}
								</ul>
							</div>
						);
					})
				)}
				<p className="muted small">
					Las apps que piden iniciar sesión (OAuth) se conectan después de crearlo, en las Apps del agente.
				</p>
			</section>
			<McpServerDialog
				open={dialog?.kind === 'mcp'}
				onOpenChange={(o) => !o && setDialog(null)}
				access={access}
				initial={dialog?.kind === 'mcp' ? (dialog.initial ?? null) : null}
				onSaved={(name) => {
					want.current = { kind: 'mcp', name };
					pick();
				}}
			/>
			<KeyDialog
				open={dialog?.kind === 'key'}
				onOpenChange={(o) => !o && setDialog(null)}
				access={access}
				onSaved={(name) => {
					want.current = { kind: 'key', name };
					pick();
				}}
			/>
			<VaultDialog
				open={dialog?.kind === 'site'}
				onOpenChange={(o) => !o && setDialog(null)}
				names={(sites ?? []).map((c) => c.name)}
				initial={dialog?.kind === 'site' ? (dialog.initial ?? null) : null}
				onSaved={(list) => {
					catalog.setSites(list);
					const newest = [...list].sort((a, b) => b.updated_at - a.updated_at)[0];
					if (newest) onToggle({ kind: 'site', id: newest.id }, true);
				}}
			/>
			{error}
			<StepNav onBack={onBack} onNext={onNext} />
		</>
	);
}
