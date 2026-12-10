// The health of WhatsApp for the app header (shared/whatsapp-status.ts): Agents' bridge reachable, each number
// connected or not (or needing its QR again), the company number's consumer, with the last error and since when.
// Checked every 30 s and cached; a change goes to everyone over the app's socket (details only to admins).
import { row } from './db';
import * as hub from './hub';
import * as whatsapp from './whatsapp';
import type { Person } from './people';
import {
	WHATSAPP_STATUS_EVENT,
	type WhatsAppHealth,
	type WhatsAppNumberHealth,
	type WhatsAppStatus,
	type WhatsAppStatusPush,
} from '../../shared/whatsapp-status';

const EVERY_MS = 30_000;
const STALE_MS = 60_000;
export const statusClock = { now: () => Date.now() };

const since = new Map<string, { state: string; at: number }>();
/** When this key entered this state (kept while it stays). */
function sinceOf(key: string, state: string) {
	const s = since.get(key);
	if (s?.state === state) return s.at;
	const at = statusClock.now();
	since.set(key, { state, at });
	return at;
}

let snap: WhatsAppStatusPush | null = null,
	checking: Promise<WhatsAppStatusPush> | null = null;

const SUMMARY: Record<WhatsAppHealth, string> = {
	ok: 'WhatsApp funciona.',
	degraded: 'WhatsApp funciona con fallas: algún número compartido está sin conexión.',
	down: 'WhatsApp no está disponible: los agentes no pueden mandar ni recibir mensajes.',
};

async function compute(): Promise<WhatsAppStatusPush> {
	const raw = await whatsapp.healthRaw();
	const bridgeUsed = raw.numbers.some((n) => n.provider === 'bridge');
	const reachable = !raw.bridgeError;
	const numbers: WhatsAppNumberHealth[] = raw.numbers.map((n) => {
		let state: WhatsAppNumberHealth['state'],
			error: string | null = null;
		if (n.provider === 'cuby') {
			state = raw.cuby.connected ? 'connected' : 'disconnected';
			error = raw.cuby.connected ? null : raw.cuby.lastError || null;
		} else if (n.status === 'unlinked') state = 'needs_qr';
		else if (!raw.states) {
			state = 'disconnected';
			error = raw.bridgeError ? `El puente de WhatsApp no responde: ${raw.bridgeError}` : null;
		} else {
			const s = raw.states.get(n.jid ?? '');
			state = s === 'connected' ? 'connected' : s === 'connecting' ? 'connecting' : s ? 'disconnected' : 'needs_qr';
		}
		return {
			id: n.id,
			label: n.label,
			provider: n.provider,
			scope: n.scope,
			groups: n.groups,
			state,
			error,
			since: sinceOf(`n:${n.id}`, state),
		};
	});
	// Personal numbers are their owner's business: they show to admins but do not color everyone's header.
	const shared = numbers.filter((n) => n.groups || n.scope !== 'personal');
	const agentsNumber = numbers.find((n) => n.groups);
	const overall: WhatsAppHealth =
		(agentsNumber && agentsNumber.state !== 'connected') ||
		(shared.length > 0 && shared.every((n) => n.state !== 'connected'))
			? 'down'
			: shared.some((n) => n.state !== 'connected')
				? 'degraded'
				: 'ok';
	return {
		overall,
		since: sinceOf('overall', overall),
		checkedAt: statusClock.now(),
		summary: SUMMARY[overall],
		bridge: {
			configured: whatsapp.enabled(),
			reachable,
			error: raw.bridgeError,
			since: sinceOf('bridge', !whatsapp.enabled() || !bridgeUsed ? 'unused' : reachable ? 'up' : 'down'),
		},
		numbers,
	};
}

const forViewer = (s: WhatsAppStatusPush, admin: boolean): WhatsAppStatusPush =>
	admin ? s : { overall: s.overall, since: s.since, checkedAt: s.checkedAt, summary: s.summary };
const signature = (s: WhatsAppStatusPush) =>
	JSON.stringify([s.overall, s.bridge?.reachable, s.bridge?.error, s.numbers?.map((n) => [n.id, n.state, n.error])]);

/** Checks now; when anything changed, everyone connected hears it. */
export function check(): Promise<WhatsAppStatusPush> {
	checking ??= compute()
		.then((next) => {
			const changed = !snap || signature(snap) !== signature(next);
			snap = next;
			if (changed && whatsapp.available())
				hub.everyone((v) => ({ t: WHATSAPP_STATUS_EVENT, ...forViewer(next, v.person.admin) }));
			return next;
		})
		.finally(() => (checking = null));
	return checking;
}

/** Whether this person uses WhatsApp here: the header shows the indicator only to them. */
async function inUse(me: Person) {
	if (!whatsapp.available()) return false;
	if (me.admin) return true;
	return !!(await row(
		`select 1 from whatsapp_phones where person_id = $1 and list = 'allow'
		 union all select 1 from whatsapp_numbers where owner_id = $1 and deleted_at is null and status = 'linked'
		 union all select 1 from agents a where a.person_id = $1 and a.deleted_at is null and a.whatsapp_enabled
		   and exists (select 1 from agent_contacts k where k.agent_id = a.id)
		 limit 1`,
		[me.id],
	));
}

/** GET /api/whatsapp/status: the cached state (checked again when older than a minute). */
export async function status(me: Person): Promise<WhatsAppStatus> {
	const s = snap && statusClock.now() - snap.checkedAt < STALE_MS ? snap : await check();
	return { ...forViewer(s, me.admin), inUse: await inUse(me) };
}

/** WhatsApp works here (the header's green check, `ok`): a new wizard draft starts with its channel on only then. */
export async function healthy() {
	if (!whatsapp.available()) return false;
	try {
		const s = snap && statusClock.now() - snap.checkedAt < STALE_MS ? snap : await check();
		return s.overall === 'ok';
	} catch {
		return false;
	}
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startWhatsAppStatus() {
	timer ??= setInterval(
		() => void check().catch((err) => console.error('estado de WhatsApp:', (err as Error).message)),
		EVERY_MS,
	);
	timer.unref?.();
}
