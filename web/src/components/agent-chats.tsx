// Conversaciones (Angel 11-nov-2026): the agent's WhatsApp chats with people, as WhatsApp shows them: its chats
// on the left (the latest first, searchable), the one open on the right, the agent's lines on the right side.
// Real chats are read-only; in a simulated one its owner writes as the contact, or lets the AI answer for them.
// A contact's real and simulated chats are one row (angel 11-dic-2026): a «WhatsApp | Simulación» tab at the right
// of its header switches that chat (that contact's) between its real WhatsApp and the simulator.
// Pinned on top, the conversation with the agent itself: its Principal, or the trabajo's own while the list is
// filtered by a trabajo (a message's trabajo, clicked); opened (#/agent/:id/chat/:c), the chat with the agent
// slides in on the right. The list folds to a narrow column of avatars (remembered in this browser).
// #/agent/:id/whatsapp[/<chat>] has all of them; #/agent/:id/job/:trabajo/conversaciones[/<chat>], a trabajo's.
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
	ArrowLeft,
	ArrowUp,
	Briefcase,
	PanelLeftClose,
	PanelLeftOpen,
	X,
	CalendarClock,
	CheckCheck,
	FlaskConical,
	Handshake,
	History,
	LoaderCircle,
	Lock,
	MessagesSquare,
	Crown,
	Pin,
	Search,
	Sparkles,
	Trash2,
	UserPen,
} from 'lucide-react';
import { api, type Model } from '@/api';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { OptionSelect } from '@/components/option-select';
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from '@/components/ui/popover';
import { AttachButton, AttachmentChips, useAttachments } from '@/components/attachments';
import { useConfirm } from '@/components/confirm-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSlidePhase } from '@/lib/use-slide-phase';
import { Textarea } from '@/components/ui/textarea';
import { ChannelBadge } from '@/components/channel-icon';
import { initials, useSimChats } from '@/components/whatsapp-simulator';
import { clearFresh, isFresh } from '@/lib/left-panels';
import { jumpTo, takeJump } from '@/lib/chat-jump';
import { cronPhrase } from '@/lib/cron-human';

type Who = { key: string; name: string };
type ChatRow = {
	/** A WhatsApp chat (g:/e:/d:; its simulated side is s<id>) or a web conversation (c:<id>). */
	id: string;
	/** external: one to one (the server lists old direct guests' chats as such); web: a web conversation. */
	kind: 'group' | 'external' | 'web' | 'schedule';
	role: 'owner' | 'person' | 'guest' | 'external' | 'web' | 'schedule';
	/** cron: one of its schedules (h:<stem>), at its latest firing; it opens that trabajo, read-only. */
	channel: 'whatsapp' | 'web' | 'cron';
	who: Who | null;
	conversation_id?: number;
	name: string;
	shown: string;
	/** It has a simulated side (or, while simulating, is a contact to write as). */
	simulated: boolean;
	count: number;
	last: { direction: 'in' | 'out'; author: string; text: string; at: number; actor: boolean } | null;
	/** A web conversation with a run going. */
	active: boolean;
};
type Line = {
	id: number;
	direction: 'in' | 'out';
	author: string;
	text: string;
	files: string[] | null;
	conversation_id: number | null;
	/** An old encargo's line (history: encargos are gone since 11-dic-2026). */
	delegation_id: number | null;
	actor: boolean;
	backfilled: boolean;
	at: number;
};

const ROLE: Record<ChatRow['role'], string> = {
	owner: 'Tú · tu grupo',
	person: 'Persona de Agents · su grupo',
	guest: 'Invitado · su grupo',
	external: 'Contacto',
	web: 'Web',
	schedule: 'Horario',
};
/** A message of Chat's search (server chat-list.ts). */
type Hit = {
	id: string;
	chat: string;
	title: string;
	direction: 'in' | 'out';
	author: string;
	text: string;
	at: number;
	anchor: string;
};
type ListPage = { chats: ChatRow[]; next: number | null; people: Who[]; sim: boolean };
/** A chat's row id: its simulated side (s…, old links and search results) is the same row. */
const rowId = (id: string) => id.replace(/^s(?=[gde]:)/, '');
/** The same contact's row: one row per contact, whichever of its chats (an old group, its one to one) is asked. */
const sameRow = (a: string, b: string) =>
	a === b || (/^[gde]:/.test(a) && /^[gde]:/.test(b) && a.slice(2) === b.slice(2));
const BACKFILL =
	'Antes de este punto el historial se reconstruyó: lo que escribieron las personas está completo; de lo que el agente dijo en los grupos sólo quedaron sus primeras líneas, y lo que les mandó uno a uno no se guardaba.';

/** «14:05» today, «ayer», the weekday this week, else the date: as WhatsApp's list. */
function when(ms: number) {
	const d = new Date(ms),
		now = new Date();
	const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
	if (days <= 0) return d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
	if (days === 1) return 'ayer';
	if (days < 7) return d.toLocaleDateString('es-MX', { weekday: 'short' });
	return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
}
const time = (ms: number) => new Date(ms).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

const COMPACT = 'agents:chats-compact';
const readCompact = () => {
	try {
		return localStorage.getItem(COMPACT) === '1';
	} catch {
		return false;
	}
};
const PAGE = 30;

/** Case and accents aside, keeping each character where it was (only combining marks go, not «·»). */
const same = (s: string) =>
	s
		.normalize('NFC')
		.split('')
		.map(
			(ch) =>
				ch
					.normalize('NFD')
					.replace(/[\u0300-\u036f]/g, '')
					.toLowerCase()
					.slice(0, 1) || ch,
		)
		.join('');
