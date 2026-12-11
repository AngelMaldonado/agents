// Internal services (Bubble agents 076) on the agent's computer. In production this container's network never
// reaches the LAN: the egress proxy is the only way in, and it lets each run through only to what its agent was
// granted. What is opened here only makes that reachable for every client:
//   web  nothing for CLIs and MCP (they already go through HTTPS_PROXY); for Chrome, a PAC served from
//        127.0.0.1:PAC_PORT that sends exactly these https hosts to this same forwarder, which adds the run's
//        credentials and goes on to the proxy. Everything else stays DIRECT, as before. Chrome itself never
//        authenticates to a proxy (that wedges agent-browser, browser-bin/agent-browser §0).
//   tcp  127.0.0.1:<local> → CONNECT host:port through the proxy, for clients that know no proxy (psql, mqtt).
//   ssh  the same tunnel, and `ssh <name>` through ~/.ssh/config.
import net from 'node:net';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Same as server/src/internal-services.ts BROWSER_PAC_PORT. */
export const PAC_PORT = 17890;

/** A socket to host:port through the egress proxy: an HTTP CONNECT with the run's credentials (in its URL). */
export function tunnel(proxyUrl, host, port, timeout = 15_000) {
	const u = new URL(proxyUrl);
	const auth = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
	return new Promise((resolve, reject) => {
		const sock = net.connect(Number(u.port || 80), u.hostname);
		let head = Buffer.alloc(0);
		const fail = (err) => {
			sock.destroy();
			reject(err);
		};
		const onData = (chunk) => {
			head = Buffer.concat([head, chunk]);
			const end = head.indexOf('\r\n\r\n');
			if (end < 0) return head.length > 16_384 && fail(new Error('respuesta inválida del proxy'));
			sock.off('data', onData);
			sock.off('error', fail);
			sock.setTimeout(0);
			sock.pause();
			const status = Number(head.subarray(0, end).toString('latin1').split(' ')[1]);
			if (status !== 200) return fail(new Error(`el proxy respondió ${status || 'algo inválido'}`));
			const rest = head.subarray(end + 4);
			if (rest.length) sock.unshift(rest);
			resolve(sock);
		};
		sock.setTimeout(timeout, () => fail(new Error('el proxy no respondió a tiempo')));
		sock.once('error', fail);
		sock.on('data', onData);
		sock.once('connect', () =>
			sock.write(
				`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
			),
		);
	});
}

/** Both ways until either side ends; an error on one closes the other. */
function join2(a, b) {
	const end = () => {
		a.destroy();
		b.destroy();
	};
	for (const s of [a, b]) {
		s.on('error', end);
		s.on('close', end);
	}
	a.pipe(b);
	b.pipe(a);
	a.resume();
	b.resume();
}

const listen = (server, port) =>
	new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, '127.0.0.1', () => {
			server.off('error', reject);
			resolve();
		});
	});

/** Chrome's PAC: only these https hosts (and ports) go to the forwarder; everything else as before. */
export function pacScript(web) {
	const list = JSON.stringify(web.map((s) => [s.host.toLowerCase(), s.port]));
	return `function FindProxyForURL(url, host) {
	if (url.substring(0, 6) !== 'https:') return 'DIRECT';
	var m = url.match(/^https:\\/\\/[^\\/]*:(\\d+)/);
	var port = m ? parseInt(m[1], 10) : 443;
	var h = host.toLowerCase();
	var list = ${list};
	for (var i = 0; i < list.length; i++) if (list[i][0] === h && list[i][1] === port) return 'PROXY 127.0.0.1:${PAC_PORT}';
	return 'DIRECT';
}
`;
}

/** The browser's forwarder: its PAC (GET /proxy.pac) and its CONNECTs to the granted web services. */
function browserForwarder(proxyUrl, web, log) {
	const allowed = new Set(web.map((s) => `${s.host.toLowerCase()}:${s.port}`));
	const pac = pacScript(web);
	return net.createServer((client) => {
		let head = Buffer.alloc(0);
		const onData = (chunk) => {
			head = Buffer.concat([head, chunk]);
			const end = head.indexOf('\r\n\r\n');
			if (end < 0) {
				if (head.length > 16_384) client.destroy();
				return;
			}
			client.off('data', onData);
			client.pause();
			const [method, target] = head.subarray(0, end).toString('latin1').split(' ');
			if (method === 'GET' && target === '/proxy.pac') {
				client.end(
					`HTTP/1.1 200 OK\r\nContent-Type: application/x-ns-proxy-autoconfig\r\nContent-Length: ${Buffer.byteLength(pac)}\r\nConnection: close\r\n\r\n${pac}`,
				);
				return;
			}
			const [host, port] = String(target ?? '').split(':');
			if (method !== 'CONNECT' || !allowed.has(`${(host ?? '').toLowerCase()}:${Number(port)}`)) {
				client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
				return;
			}
			tunnel(proxyUrl, host, Number(port)).then(
				(up) => {
					client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
					const rest = head.subarray(end + 4);
					if (rest.length) up.write(rest);
					join2(client, up);
				},
				(err) => {
					log(`${host}:${port}: ${err.message}`);
					client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
				},
			);
		};
		client.on('data', onData);
		client.on('error', () => client.destroy());
	});
}

/** `ssh <name>` for each ssh service, in a file of its own that ~/.ssh/config includes. */
function sshAliases(home, ssh) {
	const dir = join(home, '.ssh');
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const entry = (s) => {
		const lines = [`Host ${s.name}`, '\tHostName 127.0.0.1', `\tPort ${s.local}`, `\tHostKeyAlias ${s.host}`];
		if (s.user) lines.push(`\tUser ${s.user}`);
		// Its own key for this service (077): the agent's public half is what its owner adds on the host.
		if (s.key) {
			const file = join(dir, `agents_${s.name}`);
			writeFileSync(file, s.key, { mode: 0o600 });
			lines.push(`\tIdentityFile ${file}`, '\tIdentitiesOnly yes');
		}
		return `${lines.join('\n')}\n`;
	};
	for (const f of readdirSync(dir))
		if (f.startsWith('agents_') && f !== 'agents_internal') rmSync(join(dir, f), { force: true });
	writeFileSync(join(dir, 'agents_internal'), ssh.map(entry).join('\n'), { mode: 0o600 });
	const config = join(dir, 'config');
	const current = existsSync(config) ? readFileSync(config, 'utf8') : '';
	if (!/^Include agents_internal$/m.test(current))
		writeFileSync(config, `Include agents_internal\n\n${current}`, { mode: 0o600 });
}

/**
 * Opens what the run's internal services need. Returns the PAC's URL for Chrome (null without web services);
 * a service whose local port is taken is reported and skipped, never fatal to the run.
 */
export async function openInternal(services, proxyUrl, { home, log = () => {} } = {}) {
	// A computer outlives its runs: what this one no longer has (a revoked ssh service, its key) goes first.
	if (home && existsSync(join(home, '.ssh', 'agents_internal'))) sshAliases(home, []);
	if (!proxyUrl || !Array.isArray(services) || !services.length) return { pacUrl: null };
	for (const s of services.filter((x) => x.kind !== 'web' && Number.isInteger(x.local))) {
		const server = net.createServer((client) => {
			client.pause();
			tunnel(proxyUrl, s.host, s.port).then(
				(up) => join2(client, up),
				(err) => {
					log(`«${s.name}» (${s.host}:${s.port}): ${err.message}`);
					client.destroy();
				},
			);
		});
		try {
			await listen(server, s.local);
		} catch (err) {
			log(`«${s.name}»: no se pudo abrir 127.0.0.1:${s.local} (${err.message})`);
		}
	}
	const ssh = services.filter((x) => x.kind === 'ssh' && Number.isInteger(x.local));
	if (ssh.length && home) sshAliases(home, ssh);
	const web = services.filter((x) => x.kind === 'web');
	if (!web.length) return { pacUrl: null };
	try {
		await listen(browserForwarder(proxyUrl, web, log), PAC_PORT);
		return { pacUrl: `http://127.0.0.1:${PAC_PORT}/proxy.pac` };
	} catch (err) {
		log(`navegador: no se pudo abrir 127.0.0.1:${PAC_PORT} (${err.message})`);
		return { pacUrl: null };
	}
}

/** Chrome's flags with the PAC instead of --no-proxy-server (comma-separated, as agent-browser reads them). */
export function browserArgs(args, pacUrl) {
	if (!pacUrl) return args;
	const list = String(args ?? '')
		.split(',')
		.filter((a) => a && a !== '--no-proxy-server' && !a.startsWith('--proxy-pac-url='));
	return [...list, `--proxy-pac-url=${pacUrl}`].join(',');
}
