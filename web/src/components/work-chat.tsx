import { cn } from '@/lib/utils';
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from 'react';
import {
	AssistantRuntimeProvider,
	ComposerPrimitive,
	MessagePrimitive,
	QueueItemPrimitive,
	ThreadPrimitive,
	useAuiState,
	useExternalStoreRuntime,
	MessageNotSentError,
	type ExternalThreadQueueAdapter,
} from '@assistant-ui/react';
import { ArrowUp, Globe, LoaderCircle, MessageSquare, Pencil, Square, Terminal, X } from 'lucide-react';
import {
	api,
	isLive,
	type Agent,
	type Artifact,
	type Task,
	type TaskEvent,
	type WorkRecord,
	type ConversationInput,
	type Conversation,
	type InterviewAnswers,
	type Question,
	type SecretRequest,
} from '@/api';
import { workTranscript, type WorkBinding } from '@/lib/work-transcript';
import { useStepLog } from '@/lib/step-log';
import { describeStep } from '@/lib/step-phrase';
import { maintenanceToolUI, DiagnoseButton } from './self-maintenance';
import { helpReplyTarget, isTrabajo } from '@/lib/work-access';
import { ArtifactMarkdown, ArtifactCards } from './artifacts';
import { Questionnaire, type QuestionDraft } from './questionnaire';
import { HelpPile, HelpSummary, helpItemStates, helpRound } from './help-stack';
import { ConversationTabs } from './conversation-tabs';
import { Button } from './ui/button';
import { AttachButton, AttachmentChips, SentAttachments, useAttachments } from './attachments';
import { CopyMessage } from './message-actions';
import { SlashPopover, useWorkCommands, type WorkCommand } from './slash-commands';
import { ReferencePopover, useAgentMentions } from './references';
import { sidebarChanged } from '@/lib/sidebar-events';
import { ScrollArea } from './ui/scroll-area';
import { IdeaCards, useIdeas } from './idea-cards';
import { jumpFor, takeJump } from '@/lib/chat-jump';
type Props = {
	agent: Agent & { mine: boolean };
	task: Task | null;
	events: TaskEvent[];
	files: Artifact[];
	historical: boolean;
	active: boolean;
	onRefresh: () => Promise<void>;
	conversation?: Conversation;
	conversations?: Conversation[];
	/** The agent's Principal: where a trabajo's snapshot sends you to talk to it. */
	principalId?: number;
	records?: WorkRecord[];
	inputs?: ConversationInput[];
	loading?: boolean;
	loadError?: string;
	onSelect?: (id: number) => Promise<void>;
	onCreate?: () => Promise<void>;
	onArchive?: (id: number, archived: boolean) => Promise<void>;
	onLoadEarlier?: () => Promise<void>;
	hasEarlier?: boolean;
	waitingForComputer?: boolean;
	// Shared agents: busyWith names who the agent works for now (not me); directs says whose tasks I may answer.
	busyWith?: string | null;
	/** Just above the composer (a shared agent's scheduled work, ScheduledCallout). */
	notice?: ReactNode;
	directs?: (t: Task) => boolean;
	/** Under the input (the chat view: who ran its work, for how long, at what cost), in place of the default hint. */
	footer?: ReactNode;
	/** Next to «Adjuntar» (the chat view: the button that opens the work's modal). */
	composerActions?: ReactNode;
	/** I own the agent: only its owner gives it an API key it asks for (it becomes theirs). */
	owns?: boolean;
};
type ChatContext = {
	unsent: boolean;
	instanceId: string;
	props: Props;
	bindings: Map<string, WorkBinding>;
	lastByRun: Map<number, string>;
	busy: boolean;
	error: string;
};
const Context = createContext<ChatContext | null>(null);
function WorkMessage() {
	const { instanceId, props, bindings, lastByRun } = useContext(Context)!;
	const role = useAuiState((s) => s.message.role);
	const id = useAuiState((s) => s.message.id),
		binding = bindings.get(id),
		record = binding?.record,
		event = binding?.event,
		task = record?.task;
	const blocked = event?.kind === 'blocked' ? event : null;
	const receipt = blocked ? record?.events.find((e) => e.kind === 'help_answer' && e.data.round === blocked.id) : null;
	const textReply = blocked ? record?.events.find((e) => e.kind === 'help_reply' && e.data.round === blocked.id) : null;
	const control = record
		? [...record.events].reverse().find((e) => ['blocked', 'steer', 'unblocked'].includes(e.kind))
		: null;
	const expired = !!blocked && record?.events.some((e) => e.kind === 'help_expired' && e.data.round === blocked.id);
	const pending = !!blocked && task?.status === 'blocked' && control?.kind === 'blocked' && control.id === blocked.id;
	const questions: Question[] = Array.isArray(blocked?.data.questions) ? blocked.data.questions : [];
	// API keys it asked for (request_help `secrets`): pasted here by its owner, never in the chat.
	const secrets: SecretRequest[] = Array.isArray(blocked?.data.secrets) ? blocked.data.secrets : [];
	const draftKey = task && blocked ? `${task.id}:${blocked.id}` : '';
	// A stable component: a new one on every render (onRefresh changes) remounted the cards before their
	// diagnosis arrived, so they never left «Revisando…» and fetched again and again.
	const refreshRef = useRef(props.onRefresh);
	refreshRef.current = props.onRefresh;
	const MaintenanceUI = useMemo(
		() => maintenanceToolUI(props.agent.id, props.agent.mine, () => refreshRef.current()),
		[props.agent.id, props.agent.mine],
	);
	// Its model changed for this run (its CLIProxyAPI no longer offers it): a quiet line, not a message.
	if (event?.kind === 'model_fallback')
		return (
			<MessagePrimitive.Root className="work-notice" role="note">
				<MessagePrimitive.Parts />
			</MessagePrimitive.Root>
		);
	// /clear: where the agent's context restarted; what is above stays in the history, not in its memory.
	if (binding?.input?.routed_as === 'clear')
		return (
			<MessagePrimitive.Root className="work-context-cut" role="separator" aria-label="Contexto reiniciado">
				<span>{binding.input.text.replace(/^\/clear · /, '')} El agente ya no recuerda lo de arriba.</span>
			</MessagePrimitive.Root>
		);
	return (
		<MessagePrimitive.Root className={`work-message designer-message designer-message-${role}`} data-mid={id}>
			<span className="sr-only">{role === 'user' ? 'Tú' : 'Agente'}</span>
			{binding?.steps ? (
				<WorkSteps steps={binding.steps} live={!!task && isLive(task) && id === lastByRun.get(task.id)} />
			) : (
				<div className="work-message-body designer-message-content">
					<MessagePrimitive.Parts
						components={{
							tools: { Fallback: MaintenanceUI },
							Text: ({ text }) => (
								<ArtifactMarkdown
									text={text}
									agentId={props.agent.id}
									runId={task?.id ?? 0}
									files={record?.artifacts ?? []}
								/>
							),
						}}
					/>
				</div>
			)}
			{binding?.input?.files?.length ? (
				<SentAttachments
					files={binding.input.files}
					href={(name) =>
						`/api/agents/${props.agent.id}/messages/${binding.input!.id}/files/${encodeURIComponent(name)}`
					}
				/>
			) : null}
			{binding?.pending && (
				<p className="text-xs text-muted-foreground" role="status">
					Mensaje pendiente; se entregará sólo en esta conversación.
				</p>
			)}
			{blocked && task && (
				<div className="work-questionnaire" data-help-round={blocked.id}>
					{receipt ? (
						// A round answered all at once (before each item had its own card).
						<Questionnaire
							key={draftKey}
							id={`${instanceId}:help:${draftKey}`}
							round={blocked.id}
							questions={questions}
							answered={receipt.data.answers}
							draft={{ value: {}, other: {} }}
							update={() => {}}
							onAnswer={async () => {}}
							blocked
							working={false}
							legend="Respuesta al agente"
							receiptTitle={expired ? 'Respuesta guardada, no entregada' : 'Respuestas enviadas'}
						/>
					) : (secrets.length || questions.length) && !(textReply && !textReply.data.items) ? (
						<HelpSummary
							round={blocked.id}
							help={helpRound(blocked.data)}
							states={helpItemStates(record?.events ?? [], blocked.id)}
							open={pending && !textReply && !expired}
						/>
					) : null}
					{pending && !textReply && !secrets.length && !questions.length && (
						<p className="mt-2 text-xs text-muted-foreground">Responde escribiendo en el chat.</p>
					)}
					{textReply && pending && (
						<p className="text-xs text-muted-foreground" role="status">
							Respuesta guardada; esperando entrega.
						</p>
					)}
				</div>
			)}
			{task && id === lastByRun.get(task.id) && (
				<ArtifactCards files={record?.artifacts ?? []} agentId={props.agent.id} runId={task.id} />
			)}
			{!binding?.steps && <CopyMessage />}
		</MessagePrimitive.Root>
	);
}
/** The agent's steps between two of its messages; open while it is still working on them. Normal (the
 * person's step log, lib/step-log): each step in words, its raw command a click away; Desarrollo: raw. */