/** The text with what matches the search marked (accents and case aside), as WhatsApp's results. */
function marked(text: string, q: string) {
	const needle = same(q.trim());
	if (!needle) return text;
	const hay = same(text);
	const out: ReactNode[] = [];
	let from = 0;
	for (let i = hay.indexOf(needle); i >= 0 && out.length < 20; i = hay.indexOf(needle, i + needle.length)) {
		if (i > from) out.push(text.slice(from, i));
		out.push(<mark key={i}>{text.slice(i, i + needle.length)}</mark>);
		from = i + needle.length;
	}
	out.push(text.slice(from));
	return out;
}

/** The value, once it stops changing for `ms`. */
function useSettled<T>(value: T, ms: number) {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const t = setTimeout(() => setSettled(value), ms);
		return () => clearTimeout(t);
	}, [value, ms]);
	return settled;
}

/** Calls `onSeen` when the element scrolls into view (the end of a list: its next page). */
function useSeen(onSeen: () => void, active: boolean) {
	const ref = useRef<HTMLDivElement>(null);
	const latest = useRef(onSeen);
	latest.current = onSeen;
	useEffect(() => {
		const el = ref.current;
		if (!el || !active) return;
		const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && latest.current(), {
			rootMargin: '200px',
		});
		io.observe(el);
		return () => io.disconnect();
	}, [active]);
	return ref;
}

