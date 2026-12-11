// The favicon of a custom site or MCP host (Apps, M6): its /favicon.ico, else the page's <link rel=icon>. An SSRF
// surface, so: HTTPS on 443 only, no credentials in the URL, every connection's address checked at connect time
// (the DNS answer actually used, on every redirect; no private, loopback, link-local, metadata or reserved IPs),
// at most 128 KB, a short timeout, and only raster images (sniffed; no SVG from strangers on our origin).
// Results (and failures) are cached in memory; the caller shows the generic icon on null.
import https from 'node:https';
import dns from 'node:dns';
import { isIP } from 'node:net';
import { isWebHost } from './internal-services';

export const MAX_BYTES = 128 * 1024;
const TIMEOUT_MS = 4000;
const MAX_REDIRECTS = 3;
const TTL_OK = 24 * 3600_000,
	TTL_FAIL = 3600_000,
	CACHE_MAX = 500;

// ---------- addresses ----------

function v4(ip: string) {
	const p = ip.split('.').map(Number);
	return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
}
function publicV4([a, b, c]: number[]) {
	if (a === 0 || a === 10 || a === 127 || a >= 224) return false; // this net, private, loopback, multicast/reserved
	if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
	if (a === 169 && b === 254) return false; // link-local, cloud metadata (169.254.169.254)
	if (a === 172 && b >= 16 && b <= 31) return false;
	if (a === 192 && b === 168) return false;
	if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, TEST-NET-1
	if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
	if (a === 198 && b === 51 && c === 100) return false;
	if (a === 203 && b === 0 && c === 113) return false;
	return true;
}
function v6Groups(ip: string): number[] | null {
	let s = ip
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.split('%')[0];
	const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
	if (tail) {
		const p = v4(tail[1]);
		if (!p) return null;
		s = s.slice(0, -tail[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
	}
	const [head, rest] = s.split('::');
	const h = head ? head.split(':') : [],
		r = rest !== undefined && rest ? rest.split(':') : [];
	const fill = s.includes('::') ? 8 - h.length - r.length : 0;
	const groups = [...h, ...Array(Math.max(0, fill)).fill('0'), ...r].map((g) => parseInt(g, 16));
	return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}
/** Whether an address is on the public internet (anything else is refused). */
export function publicAddress(ip: string): boolean {
	const four = v4(ip);
	if (four) return publicV4(four);
	const g = v6Groups(ip);
	if (!g) return false;
	if (g.every((x) => x === 0)) return false; // ::
	if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // ::1
	const embedded = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
	if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return publicV4(embedded); // mapped/compat
	if (g[0] === 0x64 && g[1] === 0xff9b) return publicV4(embedded); // NAT64
	if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local (fd00:ec2::254 metadata too)
	if ((g[0] & 0xffc0) === 0xfe80) return false; // link-local
	if ((g[0] & 0xff00) === 0xff00) return false; // multicast
	if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
	if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return false; // discard
	return true;
}

type Resolver = (host: string, cb: (err: Error | null, addrs: { address: string; family: number }[]) => void) => void;
const systemResolver: Resolver = (host, cb) => dns.lookup(host, { all: true }, cb as any);

/**
 * A dev's internal web service (internal-services.ts): its DNS may point at the LAN; its icon is fetched from wherever
 * it resolves, for its tile in Apps.
 */
export const internalHost = (host: string) => isWebHost(host);

/**
 * A `lookup` for https.request that refuses unless every address the name resolves to is public, or the name is one
 * of the admin's internal services.
 */
export function safeLookup(resolve: Resolver = systemResolver, internal: (host: string) => boolean = internalHost) {
	return (host: string, opts: any, cb: (...a: any[]) => void) => {
		if (typeof opts === 'function') [cb, opts] = [opts, {}];
		resolve(host, (err, addrs) => {
			if (err) return cb(err);
			if (!addrs?.length || (!internal(host) && addrs.some((a) => !publicAddress(a.address))))
				return cb(new Error(`${host} apunta a una dirección privada o reservada.`));
			if (opts?.all) return cb(null, addrs);
			cb(null, addrs[0].address, addrs[0].family);
		});
	};
}

/** Why a URL may not be fetched, or null if it may (the address itself is checked when connecting). */
export function refuseUrl(raw: string, internal: (host: string) => boolean = internalHost): string | null {
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return 'URL inválida.';
	}
	if (u.protocol !== 'https:') return 'Sólo HTTPS.';
	if (u.port && u.port !== '443') return 'Sólo el puerto 443.';
	if (u.username || u.password) return 'Sin credenciales en la URL.';
	const host = u.hostname.replace(/^\[|\]$/g, '');
	if (isIP(host) && !publicAddress(host)) return 'Dirección privada o reservada.';
	if (!internal(host) && /^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i.test(host))
		return 'Nombre interno.';
	return null;
}

// ---------- fetching ----------

/** The body, or null past `max` bytes (stops reading there). */
export async function collect(body: AsyncIterable<Uint8Array>, max = MAX_BYTES): Promise<Buffer | null> {
	const parts: Buffer[] = [];
	let size = 0;
	for await (const chunk of body) {
		size += chunk.length;
		if (size > max) return null;
		parts.push(Buffer.from(chunk));
	}
	return Buffer.concat(parts);
}

export type Deps = { resolve?: Resolver; internal?: (host: string) => boolean };
type Got = { url: string; type: string; body: Buffer };

function getOnce(url: string, deps: Deps): Promise<Got | { redirect: string } | null> {
	return new Promise((done) => {
		const req = https.request(
			url,
			{
				method: 'GET',
				lookup: safeLookup(deps.resolve, deps.internal) as any,
				timeout: TIMEOUT_MS,
				headers: { 'user-agent': 'AgentsFavicon/1.0', accept: 'image/*,text/html;q=0.8' },
			},
			(res) => {
				const status = res.statusCode ?? 0;
				if (status >= 300 && status < 400 && res.headers.location) {
					res.resume();
					return done({ redirect: new URL(res.headers.location, url).href });
				}
				const length = Number(res.headers['content-length'] ?? 0);
				if (status !== 200 || length > MAX_BYTES) {
					res.destroy();
					return done(null);
				}
				collect(res).then(
					(body) => {
						if (!body) res.destroy();
						done(body ? { url, type: String(res.headers['content-type'] ?? ''), body } : null);
					},
					() => done(null),
				);
			},
		);
		req.on('timeout', () => req.destroy(new Error('timeout')));
		req.on('error', () => done(null));
		req.end();
	});
}

/** GET with every hop re-checked (scheme, port, address). */
export async function get(url: string, deps: Deps = {}): Promise<Got | null> {
	let current = url;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		if (refuseUrl(current, deps.internal)) return null;
		const r = await getOnce(current, deps);
		if (!r || !('redirect' in r)) return r;
		current = r.redirect;
	}
	return null;
}

