// The browsers watching, by topic (Q12). Each viewer is in:
//   persona:<id>  (its person) and admin (with the PIN): task updates and ~1 fps thumbnails, the gallery
//   agente:<id>   while its agent's view is open: the full ~5 fps stream and the run's events
//   monitor       while the Monitor page is open: containers, queue and (admins) the host
// Who sees an agent: its owner, the people it is shared with, and admins; of its runs, someone it is shared with
// sees only those of their own conversations (angel 11-dic-2026: runPerson), and of the others only that it
// works (publishTask's `other`): no events, thumbnails or frames. Frames are read-only,
// except during a takeover: then the input of whoever took control reaches the browser
// (tasks.input) and the frames go to that person only, never to an admin or a cache.
import type { Person } from './people';

// busy: its socket still holds this many bytes unsent. Images are skipped then, never queued: a
// late frame is worthless, and a queue of them is what makes a takeover click feel dead.
export type Viewer = {
	person: Person;
	send: (data: string) => void;
	watching: Set<number>;
	monitor: boolean;
	busy: () => boolean;
	deviceId?: number;
	deviceAgentId?: number | null;
	close?: () => void;
};
export const BACKLOG_BYTES = 512 * 1024;

const viewers = new Set<Viewer>();
const lastThumb = new Map<number, { taskId: number; data: string }>(); // agent id -> newest thumbnail, for late joiners
const lastFrame = new Map<number, { taskId: number; data: string }>(); // agent id -> newest full frame, for whoever opens it
const runPeople = new Map<number, number | null>(); // run id -> whose conversation it runs in
const owners = new Map<number, number>(); // agent id -> owner, for the agents that have frames
const shares = new Map<number, Set<number>>(); // agent id -> the people it is shared with

/** The database's agent_shares, at boot and after every change (agents.setShares). */
export function setShares(agentId: number, people: number[]) {
	if (people.length) shares.set(agentId, new Set(people));
	else shares.delete(agentId);
}
export const sent = { thumb: 0, frame: 0 }; // bytes, for /metrics

let onWatchers: (agentId: number, watched: boolean) => void = () => {};
/** Tells the run's supervisor to stream its full frames only while someone watches. */
export const onWatchChange = (fn: typeof onWatchers) => void (onWatchers = fn);

export function join(
	person: Person,
	send: (data: string) => void,
	busy: () => boolean = () => false,
	device?: { id: number; agentId: number | null; close?: () => void },
) {
	const v: Viewer = {
		person,
		send,
		watching: new Set(),
		monitor: false,
		busy,
		...(device ? { deviceId: device.id, deviceAgentId: device.agentId, close: device.close } : {}),
	};
	viewers.add(v);
	for (const [agentId, t] of lastThumb) if (seesRun(v, owners.get(agentId)!, agentId, t.taskId)) send(t.data);
	return v;
}

export function leave(v: Viewer) {
	viewers.delete(v);
	for (const agentId of v.watching) if (!watchers(agentId)) onWatchers(agentId, false);
}

/** Disconnects every live WebSocket opened with a revoked device token. */
export function disconnectDevice(deviceId: number) {
	for (const v of [...viewers]) {
		if (v.deviceId !== deviceId) continue;
		leave(v);
		try {
			v.close?.();
		} catch {}
	}
}

function canSee(v: Viewer, ownerId: number, agentId?: number) {
	if (v.deviceAgentId !== undefined && v.deviceAgentId !== null && agentId !== v.deviceAgentId) return false;
	return (
		v.person.admin || v.person.id === ownerId || (agentId !== undefined && !!shares.get(agentId)?.has(v.person.id))
	);
}

/** Whose conversation a run is in (tasks.publishTask, at each of its changes). */
export function runPerson(runId: number, personId: number | null) {
	runPeople.set(runId, personId);
	if (runPeople.size > 5000) runPeople.delete(runPeople.keys().next().value!);
}

/** Its agent's owner and admins: all of its runs; someone it is shared with: those of their conversations. */
function seesRun(v: Viewer, ownerId: number, agentId: number, runId: number | undefined) {
	if (!canSee(v, ownerId, agentId)) return false;
	if (v.person.admin || v.person.id === ownerId) return true;
	return runId !== undefined && runPeople.get(runId) === v.person.id;
}

export const watchers = (agentId: number) => [...viewers].filter((v) => v.watching.has(agentId)).length;

