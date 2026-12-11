import { afterAll, expect, test } from 'bun:test';
import net from 'node:net';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM module of the sandbox
import { browserArgs, openInternal, pacScript, PAC_PORT } from './internal.mjs';

const servers: net.Server[] = [];
const listen = (s: net.Server) =>
	new Promise<number>((resolve) => {
		servers.push(s);
		s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port));
	});
afterAll(() => servers.forEach((s) => s.close()));

// An echo service, and an egress proxy stand-in: CONNECT with the run's credentials, to the echo service only.
const echo = await listen(net.createServer((c) => c.pipe(c)));
const seen: string[] = [];
const proxy = await listen(
	net.createServer((c) => {
		c.once('data', (chunk) => {
			const head = chunk.toString('latin1');
			seen.push(head.split('\r\n')[0]);
			const ok = head.includes(`Proxy-Authorization: Basic ${Buffer.from('run:tok').toString('base64')}`);
			if (!ok) return c.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
			const up = net.connect(echo, '127.0.0.1', () => {
				c.write('HTTP/1.1 200 Connection established\r\n\r\n');
				c.pipe(up).pipe(c);
			});
		});
	}),
);

const roundTrip = (port: number, payload: string) =>
	new Promise<string>((resolve, reject) => {
		const s = net.connect(port, '127.0.0.1', () => s.write(payload));
		s.once('data', (d) => {
			resolve(d.toString());
			s.destroy();
		});
		s.once('error', reject);
	});

test('a tcp service: its local port reaches it through the proxy, with the run credentials', async () => {
	const home = mkdtempSync(join(tmpdir(), 'internal-'));
	const notes: string[] = [];
	const local = 30000 + Math.floor(Math.random() * 20000);
	const { pacUrl } = await openInternal(
		[
			{ name: 'pg-erp', kind: 'tcp', host: 'pg.cubytest.space', port: 5432, local },
			{
				name: 'builder',
				kind: 'ssh',
				host: 'builder.cubytest.space',
				port: 22,
				local: local + 1,
				user: 'deploy',
				key: 'PRIVATE KEY\n',
			},
		],
		`http://run:tok@127.0.0.1:${proxy}`,
		{ home, log: (m: string) => notes.push(m) },
	);
	expect(pacUrl).toBeNull();
	expect(await roundTrip(local, 'SELECT 1')).toBe('SELECT 1');
	expect(seen).toContain('CONNECT pg.cubytest.space:5432 HTTP/1.1');
	expect(readFileSync(join(home, '.ssh', 'config'), 'utf8')).toStartWith('Include agents_internal\n');
	expect(readFileSync(join(home, '.ssh', 'agents_internal'), 'utf8')).toContain(
		`Host builder\n\tHostName 127.0.0.1\n\tPort ${local + 1}\n\tHostKeyAlias builder.cubytest.space\n\tUser deploy\n\tIdentityFile ${join(home, '.ssh', 'agents_builder')}\n\tIdentitiesOnly yes\n`,
	);
	// Its own key, readable only by the agent.
	expect(readFileSync(join(home, '.ssh', 'agents_builder'), 'utf8')).toBe('PRIVATE KEY\n');
	expect(statSync(join(home, '.ssh', 'agents_builder')).mode & 0o777).toBe(0o600);
	// A later run without it (revoked): its key and alias are gone from the same computer.
	await openInternal([], `http://run:tok@127.0.0.1:${proxy}`, { home });
	expect(existsSync(join(home, '.ssh', 'agents_builder'))).toBe(false);
	expect(readFileSync(join(home, '.ssh', 'agents_internal'), 'utf8')).toBe('');
	expect(notes).toEqual([]);
});

test('the browser: a PAC for the granted https hosts only, and a forwarder that refuses anything else', async () => {
	const pac = pacScript([{ host: 'NAS.cubytest.space', port: 5001 }]);
	const find = new Function(`${pac}; return FindProxyForURL;`)();
	expect(find('https://nas.cubytest.space:5001/', 'nas.cubytest.space')).toBe(`PROXY 127.0.0.1:${PAC_PORT}`);
	expect(find('https://nas.cubytest.space/', 'nas.cubytest.space')).toBe('DIRECT');
	expect(find('http://nas.cubytest.space:5001/', 'nas.cubytest.space')).toBe('DIRECT');
	expect(find('https://example.com/', 'example.com')).toBe('DIRECT');
	expect(
		browserArgs('--no-sandbox,--no-proxy-server,--lang=es-MX', 'http://127.0.0.1:17890/proxy.pac').split(','),
	).toEqual(['--no-sandbox', '--lang=es-MX', '--proxy-pac-url=http://127.0.0.1:17890/proxy.pac']);
	expect(browserArgs('--no-sandbox,--no-proxy-server', null)).toBe('--no-sandbox,--no-proxy-server');
	const { pacUrl } = await openInternal(
		[{ name: 'nas', kind: 'web', host: 'nas.cubytest.space', port: 5001, local: null }],
		`http://run:tok@127.0.0.1:${proxy}`,
		{ home: mkdtempSync(join(tmpdir(), 'internal-')) },
	);
	expect(pacUrl).toBe(`http://127.0.0.1:${PAC_PORT}/proxy.pac`);
	expect(await (await fetch(pacUrl)).text()).toContain('nas.cubytest.space');
	expect(await roundTrip(PAC_PORT, 'CONNECT other.cubytest.space:443 HTTP/1.1\r\n\r\n')).toStartWith('HTTP/1.1 403');
	expect(
		await roundTrip(PAC_PORT, 'CONNECT nas.cubytest.space:5001 HTTP/1.1\r\nHost: nas.cubytest.space:5001\r\n\r\n'),
	).toStartWith('HTTP/1.1 200');
	expect(seen).toContain('CONNECT nas.cubytest.space:5001 HTTP/1.1');
});
