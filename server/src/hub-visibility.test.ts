// A shared agent's live stream (angel 11-dic-2026): whoever it is shared with gets their own runs whole and, of
// the others, only the run as othersTask (no events, thumbnails or frames). Its owner and admins: all.
import { expect, test } from 'bun:test';
import * as hub from './hub';

const person = (id: number, admin = false) => ({ id, name: `p${id}`, admin }) as never;

test("someone it is shared with: their runs whole, another's only as `other`, never its events or frames", () => {
	const agentId = 9_000_001;
	const owner = 1,
		shared = 2,
		admin = 3,
		stranger = 4;
	hub.setShares(agentId, [shared]);
	const got = new Map<number, Record<string, unknown>[]>();
	const viewers = [owner, shared, stranger].map((id) => {
		got.set(id, []);
		return hub.join(person(id), (d) => got.get(id)!.push(JSON.parse(d)));
	});
	got.set(admin, []);
	viewers.push(hub.join(person(admin, true), (d) => got.get(admin)!.push(JSON.parse(d))));
	for (const v of viewers) hub.watch(v, agentId, owner);

	const ownersRun = 9_100_001,
		sharedRun = 9_100_002;
	hub.runPerson(ownersRun, owner);
	hub.runPerson(sharedRun, shared);
	hub.publishTask(owner, agentId, ownersRun, { t: 'task', whole: true }, { t: 'task', whole: false });
	hub.publishTask(owner, agentId, sharedRun, { t: 'task', whole: true }, { t: 'task', whole: false });
	hub.toWatchers(agentId, owner, { t: 'event', taskId: ownersRun });
	hub.toWatchers(agentId, owner, { t: 'event', taskId: sharedRun });
	hub.frame(owner, ownersRun, agentId, 'jpeg', {});
	hub.frame(owner, sharedRun, agentId, 'jpeg', {});

	const seen = (id: number) =>
		got.get(id)!.map((m) => `${m.t}:${m.t === 'task' ? m.whole : m.taskId === ownersRun ? 'owner' : 'shared'}`);
	expect(seen(shared)).toEqual(['task:false', 'task:true', 'event:shared', 'frame:shared']);
	for (const all of [owner, admin])
		expect(seen(all)).toEqual(['task:true', 'task:true', 'event:owner', 'event:shared', 'frame:owner', 'frame:shared']);
	expect(seen(stranger)).toEqual([]);

	// Opening the agent later: the newest frame only if it is a run they see.
	const late: string[] = [];
	const v = hub.join(person(shared), (d) => late.push(JSON.parse(d).t));
	hub.frame(owner, ownersRun, agentId, 'jpeg', {});
	hub.watch(v, agentId, owner);
	expect(late).toEqual([]);
	for (const x of [...viewers, v]) hub.leave(x);
	hub.forgetAgent(agentId);
	hub.setShares(agentId, []);
});
