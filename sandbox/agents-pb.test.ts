import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve(import.meta.dir, 'bin/agents-pb');
const roots: string[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function runAgentsPb(args: string[]) {
	const dir = await mkdtemp(join(tmpdir(), 'agents-pb-test-'));
	roots.push(dir);
	const capture = join(dir, 'curl-args.json');
	const curlPath = join(dir, 'curl');
	await writeFile(
		curlPath,
		`#!/bin/sh\nexec "${process.execPath}" -e 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)));' "${capture}" "$@"\n`,
	);
	await chmod(curlPath, 0o755);

	const res = spawnSync('/bin/sh', [script, ...args], {
		env: { PATH: `${dir}:/usr/bin:/bin` },
		encoding: 'utf8',
	});
	expect(res.status).toBe(0);
	const curlArgs = JSON.parse(await readFile(capture, 'utf8')) as string[];
	const dataIdx = curlArgs.indexOf('--data-binary');
	expect(dataIdx).toBeGreaterThan(-1);
	return {
		payload: curlArgs[dataIdx + 1],
		url: curlArgs[curlArgs.length - 1],
		curlArgs,
	};
}

test('agents-pb passes request and publish JSON payloads byte-for-byte without appending extra braces', async () => {
	const reqPayload = '{"reason":"Need PocketBase for orders & auth","slug":"chefsito"}';
	const req = await runAgentsPb(['request', reqPayload]);
	expect(req.url).toBe('http://127.0.0.1:7777/pb/request');
	expect(req.payload).toBe(reqPayload);

	const pubPayload = '{"hooksDir":"chefsito-pocketbase/pb_hooks"}';
	const pub = await runAgentsPb(['publish', pubPayload]);
	expect(pub.url).toBe('http://127.0.0.1:7777/pb/publish');
	expect(pub.payload).toBe(pubPayload);
});

test('agents-pb defaults payload to {} when no JSON argument is supplied', async () => {
	const status = await runAgentsPb(['status']);
	expect(status.url).toBe('http://127.0.0.1:7777/pb/status');
	expect(status.payload).toBe('{}');

	const emptyArg = await runAgentsPb(['status', '']);
	expect(emptyArg.url).toBe('http://127.0.0.1:7777/pb/status');
	expect(emptyArg.payload).toBe('{}');
});
