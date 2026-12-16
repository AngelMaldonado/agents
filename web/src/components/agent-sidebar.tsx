// The agent's sidebar (agents#30 M1, after Nod): Chat (its chats with its owner and with people) ·
// Artefactos · Programado · Apps · Canales · Bóveda · Trabajos, and Ajustes at the bottom. It starts collapsed (icons over a short label) and remembers, per
// viewer, if it was expanded; the toggle sits on its divider. On a phone it is a top bar with a sheet.
import { useEffect, useState, type ReactNode } from 'react';
import {
	ArrowLeft,
	Briefcase,
	CalendarClock,
	Database,
	Files,
	KeyRound,
	LayoutGrid,
	Menu,
	MessageCircle,
	PanelLeftClose,
	PanelLeftOpen,
	Radio,
	Settings,
	type LucideIcon,
} from 'lucide-react';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { clearFresh, isFresh, useOneLeftPanel } from '@/lib/left-panels';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';
import type { Agent } from '@/api';
import { AgentFace } from '@/components/agent-face';
import { AgentStatusBadge } from '@/components/agent-status-badge';

export type AgentSection =
	'chat' | 'artefactos' | 'programado' | 'apps' | 'canales' | 'boveda' | 'pocketbase' | 'trabajos' | 'ajustes';

export const SECTIONS: Record<AgentSection, { label: string; icon: LucideIcon; suffix: string }> = {
	chat: { label: 'Chat', icon: MessageCircle, suffix: '' },
	artefactos: { label: 'Artefactos', icon: Files, suffix: '/artefactos' },
	programado: { label: 'Programado', icon: CalendarClock, suffix: '/programado' },
	apps: { label: 'Apps', icon: LayoutGrid, suffix: '/apps' },
	canales: { label: 'Canales', icon: Radio, suffix: '/canales' },
	boveda: { label: 'Bóveda', icon: KeyRound, suffix: '/boveda' },
	pocketbase: { label: 'PocketBase', icon: Database, suffix: '/pocketbase' },
	trabajos: { label: 'Trabajos', icon: Briefcase, suffix: '/trabajos' },
	ajustes: { label: 'Ajustes', icon: Settings, suffix: '/ajustes' },
};

const KEY = 'agents:agent-sidebar-expanded';
function readExpanded() {
	try {
		return localStorage.getItem(KEY) === '1';
	} catch {
		return false;
	}
}
function writeExpanded(value: boolean) {
	try {
		localStorage.setItem(KEY, value ? '1' : '0');
	} catch {
		/* Private window or blocked storage: it just starts collapsed next time. */
	}
}

