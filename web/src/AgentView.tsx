// The agent's page (Bubble agents #25), in three views on one URL family:
//   #/agent/:id            its hub: header, current work, a composer that starts a new chat, its
//                          chats («Recientes») and its recent files;
//   #/agent/:id/chat/:c    one chat as the protagonist, with the work (browser, activity, terminal,
//                          answer) on the right when the chat has runs; its header lives in the app bar;
//   #/agent/:id/trabajos   its trabajos, as a table (owner).
// A file (#/agent/:id/artifact/…) opens in a drawer over whichever of the first two it came from.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { shown as readable } from '@/lib/work-transcript';
import {
	ago,
	api,
	isLive,
	type Agent,
	type Artifact,
	type BrowserSnapshot,
	type Conversation,
	type Person,
	type PublicSettings,
	type Task,
	type TaskEvent,
} from './api';
import { Browser } from './Browser';
import { onEvent, onTask, useConnected, useFrame, useTick, useWatch } from './live';
import { directsTask, isTrabajo } from './lib/work-access';
import { AgentSettings, type AgentSettingsTab } from './AgentSettings';
import { AgentApps } from './AgentTools';
import { AgentVault } from '@/components/agent-vault';
import { AgentSchedules } from './AgentSchedules';
import { ScheduledCallout } from '@/components/scheduled-callout';
import { AgentJobsTable } from '@/components/agent-jobs-table';
import { Channels } from './Channels';
import { AgentPocketBase } from './AgentPocketBase';
import { AgentFrame, AgentSidebar, type AgentSection } from '@/components/agent-sidebar';
import { SHARE_REQUEST, takeShareRequest } from '@/lib/sidebar-events';
import { useSlidePhase } from '@/lib/use-slide-phase';
import {
	Bot,
	ChevronDown,
	Compass,
	Computer,
	Globe,
	Hand,
	KeyRound,
	ListChecks,
	MessageSquareText,
	Monitor,
	MonitorPlay,
	Pencil,
	Plus,
	Power,
	RotateCw,
	Square,
	Terminal as TerminalIcon,
	TriangleAlert,
	X,
	type LucideIcon,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { WorkChat } from '@/components/work-chat';
import { useWorkConversations } from '@/lib/use-work-conversations';
import { ArtifactCards, ArtifactDrawer, ArtifactMarkdown, type ArtifactTarget } from '@/components/artifacts';
import { IconButton } from '@/components/actions';
import { HubStage, JobGallery, StreamInfo, WorkFooter } from '@/components/agent-hub';
import { AgentArtifacts } from '@/components/agent-artifacts';
import { JobHub, type JobTab } from '@/components/job-hub';
import { AgentChats } from '@/components/agent-chats';
import { Character } from '@/Character';
import { stateOf } from '@/Gallery';
import { ConversationMenu } from '@/components/conversation-menu';
import { JobFrame } from '@/components/job-frame';
import { HeaderSlot } from '@/components/header-slot';
import { crewOf, usePeople } from '@/lib/use-people';
import { WorkPeek } from '@/components/work-peek';
import { McpRequests } from '@/components/mcp-requests';
import { useComputerUpdate } from '@/components/computer-update';

type Tab = 'browser' | 'desktop' | 'activity' | 'terminal' | 'answer';
// 'browser' is the computer's focused view: its browser, terminal or desktop (Resource).
// The sidebar's sections other than Chat (the hub and its chats) and Mensajes (its WhatsApp chats).
export type PageSection =
	'artefactos' | 'programado' | 'apps' | 'canales' | 'boveda' | 'pocketbase' | 'trabajos' | 'ajustes';
type Mode = 'hub' | 'chat' | 'job' | 'browser' | 'whatsapp' | PageSection;
const LAST_CHAT = (agentId: number) => `agents:last-chat:${agentId}`;
function readLastChat(agentId: number) {
	try {
		const v = localStorage.getItem(LAST_CHAT(agentId));
		return v && /^\/(chat\/\d+|mensajes\/s?[gde]:\d{8,15})$/.test(v) ? v : null;
	} catch {
		return null;
	}
}
function writeLastChat(agentId: number, suffix: string) {
	try {
		localStorage.setItem(LAST_CHAT(agentId), suffix);
	} catch {
		/* Private window or blocked storage: Chat opens the Principal next time. */
	}
}
const PAGE_SECTIONS: PageSection[] = [
	'artefactos',
	'programado',
	'apps',
	'canales',
	'boveda',
	'pocketbase',
	'trabajos',
	'ajustes',
];
const JOB_TAB_LABEL: Record<JobTab, string> = {
	flujo: 'Flujo',
	saga: 'Saga',
	conversaciones: 'Conversaciones',
	aprendizajes: 'Aprendizajes',
};
type Resource = 'browser' | 'terminal' | 'desktop';
const RESOURCES: Record<Resource, { label: string; hint: string; icon: LucideIcon }> = {
	browser: { label: 'Navegador', hint: 'Iniciar sesión o guardar métodos de pago', icon: Globe },
	terminal: { label: 'Terminal', hint: 'Correr comandos e instalar herramientas', icon: TerminalIcon },
	desktop: { label: 'Escritorio', hint: 'Ver y manejar toda la pantalla', icon: Monitor },
};
const TABS: Record<Tab, { label: string; icon: LucideIcon }> = {
	browser: { label: 'Navegador', icon: Globe },
	desktop: { label: 'Escritorio', icon: Monitor },
	activity: { label: 'Actividad', icon: ListChecks },
	terminal: { label: 'Terminal', icon: TerminalIcon },
	answer: { label: 'Respuesta', icon: MessageSquareText },
};
// xterm.js and noVNC load only when the owner opens their terminal or the desktop (#27).
const LiveTerminal = lazy(() => import('@/components/agent-computer').then((m) => ({ default: m.LiveTerminal })));
const Desktop = lazy(() => import('@/components/agent-computer').then((m) => ({ default: m.Desktop })));

export function AgentView({
	agent,
	me,
	settings,
	onBack,
	onChanged,
	chatId,
	computer,
	jobId,
	jobTab,
	jobItem,
	jobChat,
	whatsapp = false,
	whatsappChat,
	onRoute,
	artifact = null,
	section,
	settingsTab,
	settingsItem,
}: {
	agent: Agent;
	me: Person;
	settings: PublicSettings;
	onBack: () => void;
	onChanged: () => void;
	chatId?: number;
	/** #/agent/:id/browser: its browser, maximized. */
	/** #/agent/:id/browser|terminal|desktop: that resource of its computer, as big as the page allows. */
	computer?: Resource;
	artifact?: ArtifactTarget | null;
	/** #/agent/:id/job/:conversation[/flujo|saga|conversaciones[/:item]]: a trabajo's hub. */
	jobId?: number;
	jobTab?: JobTab;
	jobItem?: number;
	/** #/agent/:id/job/:conversation/conversaciones/<chat>: that chat of the trabajo's Conversaciones. */
	jobChat?: string;
	/** #/agent/:id/whatsapp[/<chat>]: its Conversaciones, all of its WhatsApp chats. */
	whatsapp?: boolean;
	whatsappChat?: string;
	/** #/agent/:id/artefactos|programado|apps|canales|boveda|trabajos|ajustes[/<tab>]: that section of its sidebar. */
	section?: PageSection;
	settingsTab?: AgentSettingsTab;
	/** #/agent/:id/ajustes/aprendizajes/:lesson: that lesson opened. */
	settingsItem?: number;
	/** Goes to another view of this agent: '' (Chat), '/chat/<id>', '/job/<id>', '/browser', '/<section>'. */
	onRoute: (suffix: string) => void;
}) {
	useTick(1000);
	const mine = agent.person_id === me.id;
	// Shared with me: I run tasks (chat, answers, queue); improving, configuring and driving its browser are the owner's.
	const canUse = mine || !!agent.shares?.includes(me.id);
	// A run is one person's task: its owner and whoever asked for it direct it; everyone else waits.
	const directs = (t: Task) => directsTask(t, me.id);
	const people = usePeople();

	// A trabajo's Conversaciones with no chat picked: its snapshot, the same chat view, under Trabajos.
	const jobSnapshot = !!jobId && jobTab === 'conversaciones' && !jobChat && mine;
	// The view under an open file is the one it was opened from.
	const routed = {
		mode: (section && section !== 'ajustes'
			? section
			: computer
				? 'browser'
				: chatId || jobSnapshot
					? 'chat'
					: jobId
						? 'job'
						: whatsapp
							? 'whatsapp'
							: // Chat (agents#30): its owner's chats with the agent and with people; others see its hub.
								mine
								? 'whatsapp'
								: 'hub') as Mode,
		chatId: chatId ?? (jobSnapshot ? jobId : undefined),
		whatsappChat,
		jobId,
		job: jobSnapshot,
		resource: computer ?? 'browser',
	};
	// Ajustes slides in over the view it was opened from, like a file's drawer.
	const settingsOpen = section === 'ajustes';
	const lastView = useRef(routed);
	if (!artifact && !settingsOpen) lastView.current = routed;
	const { mode, chatId: openChat, resource, jobId: openJob } = artifact || settingsOpen ? lastView.current : routed;
	/** #/agent/:id itself: Chat, which reopens its owner's last chat (or the Principal). */
	const chatHome = mine && !artifact && !section && !computer && !chatId && !jobId && !whatsapp;
	const suffixOf = (v: {
		mode: Mode;
		chatId?: number;
		jobId?: number;
		job?: boolean;
		resource?: Resource;
		whatsappChat?: string;
	}) =>
		v.mode === 'chat'
			? v.job
				? `/job/${v.chatId}/conversaciones`
				: `/chat/${v.chatId}`
			: v.mode === 'job'
				? `/job/${v.jobId}`
				: v.mode === 'browser'
					? `/${v.resource ?? 'browser'}`
					: v.mode === 'whatsapp'
						? `/mensajes${v.whatsappChat ? `/${v.whatsappChat}` : ''}`
						: PAGE_SECTIONS.includes(v.mode as PageSection)
							? `/${v.mode}`
							: '';

	const [conversations, setConversations] = useState<Conversation[]>([]);
	const [conversationsLoaded, setConversationsLoaded] = useState(false);
	const conversationState = useWorkConversations(
		{ ...agent, mine: canUse },
		me.id,
		conversations,
		setConversations,
		conversationsLoaded,
		true,
		mode === 'chat',
	);
	const [listVersion, setListVersion] = useState(0);
	const [listError, setListError] = useState('');
	const [listLoading, setListLoading] = useState(true);
	const [filesVersion, setFilesVersion] = useState(0);
	const [profileReset, setProfileReset] = useState(false);
	useEffect(() => {
		let alive = true;
		setListLoading(true);
		setListError('');
		conversationState
			.loadList()
			.then((c) => {
				if (!alive) return;
				setConversationsLoaded(true);
				setProfileReset(c.profileResetPending);
			})
			.catch((e) => alive && setListError(e.message))
			.finally(() => alive && setListLoading(false));
		return () => {
			alive = false;
		};
	}, [agent.id, listVersion]);
	// A run that ends changes «Recientes» (its time) and maybe «Archivos recientes».
	useEffect(
		() =>
			onTask((t) => {
				if (t.agent_id !== agent.id || isLive(t)) return;
				setListVersion((v) => v + 1);
				setFilesVersion((v) => v + 1);
			}),
		[agent.id],
	);

	// ---------- the chat in the URL ----------
	const opened = useRef<number | null>(null); // the chat this visit arrived at
	useEffect(() => {
		opened.current = null;
	}, [openChat, mode]);
	const chat = mode === 'chat' ? conversations.find((c) => c.id === openChat) : undefined;
	const missingChat = mode === 'chat' && conversationsLoaded && !chat;
	const jobOpen = mode === 'job' ? conversations.find((c) => c.id === openJob && !c.is_default) : undefined;
	useEffect(() => {
		if (!chat) return;
		// A closed chat reopens when its owner (or someone it is shared with) opens it, like picking a
		// closed tab from Recientes did; only on arriving, never because it was just closed here.
		// Others read it as it is.
		const arriving = opened.current !== chat.id;
		opened.current = chat.id;
		if (canUse && chat.archived_at) {
			if (arriving) void conversationState.archive(chat.id, false).catch((e) => setActionError((e as Error).message));
		} else if (conversationState.selected !== chat.id) void conversationState.select(chat.id);
	}, [chat?.id, chat?.archived_at, conversationState.selected]);

	// ---------- the work on screen: the agent's latest run (hub) or this chat's (chat) ----------
	const agentTask = conversationState.agentTask;
	const chatReady = mode === 'chat' && conversationState.selected === openChat;
	// Someone else's run comes redacted, with no conversation (runs always have one): it keeps the agent busy and
	// shows the scheduled callout, but it is not work this person can open.
	const othersRun = !!agentTask && agentTask.conversation_id == null;
	const baseTask = mode === 'chat' ? (chatReady ? conversationState.currentTask : null) : othersRun ? null : agentTask;
	const taskId = baseTask?.id ?? null;
	const [snapshot, setSnapshot] = useState<{
		id: number;
		data: BrowserSnapshot | null;
		loading: boolean;
		error: boolean;
	} | null>(null);
	const [detailError, setDetailError] = useState('');
	const [actionError, setActionError] = useState('');
	const [refresh, setRefresh] = useState(0);
	const [task, setTask] = useState<Task | null>(agent.task);
	const [events, setEvents] = useState<TaskEvent[]>([]);
	const [files, setFiles] = useState<Artifact[]>([]);
	const [tab, setTab] = useState<Tab>('browser');
	const pickedTab = useRef<number | null>(null);

	const connected = useConnected();
	useEffect(() => {
		if (connected) {
			setRefresh((v) => v + 1);
			if (mode === 'chat') void conversationState.refresh();
		}
	}, [connected]);
	useEffect(() => {
		let alive = true;
		setDetailError('');
		setEvents([]);
		setFiles([]);
		setSnapshot(null);
		if (!taskId) {
			setTask(null);
			return;
		}
		const merge = (a: TaskEvent[], b: TaskEvent[]) =>
			[...new Map([...a, ...b].map((e) => [e.id, e])).values()].sort((a, b) => a.id - b.id);
		api(`/tasks/${taskId}`)
			.then((r) => {
				if (!alive) return;
				if (r.task?.id !== taskId || r.task.agent_id !== agent.id) throw new Error('No se pudo cargar este turno.');
				setTask((t) => (t?.id === taskId && !isLive(t) && isLive(r.task) ? t : r.task));
				setEvents((es) => merge(r.events, es));
				setFiles(r.artifacts);
				if (!isLive(r.task)) {
					setSnapshot({ id: taskId, data: null, loading: true, error: false });
					void api(`/tasks/${taskId}/snapshot`)
						.then((s) => {
							if (alive) setSnapshot({ id: taskId, data: s.snapshot, loading: false, error: false });
						})
						.catch(() => {
							if (alive) setSnapshot({ id: taskId, data: null, loading: false, error: true });
						});
				}
			})
			.catch((e) => alive && setDetailError(e.message));
		const offE = onEvent((id, e) => {
			if (alive && id === taskId) setEvents((es) => merge(es, [e]));
		});
		const offT = onTask((t) => {
			if (!alive || t.id !== taskId) return;
			setTask(t);
			if (!isLive(t)) setRefresh((v) => v + 1);
		});
		return () => {
			alive = false;
			offE();
			offT();
		};
	}, [taskId, refresh, agent.id]);

	useWatch(agent.id, true);
	const shownTask = task?.id === taskId ? task : baseTask;
	const live = isLive(baseTask) && baseTask!.status !== 'queued';
	const shot = snapshot?.id === taskId ? snapshot : null;
	const action = async (fn: () => Promise<void>) => {
		setActionError('');
		try {
			await fn();
		} catch (e) {
			setActionError((e as Error).message);
		}
	};
	// Takeover: the agent's live run in any conversation; only its owner drives.
	const busyWith =
		agentTask &&
		isLive(agentTask) &&
		agentTask.kind !== 'browser' &&
		(agentTask.requested_by ?? null) !== (mine ? null : me.id)
			? (agentTask.requested_by_name ?? agent.owner)
			: null;
	const liveAgent = isLive(agentTask) ? agentTask : null;
	// Whoever it is shared with sees only that it is on a scheduled trabajo, and for how long (not which).
	const scheduledFor =
		!mine && liveAgent?.origin === 'cron' && liveAgent.kind !== 'browser'
			? (liveAgent.started_at ?? liveAgent.created_at)
			: null;
	const driving = mine && !!liveAgent?.control;
	// The owner's terminal and desktop (#27): only theirs, only while the computer is on.
	const computerOn = mine && !!liveAgent && ['running', 'blocked'].includes(liveAgent.status);
	const computerUpdate = useComputerUpdate({
		agentId: agent.id,
		revision: agent.config_revision ?? 1,
		imageRef: settings.sandboxImage,
		mine,
		busy: !!liveAgent,
		onChanged,
	});
	const navigate = (a: 'open' | 'back' | 'forward' | 'reload', url?: string) =>
		void action(() => api(`/tasks/${liveAgent!.id}/navigate`, { body: { action: a, url } }));
	useEffect(() => {
		// Taking control shows the browser, unless the owner chose another tab for that run (the
		// Computadora menu's terminal or desktop: a browser session is in control from the start).
		if (driving && pickedTab.current !== liveAgent?.id) setTab('browser');
	}, [driving]);
	// «Abrir navegador» opens the maximized browser view; it starts the browser run unless it is on.
	const browserOn = liveAgent?.kind === 'browser';
	const canOpenBrowser = mine && (!liveAgent || browserOn);
	const openBrowser = () =>
		void action(async () => {
			if (!browserOn) await api(`/agents/${agent.id}/browser`, { method: 'POST' });
			setTab('browser');
			onRoute('/browser');
		});
	// Menú Computadora (#27): the terminal or the desktop, in the work's tabs. With the computer off, a
	// session (the browser one) turns it on first; during a task it is that task's computer.
	// Its focused view; with the computer off, a session (the browser one) turns it on first. During a
	// task it is that task's computer.
	const openComputer = (which: Resource) =>
		which === 'browser' && canOpenBrowser
			? openBrowser()
			: void action(async () => {
					if (!liveAgent) await api(`/agents/${agent.id}/browser`, { method: 'POST' });
					onRoute(`/${which}`);
				});
	// The computer session ends from the Computadora menus: Chrome saves sessions, passwords and cards.
	const shutdown = () =>
		void action(async () => {
			await api(`/tasks/${liveAgent!.id}/close`, { method: 'POST' });
			// Closed from its own view: back to the hub, where the run finishes saving.
			if (mode === 'browser') onRoute('');
		});
	const shutdownItem = mine && browserOn && (
		<>
			<DropdownMenuSeparator />
			<DropdownMenuItem variant="destructive" onSelect={shutdown}>
				<Power aria-hidden="true" />
				<span className="grid">
					<span>Apagar computadora</span>
					<span className="text-2xs text-muted-foreground">Guarda sesiones, contraseñas y tarjetas del navegador</span>
				</span>
			</DropdownMenuItem>
		</>
	);
	const canOpen = (r: Resource) => (r === 'browser' ? canOpenBrowser || computerOn : !liveAgent || computerOn);
	// The menu itself: only the owner's, and not while someone else's task waits for the computer.
	const computerMenu = mine && (
		<DropdownMenu
			onOpenChange={(open) => {
				if (open) void computerUpdate.refresh();
			}}
		>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					size="sm"
					aria-label={computerOn ? 'Computadora (encendida)' : 'Computadora'}
					title={computerOn ? 'La computadora del agente está encendida' : 'La computadora del agente'}
					className={computerOn ? 'computer-on' : undefined}
				>
					<Computer />
					<span className="agent-action-label">Computadora</span>
					{computerUpdate.mark}
					<ChevronDown className="size-3.5 opacity-70" aria-hidden="true" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-72">
				<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
					{computerOn ? 'Encendida' : liveAgent ? 'Esperando turno' : 'Apagada: se enciende al elegir'}
				</DropdownMenuLabel>
				{(Object.keys(RESOURCES) as Resource[]).map((r) => {
					const { label, hint, icon: Icon } = RESOURCES[r];
					return (
						<DropdownMenuItem key={r} disabled={!canOpen(r)} onSelect={() => openComputer(r)}>
							<Icon aria-hidden="true" />
							<span className="grid">
								<span>{label}</span>
								<span className="text-2xs text-muted-foreground">{hint}</span>
							</span>
						</DropdownMenuItem>
					);
				})}
				{computerUpdate.menuItem}
				{shutdownItem}
			</DropdownMenuContent>
		</DropdownMenu>
	);

	/** The live run's controls: labelled buttons in the hub, icons in the chat view's bar. */
	const workActions = (compact: boolean) => {
		const Act = ({
			icon,
			label,
			title = label,
			onClick,
			danger,
			primary,
		}: {
			icon: LucideIcon;
			label: string;
			title?: string;
			onClick: () => void;
			danger?: boolean;
			primary?: boolean;
		}) => {
			const Icon = icon;
			return compact ? (
				<IconButton icon={icon} label={title} danger={danger} onClick={onClick} />
			) : (
				<Button
					variant={danger ? 'danger-outline' : primary ? 'default' : 'outline'}
					size="sm"
					title={title}
					aria-label={label}
					onClick={onClick}
				>
					<Icon />
					<span className="agent-action-label">{label}</span>
				</Button>
			);
		};
		return (
			<>
				{shot?.error && <Act icon={RotateCw} label="Reintentar captura" onClick={() => setRefresh((v) => v + 1)} />}
				{mine &&
					liveAgent?.kind === 'task' &&
					['running', 'blocked'].includes(liveAgent.status) &&
					!liveAgent.control && (
						<Act
							icon={Hand}
							label="Tomar control"
							title="Tomar el control del navegador; el agente queda en pausa"
							onClick={() => void action(() => api(`/tasks/${liveAgent.id}/control`, { body: { on: true } }))}
						/>
					)}
				{driving && liveAgent!.kind === 'task' && (
					<Act
						icon={Bot}
						label="Devolver control"
						title="Devolver el navegador al agente; sigue desde la página actual"
						primary
						onClick={() => void action(() => api(`/tasks/${liveAgent!.id}/control`, { body: { on: false } }))}
					/>
				)}
				{liveAgent && liveAgent.kind !== 'browser' && (directs(liveAgent) || me.admin) && (
					<Act
						icon={Square}
						label="Cancelar tarea"
						danger
						onClick={() =>
							void action(async () => {
								if (confirm('¿Cancelar la tarea? Se guarda lo que lleve.'))
									await api(`/tasks/${liveAgent.id}/cancel`, { method: 'POST' });
							})
						}
					/>
				)}
			</>
		);
	};

	// ---------- the work panels: one place in the hub, the right side of a chat ----------
	const browserRegion = useRef<HTMLDivElement>(null);
	const records = (chatReady && conversationState.pages[openChat!]?.records) || [];
	/** The agent's browser: live, under the owner's control, or the run's last screen. */
	const browserPane = (
		<div className="agent-browser" ref={browserRegion} tabIndex={-1} role="region" aria-label="Navegador del agente">
			<Browser
				fit
				agentId={agent.id}
				taskId={driving ? liveAgent!.id : taskId}
				live={driving || live}
				snapshot={shot?.data}
				loading={shot?.loading}
				error={shot?.error}
				control={driving}
				onNavigate={navigate}
			/>
		</div>
	);
	const footer = (
		<WorkFooter
			task={shownTask ?? null}
			agent={agent}
			chatHref={
				mode === 'hub' && shownTask && shownTask.kind !== 'browser'
					? `#/agent/${agent.id}/chat/${shownTask.conversation_id}`
					: undefined
			}
		/>
	);
	/** The work's tabs; the hub puts its footer under them, the chat view under its input. */
	const workPanels = (toolbarEnd?: ReactNode, withFooter = false) => (
		<>
			{detailError && (
				<div role="alert" className="error mb-3">
					{detailError}{' '}
					<Button size="sm" variant="outline" onClick={() => setRefresh((v) => v + 1)}>
						Reintentar turno
					</Button>
				</div>
			)}
			<Tabs
				value={tab}
				onValueChange={(value) => {
					pickedTab.current = taskId; // the owner's pick for this work stays
					setTab(value as Tab);
				}}
				className="agent-tabs"
			>
				<div className="work-toolbar">
					<TabsList aria-label="Detalle del turno">
						{(Object.keys(TABS) as Tab[])
							.filter((t) => t !== 'desktop' || computerOn)
							.map((t) => {
								const { label, icon: Icon } = TABS[t];
								return (
									<TabsTrigger key={t} value={t} aria-label={label} title={label}>
										<Icon aria-hidden="true" />
										<span className="work-tab-label">{label}</span>
									</TabsTrigger>
								);
							})}
					</TabsList>
					{toolbarEnd && (
						<div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">{toolbarEnd}</div>
					)}
				</div>
				<div className="agent-details work-body">
					<TabsContent value="browser" forceMount hidden={tab !== 'browser'} className="work-browser-panel">
						{browserPane}
					</TabsContent>
					<TabsContent value="activity" forceMount hidden={tab !== 'activity'}>
						<Activity events={task?.id === taskId ? events : []} />
					</TabsContent>
					{computerOn && (
						<TabsContent value="desktop" hidden={tab !== 'desktop'}>
							{tab === 'desktop' && (
								<Suspense fallback={null}>
									<Desktop agentId={agent.id} />
								</Suspense>
							)}
						</TabsContent>
					)}
					<TabsContent value="terminal" forceMount hidden={tab !== 'terminal'}>
						{task?.id === taskId && <McpRequests taskId={taskId} events={events} mine={mine} />}
						<Terminal events={task?.id === taskId ? events : []} />
					</TabsContent>
					<TabsContent value="answer" forceMount hidden={tab !== 'answer'}>
						<ScrollArea
							className="work-content-scroll"
							viewportProps={{ tabIndex: 0, 'aria-label': 'Respuesta del turno' }}
						>
							<div className="work-content">
								<Answer task={shownTask} files={task?.id === taskId ? files : []} />
							</div>
						</ScrollArea>
					</TabsContent>
				</div>
			</Tabs>
			{withFooter && footer}
		</>
	);

	// ---------- header pieces ----------
	// «Compartir» (the stream's or the app sidebar's menu): Ajustes, at its Compartir section.
	const [shareAt, setShareAt] = useState<number | null>(null);
	useEffect(() => {
		if (!mine) return;
		const take = () => {
			const at = takeShareRequest(agent.id);
			if (!at) return;
			setShareAt(at);
			onRoute('/ajustes/general');
		};
		take();
		window.addEventListener(SHARE_REQUEST, take);
		return () => window.removeEventListener(SHARE_REQUEST, take);
	}, [agent.id, mine]);
	const errors = actionError && (
		<p role="alert" className="error agent-view-error">
			{actionError}
		</p>
	);

	// ---------- the chat view's layout ----------
	const chatView = useRef<HTMLDivElement>(null);
	// The chat's work (agents#30): a peek that is always there once the chat has runs (or the agent works
	// for it right now); clicked, a modal with the work's tabs.
	const hasWork = !!chat && (chat.runs > 0 || records.length > 0 || !!baseTask);
	const [workOpen, setWorkOpen] = useState(false);
	useEffect(() => setWorkOpen(false), [openChat]);

	const peekEvents = task?.id === taskId ? events : [];
	const browserStep = (e: TaskEvent) =>
		e.kind === 'tool' && (e.data.name === 'browser' || /agent-browser/.test(e.data.summary ?? ''));
	// The work's first panel tab: the browser if it ever used it (a blank page never used does not count).
	const browserActive =
		driving || (!!shot?.data?.url && shot.data.url !== 'about:blank') || peekEvents.some(browserStep);
	// The peek follows what the agent does now: the browser while it uses it (its last tool, or a browser
	// step in the last 30 s so it does not flicker between steps), its activity once it moves on or ends.
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!live) return;
		const timer = setInterval(() => setNow(Date.now()), 5000);
		return () => clearInterval(timer);
	}, [live]);
	const tools = peekEvents.filter((e) => e.kind === 'tool');
	const lastTool = tools.reduce<TaskEvent | null>((a, e) => (!a || e.at >= a.at ? e : a), null);
	const lastBrowser = tools.filter(browserStep).reduce((a, e) => Math.max(a, e.at), 0);
	const usingBrowser = driving || (live && ((!!lastTool && browserStep(lastTool)) || now - lastBrowser < 30_000));
	// The work's first view: the browser when it uses it; otherwise its terminal (if it ran commands) or
	// its activity. Until the owner picks a tab for this work.
	const ranCommands = peekEvents.some((e) => e.kind === 'tool');
	useEffect(() => {
		if (pickedTab.current === taskId || driving) return;
		setTab(browserActive ? 'browser' : ranCommands ? 'terminal' : 'activity');
	}, [taskId, browserActive, ranCommands, driving]);
	// ---------- the hub's stage: what the current work does now, with no tabs ----------
	const frameNow = useFrame(agent.id);
	const stageView: Tab = driving
		? 'browser'
		: live
			? usingBrowser
				? 'browser'
				: ranCommands
					? 'terminal'
					: 'activity'
			: browserActive
				? 'browser'
				: shownTask?.answer
					? 'answer'
					: ranCommands
						? 'terminal'
						: 'activity';
	const stageFrame = frameNow && frameNow.taskId === (driving ? liveAgent!.id : taskId) ? frameNow.jpeg : null;
	const stageBackdrop =
		stageView === 'browser' ? (live || driving ? stageFrame : (shot?.data?.jpeg ?? stageFrame)) : null;
	const stageJob = conversations.find((c) => c.id === shownTask?.conversation_id) ?? null;
	const stageHref =
		driving || !shownTask
			? undefined
			: shownTask.kind === 'browser'
				? `#/agent/${agent.id}/browser`
				: `#/agent/${agent.id}/chat/${shownTask.conversation_id}`;
	const stageBody =
		!shownTask && !driving ? (
			<div className="hub-stage-idle">
				<Character seed={agent.seed} state={stateOf(agent)} size={96} />
				<p>Sin trabajo todavía</p>
			</div>
		) : stageView === 'browser' ? (
			browserPane
		) : stageView === 'terminal' ? (
			<Terminal events={peekEvents} />
		) : stageView === 'answer' ? (
			<ScrollArea className="work-content-scroll" viewportProps={{ 'aria-label': 'Respuesta del turno' }}>
				<div className="work-content">
					<Answer task={shownTask} files={task?.id === taskId ? files : []} />
				</div>
			</ScrollArea>
		) : (
			<Activity events={peekEvents} />
		);
	// «Nuevo trabajo»: a new conversation, opened to write in. An empty one already open is reused.
	const [creating, setCreating] = useState(false);
	const newJob = () =>
		void action(async () => {
			const empty = conversations.find((c) => !c.is_default && c.status === 'open' && !c.runs && !c.live);
			if (empty) return onRoute(`/chat/${empty.id}`);
			setCreating(true);
			try {
				const { conversation } = await api<{ conversation: Conversation }>(`/agents/${agent.id}/conversations`, {
					method: 'POST',
					body: { requestId: crypto.randomUUID() },
				});
				setConversations((cs) => [conversation, ...cs.filter((x) => x.id !== conversation.id)]);
				onRoute(`/chat/${conversation.id}`);
			} finally {
				setCreating(false);
			}
		});
	const principal = conversations.find((c) => c.is_default);
	/** The conversation with the agent, pinned on top of Conversaciones. */
	const pinnedOf = (c: Conversation) => ({
		href: isTrabajo(c, mine) ? `#/agent/${agent.id}/job/${c.id}/conversaciones` : `#/agent/${agent.id}/chat/${c.id}`,
		title: c.is_default ? 'Conversación principal' : 'Con el agente',
		sub: `${c.is_default ? `Con ${agent.name}` : c.title}${c.last_at ? ` · ${ago(c.last_at)}` : ''}`,
		principal: c.is_default,
		live: !!c.live,
		origin: c.origin,
	});
	// ---------- Chat: its owner's last chat, remembered in this browser ----------
	/** In Chat's header: its computer; its owner's (its trabajos are a sidebar section). */
	const chatTools = mine && computerMenu;
	const replaceRoute = (suffix: string) => {
		history.replaceState(null, '', `#/agent/${agent.id}${suffix}`);
		dispatchEvent(new HashChangeEvent('hashchange'));
	};
	const shownSuffix = artifact || settingsOpen ? '' : suffixOf(routed);
	useEffect(() => {
		if (mine && /^\/(chat\/\d+|mensajes\/s?[gde]:\d{8,15})$/.test(shownSuffix)) writeLastChat(agent.id, shownSuffix);
	}, [shownSuffix]);
	useEffect(() => {
		if (!chatHome || !conversationsLoaded) return;
		const last = readLastChat(agent.id);
		const id = last?.match(/^\/chat\/(\d+)$/)?.[1];
		const ok = last && (id ? conversations.some((c) => c.id === Number(id) && !c.archived_at && c.is_default) : true);
		const to = ok ? last : principal ? `/chat/${principal.id}` : null;
		if (to) replaceRoute(to);
	}, [chatHome, conversationsLoaded]);
	const page = chatReady ? conversationState.pages[openChat!] : undefined;
	const latest = page?.records?.[page.records.length - 1];
	// Chat is for conversations: a trabajo's chat (an old link, a search result) opens under Trabajos, in its
	// Conversaciones (angel, 10-dic-2026).
	useEffect(() => {
		if (mode === 'chat' && !jobSnapshot && chat && isTrabajo(chat, mine) && !artifact && !settingsOpen)
			replaceRoute(`/job/${chat.id}/conversaciones`);
	}, [mode, chat?.id, chat?.requester?.kind, jobSnapshot]);
	const inTrabajos = mode === 'job' || (mode === 'chat' && isTrabajo(chat, mine));

	// ---------- the sidebar: its sections ----------
	const isSection = PAGE_SECTIONS.includes(mode as PageSection);
	const activeSection: AgentSection = isSection ? (mode as PageSection) : inTrabajos ? 'trabajos' : 'chat';
	const sections: AgentSection[] = mine
		? ['chat', 'artefactos', 'programado', 'apps', 'canales', 'boveda', 'pocketbase', 'trabajos', 'ajustes']
		: ['chat', 'artefactos', ...(me.admin ? (['pocketbase', 'ajustes'] as const) : [])];
	const ownerOnly = <p className="muted">Sólo su dueño ve esta sección.</p>;
	const settingsSlide = useSlidePhase(settingsOpen);
	// While it slides out, Ajustes keeps the section it showed.
	const lastSettingsTab = useRef(settingsTab);
	if (settingsOpen) lastSettingsTab.current = settingsTab;

	return (
		<AgentFrame
			sidebar={
				<AgentSidebar
					agent={agent}
					active={settingsOpen ? 'ajustes' : activeSection}
					sections={sections}
					workState={liveAgent ? (liveAgent.status === 'blocked' ? 'waiting' : 'working') : undefined}
				/>
			}
			overlay={
				settingsSlide.shown &&
				(mine || me.admin) && (
					<div
						className="slide-panel"
						data-phase={settingsSlide.phase}
						onAnimationEnd={settingsSlide.onAnimationEnd}
						inert={!settingsOpen || undefined}
					>
						<AgentSettings
							agent={{ ...agent, task: agentTask }}
							settings={settings}
							mine={mine}
							profileReset={profileReset}
							onProfileReset={setProfileReset}
							onChanged={onChanged}
							onDeleted={() => {
								onChanged();
								onBack();
							}}
							tab={lastSettingsTab.current}
							item={settingsItem}
							backHref={`#/agent/${agent.id}${suffixOf(lastView.current)}`}
							shareAt={shareAt}
						/>
					</div>
				)
			}
		>
			<div
				className="page agent-view"
				// A trabajo's Conversaciones is laid out as the agent's: edge to edge.
				data-view={mode === 'job' && jobTab === 'conversaciones' && mine ? 'whatsapp' : isSection ? 'section' : mode}
			>
				{computerUpdate.dialog}
				{mode === 'artefactos' && <AgentArtifacts agentId={agent.id} version={filesVersion} />}
				{mode === 'programado' && (mine ? <AgentSchedules agentId={agent.id} harness={agent.harness} /> : ownerOnly)}
				{mode === 'apps' && (mine ? <AgentApps agent={agent} onBrowser={onChanged} /> : ownerOnly)}
				{mode === 'canales' && (mine ? <Channels agentId={agent.id} /> : ownerOnly)}
				{mode === 'boveda' && (mine ? <AgentVault agent={agent} /> : ownerOnly)}
				{mode === 'pocketbase' && (mine || me.admin ? <AgentPocketBase agentId={agent.id} /> : ownerOnly)}
				{mode === 'trabajos' && (mine ? <AgentJobsTable agentId={agent.id} /> : ownerOnly)}
				{mode === 'hub' && (
					<div className="agent-hub">
						<HubStage
							backdrop={stageBackdrop}
							surface={stageView === 'browser' || stageView === 'terminal' ? 'dark' : 'card'}
							href={stageHref}
							label={stageJob && !stageJob.is_default ? `Abrir el trabajo #${stageJob.id}` : 'Abrir el trabajo'}
							view={TABS[stageView].label}
							live={live || driving}
						>
							{stageBody}
						</HubStage>
						{errors}
						{detailError && (
							<div role="alert" className="error">
								{detailError}{' '}
								<Button size="sm" variant="outline" onClick={() => setRefresh((v) => v + 1)}>
									Reintentar turno
								</Button>
							</div>
						)}
						<StreamInfo
							agent={{ ...agent, task: agentTask }}
							settings={settings}
							mine={mine}
							task={shownTask ?? null}
							job={stageJob}
							live={live || driving}
							onBack={onBack}
							people={crewOf(agent, people)}
							onShare={
								mine
									? () => {
											setShareAt(Date.now());
											onRoute('/ajustes/general');
										}
									: undefined
							}
							actions={
								<>
									{computerMenu}
									<Button
										size="sm"
										className="stream-new-job"
										onClick={newJob}
										disabled={!canUse || creating}
										aria-label="Nuevo trabajo"
										title={
											canUse ? 'Abrir un trabajo nuevo' : 'Sólo su dueño y quienes lo tienen compartido le dan trabajo.'
										}
									>
										<Plus aria-hidden="true" />
										<span className="agent-action-label">Nuevo trabajo</span>
									</Button>
								</>
							}
							workActions={workActions(false)}
						/>
						{/* Its trabajos stay here until they become cards in the chat (agents#30 M2). */}
						<JobGallery
							agentId={agent.id}
							conversations={conversations}
							loading={listLoading}
							error={listError}
							onRetry={() => setListVersion((v) => v + 1)}
							mine={mine}
							onChanged={() => setListVersion((v) => v + 1)}
						/>
					</div>
				)}
				{mode === 'job' && (
					<>
						<HeaderSlot>
							<nav aria-label="Ruta" className="flex min-w-0 items-center gap-1 text-sm">
								<a href={`#/agent/${agent.id}${mine ? '/trabajos' : ''}`} className="breadcrumb-link">
									{agent.name}
								</a>
								<span className="text-muted-foreground" aria-hidden="true">
									/
								</span>
								{jobTab ? (
									<>
										<a href={`#/agent/${agent.id}/job/${openJob}`} className="breadcrumb-link">
											Trabajo #{openJob}
										</a>
										<span className="text-muted-foreground" aria-hidden="true">
											/
										</span>
										<span className="truncate">{JOB_TAB_LABEL[jobTab]}</span>
									</>
								) : (
									<span className="truncate">Trabajo #{openJob}</span>
								)}
							</nav>
						</HeaderSlot>
						{errors}
						<div className={jobTab === 'conversaciones' && mine ? 'agent-chats-page' : 'agent-hub'}>
							{jobOpen && jobTab === 'conversaciones' && mine ? (
								<JobFrame agentId={agent.id} conversation={jobOpen}>
									<AgentChats
										agentId={agent.id}
										agentName={agent.name}
										models={settings.models}
										conversationId={jobOpen.id}
										chat={jobChat}
										onChat={(c) => onRoute(`/job/${jobOpen.id}/conversaciones${c ? `/${c}` : ''}`)}
										pinned={pinnedOf(jobOpen)}
									/>
								</JobFrame>
							) : jobOpen ? (
								<JobHub
									agentId={agent.id}
									agentName={agent.name}
									conversation={jobOpen}
									mine={mine}
									tab={jobTab}
									item={jobItem}
									onRoute={onRoute}
									onChanged={() => setListVersion((v) => v + 1)}
								/>
							) : conversationsLoaded ? (
								<p className="muted">
									Ese trabajo no existe.{' '}
									<a href={`#/agent/${agent.id}`} className="underline">
										Volver a {agent.name}
									</a>
								</p>
							) : (
								<p role="status" className="muted small">
									Cargando trabajo…
								</p>
							)}
						</div>
					</>
				)}
				{(mode === 'whatsapp' || mode === 'chat') && (
					<>
						<HeaderSlot>
							<nav aria-label="Ruta" className="flex min-w-0 items-center gap-1 text-sm">
								<a href={`#/agent/${agent.id}${mine ? '/trabajos' : ''}`} className="breadcrumb-link">
									{agent.name}
								</a>
								{mode === 'chat' && (
									<>
										<span className="text-muted-foreground" aria-hidden="true">
											/
										</span>
										{/* A trabajo: its number and title, cut with an ellipsis; it is not renamed, closed or switched from here
										    (angel, 10-dic-2026). The Principal keeps its menu. */}
										{chat && isTrabajo(chat, mine) ? (
											<>
												<a href={`#/agent/${agent.id}/job/${chat.id}`} className="breadcrumb-link shrink-0">
													Trabajo #{chat.id}
												</a>
												<span className="text-muted-foreground" aria-hidden="true">
													/
												</span>
												<span className="min-w-0 truncate font-medium" title={chat.title ?? undefined}>
													{chat.title || 'Sin título'}
												</span>
											</>
										) : (
											<ConversationMenu
												agentId={agent.id}
												conversation={chat}
												conversations={conversations}
												canManage={canUse}
												onRename={async (title) => {
													const { conversation } = await api<{ conversation: Conversation }>(
														`/agents/${agent.id}/conversations/${chat!.id}`,
														{ method: 'PATCH', body: { title } },
													);
													setConversations((cs) => cs.map((c) => (c.id === conversation.id ? conversation : c)));
												}}
												onArchive={(archived) =>
													action(async () => {
														// Closing leaves the chat first, so nothing here reopens it.
														if (archived) onRoute('/mensajes');
														await conversationState.archive(chat!.id, archived);
													})
												}
											/>
										)}
									</>
								)}
							</nav>
							<div className="ml-auto flex shrink-0 items-center gap-0.5" aria-label="Acciones del chat">
								{/* Only the live run's controls, while there is one. */}
								{mode === 'chat' && workActions(true)}
								{chatTools}
							</div>
						</HeaderSlot>
						{errors}
						{(() => {
							const view = mode === 'chat' && (
								<div ref={chatView} className="chat-view">
									{hasWork && !missingChat && (
										// A small live view, top right (or where it was dragged); it opens the work's modal. The
										// browser when the work uses it; otherwise its latest activity.
										<WorkPeek onOpen={() => setWorkOpen(true)}>
											{usingBrowser ? (
												<Browser
													compact
													agentId={agent.id}
													taskId={driving ? liveAgent!.id : taskId}
													live={driving || live}
													snapshot={shot?.data}
													loading={shot?.loading}
													error={shot?.error}
												/>
											) : (
												<PeekActivity events={peekEvents} live={live} />
											)}
										</WorkPeek>
									)}
									{missingChat ? (
										<div className="empty">
											<p>Ese chat no existe o ya no es de este agente.</p>
											<Button variant="outline" size="sm" className="mt-3" onClick={() => onRoute('/mensajes')}>
												Ver sus chats
											</Button>
										</div>
									) : (
										<div className="chat-pane">
											{chat && chatReady ? (
												<WorkChat
													key={chat.id}
													agent={{ ...agent, mine: canUse }}
													owns={mine}
													busyWith={busyWith}
													notice={scheduledFor !== null && <ScheduledCallout since={scheduledFor} />}
													directs={directs}
													conversation={chat}
													principalId={principal?.id}
													records={page?.records ?? []}
													inputs={page?.inputs ?? []}
													waitingForComputer={isLive(agentTask) && agentTask?.conversation_id !== chat.id}
													task={latest?.task ?? null}
													events={latest?.events ?? []}
													files={latest?.artifacts ?? []}
													historical={false}
													footer={baseTask ? footer : undefined}
													composerActions={
														hasWork && (
															<Button
																type="button"
																variant="outline"
																size="sm"
																aria-haspopup="dialog"
																title="Ver el turno"
																onClick={() => setWorkOpen(true)}
															>
																<span className="work-toggle-icon" data-live={live || undefined}>
																	<MonitorPlay aria-hidden="true" />
																</span>
																Turno
																{live && <span className="sr-only">(trabajando)</span>}
															</Button>
														)
													}
													active={mode === 'chat' && !artifact && !workOpen}
													loading={!page?.records && !page?.error}
													loadError={page?.error}
													hasEarlier={page?.hasEarlier}
													onLoadEarlier={() => conversationState.load(chat.id, true)}
													onRefresh={() => conversationState.load(chat.id)}
												/>
											) : (
												<p role="status" className="muted p-4">
													Cargando chat…
												</p>
											)}
										</div>
									)}
									<Dialog open={workOpen && hasWork} onOpenChange={setWorkOpen}>
										<DialogContent
											showCloseButton={false}
											className="work-dialog flex h-[min(56rem,calc(100svh-2rem))] w-[calc(100vw-2rem)] max-w-7xl flex-col gap-0 overflow-hidden p-0 sm:max-w-7xl"
										>
											<DialogTitle className="sr-only">Turno</DialogTitle>
											<DialogDescription className="sr-only">
												Lo que hace el agente en este chat: navegador, actividad, terminal y respuesta.
											</DialogDescription>
											<div className="chat-work">
												{workPanels(
													<>
														{workActions(false)}
														<IconButton icon={X} label="Cerrar" onClick={() => setWorkOpen(false)} />
													</>,
													true,
												)}
											</div>
										</DialogContent>
									</Dialog>
								</div>
							);
							// Whoever it is shared with sees the chat alone; its owner, among all of its chats (with people
							// on WhatsApp and with the agent), always the same list so an opened chat slides in over it.
							if (!mine) return view || <p className="muted">Sólo su dueño ve sus conversaciones de WhatsApp.</p>;
							// A trabajo's snapshot: among its own chats, framed, under Trabajos.
							if (jobSnapshot && chat && !chat.is_default)
								return (
									<div className="agent-chats-page">
										<JobFrame agentId={agent.id} conversation={chat}>
											<AgentChats
												agentId={agent.id}
												agentName={agent.name}
												models={settings.models}
												conversationId={chat.id}
												onChat={(c) => onRoute(`/job/${chat.id}/conversaciones${c ? `/${c}` : ''}`)}
												pinned={pinnedOf(chat)}
												pinnedOpen
											>
												{view}
											</AgentChats>
										</JobFrame>
									</div>
								);
							return (
								<div className="agent-chats-page">
									<AgentChats
										agentId={agent.id}
										agentName={agent.name}
										models={settings.models}
										chat={mode === 'whatsapp' ? whatsappChat : undefined}
										onChat={(c) => onRoute(`/mensajes${c ? `/${c}` : ''}`)}
										pinned={principal ? pinnedOf(principal) : undefined}
										pinnedOpen={mode === 'chat'}
										onTrabajo={(id) => id && onRoute(`/job/${id}/conversaciones`)}
									>
										{view}
									</AgentChats>
								</div>
							);
						})()}
					</>
				)}
				{mode === 'browser' && (
					<>
						<HeaderSlot>
							<nav aria-label="Ruta" className="flex min-w-0 items-center gap-1 text-sm">
								<a href={`#/agent/${agent.id}${mine ? '/trabajos' : ''}`} className="breadcrumb-link">
									{agent.name}
								</a>
								<span className="text-muted-foreground" aria-hidden="true">
									/
								</span>
								{mine ? (
									// Switches between the computer's browser, terminal and desktop, all focused.
									<DropdownMenu
										onOpenChange={(open) => {
											if (open) void computerUpdate.refresh();
										}}
									>
										<DropdownMenuTrigger asChild>
											<Button
												variant="ghost"
												size="sm"
												className={`gap-1.5 px-1.5 font-semibold${computerOn ? ' computer-on border' : ''}`}
												aria-current="page"
											>
												{(() => {
													const Icon = RESOURCES[resource].icon;
													return <Icon aria-hidden="true" />;
												})()}
												{RESOURCES[resource].label}
												{computerUpdate.mark}
												<ChevronDown className="size-3.5 opacity-70" aria-hidden="true" />
											</Button>
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start" className="w-72">
											{(Object.keys(RESOURCES) as Resource[]).map((r) => {
												const { label, hint, icon: Icon } = RESOURCES[r];
												return (
													<DropdownMenuItem
														key={r}
														disabled={r === resource || !canOpen(r)}
														onSelect={() => openComputer(r)}
													>
														<Icon aria-hidden="true" />
														<span className="grid">
															<span>{label}</span>
															<span className="text-2xs text-muted-foreground">{hint}</span>
														</span>
													</DropdownMenuItem>
												);
											})}
											{computerUpdate.menuItem}
											{shutdownItem}
										</DropdownMenuContent>
									</DropdownMenu>
								) : (
									<span className="truncate px-1.5 font-semibold" aria-current="page">
										{RESOURCES[resource].label}
									</span>
								)}
							</nav>
							<div className="ml-auto flex shrink-0 items-center gap-0.5" aria-label="Acciones de la computadora">
								{workActions(true)}
								{resource === 'browser' && canOpenBrowser && !browserOn && (
									<IconButton icon={Globe} label="Abrir navegador" onClick={openBrowser} />
								)}
							</div>
						</HeaderSlot>
						{errors}
						{resource === 'browser' ? (
							<div className="browser-focus">{browserPane}</div>
						) : (
							<div className="browser-focus flex-col">
								{!mine ? (
									<p className="muted">Sólo el dueño del agente usa su terminal y su escritorio.</p>
								) : computerOn ? (
									<Suspense fallback={null}>
										{resource === 'terminal' ? (
											<LiveTerminal fill agentId={agent.id} onClose={() => onRoute('')} />
										) : (
											<Desktop fill agentId={agent.id} />
										)}
									</Suspense>
								) : (
									<div className="grid place-items-center gap-3 py-16 text-center" role="status">
										<p className="muted">
											{liveAgent ? 'Encendiendo la computadora del agente…' : 'La computadora del agente está apagada.'}
										</p>
										{!liveAgent && (
											<Button size="sm" onClick={() => openComputer(resource)}>
												<Computer aria-hidden="true" />
												Encender
											</Button>
										)}
									</div>
								)}
							</div>
						)}
					</>
				)}
				<ArtifactDrawer target={artifact} agentId={agent.id} onClose={() => onRoute(suffixOf(lastView.current))} />
			</div>
		</AgentFrame>
	);
}

