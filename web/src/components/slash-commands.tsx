// The work chat's «/» menu (assistant-ui trigger popover), as the schedule editor's (markdown-mini.tsx) and
// asterion's chat: categories first, always all four (Skills · MCP · Recetas · Comandos) with their count or
// «vacío»; → or Enter into one, ← (or Backspace with nothing typed) or «Atrás» back, Enter inserts, Esc closes.
// Typing after «/» searches every category, with a title per category when several match.
// Skills, MCP and recipes come from lib/agent-commands.ts. Picking a skill leaves «/skill:<name> » first in the
// composer (pi loads those skills and the harness tells the agent what that prefix means); an MCP server or a
// recipe leaves its words where «/» was; /reload and /clear (Comandos) run.
import { Fragment, useEffect, useMemo, useRef } from 'react';
import {
	ComposerPrimitive,
	unstable_useTriggerPopoverScopeContext,
	type TriggerAdapter,
	type TriggerItem,
} from '@assistant-ui/react';
import { ChevronLeft, ChevronRight, Terminal, type LucideIcon } from 'lucide-react';
import type { Harness } from '@/api';
import { SLASH_KINDS, useAgentCommands, type SlashItem } from '@/lib/agent-commands';

type Kind = SlashItem['kind'] | 'command';
/** Comandos last: /reload and /clear stop a live run, so a bare «/» + Enter never picks it (it enters Skills). */
const CATEGORIES: { kind: Kind; label: string; icon: LucideIcon; empty: string }[] = [
	...SLASH_KINDS,
	{ kind: 'command', label: 'Comandos', icon: Terminal, empty: 'Sin comandos.' },
];
const COMMANDS: TriggerItem[] = [
	{
		id: 'reload',
		type: 'command',
		label: '/reload',
		description: 'Recargar la configuración vigente (contrato, herramientas, MCP); reinicia el turno en curso',
	},
	{
		id: 'clear',
		type: 'command',
		label: '/clear',
		description: 'Reiniciar el contexto del agente en esta conversación; el historial se queda',
	},
];
export type WorkCommand = 'reload' | 'clear';

export function useWorkCommands({
	agentId,
	harness,
	onCommand,
	onSkill,
	onInsert,
}: {
	agentId: number;
	harness?: Harness;
	onCommand: (command: WorkCommand) => void;
	onSkill: (name: string) => void;
	/** An MCP server's or a recipe's words, where «/» was (the menu already removed what was typed). */
	onInsert: (text: string) => void;
}) {
	const commands = useAgentCommands(agentId, harness);
	const latest = useRef({ commands, onCommand, onSkill, onInsert });
	latest.current = { commands, onCommand, onSkill, onInsert };
	const adapter = useMemo<TriggerAdapter>(() => {
		const items = (kind: Kind): TriggerItem[] =>
			kind === 'command'
				? COMMANDS
				: commands
						.filter((c) => c.kind === kind)
						.map((c) => ({ id: c.id, type: c.kind, label: c.label, description: c.description }));
		return {
			categories: () => CATEGORIES.map((c) => ({ id: c.kind, label: c.label })),
			categoryItems: (id) => items(id as Kind),
		};
	}, [commands]);
	// The typed /query goes away first (removeOnExecute); then each kind does its part.
	const action = useMemo(
		() => ({
			removeOnExecute: true,
			onExecute: (item: TriggerItem) => {
				const { commands, onCommand, onSkill, onInsert } = latest.current;
				if (item.type === 'command') return onCommand(item.id as WorkCommand);
				if (item.type === 'skill') return onSkill(item.id.replace(/^skill:/, ''));
				const found = commands.find((c) => c.id === item.id);
				if (found) onInsert(found.insert);
			},
		}),
		[],
	);
	const counts = useMemo(() => {
		const n: Record<string, number> = { command: COMMANDS.length };
		for (const c of commands) n[c.kind] = (n[c.kind] ?? 0) + 1;
		return n;
	}, [commands]);
	return { adapter, action, counts };
}

const ROW =
	'flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent data-[highlighted]:bg-menu-active data-[highlighted]:text-accent-foreground';

export function SlashPopover({ slash }: { slash: ReturnType<typeof useWorkCommands> }) {
	return (
		<ComposerPrimitive.TriggerPopover
			char="/"
			adapter={slash.adapter}
			className="reference-popover slash-popover"
			aria-label="Comandos y skills"
		>
			<ComposerPrimitive.TriggerPopover.Action
				onExecute={slash.action.onExecute}
				removeOnExecute={slash.action.removeOnExecute}
			/>
			<SlashBody counts={slash.counts} />
		</ComposerPrimitive.TriggerPopover>
	);
}

