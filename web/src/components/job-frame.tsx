// A trabajo's Conversaciones (#/agent/:id/job/:trabajo/conversaciones[/<chat>]), under Trabajos: its chats and
// its snapshot inside one frame, with a band that says which trabajo this is (angel, 10-dic-2026). Chat stays for
// conversations; a trabajo runs in the background and is only looked at here.
import type { ReactNode } from 'react';
import { Briefcase } from 'lucide-react';
import type { Conversation } from '@/api';
import { JobStatusBadge } from '@/components/job-bar';
import { Badge } from '@/components/ui/badge';

export function JobFrame({
	agentId,
	conversation,
	children,
}: {
	agentId: number;
	conversation: Conversation;
	children: ReactNode;
}) {
	return (
		<section className="job-frame" aria-label={`Trabajo #${conversation.id}`}>
			<header className="work-job-band">
				<Briefcase aria-hidden="true" />
				<span className="shrink-0 font-medium">Trabajo #{conversation.id}</span>
				{conversation.status && conversation.status !== 'open' ? (
					<JobStatusBadge status={conversation.status as 'done' | 'closed'} />
				) : conversation.live ? (
					<Badge variant="outline">En curso</Badge>
				) : null}
				<span className="min-w-0 flex-1 truncate text-muted-foreground">{conversation.title}</span>
				<a href={`#/agent/${agentId}/job/${conversation.id}`} className="shrink-0 underline underline-offset-2">
					Ver trabajo
				</a>
			</header>
			{children}
		</section>
	);
}