/** Newest first: near the top it stays at the top, where the new lines arrive; scrolled down to read
 * something older, the browser's scroll anchoring keeps that place while lines push in above. */
function useStickToTop(dep: unknown) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = ref.current;
		if (el && el.scrollTop < 120) el.scrollTop = 0;
	}, [dep]);
	return ref;
}

function Activity({ events }: { events: TaskEvent[] }) {
	// The newest at the top, pushing the older ones down.
	const shown = events.filter((e) => e.kind !== 'tool_end' && !(e.kind === 'system' && e.data?.stderr)).reverse();
	const ref = useStickToTop(shown.length);
	return (
		<ScrollArea
			className="work-content-scroll"
			viewportProps={{ ref, tabIndex: 0, 'aria-label': 'Actividad del turno' }}
		>
			<div className="log work-content">
				{shown.map((e) => (
					<div key={e.id} className={`ev ev-${e.kind}`}>
						<span className="t">{new Date(e.at).toLocaleTimeString('es-MX')}</span>
						<EventBody e={e} />
					</div>
				))}
				{!shown.length && <p className="muted">Nada todavía.</p>}
			</div>
		</ScrollArea>
	);
}

/** The peek without a browser: the work's latest activity, newest first. */
function PeekActivity({ events, live }: { events: TaskEvent[]; live: boolean }) {
	const latest = events
		.filter((e) => e.kind !== 'tool_end' && !(e.kind === 'system' && e.data?.stderr))
		.slice(-6)
		.reverse();
	return (
		<div className="peek-activity">
			<p className="peek-activity-bar">
				<span className={live ? 'peek-activity-dot' : 'peek-activity-dot peek-activity-dot-off'} aria-hidden="true" />
				Actividad
			</p>
			<div className="log peek-activity-log">
				{latest.map((e) => (
					<div key={e.id} className={`ev ev-${e.kind}`}>
						<EventBody e={e} />
					</div>
				))}
				{!latest.length && <p className="muted">Nada todavía.</p>}
			</div>
		</div>
	);
}

