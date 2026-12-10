import { useEffect, useState } from 'react';
import { Repeat, Zap } from 'lucide-react';
import { api } from '@/api';
import { Badge } from '@/components/ui/badge';
import type { AgentIdeasResponse, IdeaCard } from '../../../shared/assistant';
import '@/sections.css';

// Asistente (M11): a new agent's empty chat opens with three ideas, one to do now and two that repeat.
// The create response seeds them (no extra request right after creating); a reload asks the server.
const seeded = new Map<number, IdeaCard[]>();
export const seedIdeas = (agentId: number, ideas: IdeaCard[]) => seeded.set(agentId, ideas);

/** Its cards while `enabled` (its owner's empty main chat); the `now` one first. */
export function useIdeas(agentId: number, enabled: boolean): IdeaCard[] {
	const [ideas, setIdeas] = useState<IdeaCard[]>(() => seeded.get(agentId) ?? []);
	useEffect(() => {
		if (!enabled || seeded.has(agentId)) return;
		let alive = true;
		api<AgentIdeasResponse>(`/agents/${agentId}/ideas`)
			.then((r) => alive && setIdeas(Array.isArray(r.ideas) ? r.ideas : []))
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [agentId, enabled]);
	return enabled ? [...ideas].sort((a, b) => Number(a.kind !== 'now') - Number(b.kind !== 'now')) : [];
}

export function IdeaCards({
	ideas,
	disabled,
	onPick,
}: {
	ideas: IdeaCard[];
	disabled?: boolean;
	onPick: (idea: IdeaCard) => void;
}) {
	if (!ideas.length) return null;
	return (
		<ul className="idea-cards" aria-label="Ideas para empezar">
			{ideas.map((idea, i) => (
				<li key={`${idea.kind}:${i}`}>
					<button
						type="button"
						className="idea-card"
						data-kind={idea.kind}
						disabled={disabled}
						onClick={() => onPick(idea)}
					>
						{idea.kind === 'now' ? (
							<Badge className="idea-card-badge">
								<Zap aria-hidden="true" />
								Hazlo ya
							</Badge>
						) : (
							<Badge variant="secondary" className="idea-card-badge">
								<Repeat aria-hidden="true" />
								Se repite
							</Badge>
						)}
						<span className="idea-card-title">{idea.title}</span>
						{idea.description && <span className="idea-card-description">{idea.description}</span>}
					</button>
				</li>
			))}
		</ul>
	);
}
