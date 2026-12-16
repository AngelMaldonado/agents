import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { JobTab } from '@/components/job-hub';
import type { PageSection } from './AgentView';
import type { AgentSettingsTab } from './AgentSettings';
import { api, type Agent, type Person, type PublicSettings } from './api';
import { connect, onTask, useConnected } from './live';
import { Entry, Invite } from './Entry';
import { Gallery } from './Gallery';
import { ComputerUpdatesProvider } from './lib/computer-updates';
import { Toaster } from '@/components/ui/sonner';
import { toast } from 'sonner';
import { AppShell } from '@/components/app-shell';
import { AppSettings, type SettingsTab } from '@/components/app-settings';
import { Skeleton } from '@/components/ui/skeleton';
import { useSlidePhase } from '@/lib/use-slide-phase';
import { ErrorBoundary } from '@/components/error-boundary';
import { seedIdeas } from '@/components/idea-cards';
import { sidebarChanged } from '@/lib/sidebar-events';
import { markFresh } from '@/lib/left-panels';

// Keep the markdown renderer and detailed agent controls out of the initial gallery bundle.
const AgentView = lazy(() => import('./AgentView').then((module) => ({ default: module.AgentView })));
const AgentAssistant = lazy(() => import('./AgentAssistant').then((module) => ({ default: module.AgentAssistant })));

/** Every new agent comes from the wizard: the designer's interview (#/new/entrevista) and its old drafts
 * (#/new/<uuid>) open it instead, without a history entry. */
function current() {
	const h = location.hash.slice(1) || '/';
	if (!/^\/new\/(entrevista|[\da-f-]{8,})$/i.test(h)) return h;
	history.replaceState(null, '', '#/new');
	return '/new';
}
function useHash() {
	const [hash, setHash] = useState(current);
	useEffect(() => {
		const on = () => setHash(current());
		addEventListener('hashchange', on);
		return () => removeEventListener('hashchange', on);
	}, []);
	return hash;
}
const go = (path: string) => (location.hash = path);