/** The viewer opened an agent it may see (the caller checked): its stream and events start. */
export function watch(v: Viewer, agentId: number, ownerId: number) {
	if (!canSee(v, ownerId, agentId) || v.watching.has(agentId)) return;
	const first = !watchers(agentId);
	v.watching.add(agentId);
	const f = lastFrame.get(agentId);
	if (f && seesRun(v, ownerId, agentId, f.taskId)) v.send(f.data);
	if (first) onWatchers(agentId, true);
}

export function unwatch(v: Viewer, agentId: number) {
	if (!v.watching.delete(agentId)) return;
	if (!watchers(agentId)) onWatchers(agentId, false);
}

export const setMonitor = (v: Viewer, on: boolean) => void (v.monitor = on);

/** persona + admin: what the gallery shows. A run: whole to whoever sees it (seesRun), `other` to the rest. */
export function publishTask(
	ownerId: number,
	agentId: number,
	runId: number,
	whole: Record<string, unknown>,
	other: Record<string, unknown>,
) {
	const full = JSON.stringify(whole);
	const less = JSON.stringify(other);
	for (const v of viewers) if (canSee(v, ownerId, agentId)) v.send(seesRun(v, ownerId, agentId, runId) ? full : less);
}

/** Private maintenance progress: neither admins, devices nor shared-agent viewers inherit it. */
export function toPerson(personId: number, msg: Record<string, unknown>) {
	const data = JSON.stringify(msg);
	for (const v of viewers) if (v.person.id === personId && v.deviceId === undefined) v.send(data);
}

/** agente: only those with the agent's view open (a run's events: only who sees that run). */
export function toWatchers(agentId: number, ownerId: number, msg: Record<string, unknown>) {
	const data = JSON.stringify(msg);
	const runId = typeof msg.taskId === 'number' ? msg.taskId : undefined;
	for (const v of viewers)
		if (
			v.watching.has(agentId) &&
			(runId === undefined ? canSee(v, ownerId, agentId) : seesRun(v, ownerId, agentId, runId))
		)
			v.send(data);
}

// onlyPerson: during a takeover, the frames are for whoever drives.
const allowed = (v: Viewer, ownerId: number, agentId: number, taskId: number, onlyPerson?: number) =>
	onlyPerson !== undefined ? v.person.id === onlyPerson : seesRun(v, ownerId, agentId, taskId);

export function thumb(
	ownerId: number,
	taskId: number,
	agentId: number,
	jpeg: string,
	meta: unknown,
	onlyPerson?: number,
) {
	const data = JSON.stringify({ t: 'thumb', taskId, agentId, jpeg, meta });
	if (onlyPerson === undefined) lastThumb.set(agentId, { taskId, data });
	owners.set(agentId, ownerId);
	for (const v of viewers)
		if (allowed(v, ownerId, agentId, taskId, onlyPerson) && !v.busy()) {
			v.send(data);
			sent.thumb += data.length;
		}
}

export function frame(
	ownerId: number,
	taskId: number,
	agentId: number,
	jpeg: string,
	meta: unknown,
	onlyPerson?: number,
) {
	const data = JSON.stringify({ t: 'frame', taskId, agentId, jpeg, meta });
	if (onlyPerson === undefined) lastFrame.set(agentId, { taskId, data });
	owners.set(agentId, ownerId);
	for (const v of viewers)
		if (v.watching.has(agentId) && allowed(v, ownerId, agentId, taskId, onlyPerson) && !v.busy()) {
			v.send(data);
			sent.frame += data.length;
		}
}

/** monitor: each viewer gets the view its role allows (built by the caller). */
export function monitor(view: (v: Viewer) => Record<string, unknown> | null) {
	for (const v of viewers) {
		if (!v.monitor) continue;
		const msg = view(v);
		if (msg) v.send(JSON.stringify(msg));
	}
}

/** Everyone connected: each gets what its role allows (built by the caller), or nothing. */
export function everyone(view: (v: Viewer) => Record<string, unknown> | null) {
	for (const v of viewers) {
		if (v.deviceId !== undefined) continue;
		const msg = view(v);
		if (msg) v.send(JSON.stringify(msg));
	}
}

export function forgetAgent(agentId: number) {
	lastThumb.delete(agentId);
	lastFrame.delete(agentId);
	owners.delete(agentId);
}