function EventBody({ e }: { e: TaskEvent }) {
	switch (e.kind) {
		case 'text':
			return <span className="say">{readable(e.data.text)}</span>;
		case 'tool': {
			const Icon =
				e.data.name === 'bash' && /agent-browser/.test(e.data.summary)
					? Globe
					: e.data.name === 'bash'
						? TerminalIcon
						: Pencil;
			return (
				<span className="tool">
					<Icon aria-hidden="true" /> {e.data.summary}
				</span>
			);
		}
		case 'steer':
			return (
				<span className="human">
					<Compass aria-hidden="true" /> Steer: {e.data.text}
				</span>
			);
		case 'follow_up':
			return (
				<span className="human">
					<Plus aria-hidden="true" /> Al terminar: {e.data.text}
				</span>
			);
		case 'blocked':
			return (
				<span className="blocked">
					<Hand aria-hidden="true" /> Atascado: {e.data.reason}
				</span>
			);
		case 'help_answer':
		case 'help_reply':
			return (
				<span className="human">
					<Compass aria-hidden="true" /> Respuesta: {e.data.text}
				</span>
			);
		case 'help_expired':
			return <span className="muted">La solicitud terminó antes de entregar la respuesta.</span>;
		case 'help_item':
			return (
				<span className="human">
					<Compass aria-hidden="true" />{' '}
					{e.data.state === 'dismissed'
						? `Descartado: ${e.data.id}${e.data.by ? ` (en su lugar: ${e.data.by})` : ''}`
						: `Resuelto: ${e.data.id}`}
				</span>
			);
		case 'control':
			return (
				<span className="human">
					<Hand aria-hidden="true" />{' '}
					{e.data.browser
						? 'Navegador abierto: el control es de su dueño'
						: e.data.on
							? 'El dueño tomó el control del navegador; el agente queda en pausa'
							: 'El dueño devolvió el control al agente'}
				</span>
			);
		case 'credential':
			return (
				<span className={e.data.ok ? 'tool' : 'error'}>
					<KeyRound aria-hidden="true" />{' '}
					{e.data.ok ? `Usó el acceso «${e.data.name}»` : `Pidió «${e.data.name}»: ${e.data.error}`}
				</span>
			);
		case 'status':
			return (
				<span className="status">
					— {e.data.status}
					{e.data.reason ? `: ${e.data.reason}` : ''}
				</span>
			);
		case 'error':
			return (
				<span className="error">
					<TriangleAlert aria-hidden="true" /> {e.data.message}
				</span>
			);
		case 'mcp_request':
			return (
				<span className="muted">
					{e.data.status === 'added'
						? `MCP «${e.data.name}» agregado a los Accesos del dueño y concedido.`
						: e.data.status === 'discarded'
							? `MCP «${e.data.name}» descartado.`
							: `Pidieron agregar el MCP «${e.data.name}» (${e.data.url}); lo confirma el dueño en Terminal.`}
				</span>
			);
		case 'self_change':
			return <span className="muted">Se ajustó: {e.data.summary}</span>;
		case 'self_change_undone':
			return <span className="muted">Su dueño deshizo el cambio #{e.data.id}.</span>;
		case 'access_check': {
			const failed = [
				...(e.data.tools?.ok === false ? ['CLI'] : []),
				...(e.data.mcp ?? [])
					.filter((m: { ok: boolean | null }) => m.ok === false)
					.map((m: { name: string }) => m.name),
				...(e.data.undelivered ?? []),
			];
			return (
				<span className="muted">
					{failed.length
						? `Accesos comprobados, con fallas: ${failed.join(', ')}.`
						: 'Accesos comprobados: herramientas, MCP y variables listos.'}
				</span>
			);
		}
		default:
			return <span className="muted">{e.data.message ?? JSON.stringify(e.data)}</span>;
	}
}

