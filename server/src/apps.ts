// Apps (M6, agents#30): the gallery of services an agent works with, with their logos (shared/apps.ts has the
// catalog). Connected = an access of its owner reaches the app (for an agent: granted to it). The owner's own
// accesses no catalog app covers show as «Tus apps», with their site's favicon.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listKeys, listMcp, domainMatches } from './accesses';
import { list as listSites } from './vault';
import type { Agent } from './agents';
import { APP_CATALOG, APP_CATEGORIES, type AppEntry, type AppKind, type AppsResponse } from '../../shared/apps';

const LOGOS = join(import.meta.dir, '..', 'logos');
const SLUG = /^[a-z0-9]{1,40}$/;
export const GENERIC_LOGO = '/api/apps/logos/generic';
const logoOf = (slug: string) => `/api/apps/logos/${slug}`;
const iconOf = (url: string) => `/api/apps/icon?url=${encodeURIComponent(url)}`;

/** A bundled SVG logo (simple-icons, CC0; server/logos/LICENSE.md), or the generic one. */
export function logo(slug: string) {
	const file = SLUG.test(slug) ? join(LOGOS, `${slug}.svg`) : '';
	return new Uint8Array(readFileSync(file && existsSync(file) ? file : join(LOGOS, 'generic.svg')));
}

type Access = { kind: AppKind; id: number; name: string; hosts: string[]; agents: number[]; site: string | null };
const hostOf = (url: string | null | undefined) => {
	try {
		return url ? new URL(url).hostname.toLowerCase() : null;
	} catch {
		return null;
	}
};
/** Same host, or one under the other's wildcard (*.atlassian.net). */
const reaches = (host: string, domain: string) =>
	domainMatches(host.replace(/^\*\./, 'x.'), domain) || domainMatches(domain.replace(/^\*\./, 'x.'), host);

async function accessesOf(personId: number): Promise<Access[]> {
	const [keys, mcp, sites] = await Promise.all([listKeys(personId), listMcp(personId), listSites(personId)]);
	return [
		...mcp.map((m) => {
			const host = m.transport === 'http' ? hostOf(m.url) : null;
			return {
				kind: 'mcp' as const,
				id: m.id,
				name: m.name,
				hosts: [host, ...(m.domains ?? [])].filter((h): h is string => !!h),
				agents: m.agents,
				site: host ? `https://${host}` : null,
			};
		}),
		...keys.map((k) => {
			const first = (k.domains ?? []).find((d) => !d.startsWith('*.')) ?? null;
			return {
				kind: 'key' as const,
				id: k.id,
				name: k.name,
				hosts: k.domains ?? [],
				agents: k.agents,
				site: first ? `https://${first}` : null,
			};
		}),
		...sites.map((s) => {
			const host = hostOf(s.origin);
			return {
				kind: 'site' as const,
				id: s.id,
				name: s.name,
				hosts: host ? [host] : [],
				agents: s.agents,
				site: s.origin?.startsWith('https:') ? s.origin : null,
			};
		}),
	];
}

/** The gallery for the person, or for one of their agents (connected = granted to it; its CLIs too). */
export async function gallery(personId: number, agent?: Pick<Agent, 'id' | 'harness'>): Promise<AppsResponse> {
	const all = await accessesOf(personId);
	const granted = (a: Access) => !agent || a.agents.includes(agent.id);
	const used = new Set<string>();
	const apps: AppEntry[] = APP_CATALOG.map((c) => {
		const matches = all.filter((a) => a.hosts.some((h) => c.domains.some((d) => reaches(h, d))));
		const best = matches.find(granted) ?? matches[0];
		for (const m of matches) used.add(`${m.kind}:${m.id}`);
		return {
			slug: c.slug,
			name: c.name,
			category: c.category,
			logoUrl: c.logo ? logoOf(c.slug) : iconOf(c.site),
			kind: best?.kind ?? c.kind,
			connected: !!best && granted(best),
			...(best ? { accessId: best.id } : {}),
			...(c.keyName ? { keyName: c.keyName } : {}),
			domains: c.domains,
			...(c.mcpUrl ? { mcpUrl: c.mcpUrl } : {}),
		};
	});
	for (const a of all)
		if (!used.has(`${a.kind}:${a.id}`))
			apps.push({
				slug: `${a.kind}-${a.id}`,
				name: a.name,
				category: 'otras',
				logoUrl: a.site ? iconOf(a.site) : GENERIC_LOGO,
				kind: a.kind,
				connected: granted(a),
				accessId: a.id,
				custom: true,
			});
	// An agent's CLIs (its harness' installs) are its own: always connected.
	for (const [i, p] of (agent?.harness?.installs ?? []).entries())
		apps.push({
			slug: `cli-${i + 1}`,
			name: p.name || p.spec.replace(/[@=]=?[^@=/]*$/, ''),
			category: 'otras',
			logoUrl: GENERIC_LOGO,
			kind: 'cli',
			connected: true,
			custom: true,
		});
	return { categories: APP_CATEGORIES, apps };
}
