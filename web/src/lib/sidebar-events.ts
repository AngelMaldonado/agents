// Something the sidebar lists changed outside it (a draft got its first reply or a new name).
export const SIDEBAR_CHANGED = 'agents:sidebar-changed';
export const sidebarChanged = () => window.dispatchEvent(new Event(SIDEBAR_CHANGED));

// «Compartir» from the sidebar: the agent's hub opens its settings at that section once it is on screen.
export const SHARE_REQUEST = 'agents:share-request';
let pendingShare: { agentId: number; at: number } | null = null;
export function requestShare(agentId: number) {
	pendingShare = { agentId, at: Date.now() };
	window.dispatchEvent(new Event(SHARE_REQUEST));
}
/** The pending request for this agent (consumed), or null. */
export function takeShareRequest(agentId: number) {
	if (pendingShare?.agentId !== agentId) return null;
	const at = pendingShare.at;
	pendingShare = null;
	return at;
}