function Terminal({ events }: { events: TaskEvent[] }) {
	const lines = useMemo(() => events.filter((e) => e.kind === 'tool' || e.kind === 'tool_end'), [events]);
	// The newest command at the top, each one still above its own output.
	const blocks = useMemo(() => {
		const out: TaskEvent[][] = [];
		for (const e of lines) {
			if (e.kind === 'tool' || !out.length) out.push([e]);
			else out.at(-1)!.push(e);
		}
		return out.reverse();
	}, [lines]);
	const ref = useStickToTop(lines.length);
	return (
		<ScrollArea
			className="work-content-scroll work-terminal-scroll"
			viewportProps={{ ref, tabIndex: 0, 'aria-label': 'Terminal del turno' }}
		>
			<div className="terminal work-content">
				{blocks.flat().map((e) =>
					e.kind === 'tool' ? (
						<div key={e.id} className="cmd">
							<span className="prompt-sign">
								{e.data.name === 'bash' ? 'agent@agents:~/work$' : `[${e.data.name}]`}
							</span>{' '}
							{e.data.summary}
						</div>
					) : (
						<pre key={e.id} className={e.data.isError ? 'out err' : 'out'}>
							{e.data.output || ' '}
						</pre>
					),
				)}
				{!lines.length && <span className="muted">La terminal es del agente: aquí sólo se ve lo que ejecuta.</span>}
			</div>
		</ScrollArea>
	);
}

/** The answer: the agent's last message, as markdown (no raw HTML), and the files it left in ~/work/out. */
function Answer({ task, files }: { task: Task | null; files: Artifact[] }) {
	if (!task) return <p className="muted pad">Sin tarea.</p>;

	return (
		<div className="result">
			{task.answer ? (
				<ArtifactMarkdown text={task.answer} agentId={task.agent_id} runId={task.id} files={files} />
			) : (
				<p className="muted">
					{isLive(task)
						? 'Todavía trabajando: la respuesta aparece cuando el agente escribe.'
						: 'Esta tarea terminó sin respuesta.'}
				</p>
			)}
			<ArtifactCards files={files} agentId={task.agent_id} runId={task.id} />
		</div>
	);
}
