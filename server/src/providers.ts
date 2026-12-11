// Each person's provider keys and the CLIProxyAPI config built from them.
//
// CLIProxyAPI can't bind a client key to an upstream account, so this backend is the only client
// it has (one internal key, AGENTS_PROXY_KEY) and each person's keys live under the prefix u<id>.
// With routing.force-model-prefix, "u7/gpt-6.1-sol" can only use person 7's key.
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import YAML from 'yaml';
import { row, rows, exec } from './db';
import { seal, open } from './crypto';
import { settings } from './settings';

// GPT only (no Claude in Agents): OpenAI is the one provider.
export type Provider = 'openai';
export const PROVIDERS: Provider[] = ['openai'];

const CONFIG = process.env.AGENTS_CLIPROXY_CONFIG ?? 'data/cliproxy/config.yaml';

export const prefixOf = (personId: number) => `u${personId}`;

export function keysOf(personId: number) {
	return rows<{ provider: Provider; last4: string; updated_at: number }>(
		'select provider, last4, updated_at from provider_keys where person_id = $1',
		[personId],
	);
}

export async function hasKey(personId: number, provider: Provider) {
	return Boolean(await row('select 1 from provider_keys where person_id = $1 and provider = $2', [personId, provider]));
}

export async function setKey(personId: number, provider: Provider, key: string) {
	const k = key.trim();
	await exec(
		`insert into provider_keys (person_id, provider, key_enc, last4) values ($1, $2, $3, $4)
		 on conflict (person_id, provider) do update set key_enc = excluded.key_enc, last4 = excluded.last4, updated_at = now()`,
		[personId, provider, seal(k), k.slice(-4)],
	);
	await writeProxyConfig();
}

export async function deleteKey(personId: number, provider: Provider) {
	await exec('delete from provider_keys where person_id = $1 and provider = $2', [personId, provider]);
	await writeProxyConfig();
}

// ---------- a person's own CLIProxyAPI ----------

export function proxyOf(personId: number) {
	return row<{ url: string; last4: string; updated_at: number }>(
		'select url, last4, updated_at from proxy_accounts where person_id = $1',
		[personId],
	);
}

/** URL and key, decrypted: only for the LLM gateway. */
export async function proxyCredentials(personId: number) {
	const r = await row<{ url: string; key_enc: string }>(
		'select url, key_enc from proxy_accounts where person_id = $1',
		[personId],
	);
	return r ? { url: r.url, key: open(r.key_enc) } : null;
}