export function App() {
	const rawHash = useHash();
	// The old pages are sections of Configuración now: their links (and #/settings/<tab>) open it over the
	// route the person came from (an agent's Canales, say), or over the gallery on a direct load.
	const settingsRoute = /^\/(settings(\/[a-z]+)?|monitor|admin)$/i;
	const lastRoute = useRef<string | null>(null);
	// Meanwhile the page under it stays the one they came from: an open agent does not slide out and back.
	const hash = settingsRoute.test(rawHash) && lastRoute.current ? lastRoute.current : rawHash;
	const [me, setMe] = useState<Person | null | undefined>(undefined);
	const [pinIsSet, setPinIsSet] = useState(false);
	const [settings, setSettings] = useState<PublicSettings | null>(null);
	const [agents, setAgents] = useState<Agent[]>([]);
	const connected = useConnected();
	const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
	// An agent opens as a panel that slides in over the gallery, inside the main container (agents#30).
	const agentRoute = /^\/agent\/\d+(?:\/|$)/i.test(hash);
	const agentSlide = useSlidePhase(agentRoute);
	/** What the panel showed last: it stays on screen while it slides out. */
	const lastPanel = useRef<ReactNode>(null);
	useEffect(() => {
		if (!settingsRoute.test(rawHash)) lastRoute.current = rawHash;
	}, [rawHash]);
	useEffect(() => {
		// #/settings/<tab> opens that tab (Canales links to #/settings/whatsapp).
		const deep = rawHash.match(/^\/settings\/(ai|access|whatsapp|monitor|admin)$/i)?.[1]?.toLowerCase() as
			SettingsTab | undefined;
		const tab =
			deep ??
			({ '/settings': 'ai', '/monitor': 'monitor', '/admin': 'admin' } as const)[
				rawHash as '/settings' | '/monitor' | '/admin'
			];
		if (!tab) return;
		setSettingsTab(tab);
		history.replaceState(null, '', `#${lastRoute.current ?? '/'}`);
		dispatchEvent(new HashChangeEvent('hashchange'));
	}, [rawHash]);

	// An agent route nobody knows (an old link such as /improve, a typo) lands on that agent's chat.
	useEffect(() => {
		const known =
			/^\/agent\/\d+(?:\/chat\/\d+|\/(browser|terminal|desktop)|\/job\/\d+(?:\/(flujo|saga|conversaciones|aprendizajes)(?:\/(\d+|s?[gde]:\d{8,15}))?)?|\/(whatsapp|mensajes)(?:\/(s?[gde]:\d{8,15}))?|\/artifact\/\d+\/[^/]+|\/(artefactos|programado|apps|canales|boveda|pocketbase|trabajos)|\/ajustes(?:\/(general|aprendizajes|historial|avanzado)(?:\/\d+)?)?)?$/i;
		const agent = hash.match(/^\/agent\/(\d+)\/(.+)$/i);
		if (!agent || known.test(hash)) return;
		// Canales was a tab of Ajustes before it became a section of its own.
		const to = /^ajustes\/canales$/i.test(agent[2]) ? '/canales' : '';
		history.replaceState(null, '', `#/agent/${agent[1]}${to}`);
		dispatchEvent(new HashChangeEvent('hashchange'));
	}, [hash]);

	const loadMe = useCallback(async () => {
		const r = await api('/me');
		setMe(r.me);
		setPinIsSet(r.pinIsSet);
		setSettings(r.settings);
	}, []);
	const loadAgents = useCallback(
		() =>
			api('/agents')
				.then((r) => setAgents(r.agents))
				.catch(() => {}),
		[],
	);

	useEffect(() => {
		void loadMe();
	}, []);
	useEffect(() => {
		if (!me) return;
		connect();
		void loadAgents();
		// Live task updates patch the gallery in place.
		return onTask((t) =>
			setAgents((as) => as.map((a) => (a.id === t.agent_id && (!a.task || a.task.id <= t.id) ? { ...a, task: t } : a))),
		);
	}, [me?.id, me?.admin]);
	// After a reconnect, refetch what may have changed meanwhile.
	useEffect(() => {
		if (connected && me) void loadAgents();
	}, [connected]);

	const invite = hash.match(/^\/invite\/(.+)$/);
	if (invite) return <Invite code={invite[1]} onIn={loadMe} />;
	if (me === undefined)
		return (
			<div
				className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 px-6"
				role="status"
				aria-label="Cargando Agents"
			>
				<Skeleton className="h-8 w-32" />
				<Skeleton className="h-4 w-full" />
				<Skeleton className="h-10 w-full" />
			</div>
		);
	if (!me) return <Entry onIn={loadMe} />;
	if (!settings) return null;

	// «Nuevo agente» opens the wizard (#/new, and its drafts at #/new/asistente/<id>); it is the only way to create one.
	const assistantMatch = hash.match(/^\/new(?:\/asistente\/([\w-]+))?$/i);
	const assistantRoute = !!assistantMatch;
	const newRoute = assistantRoute;
	const agentMatch = hash.match(
		/^\/agent\/(\d+)(?:\/chat\/(\d+)|\/(browser|terminal|desktop)|\/job\/(\d+)(?:\/(flujo|saga|conversaciones|aprendizajes)(?:\/(\d+|s?[gde]:\d{8,15}))?)?|\/(whatsapp|mensajes)(?:\/(s?[gde]:\d{8,15}))?)?$/i,
	);
	const artifactMatch = hash.match(/^\/agent\/(\d+)\/artifact\/(\d+)\/([^/]+)$/i);
	// The agent sidebar's sections (agents#30 M1); Ajustes takes its tab after it.
	const sectionMatch = hash.match(
		/^\/agent\/(\d+)\/(?:(artefactos|programado|apps|canales|boveda|pocketbase|trabajos)|(ajustes)(?:\/(general|aprendizajes|historial|avanzado)(?:\/(\d+))?)?)$/i,
	);
	// Any other route of an agent lands on its chat (unknownAgentRoute, below).
	const anyAgentMatch = hash.match(/^\/agent\/(\d+)(?:\/.*)?$/i);
	let artifact = null;
	if (artifactMatch) {
		try {
			artifact = { runId: Number(artifactMatch[2]), name: decodeURIComponent(artifactMatch[3]) };
		} catch {
			/* Invalid URL stays an unavailable route. */
		}
	}
	const agentId = Number(agentMatch?.[1] ?? artifactMatch?.[1] ?? sectionMatch?.[1] ?? anyAgentMatch?.[1]);
	const agent = agents.find((a) => a.id === agentId);
	const changed = async () => {
		await loadMe();
		await loadAgents();
	};

	const panel = agent ? (
		<Suspense
			fallback={
				<div className="page" role="status">
					Cargando agente…
				</div>
			}
		>
			<AgentView
				key={agent.id}
				agent={agent}
				me={me}
				settings={settings}
				chatId={agentMatch?.[2] ? Number(agentMatch[2]) : undefined}
				computer={agentMatch?.[3]?.toLowerCase() as 'browser' | 'terminal' | 'desktop' | undefined}
				jobId={agentMatch?.[4] ? Number(agentMatch[4]) : undefined}
				jobTab={agentMatch?.[5]?.toLowerCase() as JobTab | undefined}
				jobItem={agentMatch?.[6] && /^\d+$/.test(agentMatch[6]) ? Number(agentMatch[6]) : undefined}
				jobChat={agentMatch?.[6] && !/^\d+$/.test(agentMatch[6]) ? agentMatch[6].toLowerCase() : undefined}
				whatsapp={!!agentMatch?.[7]}
				whatsappChat={agentMatch?.[8]?.toLowerCase()}
				artifact={artifact}
				section={
					(sectionMatch?.[2]?.toLowerCase() ?? (sectionMatch?.[3] ? 'ajustes' : undefined)) as PageSection | undefined
				}
				settingsTab={sectionMatch?.[4]?.toLowerCase() as AgentSettingsTab | undefined}
				settingsItem={sectionMatch?.[5] ? Number(sectionMatch[5]) : undefined}
				onRoute={(suffix) => go(`/agent/${agent.id}${suffix}`)}
				onBack={() => go('/')}
				onChanged={changed}
			/>
		</Suspense>
	) : (
		<div className="page">
			<p className="muted">Ese agente no existe o no es tuyo.</p>
		</div>
	);
	if (agentRoute) lastPanel.current = panel;

	return (
		<ComputerUpdatesProvider key={me.id} personId={me.id} imageRef={settings.sandboxImage} onChanged={loadAgents}>
			<Toaster />
			<AppShell
				me={me}
				agents={agents}
				connected={connected}
				hash={hash}
				agentName={agent?.name}
				onAgentsChanged={() => void loadAgents()}
				onSettings={() => setSettingsTab('ai')}
				onLogout={async () => {
					await api('/logout', { method: 'POST' });
					setSettingsTab(null);
					setAgents([]);
					setMe(null);
					go('/');
				}}
			>
				<AppSettings
					tab={settingsTab}
					onTab={setSettingsTab}
					onClose={() => setSettingsTab(null)}
					me={me}
					agents={agents}
					pinIsSet={pinIsSet}
					onChanged={changed}
				/>
				<div className="slide-stage">
					{/* Under an open agent nothing renders, except while its panel slides in. */}
					{(!agentRoute || agentSlide.phase === 'in') && (
						<div className="slide-base" inert={agentRoute || undefined}>
							{assistantRoute ? (
								<Suspense
									fallback={
										<div className="page" role="status">
											Cargando…
										</div>
									}
								>
									<AgentAssistant
										draftId={assistantMatch?.[1]}
										onDraft={(id) => {
											history.replaceState(null, '', `#/new/asistente/${id}`);
											dispatchEvent(new HashChangeEvent('hashchange'));
										}}
										onCreated={async (r) => {
											seedIdeas(r.agent.id, r.ideas);
											markFresh(r.agent.id); // its first job opens with the hub's panels folded
											await loadAgents();
											sidebarChanged();
											go(`/agent/${r.agent.id}/chat/${r.conversationId}`);
											// What could not go in (an access, a contact): the agent exists anyway; fixed in its settings.
											if (r.problems?.length)
												toast.warning(`${r.agent.name} se creó, pero no todo quedó listo`, {
													duration: 20000,
													closeButton: true,
													description: (
														<div className="grid gap-1.5">
															<ul className="list-disc pl-4">
																{r.problems.map((p) => (
																	<li key={p}>{p}</li>
																))}
															</ul>
															<span>
																Revísalo en sus{' '}
																<a className="underline" href={`#/agent/${r.agent.id}/apps`}>
																	Apps
																</a>{' '}
																o en{' '}
																<a className="underline" href={`#/agent/${r.agent.id}/canales`}>
																	Canales
																</a>
																.
															</span>
														</div>
													),
												});
										}}
									/>
								</Suspense>
							) : (
								<Gallery
									agents={agents}
									me={me}
									settings={settings}
									onOpen={(id) => go(`/agent/${id}`)}
									onChanged={loadAgents}
								/>
							)}
						</div>
					)}
					{(agentRoute || (agentSlide.shown && !newRoute)) && (
						<div className="slide-panel" data-phase={agentSlide.phase} onAnimationEnd={agentSlide.onAnimationEnd}>
							<ErrorBoundary resetKey={hash} label="Algo falló al mostrar este agente.">
								{agentRoute ? panel : lastPanel.current}
							</ErrorBoundary>
						</div>
					)}
				</div>
			</AppShell>
		</ComputerUpdatesProvider>
	);
}