export function AgentChats({
	agentId,
	agentName,
	conversationId,
	chat: chatParam,
	onChat,
	models = [],
	pinned,
	pinnedOpen = false,
	trabajo: trabajoFilter,
	onTrabajo,
	children,
}: {
	agentId: number;
	agentName: string;
	/** Only this trabajo's chats (and, in each, its lines unless «todo el chat»). */
	conversationId?: number;
	chat?: string;
	onChat: (chat: string | null) => void;
	/** The models its simulation may play its contacts with. */
	models?: Model[];
	/** The conversation with the agent, pinned on top: its Principal, or the trabajo's. */
	pinned?: { href: string; title: string; sub: string; principal: boolean; live?: boolean; origin?: string | null };
	/** It is the one open: `children` (its chat and turn) take the right side. */
	pinnedOpen?: boolean;
	/** The trabajo the list is filtered by (a message's trabajo, clicked): held by the agent's page. */
	trabajo?: number | null;
	onTrabajo?: (trabajo: number | null) => void;
	children?: ReactNode;
}) {
	const chat = chatParam && rowId(chatParam);
	const [chats, setChats] = useState<ChatRow[] | null>(null);
	const [next, setNext] = useState<number | null>(null);
	// The list's load, to run at once (after a chat switches sides).
	const reloadList = useRef<() => void>(() => {});
	// Without a page holding it, the filter lives here.
	const [picked, setPicked] = useState<number | null>(null);
	const trabajo = conversationId ?? (onTrabajo ? trabajoFilter : picked) ?? undefined;
	const pickTrabajo = (id: number | null) => {
		setChats(null);
		(onTrabajo ?? setPicked)(id);
	};
	const [error, setError] = useState('');
	const [query, setQuery] = useState('');
	const q = useSettled(query.trim(), 250);
	const searching = q.length >= 2;
	// The list, expanded or a narrow column of avatars; remembered in this browser.
	// Folded for a just-created agent's first job (lib/left-panels.ts).
	const [compact, setCompact] = useState(() => isFresh(agentId) || readCompact());
	const toggleCompact = () =>
		setCompact((v) => {
			clearFresh();
			try {
				localStorage.setItem(COMPACT, v ? '0' : '1');
			} catch {
				/* blocked storage: it lasts for this page */
			}
			return !v;
		});
	const listUrl = (extra: Record<string, string | number | undefined>) => {
		const params = new URLSearchParams();
		const all = {
			conversation: trabajo,
			q: q || undefined,
			...extra,
		};
		for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== '') params.set(k, String(v));
		return `/agents/${agentId}/chats?${params}`;
	};
	// Its first pages, refreshed every 5 s as many as are loaded (a page scrolled to stays).
	const loadedCount = useRef(PAGE);
	const filtersKey = `${agentId}|${trabajo ?? ''}|${q}`;
	useEffect(() => {
		let gone = false;
		loadedCount.current = PAGE;
		setChats(null);
		const load = () =>
			api<ListPage>(listUrl({ limit: loadedCount.current }))
				.then((r) => {
					if (gone) return;
					setChats(r.chats);
					setNext(r.next);
					setError('');
				})
				.catch((e) => !gone && setError((e as Error).message));
		void load();
		reloadList.current = () => void load();
		const timer = setInterval(load, 5_000);
		return () => {
			gone = true;
			clearInterval(timer);
		};
	}, [filtersKey]);
	const loadingMore = useRef(false);
	const more = () => {
		if (next === null || loadingMore.current) return;
		loadingMore.current = true;
		api<ListPage>(listUrl({ before: next, limit: PAGE }))
			.then((r) => {
				setChats((cur) => {
					const merged = [...(cur ?? []), ...r.chats.filter((c) => !cur?.some((x) => x.id === c.id))];
					loadedCount.current = Math.max(PAGE, merged.length);
					return merged;
				});
				setNext(r.next);
			})
			.catch((e) => setError((e as Error).message))
			.finally(() => (loadingMore.current = false));
	};
	const moreRef = useSeen(more, next !== null && !compact);
	// Searching: its messages that say it, across its chats, paged as it scrolls.
	const [hits, setHits] = useState<Hit[] | null>(null);
	const [hitsNext, setHitsNext] = useState<number | null>(null);
	useEffect(() => {
		setHits(null);
		setHitsNext(null);
		if (!searching) return;
		let gone = false;
		api<{ hits: Hit[]; next: number | null }>(`/agents/${agentId}/messages/search?q=${encodeURIComponent(q)}`)
			.then((r) => {
				if (gone) return;
				setHits(r.hits);
				setHitsNext(r.next);
			})
			.catch((e) => !gone && setError((e as Error).message));
		return () => {
			gone = true;
		};
	}, [agentId, q, searching]);
	const loadingHits = useRef(false);
	const moreHits = () => {
		if (hitsNext === null || loadingHits.current) return;
		loadingHits.current = true;
		api<{ hits: Hit[]; next: number | null }>(
			`/agents/${agentId}/messages/search?q=${encodeURIComponent(q)}&before=${hitsNext}`,
		)
			.then((r) => {
				setHits((cur) => [...(cur ?? []), ...r.hits.filter((h) => !cur?.some((x) => x.id === h.id))]);
				setHitsNext(r.next);
			})
			.catch((e) => setError((e as Error).message))
			.finally(() => (loadingHits.current = false));
	};
	const moreHitsRef = useSeen(moreHits, hitsNext !== null && !compact);
	/** A row or a result, picked: a web conversation opens in Chat; a WhatsApp chat, here. */
	const openRow = (picked: string, anchor?: string) => {
		const id = rowId(picked);
		if (anchor) jumpTo(id, anchor);
		const conv = id.match(/^c:(\d+)$/)?.[1];
		if (conv) location.hash = `#/agent/${agentId}/chat/${conv}`;
		else onChat(id);
	};
	const shown = chats ?? [];
	// The chat open, also when it is not on a loaded page (a search result, a link): fetched alone.
	const [alone, setAlone] = useState<ChatRow | null>(null);
	const listed = (chat && chats?.find((c) => sameRow(c.id, chat))) || null;
	useEffect(() => {
		if (!chat || listed || pinnedOpen || !chats) return;
		let gone = false;
		api<ListPage>(`/agents/${agentId}/chats?id=${encodeURIComponent(chat)}`)
			.then((r) => !gone && setAlone(r.chats[0] ?? null))
			.catch(() => {});
		return () => {
			gone = true;
		};
	}, [agentId, chat, !!listed, pinnedOpen, !!chats]);
	const open = pinnedOpen ? null : (listed ?? (alone && chat && sameRow(alone.id, chat) ? alone : null));
	// The open chat is a screen that slides in over the pane, and out on going back.
	const paneOpen = !!(open || pinnedOpen);
	const slide = useSlidePhase(paneOpen);
	const lastPane = useRef<ReactNode>(null);
	const pane = pinnedOpen ? (
		<>
			<button type="button" className="chats-pane-back" onClick={() => onChat(null)}>
				<ArrowLeft aria-hidden="true" />
				Chats
			</button>
			{children}
		</>
	) : open ? (
		<ChatThread
			key={open.id}
			agentId={agentId}
			agentName={agentName}
			chat={open}
			conversationId={trabajo}
			onSwitched={() => reloadList.current()}
			models={models}
			onBack={() => onChat(null)}
			onTrabajo={conversationId ? undefined : (id) => pickTrabajo(id)}
		/>
	) : null;
	if (paneOpen) lastPane.current = pane;
	/** A row's avatar; compact, the row is only this, with its name in a tooltip. Always wrapped (only
	 * closed while expanded), so the row stays mounted and its label fades as the list narrows. */
	const tip = (name: string, row: ReactNode) => (
		<Tooltip {...(compact ? {} : { open: false })}>
			<TooltipTrigger asChild>{row}</TooltipTrigger>
			<TooltipContent side="right">{name}</TooltipContent>
		</Tooltip>
	);
	const compactToggle = (
		<Button
			variant="ghost"
			size="icon-sm"
			className="shrink-0 text-muted-foreground"
			aria-label={compact ? 'Expandir la lista de chats' : 'Compactar la lista de chats'}
			title={compact ? 'Expandir la lista de chats' : 'Compactar la lista de chats'}
			onClick={toggleCompact}
		>
			{compact ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
		</Button>
	);
	// Compact, the list is only avatars: the chip is its icon (the trabajo in its tooltip), and a click removes it.
	const trabajoChip =
		!conversationId &&
		trabajo &&
		(compact ? (
			<button
				type="button"
				className="chats-filter-chip is-icon"
				aria-label={`Trabajo #${trabajo}: quitar el filtro`}
				title={`Trabajo #${trabajo}: quitar el filtro`}
				onClick={() => pickTrabajo(null)}
			>
				<Briefcase aria-hidden="true" />
			</button>
		) : (
			<span className="chats-filter-chip">
				<Briefcase aria-hidden="true" />
				Trabajo #{trabajo}
				<button
					type="button"
					aria-label={`Quitar el filtro del trabajo #${trabajo}`}
					title="Quitar el filtro"
					onClick={() => pickTrabajo(null)}
				>
					<X aria-hidden="true" />
				</button>
			</span>
		));
	/** One chat of the list: a WhatsApp chat or a web conversation, its name marked while searching. */
	const rowOf = (c: ChatRow) => (
		<li key={c.id}>
			{tip(
				c.name,
				<button
					type="button"
					className="chats-row"
					aria-current={chat && sameRow(c.id, chat) ? 'true' : undefined}
					aria-label={compact ? c.name : undefined}
					onClick={() =>
						c.channel === 'cron' && c.conversation_id
							? (location.hash = `#/agent/${agentId}/job/${c.conversation_id}/conversaciones`)
							: openRow(c.id)
					}
				>
					<span className="chats-avatar">
						{c.channel === 'cron' ? (
							<span className="encargo-avatar is-schedule" aria-hidden="true">
								<CalendarClock />
							</span>
						) : (
							<span className={cn('encargo-avatar', c.simulated && 'is-sim')} aria-hidden="true">
								{initials(c.name)}
							</span>
						)}
						{c.channel !== 'cron' && <ChannelBadge origin={c.channel} />}
						{compact && c.active && <span className="chats-dot" aria-hidden="true" />}
					</span>
					<span className="chats-label min-w-0 flex-1">
						<span className="chats-row-top">
							<span className="chats-row-name">{searching ? marked(c.name, q) : c.name}</span>
							{c.last && <span className="chats-row-when">{when(c.last.at)}</span>}
						</span>
						<span className="chats-row-bottom">
							<span className="chats-row-last">
								{c.last?.direction === 'out' && <CheckCheck aria-label="El agente:" />}
								<span className="truncate">
									{c.channel === 'cron' && (
										<span className="chats-row-cron">{cronPhrase(c.shown) || 'Horario'} · </span>
									)}
									{c.last
										? `${c.last.direction === 'in' && c.kind === 'group' && c.last.author !== c.name ? `${c.last.author}: ` : ''}${c.last.text}`
										: c.channel === 'web'
											? c.shown
											: 'Sin mensajes'}
								</span>
							</span>
							{c.simulated && <FlaskConical className="chats-row-sim" aria-label="Simulado" />}
							{c.channel === 'cron' && !c.active && (
								<Lock
									className="chats-row-sim text-muted-foreground"
									aria-label="Sólo lectura: un trabajo programado"
								/>
							)}
							{c.active && <LoaderCircle className="chats-row-encargo animate-spin" aria-label="Trabajando" />}
						</span>
					</span>
				</button>,
			)}
		</li>
	);
	return (
		<div className="chats" data-open={paneOpen ? '' : undefined} data-compact={compact || undefined}>
			<aside className="chats-list" aria-label="Chats">
				<div className="chats-list-head">
					<div className="chats-head-bar">
						{/* Search and filter fade out as the list narrows (they stay mounted for the animation). */}
						<div className="chats-head-tools chats-label" inert={compact || undefined}>
							<div className="relative min-w-0 flex-1">
								<Search className="chats-search-icon" aria-hidden="true" />
								<Input
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									placeholder="Buscar un chat o mensaje"
									aria-label="Buscar un chat o mensaje"
									className="pl-8"
								/>
							</div>
						</div>
						{compactToggle}
					</div>
					{trabajoChip}
				</div>
				{error && (
					<p role="alert" className="error px-3">
						{error}
					</p>
				)}
				{pinned &&
					!searching &&
					tip(
						pinned.title,
						<a
							href={pinned.href}
							className="chats-row chats-row-pinned"
							aria-current={pinnedOpen ? 'true' : undefined}
							aria-label={compact ? pinned.title : undefined}
						>
							<span className="chats-avatar">
								<span className="encargo-avatar is-agent" aria-hidden="true">
									{initials(agentName)}
								</span>
								<ChannelBadge origin={pinned.origin} />
								{compact && pinned.live && <span className="chats-dot" aria-hidden="true" />}
							</span>
							<span className="chats-label min-w-0 flex-1">
								<span className="chats-row-top">
									<span className="chats-row-name">{pinned.title}</span>
									{pinned.principal ? (
										<Crown className="chats-row-crown" aria-label="Conversación principal" />
									) : (
										<Pin className="chats-row-pin" aria-label="Fijada" />
									)}
								</span>
								<span className="chats-row-bottom">
									<span className="chats-row-last">
										{pinned.live && <LoaderCircle className="animate-spin" aria-label="Trabajando" />}
										<span className="truncate">{pinned.sub}</span>
									</span>
								</span>
							</span>
						</a>,
					)}
				{!chats ? (
					<p role="status" className="muted small px-3 py-2">
						{compact ? '…' : 'Cargando sus chats…'}
					</p>
				) : searching && !compact ? (
					<div className="chats-results">
						{shown.length > 0 && (
							<>
								<p className="chats-section">Chats</p>
								<ul className="chats-rows">{shown.map(rowOf)}</ul>
								<div ref={moreRef} aria-hidden="true" />
							</>
						)}
						{/* Its messages, from all of its chats (also while a trabajo filters the chats above). */}
						<>
							<p className="chats-section">Mensajes</p>
							{!hits ? (
								<p role="status" className="muted small px-3 py-2">
									Buscando…
								</p>
							) : !hits.length ? (
								<p className="muted small px-3 py-2">Ningún mensaje dice «{q}».</p>
							) : (
								<ul className="chats-rows">
									{hits.map((h) => (
										<li key={h.id}>
											<button type="button" className="chats-row chats-hit" onClick={() => openRow(h.chat, h.anchor)}>
												<span className="chats-label min-w-0 flex-1">
													<span className="chats-row-top">
														<span className="chats-row-name">{h.title}</span>
														<span className="chats-row-when">{when(h.at)}</span>
													</span>
													<span className="chats-hit-text">
														{h.direction === 'out' && <CheckCheck aria-label="El agente:" />}
														<span>
															{h.author && h.direction === 'in' && h.author !== h.title ? `${h.author}: ` : ''}
															{marked(h.text, q)}
														</span>
													</span>
												</span>
											</button>
										</li>
									))}
								</ul>
							)}
							<div ref={moreHitsRef} aria-hidden="true" />
						</>
					</div>
				) : !shown.length ? (
					!compact && (
						<p className="muted small px-3 py-2">
							{searching
								? 'Ningún chat coincide.'
								: trabajo
									? 'En este trabajo el agente no ha hablado por WhatsApp con nadie.'
									: 'El agente todavía no ha hablado con nadie por WhatsApp ni por la web.'}
						</p>
					)
				) : (
					<>
						<ul className="chats-rows">{shown.map(rowOf)}</ul>
						<div ref={moreRef} aria-hidden="true" />
						{next !== null && !compact && (
							<p role="status" className="muted small px-3 py-2">
								Cargando más…
							</p>
						)}
					</>
				)}
			</aside>
			<section className="chats-pane" aria-label={open ? `Chat con ${open.name}` : 'Chat'}>
				<div className="chats-empty">
					<MessagesSquare aria-hidden="true" />
					<p>{chat && chats && !open ? 'Ese chat no está aquí.' : 'Elige un chat para verlo.'}</p>
				</div>
				{slide.shown && (
					<div
						className="slide-panel chats-pane-screen"
						data-phase={slide.phase}
						onAnimationEnd={slide.onAnimationEnd}
						inert={!paneOpen || undefined}
					>
						{paneOpen ? pane : lastPane.current}
					</div>
				)}
			</section>
		</div>
	);
}

