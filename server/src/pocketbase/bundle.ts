// Validates and normalizes versioned PocketBase release bundles (pb_hooks, pb_migrations, pb_public).
// Supports .tar.gz, .tar, and .zip input; emits a deterministic POSIX tar owned by uid/gid 1001.
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import type { PocketBaseFilesManifest } from '../../../shared/pocketbase';

export const MAX_COMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const MAX_FILES = 500;

const ALLOWED_ROOTS = new Set(['pb_hooks', 'pb_migrations', 'pb_public']);

export type NormalizedBundle = {
	tar: Uint8Array;
	tarGz: Uint8Array;
	sha256: string;
	manifest: PocketBaseFilesManifest;
	migrationNames: string[];
};

type RawEntry = { path: string; data: Uint8Array };

function isGzip(buf: Uint8Array) {
	return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function isZip(buf: Uint8Array) {
	return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
}

function readAscii(buf: Uint8Array, offset: number, length: number) {
	let end = offset;
	const max = Math.min(buf.length, offset + length);
	while (end < max && buf[end] !== 0) end++;
	return new TextDecoder().decode(buf.subarray(offset, end));
}

function parseOctal(buf: Uint8Array, offset: number, length: number) {
	const raw = readAscii(buf, offset, length).trim();
	if (!raw) return 0;
	const n = parseInt(raw, 8);
	if (!Number.isFinite(n) || n < 0) throw new Error('Encabezado tar inválido.');
	return n;
}

function parsePaxRecords(data: Uint8Array): Record<string, string> {
	const text = new TextDecoder().decode(data);
	const out: Record<string, string> = {};
	let i = 0;
	while (i < text.length) {
		const sp = text.indexOf(' ', i);
		if (sp < 0) break;
		const len = Number(text.slice(i, sp));
		if (!Number.isInteger(len) || len <= 0) break;
		const rec = text.slice(sp + 1, i + len).replace(/\n$/, '');
		const eq = rec.indexOf('=');
		if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
		i += len;
	}
	return out;
}

/** Parses a POSIX USTAR/GNU/PAX tar archive, rejecting links, devices, and oversized payloads. */
export function parseTar(tar: Uint8Array): RawEntry[] {
	const entries: RawEntry[] = [];
	let offset = 0;
	let totalBytes = 0;
	let nextLongName: string | null = null;
	let nextPax: Record<string, string> | null = null;

	while (offset + 512 <= tar.length) {
		const header = tar.subarray(offset, offset + 512);
		let allZero = true;
		for (let i = 0; i < 512; i++) {
			if (header[i] !== 0) {
				allZero = false;
				break;
			}
		}
		if (allZero) break;

		const namePart = readAscii(header, 0, 100);
		const prefixPart = readAscii(header, 345, 155);
		const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]!);
		let size = parseOctal(header, 124, 12);
		if (nextPax?.size) size = Number(nextPax.size);
		if (!Number.isSafeInteger(size) || size < 0) throw new Error('Tamaño de archivo inválido en el paquete.');

		offset += 512;
		if (offset + size > tar.length) throw new Error('Paquete tar truncado.');
		const content = tar.subarray(offset, offset + size);
		offset += Math.ceil(size / 512) * 512;

		if (typeFlag === 'L') {
			nextLongName = new TextDecoder().decode(content).replace(/\0+$/, '');
			continue;
		}
		if (typeFlag === 'x') {
			nextPax = parsePaxRecords(content);
			continue;
		}
		if (typeFlag === 'g') {
			// Global PAX header: ignore metadata.
			continue;
		}

		const fullName = nextPax?.path ?? nextLongName ?? (prefixPart ? `${prefixPart}/${namePart}` : namePart);
		nextLongName = null;
		nextPax = null;

		if (typeFlag === '5') continue; // directory entry
		if (typeFlag === '1' || typeFlag === '2') {
			throw new Error(`El paquete contiene enlaces simbólicos o duros no permitidos: ${fullName}`);
		}
		if (typeFlag !== '0') {
			throw new Error(`El paquete contiene una entrada no admitida (${typeFlag}): ${fullName}`);
		}

		totalBytes += content.byteLength;
		if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
			throw new Error(`El paquete descomprimido supera el límite de ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB.`);
		}
		if (entries.length >= MAX_FILES) {
			throw new Error(`El paquete supera el límite de ${MAX_FILES} archivos.`);
		}
		entries.push({ path: fullName, data: new Uint8Array(content) });
	}
	return entries;
}