export function AgentSidebar({
	agent,
	active,
	sections,
	workState,
}: {
	agent: Agent;
	/** The section on screen. */
	active?: AgentSection;
	/** The sections this person sees, in order; Ajustes goes at the bottom when included. */
	sections: AgentSection[];
	/** The agent works now ('working') or waits for someone ('waiting'): a dot on Trabajos (on Chat without it),
	 * with its words (angel 11-dic-2026: its work is a trabajo; Chat lists a scheduled one as a tile of its own). */
	workState?: 'working' | 'waiting';
}) {
	const agentId = agent.id;
	const isMobile = useIsMobile();
	// Folded for a just-created agent's first job (lib/left-panels.ts).
	const [expanded, setExpanded] = useState(() => !isFresh(agentId) && readExpanded());
	const [sheetOpen, setSheetOpen] = useState(false);
	// On a laptop, only one left sidebar: the app's opening (or the window narrowing) folds this one, without
	// forgetting the choice; expanding this one folds the app's.
	const { open: appOpen, setOpen: setAppOpen } = useSidebar();
	const one = useOneLeftPanel();
	useEffect(() => {
		if (one && appOpen) setExpanded(false);
	}, [one, appOpen]);
	const toggle = () => {
		clearFresh();
		const next = !expanded;
		writeExpanded(next);
		setExpanded(next);
		if (next && one) setAppOpen(false);
	};
	const top = sections.filter((s) => s !== 'ajustes');
	const item = (s: AgentSection, wide: boolean) => {
		const { label, icon: Icon, suffix } = SECTIONS[s];
		// Whoever it is only shared with has no Trabajos: on Chat for them.
		const state = s === (sections.includes('trabajos') ? 'trabajos' : 'chat') ? workState : undefined;
		const stateLabel = state === 'working' ? 'trabajando' : state === 'waiting' ? 'esperando' : '';
		return (
			<SidebarMenuItem key={s}>
				<SidebarMenuButton
					asChild
					isActive={active === s}
					className={cn(
						'relative',
						wide
							? 'h-9'
							: 'h-auto flex-col gap-1 px-1 py-2 text-2xs [&>span:last-child]:w-full [&>span:last-child]:text-center',
					)}
				>
					<a
						href={`#/agent/${agentId}${suffix}`}
						aria-current={active === s ? 'page' : undefined}
						title={stateLabel ? `${label} · ${stateLabel}` : label}
						onClick={() => setSheetOpen(false)}
					>
						<span className="relative inline-flex">
							<Icon aria-hidden="true" className="size-5" strokeWidth={active === s ? 2.25 : 1.75} />
							{state && (
								<span
									aria-hidden="true"
									className={cn(
										'absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-sidebar',
										state === 'working' ? 'animate-pulse bg-primary' : 'bg-warning',
									)}
								/>
							)}
						</span>
						<span>
							{label}
							{stateLabel && <span className="sr-only"> ({stateLabel})</span>}
						</span>
					</a>
				</SidebarMenuButton>
			</SidebarMenuItem>
		);
	};
	// Back to the agent list (the app's sidebar and gallery): its face and name, with the arrow. The
	// sidebar's toggle sits right of it (below it when collapsed).
	const back = (wide: boolean, toggle?: ReactNode) => (
		<div className={cn('flex border-b pb-2', wide ? 'items-center gap-1' : 'flex-col items-center gap-1')}>
			<SidebarMenu className="min-w-0 flex-1">
				<SidebarMenuItem>
					<SidebarMenuButton
						asChild
						className={cn(
							wide
								? 'h-10'
								: 'h-auto flex-col gap-1 px-1 py-2 text-2xs [&>span:last-child]:w-full [&>span:last-child]:text-center',
						)}
					>
						<a href="#/" title="Volver a los agentes" onClick={() => setSheetOpen(false)}>
							<span className="relative inline-flex items-center gap-1">
								<ArrowLeft aria-hidden="true" className="size-4 text-muted-foreground" />
								<span className="relative inline-flex">
									<AgentFace agent={agent} size={wide ? 24 : 28} still />
									<AgentStatusBadge agent={agent} />
								</span>
							</span>
							<span className={wide ? 'font-medium' : undefined}>
								<span className="sr-only">Volver a los agentes · </span>
								{wide ? agent.name : 'Agentes'}
							</span>
						</a>
					</SidebarMenuButton>
				</SidebarMenuItem>
			</SidebarMenu>
			{toggle}
		</div>
	);
	const menu = (wide: boolean, toggle?: ReactNode) => (
		<>
			{back(wide, toggle)}
			<SidebarMenu className="mt-2 gap-1">{top.map((s) => item(s, wide))}</SidebarMenu>
			{sections.includes('ajustes') && <SidebarMenu className="mt-auto gap-1">{item('ajustes', wide)}</SidebarMenu>}
		</>
	);

	if (isMobile)
		return (
			<div className="agent-topbar">
				<Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
					<SheetTrigger asChild>
						<Button variant="ghost" size="sm" aria-label="Secciones del agente">
							<Menu aria-hidden="true" />
							{active && SECTIONS[active].label}
						</Button>
					</SheetTrigger>
					<SheetContent side="left" className="w-56 bg-sidebar p-2 text-sidebar-foreground">
						<SheetHeader className="sr-only">
							<SheetTitle>Secciones del agente</SheetTitle>
							<SheetDescription>Chat, artefactos, programado, apps, canales, bóveda y ajustes.</SheetDescription>
						</SheetHeader>
						<nav aria-label="Secciones del agente" className="flex h-full flex-col pt-8">
							{menu(true)}
						</nav>
					</SheetContent>
				</Sheet>
			</div>
		);

	return (
		<nav aria-label="Secciones del agente" className="agent-sidebar" data-expanded={expanded}>
			{menu(
				expanded,
				<Button
					variant="ghost"
					size="icon-sm"
					className="shrink-0 text-muted-foreground"
					aria-label={expanded ? 'Plegar la barra' : 'Expandir la barra'}
					title={expanded ? 'Plegar la barra' : 'Expandir la barra'}
					onClick={toggle}
				>
					{expanded ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
				</Button>,
			)}
		</nav>
	);
}

/** The agent's page beside its sidebar: the page scrolls on its own, the sidebar stays. Ajustes slides
 * in over both (overlay). */
export function AgentFrame({
	sidebar,
	overlay,
	children,
}: {
	sidebar?: ReactNode;
	overlay?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="agent-frame">
			{sidebar}
			<div className="agent-frame-main">{children}</div>
			{overlay}
		</div>
	);
}
