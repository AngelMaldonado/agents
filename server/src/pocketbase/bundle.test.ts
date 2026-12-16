import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { buildTar, migrationsDiffer, parseTar, validateAndNormalizeBundle } from './bundle';

const u8 = (s: string) => new TextEncoder().encode(s);

describe('pocketbase bundle validator', () => {
	test('accepts tar.gz with hooks, migrations, and public files deterministically', () => {
		const rawTar = buildTar([
			{ path: 'pb_hooks/main.pb.js', data: u8('routerAdd("GET", "/api/ping", (e) => e.json(200, { ok: true }))\n') },
			{ path: 'pb_migrations/1700000001_init.js', data: u8('migrate((app) => {}, (app) => {})\n') },
			{ path: 'pb_public/index.html', data: u8('<h1>Hi</h1>') },
		]);
		const a = validateAndNormalizeBundle(new Uint8Array(gzipSync(rawTar)));
		const b = validateAndNormalizeBundle(new Uint8Array(gzipSync(rawTar)));

		expect(a.sha256).toBe(b.sha256);
		expect(a.manifest.hooks).toEqual(['main.pb.js']);
		expect(a.manifest.migrations).toEqual(['1700000001_init.js']);
		expect(a.manifest.public).toEqual(['index.html']);
		expect(a.migrationNames).toEqual(['1700000001_init.js']);
		const parsed = parseTar(a.tar);
		expect(parsed.map((e) => e.path)).toEqual([
			'pb_hooks/main.pb.js',
			'pb_migrations/1700000001_init.js',
			'pb_public/index.html',
		]);
	});

	test('accepts zip input (web upload)', () => {
		const zipped = zipSync({
			'pb_hooks/routes.pb.js': strToU8('console.log("ok")'),
			'pb_hooks/config.json': strToU8('{"a":1}'),
		});
		const res = validateAndNormalizeBundle(zipped);
		expect(res.manifest.hooks).toEqual(['config.json', 'routes.pb.js']);
		expect(res.migrationNames).toEqual([]);
	});

	test('rejects files outside pb_hooks, pb_migrations, pb_public', () => {
		const rawTar = buildTar([{ path: 'pb_data/data.db', data: u8('nope') }]);
		expect(() => validateAndNormalizeBundle(rawTar)).toThrow(/Solo se permiten archivos/);
	});

	test('rejects path traversal and absolute paths', () => {
		const rawTar = buildTar([{ path: '../evil.js', data: u8('x') }]);
		expect(() => validateAndNormalizeBundle(rawTar)).toThrow(/Ruta inválida/);
		const absTar = buildTar([{ path: '/etc/passwd', data: u8('x') }]);
		expect(() => validateAndNormalizeBundle(absTar)).toThrow(/Ruta absoluta/);
	});

	test('rejects non-js files in pb_hooks and pb_migrations', () => {
		const badHook = buildTar([{ path: 'pb_hooks/run.sh', data: u8('#!/bin/sh') }]);
		expect(() => validateAndNormalizeBundle(badHook)).toThrow(/pb_hooks\/ solo admite/);

		const badMig = buildTar([{ path: 'pb_migrations/schema.sql', data: u8('select 1;') }]);
		expect(() => validateAndNormalizeBundle(badMig)).toThrow(/pb_migrations\/ solo admite/);
	});

	test('rejects symlinks in tar archives', () => {
		const tar = buildTar([{ path: 'pb_hooks/a.pb.js', data: u8('ok') }]);
		// Flip the file entry typeflag ('0' at offset 512 + 156 because dir pb_hooks/ is block 0) to '2' (symlink).
		tar[512 + 156] = '2'.charCodeAt(0);
		expect(() => validateAndNormalizeBundle(tar)).toThrow(/enlaces simbólicos/);
	});

	test('rejects empty bundle', () => {
		const zip = zipSync({ '.DS_Store': strToU8('junk') });
		expect(() => validateAndNormalizeBundle(zip)).toThrow(/no contiene archivos/);
	});

	test('migrationsDiffer detects added, removed, or renamed migrations', () => {
		expect(migrationsDiffer(['1_a.js', '2_b.js'], ['2_b.js', '1_a.js'])).toBe(false);
		expect(migrationsDiffer(['1_a.js'], ['1_a.js', '2_b.js'])).toBe(true);
		expect(migrationsDiffer(['1_a.js'], ['1_b.js'])).toBe(true);
	});
});