function ChatThread({
	agentId,
	agentName,
	chat,
	conversationId,
	onSwitched,
	models,
	onBack,
	onTrabajo,
}: {
	agentId: number;
	agentName: string;
	chat: ChatRow;
	conversationId?: number;
	/** It switched sides (real or simulated): the list shows its other side. */
	onSwitched: () => void;
	models: Model[];
	onBack: () => void;
	/** A message's trabajo, clicked: the chats list filters by it. */
	onTrabajo?: (trabajo: number) => void;
}) {
	const [lines, setLines] = useState<Line[]>([]);
	const [loaded, setLoaded] = useState(false);
	const [completeSince, setCompleteSince] = useState<number | null>(null);
	// Who is writing now (the server knows: its run thinking for this chat, the contact's AI).
	const [typing, setTyping] = useState<'agent' | 'contact' | null>(null);
	const [error, setError] = useState('');
	const [whole, setWhole] = useState(!conversationId);
	const lastId = useRef(0);
	const thread = useRef<HTMLDivElement>(null);
	const [version, setVersion] = useState(0);
	// A contact's chat (never its owner's group, nor a web one) has a simulated side; its own switch picks which
	// shows (per chat, angel 11-dic-2026), changed at once here and then in the list.
	const simmable = chat.channel === 'whatsapp' && chat.role !== 'owner';
	const [simulated, setSimulated] = useState(chat.simulated);
	useEffect(() => setSimulated(chat.simulated), [chat.simulated]);
	const sim = simmable && simulated;
	const [simError, setSimError] = useState('');
	const [ask, confirmDialog] = useConfirm();
	const switchSim = async (on: boolean) => {
		if (on === sim) return;
		if (
			!on &&
			!(await ask({
				title: '¿Volver al WhatsApp real?',
				description: `Desde ahora, lo que el agente le diga a ${chat.name} por WhatsApp sí le llega.`,
				action: 'Usar WhatsApp real',
				destructive: true,
			}))
		)
			return;
		setSimError('');
		try {
			await api(`/agents/${agentId}/sim/${encodeURIComponent(chat.id)}/on`, { method: 'PUT', body: { on } });
			setSimulated(on);
			onSwitched();
		} catch (e) {
			setSimError((e as Error).message);
		}
	};
	const view = sim ? `s${chat.id}` : chat.id;
	// Its simulator (actors, model), polled only while it shows its simulated side.
	const simData = useSimChats(agentId, sim);
	// The composer floats over the messages: they end above it (its height, as it grows).
	const [composerHeight, setComposerHeight] = useState(0);
	useEffect(() => {
		const el = thread.current;
		if (el && el.scrollHeight - el.scrollTop - el.clientHeight < composerHeight + 80)
			el.scrollTo({ top: el.scrollHeight });
	}, [composerHeight]);
	useEffect(() => {
		let gone = false;
		lastId.current = 0;
		setLines([]);
		setLoaded(false);
		const load = () =>
			api<{ lines: Line[]; completeSince: number | null; typing: 'agent' | 'contact' | null }>(
				`/agents/${agentId}/chats/${encodeURIComponent(view)}?after=${lastId.current}`,
			)
				.then((r) => {
					if (gone) return;
					setLoaded(true);
					setCompleteSince(r.completeSince);
					setTyping(r.typing ?? null);
					if (!r.lines.length) return;
					lastId.current = Math.max(lastId.current, ...r.lines.map((l) => l.id));
					setLines((cur) => [...cur, ...r.lines.filter((m) => !cur.some((x) => x.id === m.id))]);
				})
				.catch((e) => !gone && setError((e as Error).message));
		void load();
		const timer = setInterval(load, 2_500);
		return () => {
			gone = true;
			clearInterval(timer);
		};
	}, [agentId, view, version]);
	const visible = whole || !conversationId ? lines : lines.filter((l) => l.conversation_id === conversationId);
	// To the end as lines come; to a search result's line once it shows (lib/chat-jump.ts).
	useEffect(() => {
		if (thread.current && takeJump(chat.id, thread.current)) return;
		thread.current?.scrollTo({ top: thread.current.scrollHeight });
	}, [visible.length, typing]);
	const day = (ms: number) => new Date(ms).toDateString();
	// Where the complete history starts: before its first line not rebuilt (or at its end, if none is).
	const boundary = completeSince === null ? -1 : visible.findIndex((l) => !l.backfilled);
	return (
		<div className="chats-thread">
			{confirmDialog}
			<header className="chats-thread-head">
				<Button variant="ghost" size="icon-sm" className="chats-back" aria-label="Chats" onClick={onBack}>
					<ArrowLeft aria-hidden="true" />
				</Button>
				<span className="chats-avatar">
					<span className={cn('encargo-avatar', sim && 'is-sim')} aria-hidden="true">
						{initials(chat.name)}
					</span>
					<ChannelBadge origin="whatsapp" />
				</span>
				<div className="min-w-0 flex-1">
					<p className="flex min-w-0 items-center gap-2 text-sm font-medium">
						<span className="truncate">{chat.name}</span>
						{sim && (
							<Badge variant="warning" className="h-4 px-1.5 py-0 text-2xs leading-none">
								Simulado
							</Badge>
						)}
					</p>
					<p className="truncate text-xs text-muted-foreground">
						{ROLE[chat.role]}
						{chat.kind !== 'group' || chat.role !== 'owner' ? ` · ${chat.shown}` : ''}
					</p>
				</div>
				{conversationId && (
					<Button variant="ghost" size="sm" aria-pressed={whole} onClick={() => setWhole((w) => !w)}>
						<History aria-hidden="true" />
						{whole ? 'Sólo este trabajo' : 'Todo el chat'}
					</Button>
				)}
				{simmable && (
					<Tabs value={sim ? 'sim' : 'real'} onValueChange={(v) => void switchSim(v === 'sim')}>
						<TabsList aria-label={`WhatsApp real o simulación con ${chat.name}`}>
							<TabsTrigger value="real">WhatsApp</TabsTrigger>
							<TabsTrigger value="sim" className="chats-sim-tab">
								<FlaskConical aria-hidden="true" />
								Simulación
							</TabsTrigger>
						</TabsList>
					</Tabs>
				)}
			</header>
			{simError && (
				<p role="alert" className="error px-3 pt-2">
					{simError}
				</p>
			)}
			{sim && <SimControls agentId={agentId} chat={chat} models={models} sim={simData} />}
			<div className="chats-body">
				<div
					ref={thread}
					className="chats-messages"
					style={sim && composerHeight ? { paddingBottom: composerHeight + 12 } : undefined}
					aria-label={`Mensajes con ${chat.name}`}
					aria-live="polite"
				>
					{!loaded ? (
						<p role="status" className="encargo-note">
							Cargando el chat…
						</p>
					) : !visible.length ? (
						<p className="encargo-note">
							{lines.length ? 'En este trabajo no hay mensajes de este chat.' : 'Sin mensajes todavía.'}
						</p>
					) : (
						visible.map((m, i) => {
							const prev = visible[i - 1];
							const grouped =
								!!prev &&
								prev.direction === m.direction &&
								prev.author === m.author &&
								day(prev.at) === day(m.at) &&
								prev.conversation_id === m.conversation_id &&
								prev.delegation_id === m.delegation_id;
							const ours = m.direction === 'out';
							return (
								<Fragment key={m.id}>
									{i === boundary && i > 0 && <p className="chats-backfill">{BACKFILL}</p>}
									{(!prev || day(prev.at) !== day(m.at)) && (
										<p className="encargo-day">
											<span>
												{new Date(m.at).toLocaleDateString('es-MX', {
													weekday: 'long',
													day: 'numeric',
													month: 'long',
												})}
											</span>
										</p>
									)}
									{m.delegation_id && (!prev || prev.delegation_id !== m.delegation_id) && (
										<p className="chats-context">
											<Handshake aria-hidden="true" />
											Encargo #{m.delegation_id}
										</p>
									)}
									<div
										className={`encargo-row ${ours ? 'is-ours' : 'is-theirs'} ${grouped ? 'is-grouped' : ''}`}
										data-mid={`line:${m.id}`}
									>
										{!ours && (
											<span className="encargo-avatar is-small" aria-hidden="true">
												{grouped ? '' : initials(m.author)}
											</span>
										)}
										<div className={cn('encargo-bubble', m.backfilled && ours && 'is-partial')}>
											{!grouped && (
												<p className="encargo-author">
													{ours
														? m.author === agentName
															? agentName
															: `${agentName} · ${m.author}`
														: sim
															? `${m.actor ? 'IA' : 'Tú'} (como ${chat.name})`
															: m.author}
												</p>
											)}
											<p className="break-words whitespace-pre-wrap">{m.text}</p>
											{m.files?.length ? <p className="encargo-files">{m.files.join(', ')}</p> : null}
											<p className="encargo-time">
												{m.conversation_id &&
													(onTrabajo ? (
														<button
															type="button"
															className="chats-msg-job"
															title={`Ver los chats del trabajo #${m.conversation_id}`}
															aria-label={`Trabajo #${m.conversation_id}: ver sus chats`}
															onClick={() => onTrabajo(m.conversation_id!)}
														>
															<Briefcase aria-hidden="true" />#{m.conversation_id}
														</button>
													) : (
														<a className="chats-msg-job" href={`#/agent/${agentId}/job/${m.conversation_id}`}>
															<Briefcase aria-hidden="true" />#{m.conversation_id}
														</a>
													))}
												{m.backfilled && ours && <span title="Sólo se guardó su inicio">inicio · </span>}
												{time(m.at)}
											</p>
										</div>
									</div>
								</Fragment>
							);
						})
					)}
					{loaded && typing && (
						<div
							className={`encargo-row ${typing === 'agent' ? 'is-ours' : 'is-theirs'}`}
							role="status"
							aria-label={`${typing === 'agent' ? agentName : chat.name} está escribiendo`}
						>
							{typing === 'contact' && (
								<span className="encargo-avatar is-small" aria-hidden="true">
									{initials(chat.name)}
								</span>
							)}
							<div className="encargo-bubble chats-typing" aria-hidden="true">
								<span />
								<span />
								<span />
							</div>
						</div>
					)}
					{loaded && completeSince !== null && boundary === -1 && visible.length > 0 && (
						<p className="chats-backfill">{BACKFILL.replace('Antes de este punto', 'Hasta aquí')}</p>
					)}
				</div>
				{sim && (
					<SimComposer
						agentId={agentId}
						chat={chat}
						sim={simData}
						onSent={() => setVersion((v) => v + 1)}
						onHeight={setComposerHeight}
					/>
				)}
			</div>
			{!sim && <p className="chats-readonly">Sólo lectura: es su chat real de WhatsApp.</p>}
			{error && (
				<p role="alert" className="error px-3 pb-2">
					{error}
				</p>
			)}
		</div>
	);
}