/** Inside the open popover: its keys beyond the library's, and its rows. */
function SlashBody({ counts }: { counts: Record<string, number> }) {
	const ctx = unstable_useTriggerPopoverScopeContext();
	const latest = useRef(ctx);
	latest.current = ctx;
	const anchor = useRef<HTMLSpanElement>(null);
	// The highlighted row stays in sight as the arrows move it.
	useEffect(() => {
		if (!ctx.open) return;
		anchor.current
			?.closest('.slash-popover')
			?.querySelector('[data-highlighted]')
			?.scrollIntoView({ block: 'nearest' });
	}, [ctx.highlightedIndex, ctx.open, ctx.activeCategoryId]);
	// → enters the highlighted category and ← goes back to the categories (the library brings ↑↓, Enter, Esc
	// and Backspace). On the composer's textarea, in capture, before its own keydown.
	useEffect(() => {
		const input = anchor.current?.closest('.designer-composer')?.querySelector('textarea');
		if (!input) return;
		const onKey = (e: KeyboardEvent) => {
			const c = latest.current;
			if (!c.open || e.isComposing || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
			if (e.key === 'ArrowRight' && !c.activeCategoryId && !c.isSearchMode) {
				const category = c.categories[c.highlightedIndex];
				if (!category) return;
				e.preventDefault();
				e.stopPropagation();
				c.selectCategory(category.id);
			} else if (e.key === 'ArrowLeft' && c.activeCategoryId) {
				e.preventDefault();
				e.stopPropagation();
				c.goBack();
			}
		};
		input.addEventListener('keydown', onKey, true);
		return () => input.removeEventListener('keydown', onKey, true);
	}, []);
	const meta = (kind: string) => CATEGORIES.find((c) => c.kind === kind) ?? CATEGORIES[0];
	return (
		<>
			<span ref={anchor} hidden />
			<ComposerPrimitive.TriggerPopoverBack className="reference-back flex items-center gap-1 [&_svg]:size-3.5">
				<ChevronLeft aria-hidden="true" />
				Atrás
			</ComposerPrimitive.TriggerPopoverBack>
			<ComposerPrimitive.TriggerPopoverCategories className="grid">
				{(categories) =>
					categories.map((c) => {
						const { icon: Icon } = meta(c.id);
						return (
							<ComposerPrimitive.TriggerPopoverCategoryItem key={c.id} categoryId={c.id} className={`${ROW} text-sm`}>
								<span className="grid size-7 shrink-0 place-items-center rounded-md bg-menu-icon text-muted-foreground [&_svg]:size-4">
									<Icon aria-hidden="true" />
								</span>
								<span className="min-w-0 flex-1 truncate">{c.label}</span>
								<span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{counts[c.id] || 'vacío'}</span>
								<ChevronRight className="size-4 shrink-0 opacity-50" aria-hidden="true" />
							</ComposerPrimitive.TriggerPopoverCategoryItem>
						);
					})
				}
			</ComposerPrimitive.TriggerPopoverCategories>
			<ComposerPrimitive.TriggerPopoverItems className="grid">
				{(items) => {
					if (!items.length)
						return (
							<p className="px-2 py-1.5 text-xs text-muted-foreground">
								{ctx.activeCategoryId && !counts[ctx.activeCategoryId]
									? meta(ctx.activeCategoryId).empty
									: 'Nada coincide.'}
							</p>
						);
					const several = new Set(items.map((x) => x.type)).size > 1;
					return items.map((it, i) => (
						<Fragment key={it.id}>
							{several && it.type !== items[i - 1]?.type && (
								<p className="px-2 pt-2 pb-1 text-[0.625rem] font-semibold tracking-wide text-muted-foreground uppercase">
									{meta(it.type).label}
								</p>
							)}
							<ComposerPrimitive.TriggerPopoverItem item={it} index={i} className={ROW}>
								<span className="grid min-w-0 flex-1">
									<span className="truncate font-mono">{it.label}</span>
									{it.description && <span className="truncate text-2xs text-muted-foreground">{it.description}</span>}
								</span>
							</ComposerPrimitive.TriggerPopoverItem>
						</Fragment>
					));
				}}
			</ComposerPrimitive.TriggerPopoverItems>
		</>
	);
}