function writeAscii(buf: Uint8Array, offset: number, length: number, value: string) {
	const bytes = new TextEncoder().encode(value);
	buf.set(bytes.subarray(0, length), offset);
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number) {
	const str = value.toString(8).padStart(length - 1, '0');
	writeAscii(buf, offset, length - 1, str);
	buf[offset + length - 1] = 0;
}

function makeHeader(name: string, size: number, typeFlag: '0' | '5' | 'x', mode: number) {
	const header = new Uint8Array(512);
	let shortName = name;
	let prefix = '';
	if (new TextEncoder().encode(name).length > 100 && typeFlag !== 'x') {
		const slash = name.lastIndexOf('/');
		if (slash > 0 && new TextEncoder().encode(name.slice(0, slash)).length <= 155) {
			prefix = name.slice(0, slash);
			shortName = name.slice(slash + 1);
		}
	}
	writeAscii(header, 0, 100, shortName);
	writeOctal(header, 100, 8, mode);
	writeOctal(header, 108, 8, 1001); // uid pb
	writeOctal(header, 116, 8, 1001); // gid pb
	writeOctal(header, 124, 12, size);
	writeOctal(header, 136, 12, 0); // deterministic mtime
	header.fill(0x20, 148, 156); // checksum placeholder
	header[156] = typeFlag.charCodeAt(0);
	writeAscii(header, 257, 6, 'ustar\0');
	writeAscii(header, 263, 2, '00');
	writeAscii(header, 265, 32, 'pb');
	writeAscii(header, 297, 32, 'pb');
	if (prefix) writeAscii(header, 345, 155, prefix);

	let sum = 0;
	for (let i = 0; i < 512; i++) sum += header[i]!;
	const chk = sum.toString(8).padStart(6, '0');
	writeAscii(header, 148, 6, chk);
	header[154] = 0;
	header[155] = 0x20;
	return header;
}

function paxRecord(key: string, value: string): Uint8Array {
	const body = ` ${key}=${value}\n`;
	let len = new TextEncoder().encode(body).length + 1;
	while (true) {
		const line = `${len}${body}`;
		const bytes = new TextEncoder().encode(line);
		if (bytes.length === len) return bytes;
		len = bytes.length;
	}
}

/** Builds a deterministic POSIX USTAR/PAX tar archive owned by uid/gid 1001. */
export function buildTar(entries: { path: string; data: Uint8Array; mode?: number }[]): Uint8Array {
	const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
	const dirs = new Set<string>();
	for (const e of sorted) {
		const parts = e.path.split('/');
		for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/') + '/');
	}

	const chunks: Uint8Array[] = [];
	const pushEntry = (path: string, data: Uint8Array, typeFlag: '0' | '5', mode: number) => {
		const needsPax = new TextEncoder().encode(path).length > 100;
		if (needsPax) {
			const pax = paxRecord('path', path);
			const paxName = `PaxHeader/${createHash('sha256').update(path).digest('hex').slice(0, 16)}`;
			chunks.push(makeHeader(paxName, pax.byteLength, 'x', 0o644));
			chunks.push(pax);
			const rem = pax.byteLength % 512;
			if (rem) chunks.push(new Uint8Array(512 - rem));
		}
		const fallbackName = needsPax ? createHash('sha256').update(path).digest('hex').slice(0, 32) : path;
		chunks.push(makeHeader(needsPax ? fallbackName : path, data.byteLength, typeFlag, mode));
		if (data.byteLength > 0) {
			chunks.push(data);
			const rem = data.byteLength % 512;
			if (rem) chunks.push(new Uint8Array(512 - rem));
		}
	};

	for (const d of [...dirs].sort()) pushEntry(d, new Uint8Array(0), '5', 0o755);
	for (const e of sorted) pushEntry(e.path, e.data, '0', e.mode ?? 0o644);
	chunks.push(new Uint8Array(1024)); // EOF two zero blocks

	const total = chunks.reduce((s, c) => s + c.byteLength, 0);
	const out = new Uint8Array(total);
	let pos = 0;
	for (const c of chunks) {
		out.set(c, pos);
		pos += c.byteLength;
	}
	return out;
}