/** https://host:8317/v1/ -> https://host:8317 */
export function normalizeProxyUrl(raw: string) {
	const u = new URL(String(raw ?? '').trim());
	if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('La URL debe empezar con http:// o https://');
	return `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
}

/** The proxy did not answer (network, timeout, 5xx, 429): the same request may work in a while. */
export class ProxyUnreachable extends Error {}

/** The model ids the proxy serves with this key; throws a readable error otherwise. */
export async function proxyModels(url: string, key: string) {
	let res: Response;
	try {
		res = await fetch(`${url}/v1/models`, {
			headers: { authorization: `Bearer ${key}` },
			signal: AbortSignal.timeout(8000),
		});
	} catch (err) {
		throw new ProxyUnreachable(`No se pudo conectar a ${url} desde el servidor: ${(err as Error).message}`);
	}
	if (res.status === 401 || res.status === 403) throw new Error('El proxy rechazó la API key.');
	if (res.status >= 500 || res.status === 429)
		throw new ProxyUnreachable(`El proxy respondió ${res.status} en /v1/models.`);
	if (!res.ok) throw new Error(`El proxy respondió ${res.status} en /v1/models.`);
	const data = (await res.json().catch(() => null)) as { data?: { id: string }[] } | null;
	if (!Array.isArray(data?.data)) throw new Error('Eso no parece un CLIProxyAPI (/v1/models no devolvió una lista).');
	return data.data.map((m) => m.id);
}

// ---------- the models a person can use ----------

/** A chat model (gpt-6.2-sol), not an image one (gpt-image-2). */
const isChatModel = (id: string) => /^gpt-/.test(id) && !/^gpt-image/.test(id);
/** gpt-6.2-sol → GPT-6.2 Sol */
export const modelLabel = (id: string) =>
	id.replace(/^gpt-/, 'GPT-').replace(/-([a-z])([a-z]*)$/, (_, a: string, b: string) => ` ${a.toUpperCase()}${b}`);

const OFFERED_TTL_MS = 60_000;
const offeredCache = new Map<number, { at: number; ids: string[] }>();

/**
 * The chat models the person's own CLIProxyAPI serves (in its order), or null without one. `fresh` asks it
 * now (a run starting); otherwise a minute-old answer does (the catalog in a form), and a stale one when it
 * does not answer.
 */
export async function offeredModels(personId: number, opts: { fresh?: boolean } = {}) {
	const own = await proxyCredentials(personId);
	if (!own) return null;
	const hit = offeredCache.get(personId);
	if (!opts.fresh && hit && Date.now() - hit.at < OFFERED_TTL_MS) return hit.ids;
	try {
		const ids = (await proxyModels(own.url, own.key)).filter(isChatModel);
		offeredCache.set(personId, { at: Date.now(), ids });
		return ids;
	} catch (err) {
		if (!opts.fresh && hit) return hit.ids;
		throw err;
	}
}

/**
 * The models a person picks from (decision, 10-dic-2026): every chat model their own CLIProxyAPI offers;
 * without one, or when it offers none or does not answer, the admin's catalog (settings.models).
 */
export async function catalogFor(personId: number) {
	const ids = await offeredModels(personId).catch(() => null);
	return ids?.length ? ids.map((id) => ({ id: `openai/${id}`, label: modelLabel(id) })) : settings().models;
}

/**
 * The model a run of this person's agent uses: its own when their CLIProxyAPI offers it, else the first one it
 * offers (decision, 10-dic-2026: a proxy that changes its models never leaves agents stuck). Without their own
 * proxy, the agent's. Fails before allocating a sandbox only when it offers no chat model at all.
 */
export async function runModel(personId: number, model: string) {
	const ids = await offeredModels(personId, { fresh: true });
	if (!ids) return model;
	if (ids.includes(model.split('/', 2)[1])) return model;
	if (!ids.length) throw new Error('Tu CLIProxyAPI no ofrece ningún modelo GPT de chat: revisa sus cuentas.');
	return `openai/${ids[0]}`;
}

export async function setProxy(personId: number, url: string, key: string) {
	await exec(
		`insert into proxy_accounts (person_id, url, key_enc, last4) values ($1, $2, $3, $4)
		 on conflict (person_id) do update set url = excluded.url, key_enc = excluded.key_enc, last4 = excluded.last4, updated_at = now()`,
		[personId, url, seal(key), key.slice(-4)],
	);
}

export async function deleteProxy(personId: number) {
	await exec('delete from proxy_accounts where person_id = $1', [personId]);
}

/** Rewrites CLIProxyAPI's config; it reloads the file on its own. */
export async function writeProxyConfig() {
	const proxyKey = process.env.AGENTS_PROXY_KEY;
	if (!proxyKey) throw new Error('AGENTS_PROXY_KEY is not set');
	const keys = await rows<{ person_id: number; key_enc: string }>(
		"select person_id, key_enc from provider_keys where provider = 'openai' order by person_id",
	);
	const codex = keys.map((r) => ({
		name: `${prefixOf(r.person_id)}-openai`,
		prefix: prefixOf(r.person_id),
		'base-url': 'https://api.openai.com/v1',
		'request-retry': 0,
		keys: [{ 'api-key': open(r.key_enc), 'disable-codex-cloaking': true }],
	}));
	const config: Record<string, unknown> = {
		'config-version': 8,
		server: { host: '', port: 8317 },
		management: { 'allow-remote': false, 'secret-key': '', 'disable-control-panel': true },
		access: { 'api-keys': [proxyKey] },
		routing: { strategy: 'fill-first', 'force-model-prefix': true },
		'usage-statistics-enabled': false,
	};
	if (codex.length) config['api-keys'] = { codex };
	mkdirSync(dirname(CONFIG), { recursive: true });
	// Written in place, not renamed over: CLIProxyAPI's watcher follows the file and misses a rename.
	const text =
		'# Written by the Agents backend. Do not edit: it is rewritten on every key change.\n' + YAML.stringify(config);
	if (existsSync(CONFIG) && readFileSync(CONFIG, 'utf8') === text) return;
	writeFileSync(CONFIG, text, { mode: 0o600 });
}
