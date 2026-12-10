// What «/» offers about an agent, for both «/» menus: the schedule editor's (markdown-mini.tsx) and the work
// chat composer's (slash-commands.tsx). One source: its skills, its MCP servers and its recipes, by category.
import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Plug, Workflow, type LucideIcon } from 'lucide-react';
import { api, type Agent, type Harness } from '@/api';
import type { AppEntry, AppsResponse } from '../../../shared/apps';

export type SlashKind = 'skill' | 'mcp' | 'recipe';
/** One entry of a «/» menu: its category, what it shows and the text it leaves in place of «/query». */
export type SlashItem = { id: string; kind: SlashKind; label: string; description?: string; insert: string };

/** The categories, in menu order (always shown); `empty`: what an empty one says inside. */
export const SLASH_KINDS: { kind: SlashKind; label: string; icon: LucideIcon; empty: string }[] = [
	{ kind: 'skill', label: 'Skills', icon: BookOpen, empty: 'Este agente no tiene skills.' },
	{ kind: 'mcp', label: 'MCP', icon: Plug, empty: 'Sin MCP conectados.' },
	{ kind: 'recipe', label: 'Recetas', icon: Workflow, empty: 'Sin recetas.' },
];

/**
 * The agent's «/» entries, by category:
 * - Skills, as the chat always had them: «/skill:<name> » (the harness tells the agent that prefix applies
 *   the skill).
 * - MCP: its contract's servers and the MCP apps granted to it (Apps): «el MCP «<name>» », in words, as the
 *   agent knows them by name.
 * - Recetas: its contract's recipes, when it has the flows tool: «la receta «<name>» » (the agent starts one
 *   by name with task_plan).
 * Its harness comes from the caller when given, else from the list of agents.
 */
export function useAgentCommands(agentId: number, given?: Harness): SlashItem[] {
	const [fetched, setFetched] = useState<Harness | null>(null);
	const [mcpApps, setMcpApps] = useState<AppEntry[]>([]);
	useEffect(() => {
		if (given) return;
		let alive = true;
		api<{ agents: Agent[] }>('/agents').then(
			(r) => alive && setFetched(r.agents.find((a) => a.id === agentId)?.harness ?? null),
			() => {},
		);
		return () => {
			alive = false;
		};
	}, [agentId, given]);
	// Owner only (403 otherwise): then there are no apps to add.
	useEffect(() => {
		let alive = true;
		api<AppsResponse>(`/agents/${agentId}/apps`).then(
			(r) => alive && setMcpApps(r.apps.filter((a) => a.kind === 'mcp' && a.connected)),
			() => {},
		);
		return () => {
			alive = false;
		};
	}, [agentId]);
	const h = given ?? fetched;
	return useMemo(() => {
		const skills: SlashItem[] = (h?.skills ?? []).map((s) => ({
			id: `skill:${s.name}`,
			kind: 'skill',
			label: `/skill:${s.name}`,
			description: s.description,
			insert: `/skill:${s.name} `,
		}));
		// The contract's servers first; an app of the same name is the same server.
		const mcp = new Map<string, SlashItem>();
		for (const s of h?.mcp ?? [])
			mcp.set(s.name.toLowerCase(), {
				id: `mcp:${s.name}`,
				kind: 'mcp',
				label: s.name,
				description: s.description,
				insert: `el MCP «${s.name}» `,
			});
		for (const a of mcpApps)
			if (!mcp.has(a.name.toLowerCase()))
				mcp.set(a.name.toLowerCase(), {
					id: `mcp-app:${a.slug}`,
					kind: 'mcp',
					label: a.name,
					description: 'App conectada',
					insert: `el MCP «${a.name}» `,
				});
		const recipes: SlashItem[] = (h?.tools.includes('flows') ? (h.flows ?? []) : []).map((r) => ({
			id: `recipe:${r.name}`,
			kind: 'recipe',
			label: r.name,
			description: r.description,
			insert: `la receta «${r.name}» `,
		}));
		return [...skills, ...mcp.values(), ...recipes];
	}, [h, mcpApps]);
}
