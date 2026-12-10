// An agent's state as a small badge on its avatar (agents#30), in the app sidebar's list and at the top of the
// agent's own sidebar: working, waiting for help, in the queue. Free shows nothing. Each state has its own icon
// (not only a color) and a tooltip. While the live feed is down, every badge says «sin conexión» instead: what
// the header's «En vivo» used to say, without claiming a state that may be stale.
import { Clock, Hand, LoaderCircle, WifiOff, type LucideIcon } from 'lucide-react';
import { isLive, type Agent } from '@/api';
import { useConnected } from '@/live';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

type BadgeState = 'working' | 'waiting' | 'queued' | 'offline';
const STATE: Record<BadgeState, { label: string; icon: LucideIcon; tone: string }> = {
	working: { label: 'Trabajando', icon: LoaderCircle, tone: 'bg-success text-white' },
	waiting: { label: 'Esperando tu ayuda', icon: Hand, tone: 'bg-warning text-warning-foreground' },
	queued: { label: 'En cola', icon: Clock, tone: 'bg-muted text-muted-foreground' },
	offline: {
		label: 'Sin conexión en vivo: reconectando; su estado puede no estar al día',
		icon: WifiOff,
		tone: 'bg-muted text-muted-foreground',
	},
};

export function agentBadgeState(agent: Agent, connected: boolean): BadgeState | null {
	if (!connected) return 'offline';
	const t = agent.task;
	if (!isLive(t)) return null;
	return t!.status === 'blocked' ? 'waiting' : t!.status === 'queued' ? 'queued' : 'working';
}

/** Place it inside a `relative` wrapper around the avatar. */
export function AgentStatusBadge({ agent, className }: { agent: Agent; className?: string }) {
	const connected = useConnected();
	const state = agentBadgeState(agent, connected);
	if (!state) return null;
	const { label, icon: Icon, tone } = STATE[state];
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span
					role="img"
					aria-label={`${agent.name}: ${label}`}
					className={cn(
						'agent-status-badge absolute -right-1 -bottom-1 grid size-3.5 place-items-center rounded-full ring-2 ring-sidebar',
						tone,
						className,
					)}
				>
					<Icon className={cn('size-2.5!', state === 'working' && 'animate-spin')} aria-hidden="true" />
				</span>
			</TooltipTrigger>
			<TooltipContent side="right" className="max-w-xs">
				{label}
			</TooltipContent>
		</Tooltip>
	);
}
