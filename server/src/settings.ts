// What the admin sets behind the PIN: global limits, the model catalog and the sandbox image.
// Read on every request, so it is cached here: loaded at boot, replaced on save (one API process).
import { row, exec } from './db';

export type Settings = {
	maxConcurrent: number; // sandboxes running at once, everyone together; the rest wait in the queue
	maxMinutes: number; // a task that runs longer ends as incomplete
	maxCostUsd: number; // per task, from the usage pi reports
	blockedWaitMinutes: number; // how long a stuck agent waits for a steer before skipping
	noticesPerDay: number; // whatsapp_notify: notices a person may get from one agent in 24 h; 0 = no cap
	quietFrom: number; // quiet hours (platform's time zone): from this hour notices wait (and encargos do not open)…
	quietTo: number; // …until this one; the same hour in both = no quiet hours
	sandboxImage: string;
	// openai/<model>: GPT only, no Claude. The id must exist in pi's catalog AND in CLIProxyAPI's.
	models: { id: string; label: string }[];
	// Services behind Traefik that the sandboxes may reach (sonos.cubytest.space…): their DNS points at the
	// LAN, locked away from the sandboxes, so the egress proxy sends exactly these hosts to Traefik (proxy/egress.py).
	internalHosts: string[];
	// An agent's computer nobody uses turns off after this many minutes (tasks.stopIdleComputers); 0 = never.
	computerIdleMinutes: number;
};

/** A plain host name, lowercase, without port or wildcard: exactly what the proxy will send to Traefik. */
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
export const MAX_INTERNAL_HOSTS = 50;

const DEFAULTS: Settings = {
	maxConcurrent: 3,
	maxMinutes: 30,
	maxCostUsd: 2,
	blockedWaitMinutes: 10,
	noticesPerDay: 10,
	quietFrom: 22,
	quietTo: 7,
	sandboxImage: process.env.AGENTS_SANDBOX_IMAGE ?? 'agents-sandbox:dev',
	models: [
		{ id: 'openai/gpt-6.1-sol', label: 'GPT-6.1 Sol' },
		{ id: 'openai/gpt-6-sol', label: 'GPT-6 Sol' },
	],
	internalHosts: [],
	computerIdleMinutes: 15,
};

let cached: Settings = DEFAULTS;

export function settings(): Settings {
	return cached;
}

const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
/** The quiet hours, if any: from, to, as «22:00». */
export function quietHours(s = settings()) {
	return s.quietFrom === s.quietTo ? null : { from: hour(s.quietFrom), to: hour(s.quietTo) };
}
/** Is this hour (0–23) in the quiet hours? */
export function inQuietHours(h: number, s = settings()) {
	if (s.quietFrom === s.quietTo) return false;
	return s.quietFrom < s.quietTo ? h >= s.quietFrom && h < s.quietTo : h >= s.quietFrom || h < s.quietTo;
}
/** The limits of whatsapp_notify as they are configured now, for the agent and the designer. */
export function noticeRules(s = settings()) {
	const q = quietHours(s);
	const parts = [
		s.noticesPerDay ? `hasta ${s.noticesPerDay} avisos al día por persona` : 'sin tope de avisos al día',
		q ? `de ${q.from} a ${q.to} quedan programados para las ${q.to}, salvo urgentes` : 'sin horario de silencio',
	];
	return parts.join('; ');
}

/** What an admin changed, as stored: the rest follows the defaults (the sandbox image, the release's). */
let stored: Partial<Settings> = {};
export async function loadSettings() {
	const r = await row<{ value: Partial<Settings> }>("select value from settings where key = 'settings'");
	stored = r?.value ?? {};
	cached = { ...DEFAULTS, ...stored };
	// A catalog saved before GPT-only keeps only its GPT models (the defaults if none is left).
	const gpt = cached.models.filter((m) => m.id.startsWith('openai/'));
	cached.models = gpt.length ? gpt : DEFAULTS.models;
	return cached;
}

/**
 * Saves only what differs from the defaults. The sandbox image in particular: the admin form always sends
 * it, and storing it pinned whatever image ran that day, so a new release's sandbox (AGENTS_SANDBOX_IMAGE)
 * was never used again. Empty or the release's own goes back to following the release.
 */
export async function saveSettings(patch: Partial<Settings>) {
	const next: Partial<Settings> = { ...stored, ...clean(patch) };
	if (!next.sandboxImage || next.sandboxImage === DEFAULTS.sandboxImage) delete next.sandboxImage;
	await exec(
		`insert into settings (key, value) values ('settings', $1)
		 on conflict (key) do update set value = excluded.value, updated_at = now()`,
		[JSON.stringify(next)],
	);
	stored = next;
	cached = { ...DEFAULTS, ...next };
	return cached;
}

function clean(p: Partial<Settings>): Partial<Settings> {
	const out: Partial<Settings> = {};
	const int = (v: unknown, lo: number, hi: number) =>
		typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : undefined;
	if (p.maxConcurrent !== undefined) out.maxConcurrent = int(p.maxConcurrent, 1, 60);
	if (p.maxMinutes !== undefined) out.maxMinutes = int(p.maxMinutes, 1, 120);
	if (p.blockedWaitMinutes !== undefined) out.blockedWaitMinutes = int(p.blockedWaitMinutes, 1, 60);
	if (p.noticesPerDay !== undefined) out.noticesPerDay = int(p.noticesPerDay, 0, 1000);
	if (p.quietFrom !== undefined) out.quietFrom = int(p.quietFrom, 0, 23);
	if (p.quietTo !== undefined) out.quietTo = int(p.quietTo, 0, 23);
	if (p.computerIdleMinutes !== undefined) out.computerIdleMinutes = int(p.computerIdleMinutes, 0, 1440);
	if (typeof p.maxCostUsd === 'number' && p.maxCostUsd > 0) out.maxCostUsd = Math.min(50, p.maxCostUsd);
	if (typeof p.sandboxImage === 'string' && (p.sandboxImage === '' || /^[\w./:@-]+$/.test(p.sandboxImage)))
		out.sandboxImage = p.sandboxImage.trim();
	if (Array.isArray(p.models)) {
		out.models = p.models
			.filter((m) => m && /^openai\/[\w.-]+$/.test(m.id))
			.map((m) => ({ id: m.id, label: String(m.label || m.id).slice(0, 60) }));
	}
	if (Array.isArray(p.internalHosts)) {
		const hosts = p.internalHosts
			.filter((h): h is string => typeof h === 'string')
			.map((h) => h.trim().toLowerCase().replace(/\.$/, ''))
			.filter(Boolean);
		const bad = hosts.filter((h) => !HOST.test(h));
		if (bad.length) throw new Error(`No es un nombre de host: ${bad.join(', ')} (sin https://, puerto ni comodines).`);
		const unique = [...new Set(hosts)];
		if (unique.length > MAX_INTERNAL_HOSTS) throw new Error(`Máximo ${MAX_INTERNAL_HOSTS} servicios internos.`);
		out.internalHosts = unique;
	}
	for (const k of Object.keys(out) as (keyof Settings)[]) if (out[k] === undefined) delete out[k];
	return out;
}
