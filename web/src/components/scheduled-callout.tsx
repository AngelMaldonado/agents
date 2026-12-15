// A scheduled trabajo going on, for whoever the agent is shared with (angel 11-dic-2026): above their chat, its
// clock and how long it has run. Only that: they cannot open it (it is its owner's), and their message waits.
import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';

/** How long since `ms`: «12 s», «4 min», «1 h 05 min». */
function running(ms: number) {
	const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
	if (s < 60) return `${s} s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m} min`;
	return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export function ScheduledCallout({ since }: { since: number }) {
	const [, tick] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => tick((n) => n + 1), 1_000);
		return () => clearInterval(timer);
	}, []);
	return (
		<div className="scheduled-callout" role="status">
			<CalendarClock aria-hidden="true" />
			<span>
				Está en un trabajo programado · lleva <strong>{running(since)}</strong>
			</span>
		</div>
	);
}
