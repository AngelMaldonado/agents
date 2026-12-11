// Apps (M6): the favicon resolver is an SSRF surface. It refuses non-HTTPS, other ports, credentials, internal
// names and private/loopback/link-local/metadata addresses (literal or resolved, checked when connecting), and
// stops reading past 128 KB. No network: DNS is stubbed and refusals happen before any connection.
import { expect, test } from 'bun:test';
import { collect, get, iconFor, iconLinks, publicAddress, refuseUrl, safeLookup, sniff, MAX_BYTES } from './favicon';

test('SSRF: private, loopback, link-local and metadata addresses are refused, literal or resolved', async () => {
	for (const ip of [
		'127.0.0.1',
		'10.1.2.3',
		'172.20.0.1',
		'192.168.1.1',
		'169.254.169.254',
		'100.64.0.2',
		'0.0.0.0',
		'::1',
		'::',
		'fe80::1',
		'fd00:ec2::254',
		'::ffff:127.0.0.1',
		'::ffff:7f00:1',
		'64:ff9b::a9fe:a9fe',
	])
		expect(publicAddress(ip)).toBe(false);
	expect(publicAddress('93.184.215.14')).toBe(true);
	expect(publicAddress('2606:4700::6810:84e5')).toBe(true);

	expect(refuseUrl('http://example.com/')).toBe('Sólo HTTPS.');
	expect(refuseUrl('https://example.com:8443/')).toBe('Sólo el puerto 443.');
	expect(refuseUrl('https://u:p@example.com/')).toBe('Sin credenciales en la URL.');
	expect(refuseUrl('https://169.254.169.254/latest/meta-data')).toBe('Dirección privada o reservada.');
	expect(refuseUrl('https://[::1]/')).toBe('Dirección privada o reservada.');
	expect(refuseUrl('https://localhost/')).toBe('Nombre interno.');
	expect(refuseUrl('https://example.com/')).toBeNull();

	// A public name whose DNS answer (any of it) is private never gets a connection: the lookup fails it.
	let connectedTo = '';
	const rebinding = (_h: string, cb: any) =>
		cb(null, [
			{ address: '93.184.215.14', family: 4 },
			{ address: '10.0.0.5', family: 4 },
		]);
	const err = await new Promise<Error | null>((done) =>
		safeLookup(rebinding)('evil.example', {}, (e: Error | null, a?: string) => {
			connectedTo = a ?? '';
			done(e);
		}),
	);
	expect(err?.message).toContain('privada');
	expect(connectedTo).toBe('');
	// And the whole fetch comes back empty (the caller shows the generic icon).
	expect(await get('https://evil.example/favicon.ico', { resolve: rebinding })).toBeNull();
	expect(await iconFor('https://evil.example/', { resolve: rebinding })).toBeNull();
});

test("a dev's internal web service may resolve to the LAN; nothing else may", async () => {
	const lan = (_h: string, cb: any) => cb(null, [{ address: '192.168.20.247', family: 4 }]);
	const internal = (h: string) => h === 'tools.cubytest.space';
	const lookup = (host: string) =>
		new Promise<string>((done) =>
			safeLookup(lan, internal)(host, {}, (e: Error | null, a?: string) => done(e ? 'refused' : a!)),
		);
	expect(await lookup('tools.cubytest.space')).toBe('192.168.20.247');
	expect(await lookup('other.cubytest.space')).toBe('refused');
	// Still HTTPS on 443, without credentials, and only internal names skip the «internal name» rule.
	expect(refuseUrl('https://tools.cubytest.space/', internal)).toBeNull();
	expect(refuseUrl('http://tools.cubytest.space/', internal)).toBe('Sólo HTTPS.');
	expect(refuseUrl('https://svc.internal/', (h) => h === 'svc.internal')).toBeNull();
	expect(refuseUrl('https://other.internal/', internal)).toBe('Nombre interno.');
});

test('size cap, image sniffing and icon links', async () => {
	async function* chunks(n: number) {
		for (let i = 0; i < n; i++) yield new Uint8Array(32 * 1024);
	}
	expect((await collect(chunks(4)))?.length).toBe(MAX_BYTES); // exactly 128 KB is fine
	expect(await collect(chunks(5))).toBeNull(); // past it, refused

	expect(sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
	expect(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
	expect(sniff(Buffer.from('<html>'))).toBeNull();

	expect(
		iconLinks(
			'<link rel="stylesheet" href="/a.css"><link rel="icon" href="/i.png"><link href="http://x.com/b.png" rel="icon"><link rel="apple-touch-icon" href="//cdn.example.com/t.png">',
			'https://example.com/home',
		),
	).toEqual(['https://example.com/i.png', 'https://cdn.example.com/t.png']);
});
