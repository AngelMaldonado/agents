// The left panels (agents#30): the app's sidebar, the agent hub's sidebar and its chat list.
// - A just-created agent opens with the hub's two panels folded, so its first job has room. Once per agent in this
//   tab, until the person unfolds either one; their remembered choice is left alone.
// - Up to laptop widths only one of the app's sidebar and the hub's sidebar is open: opening one folds the other.
import { useEffect, useState } from 'react';

const FRESH = 'agents:fresh-agent';

export function markFresh(agentId: number) {
	try {
		sessionStorage.setItem(FRESH, String(agentId));
	} catch {
		/* blocked storage: it opens as the person left the panels */
	}
}
export function isFresh(agentId: number) {
	try {
		return sessionStorage.getItem(FRESH) === String(agentId);
	} catch {
		return false;
	}
}
export function clearFresh() {
	try {
		sessionStorage.removeItem(FRESH);
	} catch {
		/* blocked storage */
	}
}

/** Below Tailwind's 2xl (1536px): a laptop screen, room for one left sidebar beside the chat. */
const ONE_LEFT = '(max-width: 1535px)';

export function useOneLeftPanel() {
	const [one, setOne] = useState(() => window.matchMedia(ONE_LEFT).matches);
	useEffect(() => {
		const mql = window.matchMedia(ONE_LEFT);
		const onChange = () => setOne(mql.matches);
		mql.addEventListener('change', onChange);
		return () => mql.removeEventListener('change', onChange);
	}, []);
	return one;
}