function WorkSteps({ steps, live }: { steps: TaskEvent[]; live: boolean }) {
	const dev = useStepLog() === 'dev';
	const icon = (e: TaskEvent) =>
		(e.data.name === 'bash' && /agent-browser/.test(e.data.summary)) || e.data.name === 'browser'
			? Globe
			: e.data.name === 'bash'
				? Terminal
				: Pencil;
	return (
		<details className="work-steps" open={live}>
			<summary>
				{live ? <span className="work-steps-live" aria-hidden="true" /> : null}
				{live ? 'Trabajando' : 'Trabajó'} · {steps.length} {steps.length === 1 ? 'paso' : 'pasos'}
			</summary>
			<ol>
				{steps.slice(-40).map((e) => {
					if (!dev) {
						const step = describeStep(e.data.name, e.data.summary);
						return (
							<li key={e.id} className="work-step">
								<details>
									<summary>
										<step.icon aria-hidden="true" />
										<span className="min-w-0 truncate">{step.text}</span>
									</summary>
									<code className="work-step-raw">{e.data.summary || e.data.name}</code>
								</details>
							</li>
						);
					}
					const Icon = icon(e);
					return (
						<li key={e.id}>
							<Icon aria-hidden="true" />
							<span className="min-w-0 truncate" title={e.data.summary}>
								{e.data.summary || e.data.name}
							</span>
						</li>
					);
				})}
			</ol>
			{steps.length > 40 && (
				<p className="text-2xs text-muted-foreground">
					Últimos 40 de {steps.length}. El detalle completo está en Actividad y Terminal.
				</p>
			)}
		</details>
	);
}
export function WorkChat(props: Props) {
	const { agent, task, historical, active, onRefresh, conversation } = props;
	// A trabajo's chat is a snapshot of what runs in the background (angel, 10-dic-2026): nothing is written here.
	// Its prompts (keys, questions) are answered here and it can be stopped; anything else, talking to the agent.
	// Its objective, tasks and evaluation live on its page (job-hub.tsx).
	const job = isTrabajo(conversation, !!props.owns);
	// Its owner reads, and does not write in, a conversation someone the agent is shared with started.
	const theirs = !!props.owns && !!conversation && !conversation.is_default && !job;
	const instanceId = useId();
	const viewport = useRef<HTMLDivElement>(null),
		scrollMemory = useRef<{ top: number; atBottom: boolean } | null>(null);
	const [followEnabled, setFollowEnabled] = useState(active);
	useLayoutEffect(() => {
		if (!active) {
			setFollowEnabled(false);
			return;
		}
		const el = viewport.current,
			saved = scrollMemory.current;
		if (el && saved) {
			// Hidden elements look "at bottom" to the library's ResizeObserver. Restore reader intent
			// while following is paused, then let assistant-ui resume its normal scroll behavior.
			el.scrollTop = saved.atBottom ? el.scrollHeight : saved.top;
			el.dispatchEvent(new Event('scroll'));
		}
		setFollowEnabled(true);
	}, [active]);
	const [busy, setBusy] = useState(false),
		[error, setError] = useState(''),
		// «@rd …» went to other agents: where, to open it.
		[forwarded, setForwarded] = useState<{ agentId: number; name: string; conversationId: number }[]>([]);
	const sending = useRef(false);
	const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
	const draftRef = useRef(drafts);
	draftRef.current = drafts;
	const updateDraft = (key: string, patch: Partial<QuestionDraft>) =>
		setDrafts((old) => ({ ...old, [key]: { ...(old[key] ?? { value: {}, other: {} }), ...patch } }));
	const records = useMemo(
		() => props.records ?? (task ? [{ task, events: props.events, artifacts: props.files }] : []),
		[props.records, task, props.events, props.files],
	);
	const transcript = useMemo(() => workTranscript(records, props.inputs ?? []), [records, props.inputs]);
	// A message picked in Chat's search (lib/chat-jump.ts): scrolled to once it is rendered.
	const conversationId = props.conversation?.id;
	useEffect(() => {
		if (!conversationId || !jumpFor(`c:${conversationId}`)) return;
		const t = setTimeout(() => takeJump(`c:${conversationId}`), 150);
		return () => clearTimeout(t);
	}, [conversationId, transcript.messages.length]);
	// The help round still waiting for its person: its items go in a pile above the composer.
	const openHelp = useMemo(() => {
		for (const r of records) {
			if (r.task.status !== 'blocked') continue;
			const control = [...r.events].reverse().find((e) => ['blocked', 'steer', 'unblocked'].includes(e.kind));
			if (control?.kind !== 'blocked') continue;
			const round = control.id;
			if (
				r.events.some((e) => ['help_answer', 'help_reply', 'help_expired'].includes(e.kind) && e.data.round === round)
			)
				continue;
			const help = helpRound(control.data);
			if (!help.secrets.length && !help.questions.length) continue;
			return { task: r.task, round, help, states: helpItemStates(r.events, round) };
		}
		return null;
	}, [records]);
	const current = useRef(props);
	current.current = props;
	const attach = useAttachments({ files: 10, fileBytes: 10 * 1024 * 1024, totalBytes: 25 * 1024 * 1024 });
	const attachRef = useRef(attach);
	attachRef.current = attach;
	const request = useRef<{ key: string; sig: string; replyTo?: { runId: number; round: number } } | null>(null);
	const composingIntent = useRef<{ runId: number; round: number } | null | undefined>(undefined);
	const replyTarget = () => {
		const p = current.current;
		return helpReplyTarget(p.task, p.events, !!p.task && (!p.directs || p.directs(p.task)));
	};
	// /reload: the chat's work goes on with the agent's current configuration (a live run here restarts).
	// /clear: the agent starts this conversation from zero (a live run here stops); the history stays.
	const command = useCallback(async (name: WorkCommand) => {
		const p = current.current;
		if (!p.conversation || sending.current) return false;
		sending.current = true;
		setBusy(true);
		setError('');
		try {
			await api(`/agents/${p.agent.id}/conversations/${p.conversation.id}/${name}`, { method: 'POST' });
			await p.onRefresh().catch(() => {});
			return true;
		} catch (e) {
			setError((e as Error).message);
			return false;
		} finally {
			sending.current = false;
			setBusy(false);
		}
	}, []);
	const newMessage = useCallback(
		async (message: { content: readonly { type: string; text?: string }[] }) => {
			const p = current.current,
				text = message.content
					.filter((c) => c.type === 'text')
					.map((c) => c.text ?? '')
					.join('\n')
					.trim(),
				files = attachRef.current.current.current;
			if (
				(!text && !files.length) ||
				!p.agent.mine ||
				p.historical ||
				!p.active ||
				!p.conversation ||
				(!!p.owns && !p.conversation.is_default) ||
				p.conversation.archived_at ||
				p.loading
			)
				throw new MessageNotSentError('No puedes enviar en esta vista.');
			if (sending.current) throw new MessageNotSentError('Espera a que termine la petición actual.');
			if (text.length > 4000) throw new MessageNotSentError('El mensaje es demasiado largo. Máximo 4000 caracteres.');
			sending.current = true;
			setBusy(true);
			setError('');
			// /reload or /clear typed and sent (the / menu runs them directly).
			const typed = /^\/(reload|clear)$/.exec(text.trim());
			if (typed && !files.length) {
				sending.current = false;
				setBusy(false);
				if (!(await command(typed[1] as WorkCommand)))
					throw new MessageNotSentError(
						typed[1] === 'clear' ? 'No se pudo reiniciar el contexto.' : 'No se pudo recargar.',
					);
				return;
			}
			const sig = `${text}\n${files.map((f) => f.id).join(',')}`;
			if (!request.current || request.current.sig !== sig) {
				// Files never answer a help question: they go as their own message to the conversation.
				const replyTo = files.length
					? null
					: composingIntent.current === undefined
						? replyTarget()
						: composingIntent.current;
				request.current = { key: crypto.randomUUID(), sig, ...(replyTo ? { replyTo } : {}) };
			}
			try {
				const r = request.current;
				const sent = await api<{ forwarded?: { agentId: number; name: string; conversationId: number }[] }>(
					`/agents/${p.agent.id}/conversations/${p.conversation.id}/messages`,
					{
						method: 'POST',
						body: {
							text,
							requestId: r.key,
							...(r.replyTo ? { replyTo: r.replyTo } : {}),
							...(files.length ? { attachments: files.map(({ name, mime, data }) => ({ name, mime, data })) } : {}),
						},
					},
				);
				setForwarded(sent.forwarded ?? []);
				if (sent.forwarded?.length) sidebarChanged(); // its new conversations show in the sidebar
				request.current = null;
				composingIntent.current = undefined;
				attachRef.current.clear();
				// A durable acknowledgement wins even if refreshing the transcript fails; never resend an accepted message.
				await p.onRefresh().catch(() => {});
			} catch (e) {
				setError((e as Error).message);
				throw new MessageNotSentError((e as Error).message);
			} finally {
				sending.current = false;
				setBusy(false);
			}
		},
		[command],
	);
	const list = useMemo(
		() =>
			props.conversations?.map((c) => ({
				id: String(c.id),
				title: c.title || 'Conversación',
				archived: !!c.archived_at,
			})),
		[props.conversations],
	);
	// While the agent works, what you send waits in the run's queue (server side): send one now or remove it.
	const working =
		!!task &&
		isLive(task) &&
		task.status !== 'blocked' &&
		task.kind !== 'browser' &&
		agent.mine &&
		!historical &&
		!props.busyWith;
	// Between your message and the agent's first step (or its first words): what it is doing meanwhile.
	const lastRole = transcript.messages.at(-1)?.role;
	const waitingLabel =
		busy && !task
			? 'Enviando'
			: lastRole === 'user' &&
				  task &&
				  isLive(task) &&
				  task.kind !== 'browser' &&
				  !historical &&
				  !props.busyWith &&
				  !props.waitingForComputer
				? (
						{ queued: 'En cola', starting: 'Preparando la computadora', running: 'Pensando', blocked: '' } as Record<
							string,
							string
						>
					)[task.status] || ''
				: '';
	const queued = useMemo(
		() => (props.inputs ?? []).filter((m) => m.routed_as === 'queued' && m.run_id === task?.id),
		[props.inputs, task?.id],
	);
	const queueAction = async (id: string, path: string, method: string) => {
		const p = current.current;
		if (!p.conversation) return;
		setError('');
		try {
			await api(`/agents/${p.agent.id}/conversations/${p.conversation.id}/messages/${id}${path}`, { method });
			await p.onRefresh().catch(() => {});
		} catch (e) {
			setError((e as Error).message);
		}
	};
	const queue = useMemo<ExternalThreadQueueAdapter | undefined>(
		() =>
			working
				? {
						items: queued.map((m) => ({
							id: String(m.id),
							prompt: m.text,
							parts: [{ type: 'text' as const, text: m.text || 'Archivos adjuntos' }],
						})),
						steerItems: [],
						enqueue: (m) => void newMessage(m).catch(() => {}),
						steer: (m) => void newMessage(m).catch(() => {}),
						move: (id, placement) => {
							if (placement.lane === 'steer') void queueAction(id, '/send', 'POST');
						},
						edit: () => {},
						remove: (id) => void queueAction(id, '', 'DELETE'),
					}
				: undefined,
		[working, queued, newMessage],
	);
	const agentMentions = useAgentMentions(agent.id);
	const slash = useWorkCommands({
		agentId: agent.id,
		harness: agent.harness,
		onCommand: useCallback((name: WorkCommand) => void command(name), [command]),
		// An MCP server's words where «/» was (the cursor, once the menu removed the typed /query).
		onInsert: useCallback((text: string) => {
			setTimeout(() => {
				const composer = runtimeRef.current?.thread.composer;
				if (!composer) return;
				const now = composer.getState().text;
				const input = document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : null;
				const at = input && input.value === now ? input.selectionStart : now.length;
				const before = now.slice(0, at);
				composer.setText(`${before && !/\s$/.test(before) ? `${before} ` : before}${text}${now.slice(at).trimStart()}`);
			}, 0);
		}, []),
		// After the menu removed what was typed after /: the skill goes first, the rest of the text after it.
		onSkill: useCallback((name: string) => {
			setTimeout(() => {
				const composer = runtimeRef.current?.thread.composer;
				if (!composer) return;
				const rest = composer.getState().text.trim();
				composer.setText(`/skill:${name} ${rest ? `${rest} ` : ''}`);
			}, 0);
		}, []),
	});
	const runtimeRef = useRef<ReturnType<typeof useExternalStoreRuntime> | null>(null);
	const stop = async () => {
		const t = current.current.task;
		if (!t || !isLive(t)) return;
		setError('');
		try {
			await api(`/tasks/${t.id}/cancel`, { method: 'POST' });
			await current.current.onRefresh().catch(() => {});
		} catch (e) {
			setError((e as Error).message);
		}
	};
	const runtime = useExternalStoreRuntime({
		messages: transcript.messages,
		convertMessage: (m) => m,
		isRunning: busy || working,
		isDisabled:
			!agent.mine ||
			historical ||
			!active ||
			!conversation ||
			job ||
			theirs ||
			!!props.loading ||
			!!props.loadError ||
			!!conversation?.archived_at,
		onNew: newMessage,
		// Stop: ends the live work of this chat (the server checks who may).
		onCancel: stop,
		adapters: {
			...(queue ? { queue } : {}),
			...(list
				? {
						threadList: {
							threadId: conversation ? String(conversation.id) : 'no-open-conversation',
							threads: list
								.filter((c) => !c.archived || !agent.mine)
								.map((c) => ({ id: c.id, title: c.title, status: 'regular' as const })),
							archivedThreads: agent.mine
								? list.filter((c) => c.archived).map((c) => ({ id: c.id, title: c.title, status: 'archived' as const }))
								: [],
							onSwitchToThread: async (id) => {
								try {
									await current.current.onSelect?.(Number(id));
								} catch (e) {
									setError((e as Error).message);
								}
							},
							onSwitchToNewThread: agent.mine
								? async () => {
										setError('');
										try {
											await current.current.onCreate?.();
										} catch (e) {
											setError((e as Error).message);
										}
									}
								: undefined,
							onArchive: agent.mine
								? async (id) => {
										setError('');
										try {
											await current.current.onArchive?.(Number(id), true);
										} catch (e) {
											setError((e as Error).message);
										}
									}
								: undefined,
							onUnarchive: agent.mine
								? async (id) => {
										setError('');
										try {
											await current.current.onArchive?.(Number(id), false);
										} catch (e) {
											setError((e as Error).message);
										}
									}
								: undefined,
						},
					}
				: {}),
		},
	});
	runtimeRef.current = runtime;
	// A new agent's main chat opens with its idea cards until something is said in it (Asistente, M11).
	const ideas = useIdeas(
		agent.id,
		agent.mine &&
			!historical &&
			!!conversation?.is_default &&
			!conversation.archived_at &&
			transcript.messages.length === 0 &&
			!props.loading &&
			!props.loadError,
	);
	const hasText = useRef(false),
		[unsent, setUnsent] = useState(false);
	useEffect(() => {
		const composer = runtime.thread.composer;
		return composer.subscribe(() => {
			hasText.current = composer.getState().text.trim().length > 0;
			setUnsent(hasText.current);
		});
	}, [runtime]);
	useEffect(() => {
		const guard = (e: BeforeUnloadEvent) => {
			if (
				hasText.current ||
				Object.values(draftRef.current).some(
					(d) => Object.values(d.value).some((v) => v.length) || Object.values(d.other).some((v) => v.trim()),
				)
			) {
				e.preventDefault();
				e.returnValue = '';
			}
		};
		window.addEventListener('beforeunload', guard);
		return () => window.removeEventListener('beforeunload', guard);
	}, []);
	const onSecret = async (taskId: number, round: number, name: string, value: string, domains: string[]) => {
		const p = current.current;
		if (!p.owns || p.historical || !p.active) return;
		if (sending.current) throw new Error('Espera a que termine la petición actual.');
		sending.current = true;
		setBusy(true);
		try {
			await api(`/tasks/${taskId}/help/secret`, { method: 'POST', body: { round, name, value, domains } });
			await p.onRefresh().catch(() => {});
		} finally {
			sending.current = false;
			setBusy(false);
		}
	};
	const onItem = async (
		taskId: number,
		round: number,
		item: string,
		body: { dismiss: true } | { answer: InterviewAnswers['values'][string] },
	) => {
		const p = current.current;
		if (!p.agent.mine || p.historical || !p.active) return;
		if (sending.current) throw new Error('Espera a que termine la petición actual.');
		sending.current = true;
		setBusy(true);
		setError('');
		try {
			await api(`/tasks/${taskId}/help/item`, { method: 'POST', body: { round, item, ...body } });
			await p.onRefresh().catch(() => {});
		} catch (e) {
			setError((e as Error).message);
			throw e;
		} finally {
			sending.current = false;
			setBusy(false);
		}
	};
	useEffect(() => {
		const answered = new Set(
			records.flatMap((r) =>
				r.events
					.filter((e) => ['help_answer', 'help_reply'].includes(e.kind))
					.map((e) => `${r.task.id}:${e.data.round}`),
			),
		);
		setDrafts((ds) =>
			Object.keys(ds).some((k) => answered.has(k.split(':').slice(0, 2).join(':')))
				? Object.fromEntries(Object.entries(ds).filter(([k]) => !answered.has(k.split(':').slice(0, 2).join(':'))))
				: ds,
		);
	}, [records]);
	// The help round waiting for its person, in a pile above the composer (or the trabajo's foot).
	const helpPile = openHelp && (
		<HelpPile
			key={`${openHelp.task.id}:${openHelp.round}`}
			id={`${instanceId}:pile:${openHelp.task.id}:${openHelp.round}`}
			round={openHelp.round}
			help={openHelp.help}
			states={openHelp.states}
			disabled={busy || unsent || !agent.mine || !props.active || (!!props.directs && !props.directs(openHelp.task))}
			owns={!!props.owns}
			working={busy}
			unsent={unsent}
			drafts={Object.fromEntries(
				openHelp.help.questions.map((q) => [
					q.id,
					drafts[`${openHelp.task.id}:${openHelp.round}:${q.id}`] ?? { value: {}, other: {} },
				]),
			)}
			update={(q, patch) => updateDraft(`${openHelp.task.id}:${openHelp.round}:${q}`, patch)}
			onSecret={(name, value, domains) => onSecret(openHelp.task.id, openHelp.round, name, value, domains)}
			onItem={(item, body) => onItem(openHelp.task.id, openHelp.round, item, body)}
		/>
	);
	return (
		<AssistantRuntimeProvider runtime={runtime}>
			<Context.Provider
				value={{
					unsent,
					instanceId,
					props,
					bindings: transcript.bindings,
					lastByRun: transcript.lastByRun,
					busy,
					error,
				}}
			>
				<ThreadPrimitive.Root
					className={cn('work-chat designer-thread', job && 'is-job')}
					data-empty={transcript.messages.length === 0}
				>
					{list && <ConversationTabs readOnly={!agent.mine} disabled={busy} />}
					<ScrollArea type="auto" className="designer-thread-scroll" viewportProps={{ asChild: true }}>
						<ThreadPrimitive.Viewport
							ref={viewport}
							className="designer-thread-viewport work-chat-viewport"
							autoScroll={active && followEnabled}
							onScroll={(e) => {
								const el = e.currentTarget;
								if (current.current.active && el.clientHeight)
									scrollMemory.current = {
										top: el.scrollTop,
										atBottom: el.scrollHeight - el.clientHeight - el.scrollTop < 4,
									};
							}}
							turnAnchor="bottom"
							tabIndex={0}
							aria-label="Conversación de trabajo"
						>
							<div
								className="designer-thread-content work-chat-messages"
								role="log"
								aria-live={active ? 'polite' : 'off'}
							>
								{props.hasEarlier && (
									<Button
										variant="ghost"
										size="sm"
										disabled={!!props.loading}
										onClick={() => void props.onLoadEarlier?.()}
									>
										Cargar mensajes anteriores
									</Button>
								)}
								{props.loading && !props.loadError && (
									<p role="status" className="text-sm text-muted-foreground">
										Cargando conversación…
									</p>
								)}
								{props.loadError && (
									<div role="alert" className="error">
										{props.loadError}
										<Button variant="ghost" size="sm" onClick={() => void onRefresh()}>
											Reintentar
										</Button>
									</div>
								)}
								{transcript.messages.length === 0 && !props.loading && !props.loadError && (
									<div className="work-chat-empty">
										<MessageSquare aria-hidden="true" />
										<h2>
											{job
												? 'Sin mensajes todavía'
												: historical
													? 'Conversación guardada'
													: ideas.length
														? '¿Por dónde empezamos?'
														: '¿Qué quieres resolver?'}
										</h2>
										<p>
											{job
												? 'Aquí verás lo que el agente hace en este trabajo.'
												: historical
													? 'Este turno no tiene mensajes.'
													: ideas.length
														? `Toca una idea para pedírsela a ${agent.name}, o escríbele lo que quieras.`
														: `Escribe a ${agent.name}. Puedes continuar aquí después de cada ejecución.`}
										</p>
										<IdeaCards ideas={ideas} disabled={busy} onPick={(idea) => runtime.thread.append(idea.title)} />
									</div>
								)}
								<ThreadPrimitive.Messages components={{ UserMessage: WorkMessage, AssistantMessage: WorkMessage }} />
								{waitingLabel && (
									<div className="work-loading" role="status">
										<LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
										<span className="shimmer">{waitingLabel}…</span>
									</div>
								)}
							</div>
						</ThreadPrimitive.Viewport>
					</ScrollArea>
					<div className="work-composer designer-composer-wrap">
						{props.notice}
						{error && (
							<p role="alert" className="error mb-2">
								{error}
							</p>
						)}
						{forwarded.length > 0 && (
							<p role="status" className="muted small mb-2">
								Enviado a{' '}
								{forwarded.map((f, i) => (
									<span key={f.agentId}>
										{i > 0 && ', '}
										<a className="underline" href={`#/agent/${f.agentId}/chat/${f.conversationId}`}>
											{f.name}
										</a>
									</span>
								))}
								, en una conversación nueva.
							</p>
						)}
						{historical ? (
							<p className="text-sm text-muted-foreground">
								Ejecución histórica · sólo lectura. Vuelve a la conversación para continuar.
							</p>
						) : !agent.mine ? (
							<p className="text-sm text-muted-foreground">Sólo el dueño puede dirigir este trabajo.</p>
						) : !conversation ? (
							<p className="text-sm text-muted-foreground">
								Abre una nueva conversación o retoma una desde Recientes. Las anteriores se conservan.
							</p>
						) : conversation.archived_at ? (
							<p className="text-sm text-muted-foreground">Tab cerrado. Reábrelo desde Recientes para continuar.</p>
						) : job || theirs ? (
							<>
								{helpPile}
								<div className="work-job-foot">
									<p className="text-xs text-muted-foreground">
										{theirs
											? `Es la conversación de ${conversation.requester?.name ?? 'otra persona'} con ${agent.name}: aquí sólo la lees.`
											: conversation.status && conversation.status !== 'open'
												? 'Este trabajo terminó.'
												: 'Este trabajo corre en segundo plano.'}{' '}
										Para pedirle algo,{' '}
										<a
											href={`#/agent/${agent.id}/chat${props.principalId ? `/${props.principalId}` : ''}`}
											className="underline underline-offset-2"
										>
											háblale a {agent.name}
										</a>
										.
									</p>
									{task && isLive(task) && task.kind !== 'browser' && !historical && (
										<Button type="button" size="sm" variant="outline" onClick={() => void stop()}>
											<Square className="size-3 fill-current" aria-hidden="true" />
											Detener
										</Button>
									)}
								</div>
							</>
						) : (
							<>
								{helpPile}
								{attach.error && (
									<p role="alert" className="error mb-2">
										{attach.error}
									</p>
								)}
								<ComposerPrimitive.TriggerPopoverRoot>
									<ComposerPrimitive.Root
										className="designer-composer"
										onSubmitCapture={(e) => {
											if (busy) {
												e.preventDefault();
												e.stopPropagation();
											}
										}}
										onDrop={attach.onDrop}
										onDragOver={attach.onDragOver}
									>
										<SlashPopover slash={slash} />
										<ReferencePopover mention={agentMentions} label="Mandar a otro agente" />
										<ComposerPrimitive.Queue>
											{() => (
												<div className="queue-item">
													<span className="queue-tag">En cola</span>
													<QueueItemPrimitive.Text className="queue-text" />
													<QueueItemPrimitive.Steer asChild>
														<Button
															type="button"
															size="sm"
															variant="ghost"
															title="Entregarlo ya, a mitad de su paso actual"
														>
															Enviar ahora
														</Button>
													</QueueItemPrimitive.Steer>
													<QueueItemPrimitive.Remove asChild>
														<Button
															type="button"
															size="icon"
															variant="ghost"
															className="size-7"
															aria-label="Quitar de la cola"
														>
															<X aria-hidden="true" />
														</Button>
													</QueueItemPrimitive.Remove>
												</div>
											)}
										</ComposerPrimitive.Queue>
										<AttachmentChips files={attach.files} onRemove={attach.remove} />
										<ComposerPrimitive.Input
											onPaste={attach.onPaste}
											aria-label="Mensaje al agente"
											placeholder={
												props.busyWith
													? 'Escribe; tu mensaje esperará a que termine…'
													: task?.status === 'blocked' && (!props.directs || props.directs(task))
														? 'Responde al agente…'
														: props.waitingForComputer
															? 'Escribe; tu mensaje esperará su turno…'
															: task && isLive(task)
																? 'Escribe; el mensaje quedará pendiente…'
																: 'Escribe al agente…'
											}
											className="designer-composer-input"
											minRows={2}
											maxRows={6}
											maxLength={4000}
											submitMode="enter"
											autoFocus={false}
											addAttachmentOnPaste={false}
											onChange={(e) => {
												if (!e.target.value.trim()) {
													composingIntent.current = undefined;
													request.current = null;
												} else if (composingIntent.current === undefined) composingIntent.current = replyTarget();
											}}
										/>
										<div className="designer-composer-actions">
											<div className="mr-auto flex items-center gap-1">
												<AttachButton onFiles={(f) => void attach.add(f)} disabled={busy || !!props.loading} />
												{props.composerActions}
												{agent.mine && <DiagnoseButton agentId={agent.id} />}
											</div>
											{attach.files.length && !unsent ? (
												<Button
													type="button"
													size="icon"
													aria-label="Enviar adjuntos"
													disabled={busy || !!props.loading}
													onClick={() => void newMessage({ content: [] }).catch(() => {})}
												>
													<ArrowUp aria-hidden="true" />
												</Button>
											) : (
												<>
													{working && (
														// The queue keeps Send during work: Stop goes beside it, not in its place.
														<ComposerPrimitive.Cancel asChild>
															<Button
																type="button"
																size="icon"
																variant="outline"
																aria-label="Detener el turno"
																title="Detener el turno"
															>
																<Square className="size-3 fill-current" aria-hidden="true" />
															</Button>
														</ComposerPrimitive.Cancel>
													)}
													<ComposerPrimitive.Send asChild>
														<Button size="icon" aria-label="Enviar mensaje" disabled={busy || !!props.loading}>
															<ArrowUp aria-hidden="true" />
														</Button>
													</ComposerPrimitive.Send>
												</>
											)}
										</div>
									</ComposerPrimitive.Root>
								</ComposerPrimitive.TriggerPopoverRoot>
								{(props.busyWith || props.waitingForComputer || (task && isLive(task)) || !props.footer) && (
									<p className="text-xs text-muted-foreground" role={props.busyWith ? 'status' : undefined}>
										{props.busyWith ? (
											<>
												<strong>Ocupado</strong> con la tarea de {props.busyWith}. Tu mensaje esperará a que termine y
												luego el agente lo atiende como una tarea nueva.
											</>
										) : props.waitingForComputer ? (
											'El agente trabaja en otra conversación. Tu mensaje esperará su turno.'
										) : task?.status === 'blocked' ? (
											'El agente espera tu respuesta: contesta su pregunta o escríbele aquí.'
										) : task && isLive(task) ? (
											'El agente está trabajando: lo que envíes queda en cola y lo recibe al terminar su paso actual.'
										) : (
											'Una conversación puede continuar durante varias ejecuciones.'
										)}
									</p>
								)}
								{props.footer}
							</>
						)}
					</div>
				</ThreadPrimitive.Root>
			</Context.Provider>
		</AssistantRuntimeProvider>
	);
}