/** The model the agent's own: its simulation plays its contacts with it unless another is picked. */
const AGENT_MODEL = 'agent';
/** The simulation's color on a field (utilities, so they win over the field's own). */
const SIM_FIELD =
	'border-warning/30 bg-warning-soft/30 text-foreground placeholder:text-warning-on-soft/50 focus-visible:border-warning focus-visible:ring-warning/30';

type SimData = ReturnType<typeof useSimChats>;

/** This chat's actor (the AI that plays the contact) and how to change it: on by default. */
function useActor(agentId: number, chat: ChatRow, sim: SimData) {
	const actor = sim.actors?.find((x) => x.chat === chat.id) ?? null;
	return {
		actor,
		auto: actor ? actor.auto : true,
		set: async (body: Record<string, unknown>) => {
			await api(`/agents/${agentId}/sim/${encodeURIComponent(chat.id)}/actor`, { method: 'PUT', body });
			sim.reload();
		},
	};
}

/**
 * A simulated chat: whether the AI answers as the contact; «Personaje» (an overlay) for who that contact is and
 * what they want (this contact's) and the model that plays them (all its contacts'). «Limpiar» starts it over.
 */
function SimControls({
	agentId,
	chat,
	models,
	sim,
}: {
	agentId: number;
	chat: ChatRow;
	models: Model[];
	sim: SimData;
}) {
	const { actor, auto, set } = useActor(agentId, chat, sim);
	const [editing, setEditing] = useState<{ persona: string; goal: string; model: string } | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState('');
	const [ask, confirmDialog] = useConfirm();
	const run = async (work: () => Promise<void>) => {
		setError('');
		try {
			await work();
		} catch (e) {
			setError((e as Error).message);
		}
	};
	const save = () =>
		run(async () => {
			if (!editing) return;
			setSaving(true);
			try {
				await set({ persona: editing.persona, goal: editing.goal });
				const model = editing.model === AGENT_MODEL ? null : editing.model;
				if (model !== sim.model)
					await api(`/agents/${agentId}/sim-model`, { method: 'PUT', body: { model: model ?? '' } });
				sim.reload();
				setEditing(null);
			} finally {
				setSaving(false);
			}
		});
	const clear = async () => {
		if (
			!(await ask({
				title: '¿Limpiar la simulación?',
				description: 'Se borran los mensajes de todos sus chats simulados. Sus conversaciones y personajes se quedan.',
				action: 'Limpiar',
				destructive: true,
			}))
		)
			return;
		await run(async () => {
			await api(`/agents/${agentId}/sim`, { method: 'DELETE' });
			sim.reload();
		});
	};
	if (!sim.actors) return null;
	// Its model, also when the catalog no longer offers it.
	const options = [
		{ id: AGENT_MODEL, label: 'El del agente' },
		...models,
		...(sim.model && !models.some((m) => m.id === sim.model)
			? [{ id: sim.model, label: `${sim.model.replace(/^openai\//, '')} (ya no se ofrece)` }]
			: []),
	];
	return (
		<div className="chats-sim">
			{confirmDialog}
			<label className="chats-sim-ai">
				<Sparkles aria-hidden="true" />
				<span>La IA responde como {chat.name}</span>
				<Switch
					checked={auto}
					onCheckedChange={(on) => void run(() => set({ auto: on }))}
					className="data-[state=checked]:bg-warning"
					aria-label={`La IA responde como ${chat.name}`}
				/>
			</label>
			{auto && (
				<span className="chats-sim-state" role="status">
					Contesta cuando el agente le escriba
					{actor?.replies ? ` · ${actor.replies} ${actor.replies === 1 ? 'respuesta' : 'respuestas'}` : ''}
				</span>
			)}
			{!auto && actor?.stopped && <span className="chats-sim-state">Se detuvo: {actor.stopped}</span>}
			<span className="ml-auto flex items-center gap-1">
				<Popover
					open={!!editing}
					onOpenChange={(open) =>
						setEditing(
							open ? { persona: actor?.persona ?? '', goal: actor?.goal ?? '', model: sim.model ?? AGENT_MODEL } : null,
						)
					}
				>
					<PopoverTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className="text-warning-on-soft hover:bg-warning/15 hover:text-warning-on-soft aria-expanded:bg-warning/15"
						>
							<UserPen aria-hidden="true" />
							Personaje
						</Button>
					</PopoverTrigger>
					<PopoverContent align="end" className="chats-sim-pop w-[min(30rem,calc(100vw-2rem))] border-warning/35">
						<form
							className="grid gap-3"
							aria-label={`Personaje de ${chat.name}`}
							onSubmit={(e) => {
								e.preventDefault();
								void save();
							}}
						>
							<PopoverHeader>
								<PopoverTitle className="flex items-center gap-2">
									<UserPen aria-hidden="true" className="size-4" />
									Personaje de {chat.name}
								</PopoverTitle>
								<PopoverDescription>Lo que la IA sabe de esta persona cuando contesta por ella.</PopoverDescription>
							</PopoverHeader>
							<label className="chats-sim-field">
								<span>Quién es y qué sabe</span>
								<Textarea
									value={editing?.persona ?? ''}
									onChange={(e) => setEditing((x) => (x ? { ...x, persona: e.target.value } : x))}
									rows={5}
									maxLength={3000}
									className={SIM_FIELD}
									placeholder="p. ej. «Carnicero de Las Dos Marías. Pechuga a $255/kg. Entrega martes y jueves de 9 a 15.»"
								/>
							</label>
							<label className="chats-sim-field">
								<span>Qué quiere de la conversación</span>
								<Input
									value={editing?.goal ?? ''}
									onChange={(e) => setEditing((x) => (x ? { ...x, goal: e.target.value } : x))}
									maxLength={1000}
									className={SIM_FIELD}
									placeholder="Opcional; con esto también puede escribir primero"
								/>
							</label>
							<label className="chats-sim-field">
								<span>Modelo de la simulación · todos sus contactos</span>
								<OptionSelect
									label="Modelo de la simulación"
									size="sm"
									value={editing?.model ?? AGENT_MODEL}
									onValueChange={(model) => setEditing((x) => (x ? { ...x, model } : x))}
									options={options}
									className={SIM_FIELD}
								/>
							</label>
							<div className="flex justify-end gap-2">
								<Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
									Cancelar
								</Button>
								<Button
									type="submit"
									size="sm"
									className="bg-warning text-warning-foreground hover:bg-warning/90"
									disabled={saving}
								>
									Guardar
								</Button>
							</div>
						</form>
					</PopoverContent>
				</Popover>
				<Button variant="danger-ghost" size="sm" onClick={() => void clear()}>
					<Trash2 aria-hidden="true" />
					Limpiar
				</Button>
			</span>
			{(error || sim.error) && (
				<p role="alert" className="error w-full">
					{error || sim.error}
				</p>
			)}
		</div>
	);
}