function normalizePath(raw: string): string {
	let p = raw.replace(/\\/g, '/').replace(/^\.\//, '');
	while (p.startsWith('./')) p = p.slice(2);
	if (!p || p.startsWith('/')) throw new Error(`Ruta absoluta no permitida en el paquete: ${raw}`);
	const segments = p.split('/');
	if (segments.some((s) => !s || s === '.' || s === '..')) {
		throw new Error(`Ruta inválida en el paquete: ${raw}`);
	}
	if (segments.some((s) => [...s].some((ch) => ch.charCodeAt(0) < 32))) {
		throw new Error(`Caracteres de control no permitidos en ruta: ${raw}`);
	}
	return segments.join('/');
}

function parseInput(input: Uint8Array): RawEntry[] {
	if (input.byteLength === 0) throw new Error('El paquete está vacío.');
	if (input.byteLength > MAX_COMPRESSED_BYTES) {
		throw new Error(`El paquete supera el límite de ${MAX_COMPRESSED_BYTES / (1024 * 1024)} MB.`);
	}
	if (isZip(input)) {
		const files = unzipSync(input);
		const entries: RawEntry[] = [];
		let totalBytes = 0;
		for (const [name, data] of Object.entries(files)) {
			if (name.endsWith('/')) continue;
			totalBytes += data.byteLength;
			if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
				throw new Error(`El paquete descomprimido supera el límite de ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB.`);
			}
			if (entries.length >= MAX_FILES) {
				throw new Error(`El paquete supera el límite de ${MAX_FILES} archivos.`);
			}
			entries.push({ path: name, data });
		}
		return entries;
	}
	if (isGzip(input)) {
		const raw = gunzipSync(input, { maxOutputLength: MAX_UNCOMPRESSED_BYTES + 2 * 1024 * 1024 });
		return parseTar(new Uint8Array(raw));
	}
	return parseTar(input);
}

/** Validates a release bundle (.tar.gz, .tar, or .zip) and returns normalized tar/tarGz + manifest. */
export function validateAndNormalizeBundle(input: Uint8Array): NormalizedBundle {
	const rawEntries = parseInput(input);
	const seen = new Map<string, Uint8Array>();
	const hooks: string[] = [];
	const migrations: string[] = [];
	const pub: string[] = [];
	let totalBytes = 0;

	for (const entry of rawEntries) {
		const norm = normalizePath(entry.path);
		// Skip macOS archive metadata if created locally.
		if (norm.startsWith('__MACOSX/') || norm.endsWith('/.DS_Store') || norm === '.DS_Store') continue;

		const root = norm.split('/')[0]!;
		if (!ALLOWED_ROOTS.has(root)) {
			throw new Error(`Solo se permiten archivos en pb_hooks/, pb_migrations/ o pb_public/ (encontrado: ${norm}).`);
		}
		if (seen.has(norm)) throw new Error(`Archivo duplicado en el paquete: ${norm}`);

		if (root === 'pb_hooks') {
			if (!/\.(?:pb\.js|js|json)$/i.test(norm)) {
				throw new Error(`pb_hooks/ solo admite archivos .pb.js, .js o .json (encontrado: ${norm}).`);
			}
			hooks.push(norm.slice('pb_hooks/'.length));
		} else if (root === 'pb_migrations') {
			if (!/\.js$/i.test(norm)) {
				throw new Error(`pb_migrations/ solo admite archivos .js (encontrado: ${norm}).`);
			}
			migrations.push(norm.slice('pb_migrations/'.length));
		} else if (root === 'pb_public') {
			pub.push(norm.slice('pb_public/'.length));
		}

		seen.set(norm, entry.data);
		totalBytes += entry.data.byteLength;
	}

	if (seen.size === 0) {
		throw new Error('El paquete no contiene archivos en pb_hooks/, pb_migrations/ ni pb_public/.');
	}

	hooks.sort();
	migrations.sort();
	pub.sort();

	const tar = buildTar([...seen.entries()].map(([path, data]) => ({ path, data, mode: 0o644 })));
	const tarGz = new Uint8Array(gzipSync(tar));
	const sha256 = createHash('sha256').update(tar).digest('hex');

	return {
		tar,
		tarGz,
		sha256,
		manifest: { hooks, migrations, public: pub, totalBytes },
		migrationNames: migrations,
	};
}

/** True when two migration name lists differ (added, removed, or renamed). */
export function migrationsDiffer(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return true;
	const sa = [...a].sort();
	const sb = [...b].sort();
	return sa.some((v, i) => v !== sb[i]);
}