/** The image's real type by its first bytes; SVG and anything else are refused. */
export function sniff(b: Buffer): string | null {
	if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'image/x-icon';
	if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
		return 'image/png';
	if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'image/gif';
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
	if (b.length >= 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP')
		return 'image/webp';
	return null;
}
const IMAGE_TYPES = /^image\/(x-icon|vnd\.microsoft\.icon|png|gif|jpeg|webp|ico)\b/i;
function asImage(g: Got | null) {
	if (!g || !IMAGE_TYPES.test(g.type)) return null;
	const type = sniff(g.body);
	return type ? { type, body: g.body } : null;
}

/** The page's <link rel="icon|shortcut icon|apple-touch-icon" href>, absolute HTTPS URLs, best first. */
export function iconLinks(html: string, base: string) {
	const out: string[] = [];
	for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
		const rel = tag.match(/\brel\s*=\s*["']?([^"'>]+)/i)?.[1].toLowerCase() ?? '';
		const href = tag.match(/\bhref\s*=\s*["']?([^"'\s>]+)/i)?.[1];
		if (!href || !/(^|\s)(icon|apple-touch-icon)(\s|$)/.test(rel)) continue;
		try {
			const u = new URL(href.replace(/&amp;/g, '&'), base);
			if (u.protocol === 'https:') out.push(u.href);
		} catch {}
	}
	return [...new Set(out)].slice(0, 3);
}

export type Icon = { type: string; body: Buffer };
const cache = new Map<string, { icon: Icon | null; until: number }>();

/** The icon of an origin (from any URL on it), or null (show the generic one). */
export async function iconFor(raw: string, deps: Deps = {}): Promise<Icon | null> {
	if (refuseUrl(raw, deps.internal)) return null;
	const origin = new URL(raw).origin;
	const hit = cache.get(origin);
	if (hit && hit.until > Date.now()) return hit.icon;
	let icon = asImage(await get(`${origin}/favicon.ico`, deps));
	if (!icon) {
		const page = await get(`${origin}/`, deps);
		if (page && /text\/html/i.test(page.type))
			for (const link of iconLinks(page.body.toString('utf8'), page.url)) {
				icon = asImage(await get(link, deps));
				if (icon) break;
			}
	}
	if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
	cache.set(origin, { icon, until: Date.now() + (icon ? TTL_OK : TTL_FAIL) });
	return icon;
}