/**
 * What its owner writes as the simulated contact (text and files): it reaches the agent as that person's WhatsApp.
 * While the AI answers as them it shows disabled; a click on it stops the AI and lets its owner write.
 */
function SimComposer({
	agentId,
	chat,
	sim,
	onSent,
	onHeight,
}: {
	agentId: number;
	chat: ChatRow;
	sim: SimData;
	onSent: () => void;
	/** Its height, as it changes (the messages leave room for it). */
	onHeight: (px: number) => void;
}) {
	const { auto, set } = useActor(agentId, chat, sim);
	const locked = !!sim.actors && auto;
	const [text, setText] = useState('');
	const [busy, setBusy] = useState(false),
		[error, setError] = useState('');
	const attach = useAttachments({ files: 10, fileBytes: 10 * 1024 * 1024, totalBytes: 25 * 1024 * 1024 });
	const box = useRef<HTMLTextAreaElement>(null);
	const wrap = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = wrap.current;
		if (!el) return;
		const seen = new ResizeObserver(() => onHeight(el.offsetHeight));
		seen.observe(el);
		return () => {
			seen.disconnect();
			onHeight(0);
		};
	}, []);
	// Taking the contact's place: the AI stops (its owner turned it off), and the cursor stays in the box.
	const takeOver = async () => {
		if (!locked) return;
		setError('');
		try {
			await set({ auto: false });
			box.current?.focus();
		} catch (err) {
			setError((err as Error).message);
		}
	};
	const send = async (e?: FormEvent) => {
		e?.preventDefault();
		const body = text.trim();
		if ((!body && !attach.files.length) || busy || locked) return;
		setBusy(true);
		setError('');
		try {
			await api(`/agents/${agentId}/sim/${encodeURIComponent(chat.id)}`, {
				body: { text: body, files: attach.files.map((f) => ({ name: f.name, mime: f.mime, data: f.data })) },
			});
			setText('');
			attach.clear();
			onSent();
		} catch (err) {
			setError((err as Error).message);
		} finally {
			setBusy(false);
		}
	};
	// The chat's composer (work-chat.tsx), with only what writing as a contact needs: attach and send.
	return (
		<div ref={wrap} className="designer-composer-wrap chats-sim-composer">
			{(error || attach.error) && (
				<p role="alert" className="error mb-2">
					{error || attach.error}
				</p>
			)}
			<form
				className="designer-composer"
				data-locked={locked || undefined}
				onSubmit={send}
				onDrop={attach.onDrop}
				onDragOver={attach.onDragOver}
			>
				<AttachmentChips files={attach.files} onRemove={attach.remove} />
				<textarea
					ref={box}
					className="designer-composer-input chats-sim-input"
					aria-label={`Mensaje como ${chat.name}`}
					aria-disabled={locked || undefined}
					readOnly={locked}
					value={text}
					onChange={(e) => setText(e.target.value)}
					onPointerDown={() => void takeOver()}
					onPaste={attach.onPaste}
					onKeyDown={(e) => {
						if (locked) {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								void takeOver();
							}
							return;
						}
						if (e.key === 'Enter' && !e.shiftKey) {
							e.preventDefault();
							void send();
						}
					}}
					placeholder={
						locked
							? `La IA responde como ${chat.name}: haz clic para escribir tú (la detiene)`
							: `Escribe como ${chat.name}… (/terminar cierra la conversación)`
					}
					rows={2}
					maxLength={4000}
				/>
				<div className="designer-composer-actions">
					<div className="mr-auto flex items-center gap-1">
						<AttachButton onFiles={(f) => void (locked ? takeOver() : attach.add(f))} disabled={busy} />
					</div>
					<Button
						type="submit"
						size="icon"
						aria-label="Enviar"
						disabled={busy || locked || (!text.trim() && !attach.files.length)}
					>
						<ArrowUp aria-hidden="true" />
					</Button>
				</div>
			</form>
		</div>
	);
}
