// `just deploy`: publicar y desplegar Agents, todo a mano y desde esta Mac; nada escucha pushes ni webhooks.
//
//   just deploy          desde wip: mira qué artefacto cambió desde su última versión (app, computadora, proxy;
//                        versions.ts), pide la versión de cada uno que cambió (o «no publicar»), muestra lo que va a
//                        producción y pide escribir «prod». Luego: revisiones rápidas aquí; compila en reko-5 sólo
//                        lo elegido y lo sube a Zot con :<sha12>; pruebas con base y los E2E en reko-5 contra las
//                        imágenes que quedarían; sube wip; firma lo nuevo en el stack de un solo uso «agents-firma» de
//                        Komodo; lo verifica contra release/cosign.pub, mueve :beta y le pone :<versión>; sube
//                        deploy/agents.compose.yaml al stack «agents», despliega, espera /healthz y crea los tags
//                        anotados <artefacto>/vX.Y.Z (con su digest y su commit).
//   just deploy plan     lo mismo hasta antes de preguntar: qué cambió, qué versión se sugiere, el diff del compose y
//                        las migraciones nuevas. Sólo lee.
//   just deploy volver   elige, por artefacto, a qué versión publicada volver; verifica sus firmas, mueve :beta y
//                        despliega. No deshace migraciones.
//
// La API key de Komodo sale de 1Password (bóveda Cuby, ítem «Agents Release»: campos key y secret), sólo a memoria.
// Para no usar 1Password: AGENTS_RELEASE_KOMODO_KEY y _SECRET en el entorno. Sólo cambia el compose del stack: su
// Environment (los secretos de producción) no se lee ni se toca.
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { styleText } from 'node:util';
import { cancel, intro, isCancel, log, note, outro, select, spinner, taskLog, text } from '@clack/prompts';
import { $ } from 'bun';
import {
	type Analisis,
	analizar,
	ARTEFACTOS,
	type Artefacto,
	type Clave,
	etiqueta,
	existe,
	leer,
	mayorQue,
	migracionesNuevas,
	type Nivel,
	notas,
	type Publicada,
	resumen,
	subir,
	texto,
	type Version,
	versiones,
} from './versions';

const RAMA = 'wip';
const CONTEXTO = 'reko-5';
const REGISTRY = 'registry.cubytest.space/cuby';
const STACK = 'agents';
const STACK_FIRMA = 'agents-firma';
const URL_PROD = 'https://agents.cubytest.space';
const KOMODO = 'https://komodo.cubytest.space';
const OP = { boveda: 'Cuby', item: 'Agents Release' };
// La red de las pruebas en reko-5 usa este bridge: el bloqueo de salida del host lo cubre (sin LAN ni host).
const BRIDGE_PRUEBAS = 'agents-dev-sbx';
// La variante -dev trae shell (/busybox/sh) y base64: la llave llega en base64 desde Komodo.
const COSIGN = 'ghcr.io/sigstore/cosign/cosign:v3.1.4-dev';
// Registry privado: sin Rekor (como hasta ahora). La firma, la llave esperada, el digest y el commit sí se validan.
const FIRMAR =
	'--use-signing-config=false --new-bundle-format=false --registry-referrers-mode=legacy --tlog-upload=false';
const VERIFICAR = '--new-bundle-format=false --insecure-ignore-tlog=true';

// ------------------------------------------------------------------ la terminal

const tenue = (t: string) => styleText('dim', t);
const negrita = (t: string) => styleText('bold', t);
const cian = (t: string) => styleText('cyan', t);
const verde = (t: string) => styleText('green', t);
const ambar = (t: string) => styleText('yellow', t);
const rojo = (t: string) => styleText('red', t);
const corto = (sha: string) => sha.slice(0, 12);
const ancho = (t: string, n: number) => t + ' '.repeat(Math.max(1, n - t.length));

let girando: ReturnType<typeof spinner> | null = null;
/** Un spinner en una terminal; sin ella (un log), sólo la línea final. */
function girar(t: string) {
	const s: ReturnType<typeof spinner> = process.stdout.isTTY
		? spinner()
		: ({ start: () => {}, stop: (m?: string) => log.step(m ?? t), error: (m?: string) => log.error(m ?? t) } as never);
	girando = s;
	s.start(t);
	return s;
}
const falla = (t: string): never => {
	girando?.error(rojo('interrumpido'));
	cancel(rojo(t));
	process.exit(1);
};
function salir<T>(v: T, por = 'No se tocó producción'): Exclude<T, symbol> {
	if (isCancel(v)) {
		cancel(por);
		process.exit(0);
	}
	return v as Exclude<T, symbol>;
}

let pasoN = 0;
let pasos = 0;
const paso = (t: string) => log.step(negrita(`${++pasoN}/${pasos} · ${t}`));
const linea = (t: string) => log.message(t, { symbol: tenue('│') });

/** Un comando de bash, con su salida (stdout y stderr) línea a línea a `salida`. Devuelve su código. */
async function correr(cmd: string, salida: (l: string) => void, env?: Record<string, string>): Promise<number> {
	const p = Bun.spawn(['bash', '-c', `set -o pipefail; ${cmd} 2>&1`], {
		stdout: 'pipe',
		stdin: 'ignore',
		env: { ...process.env, ...env },
	});
	let resto = '';
	for await (const trozo of p.stdout.pipeThrough(new TextDecoderStream())) {
		const ls = (resto + trozo).split('\n');
		resto = ls.pop() ?? '';
		for (const l of ls) salida(tapar(l));
	}
	if (resto) salida(tapar(resto));
	return p.exited;
}

/** Un comando con su salida en vivo en un recuadro que se limpia al terminar bien y se queda si falla. */
async function enVivo(titulo: string, cmd: string, env?: Record<string, string>): Promise<boolean> {
	const t = taskLog({ title: titulo, limit: 10, retainLog: true });
	const codigo = await correr(cmd, (l) => t.message(l), env);
	if (codigo === 0) t.success(`${titulo} ${verde('✓')}`);
	else t.error(`${titulo} ${rojo(`falló (código ${codigo})`)}`, { showLog: true });
	return codigo === 0;
}

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

// ------------------------------------------------------------------ Komodo

async function credenciales(opcional = false): Promise<{ llave: string; secreto: string }> {
	const { AGENTS_RELEASE_KOMODO_KEY: llave, AGENTS_RELEASE_KOMODO_SECRET: secreto } = process.env;
	if (llave && secreto) return { llave, secreto };
	const r = await $`op item get ${OP.item} --vault ${OP.boveda} --format=json`.quiet().nothrow();
	if (r.exitCode !== 0 && opcional) return { llave: '', secreto: '' };
	if (r.exitCode !== 0)
		return falla(`No pude leer «${OP.item}» de 1Password (bóveda ${OP.boveda}). ¿Está \`op\` con sesión?`);
	const campos = Object.fromEntries(
		(JSON.parse(r.stdout.toString()).fields as { label: string; value?: string }[]).map((f) => [f.label, f.value]),
	);
	if (!campos.key || !campos.secret) return falla(`El ítem «${OP.item}» de 1Password necesita los campos key y secret`);
	return { llave: campos.key, secreto: campos.secret };
}

let acceso: { llave: string; secreto: string } | null = null;
const tapar = (t: string) => (acceso ? [acceso.llave, acceso.secreto].reduce((x, s) => x.split(s).join('[…]'), t) : t);

async function komodo(categoria: 'read' | 'write' | 'execute', type: string, params: Record<string, unknown>) {
	acceso ??= await credenciales();
	const r = await fetch(`${KOMODO}/${categoria}`, {
		method: 'POST',
		signal: AbortSignal.timeout(30_000),
		headers: { 'content-type': 'application/json', 'x-api-key': acceso.llave, 'x-api-secret': acceso.secreto },
		body: JSON.stringify({ type, params }),
	});
	if (!r.ok) falla(`Komodo ${type}: HTTP ${r.status} ${tapar((await r.text()).split('\n')[0]!.slice(0, 200))}`);
	return (await r.json()) as Record<string, unknown>;
}

/** Ejecuta en Komodo y espera a que termine, mostrando sus logs. */
async function ejecutar(type: string, params: Record<string, unknown>) {
	let u = await komodo('execute', type, params);
	const id = (u.id ?? (u._id as { $oid?: string })?.$oid) as string;
	const vistos = new Set<string>();
	for (let i = 0; i < 600; i++) {
		for (const l of (u.logs as { stage?: string; stdout?: string; stderr?: string }[] | undefined) ?? []) {
			const t = tapar(`[${l.stage ?? type}] ${l.stdout ?? ''}${l.stderr ?? ''}`.trim());
			if (!vistos.has(t)) {
				vistos.add(t);
				linea(tenue(t));
			}
		}
		if (u.status === 'Complete')
			return u.success === true
				? u
				: falla(`Komodo ${type} falló (ejecución ${id}); los logs están arriba y en Komodo`);
		await Bun.sleep(2000);
		u = await komodo('read', 'GetUpdate', { id });
	}
	return falla(`Komodo ${type} no terminó en 20 minutos (ejecución ${id}); revísala en Komodo antes de reintentar`);
}

const composeEnKomodo = async () =>
	((await komodo('read', 'GetStack', { stack: STACK })).config as { file_contents?: string })?.file_contents;

// ------------------------------------------------------------------ reko-5 y el registry

/** En reko-5, con su sesión del registry (~/.docker). */
const enReko = (comando: string) => $`ssh ${CONTEXTO} ${comando}`.quiet().nothrow();

/** El digest de una imagen en el registry, o null si no está. */
async function digestDe(imagen: string): Promise<string | null> {
	const r = await enReko(`docker buildx imagetools inspect ${imagen} --format '{{json .Manifest}}'`);
	const d = r.exitCode === 0 ? (JSON.parse(r.stdout.toString()).digest as string) : '';
	return /^sha256:[0-9a-f]{64}$/.test(d) ? d : null;
}

/** El digest de una versión publicada: el de su tag anotado o, si es heredada, el de :<sha12> de su commit. */
const digestPublicado = async (a: Artefacto, p: Publicada) =>
	p.digest ?? (await digestDe(`${REGISTRY}/${a.imagen}:${corto(p.commit)}`));

/** Verifica en reko-5 contra release/cosign.pub: la llave esperada, el digest y el commit (anotación git_sha). */
async function verificar(ref: string, commit: string) {
	const r =
		await $`ssh ${CONTEXTO} ${`docker run --rm -i --user "$(id -u):$(id -g)" -e DOCKER_CONFIG=/docker -v "$HOME/.docker/config.json":/docker/config.json:ro --entrypoint /busybox/sh ${COSIGN} -ec 'cat > /tmp/cosign.pub && cosign verify --key /tmp/cosign.pub ${VERIFICAR} -a git_sha=${commit} ${ref} >/dev/null'`} < ${'release/cosign.pub'}`
			.quiet()
			.nothrow();
	if (r.exitCode !== 0) falla(`La firma de ${ref} no verifica (llave, digest o commit ${corto(commit)})`);
	log.success(`firma verificada ${tenue(ref.replace(`${REGISTRY}/`, ''))}`);
}

/** :beta (y, si se da, :<versión>) apuntan al digest ya verificado, nunca a algo sin firma. */
async function promover(a: Artefacto, digest: string, version?: string) {
	// --prefer-index=false: una copia exacta. Con un solo manifest de origen (se compila sin provenance), buildx si no
	// lo envuelve en un index nuevo, con otro digest y sin firma.
	const tags = [':beta', ...(version ? [`:${version}`] : [])].map((t) => `-t ${REGISTRY}/${a.imagen}${t}`).join(' ');
	const r = await enReko(
		`docker buildx imagetools create --prefer-index=false ${tags} ${REGISTRY}/${a.imagen}@${digest}`,
	);
	if (r.exitCode !== 0) falla(`No pude mover ${a.imagen}:beta`);
	if ((await digestDe(`${REGISTRY}/${a.imagen}:beta`)) !== digest) falla(`${a.imagen}:beta no quedó en ${digest}`);
	log.success(`${a.imagen}:beta${version ? ` y :${version}` : ''} → ${tenue(`${digest.slice(0, 19)}…`)}`);
}

/**
 * Firma en Komodo: el stack de un solo uso agents-firma corre cosign con la llave de las variables de Komodo
 * ([[COSIGN_*]]) y termina. Después se destruye, se vacía su entorno y se borra su .env del disco de reko-5.
 */
async function firmar(refs: string[], sha: string) {
	const usuario = (await enReko('echo "$(id -u):$(id -g) $HOME"')).stdout.toString().trim();
	const [uidgid, home] = usuario.split(' ');
	if (!uidgid || !home) falla('No pude leer el usuario de reko-5');
	const compose = `# Stack de un solo uso: lo arma \`just deploy\` en cada despliegue (scripts/release/deploy.ts) y lo destruye al terminar.
name: ${STACK_FIRMA}
services:
  firma:
    image: ${COSIGN}
    restart: 'no'
    user: '${uidgid}'
    entrypoint: ['/busybox/sh', '-ec']
    command:
      - |
        COSIGN_PRIVATE_KEY="$$(printf '%s' "$$COSIGN_PRIVATE_KEY_B64" | base64 -d)"
        export COSIGN_PRIVATE_KEY
        unset COSIGN_PRIVATE_KEY_B64
${refs.map((r) => `        cosign sign --key env://COSIGN_PRIVATE_KEY ${FIRMAR} -a git_sha=${sha} -y ${r}`).join('\n')}
        echo FIRMA_OK
    environment:
      COSIGN_PRIVATE_KEY_B64: \${COSIGN_PRIVATE_KEY_B64:?}
      COSIGN_PASSWORD: \${COSIGN_PASSWORD:?}
      DOCKER_CONFIG: /docker
    volumes:
      - ${home}/.docker/config.json:/docker/config.json:ro
`;
	try {
		await komodo('write', 'UpdateStack', {
			id: STACK_FIRMA,
			config: {
				file_contents: compose,
				environment: 'COSIGN_PRIVATE_KEY_B64=[[COSIGN_PRIVATE_KEY_B64]]\nCOSIGN_PASSWORD=[[COSIGN_PASSWORD]]',
			},
		});
		await ejecutar('DeployStack', { stack: STACK_FIRMA });
		const contenedor = `${STACK_FIRMA}-firma-1`;
		let estado = '';
		for (let i = 0; i < 120 && !estado.startsWith('exited'); i++) {
			await Bun.sleep(1000);
			estado = (
				await $`docker --context ${CONTEXTO} inspect ${contenedor} --format '{{.State.Status}} {{.State.ExitCode}}'`
					.quiet()
					.nothrow()
			).stdout
				.toString()
				.trim();
		}
		const logs = (await $`docker --context ${CONTEXTO} logs ${contenedor}`.quiet().nothrow()).text();
		linea(tenue(tapar(logs.trim().split('\n').slice(-6).join('\n'))));
		if (estado !== 'exited 0' || !logs.includes('FIRMA_OK'))
			falla(`La firma no terminó bien (${estado || 'sin estado'})`);
		log.success(`${refs.length} ${refs.length === 1 ? 'imagen firmada' : 'imágenes firmadas'}`);
	} finally {
		// Ni el contenedor (su entorno trae la llave) ni el .env del stack se quedan.
		await ejecutar('DestroyStack', { stack: STACK_FIRMA }).catch(() => {});
		await komodo('write', 'UpdateStack', {
			id: STACK_FIRMA,
			config: { environment: '', file_contents: 'services: {}\n' },
		});
		await $`docker --context ${CONTEXTO} exec komodo-periphery-1 rm -f /etc/komodo/stacks/${STACK_FIRMA}/.env`
			.quiet()
			.nothrow();
	}
}

// ------------------------------------------------------------------ producción

type Salud = { ready?: boolean; sha?: string; version?: string } | null;
const salud = async (): Promise<Salud> =>
	(await fetch(`${URL_PROD}/healthz`, { signal: AbortSignal.timeout(5000) })
		.then((r) => r.json())
		.catch(() => null)) as Salud;

/** El compose de `commit` al stack, Deploy, y espera a que /healthz esté listo (y diga `appSha`, si se da). */
async function desplegar(compose: string, appSha: string | null) {
	// Pull-keeper services (`entrypoint: ['true']`) exit on purpose: keep Komodo's ignore_services synced with the compose.
	const ignoreServices = ['sandbox', ...(/^\s{2}pocketbase:\s*$/m.test(compose) ? ['pocketbase'] : [])];
	await komodo('write', 'UpdateStack', {
		id: STACK,
		config: { file_contents: compose, ignore_services: ignoreServices },
	});
	await ejecutar('DeployStack', { stack: STACK });
	const s = girar(`Esperando a que ${URL_PROD}/healthz diga ${appSha ? corto(appSha) : 'ready'}`);
	for (let i = 0; i < 100; i++) {
		const x = await salud();
		if (x?.ready && (!appSha || x.sha === appSha)) {
			s.stop(`${URL_PROD} corre ${negrita(x.version ?? '?')} ${tenue(`(${corto(x.sha ?? '')})`)}`);
			girando = null;
			return;
		}
		await Bun.sleep(3000);
	}
	falla(
		`${URL_PROD}/healthz no llegó a ${appSha ? corto(appSha) : 'ready'} en 5 minutos; revisa los logs del stack en Komodo`,
	);
}

/** Lo que cambiaría en el compose del stack, en unified diff (vacío si es igual o no se pudo leer). */
async function diffCompose(actual: string | undefined, nuevo: string): Promise<string[]> {
	if (actual === undefined || actual === nuevo) return [];
	const dir = join(tmpdir(), `agents-compose-${process.pid}`);
	await $`mkdir -p ${dir}`.quiet();
	await Bun.write(join(dir, 'komodo.yaml'), actual);
	await Bun.write(join(dir, 'nuevo.yaml'), nuevo);
	const d = (await $`diff -u ${join(dir, 'komodo.yaml')} ${join(dir, 'nuevo.yaml')}`.quiet().nothrow()).text();
	rmSync(dir, { recursive: true, force: true });
	return d.split('\n').slice(2).filter(Boolean);
}

const pintarDiff = (d: string[]) =>
	d.map((l) => (l.startsWith('+') ? verde(l) : l.startsWith('-') ? rojo(l) : l.startsWith('@@') ? cian(l) : tenue(l)));

// ------------------------------------------------------------------ git

async function revisarRama(): Promise<string> {
	await $`git fetch -q --tags origin ${RAMA}`.quiet().nothrow();
	const rama = (await $`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.toString().trim();
	if (rama !== RAMA) falla(`El despliegue sale de ${RAMA}; estás en ${rama}`);
	// Puede ir adelante del remoto (el despliegue sube), nunca atrás ni divergente.
	if ((await $`git merge-base --is-ancestor origin/${RAMA} HEAD`.nothrow()).exitCode !== 0)
		falla(`origin/${RAMA} tiene commits que no están aquí: tráelos primero`);
	// Las pruebas corren scripts/ci/e2e.sh de este checkout: tiene que ser el commit, sin cambios encima.
	if ((await $`git status --porcelain`.quiet()).stdout.toString().trim())
		falla('Hay cambios sin commit: commitea o guárdalos antes de desplegar');
	return (await $`git rev-parse HEAD`.quiet()).stdout.toString().trim();
}

const gitTexto = async (...a: string[]) => (await $`git ${a}`.quiet().nothrow()).stdout.toString().trim();

// ------------------------------------------------------------------ lo que hay hoy

type Estado = {
	sha: string;
	asunto: string;
	sinSubir: number;
	prod: Salud;
	analisis: Analisis[];
	/** El digest de :beta de cada artefacto (lo que bajaría un Deploy hoy). */
	beta: Record<Clave, string | null>;
	/** El digest de su última versión publicada. */
	publicado: Record<Clave, string | null>;
	compose: string;
	diff: string[];
	komodoLeido: boolean;
};

async function leerEstado(sha: string, conKomodo: boolean): Promise<Estado> {
	const compose = (await $`git show ${`${sha}:deploy/agents.compose.yaml`}`.quiet()).stdout.toString();
	const [asunto, sinSubir, prod, analisis, actual] = await Promise.all([
		gitTexto('log', '-1', '--format=%s', sha),
		gitTexto('rev-list', '--count', `origin/${RAMA}..${sha}`).then(Number),
		salud(),
		Promise.all(ARTEFACTOS.map((a) => analizar(a, sha))),
		conKomodo ? composeEnKomodo() : Promise.resolve(undefined),
	]);
	const beta = {} as Record<Clave, string | null>;
	const publicado = {} as Record<Clave, string | null>;
	await Promise.all(
		analisis.map(async (x) => {
			const a = x.artefacto;
			[beta[a.clave], publicado[a.clave]] = await Promise.all([
				digestDe(`${REGISTRY}/${a.imagen}:beta`),
				x.publicada ? digestPublicado(a, x.publicada) : Promise.resolve(null),
			]);
		}),
	);
	return {
		sha,
		asunto,
		sinSubir: sinSubir || 0,
		prod,
		analisis,
		beta,
		publicado,
		compose,
		diff: await diffCompose(actual, compose),
		komodoLeido: actual !== undefined,
	};
}

const recorte = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const desde = (p: Publicada | null) => (p ? `${p.tag}${p.heredada ? tenue(' (heredada)') : ''}` : 'ninguna');

function mostrarEstado(e: Estado) {
	linea(
		[
			`aquí    ${negrita(corto(e.sha))} ${recorte(e.asunto, 60)} ${tenue(`(${RAMA}${e.sinSubir ? ` · ${e.sinSubir} sin subir` : ''})`)}`,
			`prod    ${e.prod?.ready ? `${negrita(e.prod.version ?? '?')} ${tenue(`(${corto(e.prod.sha ?? '')})`)}` : ambar('no responde')}`,
		].join('\n'),
	);
	for (const x of e.analisis) {
		const a = x.artefacto;
		if (e.beta[a.clave] && e.publicado[a.clave] && e.beta[a.clave] !== e.publicado[a.clave])
			log.warn(
				`${a.titulo}: :beta no es ${desde(x.publicada)} ${tenue(`(${e.beta[a.clave]!.slice(7, 19)} ≠ ${e.publicado[a.clave]!.slice(7, 19)}; ¿un «volver»?)`)}`,
			);
	}
}

const LISTA = 10;
function listaDeCambios(x: Analisis): string[] {
	const c = x.cambios;
	const ls = [
		...c.rompe.map((s) => `${rojo('!')} ${s}`),
		...c.feat.map((s) => `${verde('+')} ${s}`),
		...c.fix.map((s) => `${ambar('·')} ${s}`),
		...c.otros.map((s) => `${tenue('·')} ${tenue(s)}`),
	];
	return [
		...ls.slice(0, LISTA).map((l) => `  ${recorte(l, 110)}`),
		...(ls.length > LISTA ? [tenue(`  … y ${ls.length - LISTA} más`)] : []),
	];
}

// ------------------------------------------------------------------ elegir versiones

/** La versión nueva de un artefacto, o null si no cambió o se elige no publicarlo. */
async function elegirVersion(x: Analisis): Promise<Version | null> {
	const a = x.artefacto;
	const base: Version = x.publicada?.version ?? { mayor: 0, menor: 0, parche: 0 };
	if (!x.cambio) {
		log.success(`${negrita(a.titulo)} ${tenue(a.detalle)} · sin cambios desde ${desde(x.publicada)}`);
		return null;
	}
	log.info(
		[
			`${negrita(a.titulo)} ${tenue(a.detalle)} · cambió desde ${desde(x.publicada)} ${tenue(x.publicada ? `(${x.publicada.commit.slice(0, 7)})` : '')} · ${resumen(x.cambios)}`,
			...listaDeCambios(x),
		].join('\n'),
	);
	const niveles: Nivel[] = ['patch', 'minor', 'major'];
	const opciones = niveles.map((n) => ({ nivel: n, version: subir(base, n) }));
	const sugerida = opciones.find((o) => o.nivel === x.nivel)!;
	// Sin tag propio (hereda un vX.Y.Z-beta compartido), su primera versión puede ser cualquiera: empieza su propia
	// numeración (la app de v0.0.2 sale como app/v0.0.2 aunque heredara 0.0.10). Desde ahí, siempre hacia arriba.
	const libre = !x.publicada || x.publicada.heredada;
	while (true) {
		const r = salir(
			await select<string>({
				message: `Versión de ${a.titulo} ${tenue(`(publicada: ${texto(base)})`)}`,
				initialValue: sugerida.nivel,
				options: [
					...[sugerida, ...opciones.filter((o) => o !== sugerida)].map((o) => ({
						value: o.nivel,
						label: etiqueta(a, o.version),
						hint: [o === sugerida ? 'sugerida' : '', o.nivel].filter(Boolean).join(' · '),
					})),
					{
						value: 'otra',
						label: 'Otra',
						hint: libre ? 'cualquier X.Y.Z: empieza su propia numeración' : `X.Y.Z mayor que ${texto(base)}`,
					},
					{
						value: 'no',
						label: 'No publicar',
						hint: `se queda en ${texto(base)}; ${x.cambios.rompe.length + x.cambios.feat.length + x.cambios.fix.length + x.cambios.otros.length} commits sin publicar`,
					},
				],
			}),
		);
		if (r === 'no') {
			log.warn(`${a.titulo} se queda en ${texto(base)}: sus cambios no van en este despliegue`);
			return null;
		}
		let v = opciones.find((o) => o.nivel === r)?.version ?? null;
		if (r === 'otra') {
			const t = salir(
				await text({
					message: `Versión de ${a.titulo} (X.Y.Z)`,
					placeholder: texto(sugerida.version),
					validate: (s) => {
						const y = leer((s ?? '').trim());
						if (libre) return y ? undefined : 'una versión X.Y.Z';
						return y && mayorQue(y, base) ? undefined : `una versión X.Y.Z mayor que ${texto(base)}`;
					},
				}),
			);
			v = leer(t.trim());
		}
		if (v && (await existe(etiqueta(a, v)))) {
			log.warn(`${etiqueta(a, v)} ya existe: elige otra`);
			continue;
		}
		return v;
	}
}

async function confirmarProd(resumenTexto: string) {
	const r = salir(
		await text({
			message: `${resumenTexto}. Escribe ${negrita('prod')} para seguir`,
			validate: (v) => (v?.trim() === 'prod' ? undefined : 'escribe «prod», o Esc para salir'),
		}),
	);
	if (r.trim() !== 'prod') falla('No se tocó producción');
}

// ------------------------------------------------------------------ publicar

async function publicar() {
	if (!process.stdin.isTTY || !process.stdout.isTTY)
		falla('just deploy es interactivo. Sin terminal: just deploy plan');
	intro(styleText(['bgCyan', 'black'], ' Agents · despliegue '));
	const s = girar('Revisando wip, producción, el registry y Komodo');
	const sha = await revisarRama();
	acceso = await credenciales();
	const e = await leerEstado(sha, true);
	s.stop('Lo que hay hoy');
	girando = null;
	mostrarEstado(e);

	const elegidas = new Map<Clave, Version>();
	for (const x of e.analisis) {
		const v = await elegirVersion(x);
		if (v) elegidas.set(x.artefacto.clave, v);
	}
	const app = e.analisis.find((x) => x.artefacto.clave === 'app')!;
	const migraciones = elegidas.has('app') && app.publicada ? await migracionesNuevas(app.publicada.commit, sha) : [];

	if (!elegidas.size && !e.diff.length) {
		outro(
			`Nada que desplegar: ningún artefacto lleva versión nueva y el compose de ${STACK} ya es el de ${corto(sha)}`,
		);
		process.exit(0);
	}
	if (e.diff.length) log.info([`El compose del stack ${STACK} cambia:`, ...pintarDiff(e.diff)].join('\n'));

	const filas = e.analisis.map((x) => {
		const a = x.artefacto;
		const v = elegidas.get(a.clave);
		const antes = x.publicada ? texto(x.publicada.version) : '—';
		return `${ancho(a.titulo, 13)}${v ? `${antes} → ${negrita(texto(v))}` : tenue(`${antes} (se queda)`)}`;
	});
	note(
		[
			...filas,
			'',
			`${ancho('compose', 13)}${e.diff.length ? ambar('cambia') : tenue('igual')}`,
			`${ancho('migraciones', 13)}${
				migraciones.length
					? `${ambar(`${migraciones.length} nuevas`)} ${tenue(`${migraciones[0]!.slice(0, 3)}…${migraciones.at(-1)!.slice(0, 3)}: corren al arrancar y no se deshacen al volver`)}`
					: tenue('ninguna')
			}`,
			...(elegidas.has('sandbox')
				? ['', tenue('Las computadoras siguen en su imagen hasta que su dueño las actualiza.')]
				: []),
		].join('\n'),
		`${corto(sha)} a producción`,
	);
	await confirmarProd(`Llevar ${negrita(corto(sha))} a ${URL_PROD}`);

	const nuevos = ARTEFACTOS.filter((a) => elegidas.has(a.clave));
	pasos = 5 + (nuevos.length ? 3 : 0);

	paso('Revisiones rápidas en esta Mac');
	for (const args of ['sanitize history', 'format check', 'lint', 'check'])
		if (!(await enVivo(`just ${args}`, `just ${args}`))) falla(`just ${args} falló`);

	const digests = new Map<Clave, string>();
	if (nuevos.length) {
		paso(`Compilando en ${CONTEXTO}: ${nuevos.map((a) => `${a.imagen} ${texto(elegidas.get(a.clave)!)}`).join(', ')}`);
		const t = taskLog({
			title: `git archive ${corto(sha)} → buildx en ${CONTEXTO} → Zot :${corto(sha)}`,
			limit: 12,
			retainLog: true,
		});
		const resultados = await Promise.all(
			nuevos.map(async (a) => {
				const g = t.group(a.imagen);
				const version = texto(elegidas.get(a.clave)!);
				const meta = join(tmpdir(), `agents-${a.imagen}-${corto(sha)}.json`);
				const arbol = a.arbol ? `${sha}:${a.arbol}` : sha;
				const args = [
					'--platform linux/amd64 --provenance=false --sbom=false',
					`--label ${q(`org.opencontainers.image.revision=${sha}`)}`,
					`--label ${q(`org.opencontainers.image.version=${version}`)}`,
					// La app dice en /healthz qué versión y commit corre.
					...(a.clave === 'app'
						? [`--build-arg ${q(`AGENTS_RELEASE_VERSION=${version}`)}`, `--build-arg ${q(`AGENTS_RELEASE_SHA=${sha}`)}`]
						: []),
					`-f Dockerfile -t ${q(`${REGISTRY}/${a.imagen}:${corto(sha)}`)} --push --metadata-file ${q(meta)} --progress plain -`,
				].join(' ');
				const codigo = await correr(
					`git archive --format=tar ${q(arbol)} | docker --context ${CONTEXTO} buildx build ${args}`,
					(l) => g.message(l),
				);
				if (codigo !== 0) {
					g.error(`${a.imagen}: no compiló`);
					return false;
				}
				const d = JSON.parse(readFileSync(meta, 'utf8'))['containerimage.digest'] as string;
				rmSync(meta, { force: true });
				if (!/^sha256:[0-9a-f]{64}$/.test(d)) {
					g.error(`${a.imagen}: digest raro (${d})`);
					return false;
				}
				digests.set(a.clave, d);
				g.success(`${a.imagen}:${corto(sha)} → ${d.slice(0, 19)}…`);
				return true;
			}),
		);
		if (resultados.includes(false)) {
			t.error('No compiló todo', { showLog: true });
			falla('La compilación falló: nada se publicó (sólo quedan imágenes :<sha12> sin firma en Zot)');
		}
		t.success(nuevos.map((a) => `${a.imagen} ${verde('✓')}`).join('  '));
	}

	// Lo que correría producción: lo recién compilado o, para lo que no lleva versión, lo que ya está en :beta.
	const ref = (a: Artefacto) =>
		digests.has(a.clave)
			? `${REGISTRY}/${a.imagen}:${corto(sha)}`
			: `${REGISTRY}/${a.imagen}@${e.beta[a.clave] ?? falla(`No hay ${a.imagen}:beta en el registry`)}`;
	paso(`Pruebas en ${CONTEXTO}: el servidor contra PostgreSQL, la imagen de la app y los E2E`);
	const appA = ARTEFACTOS.find((a) => a.clave === 'app')!;
	const sbxA = ARTEFACTOS.find((a) => a.clave === 'sandbox')!;
	const ok = await enVivo('scripts/ci/e2e.sh', 'bash scripts/ci/e2e.sh', {
		DOCKER_CONTEXT: CONTEXTO,
		AGENTS_CI_ID: `agents-release-${corto(sha)}`,
		AGENTS_CI_SHA: sha,
		AGENTS_CI_APP_IMAGE: ref(appA),
		AGENTS_CI_SANDBOX_IMAGE: ref(sbxA),
		AGENTS_CI_BRIDGE: BRIDGE_PRUEBAS,
		AGENTS_CI_DB_TESTS: '1',
	});
	if (!ok) falla(`Las pruebas en ${CONTEXTO} fallaron: no se firma ni se despliega ${corto(sha)}`);

	paso(`Subiendo ${RAMA}`);
	if ((await gitTexto('rev-parse', `origin/${RAMA}`)) === sha) log.success(`${RAMA} ya estaba en ${corto(sha)}`);
	else if ((await $`git push -q origin ${`${sha}:refs/heads/${RAMA}`}`.quiet().nothrow()).exitCode !== 0)
		falla(`No pude subir ${RAMA}`);
	else log.success(`${RAMA} → ${corto(sha)}`);

	if (nuevos.length) {
		const refs = nuevos.map((a) => `${REGISTRY}/${a.imagen}@${digests.get(a.clave)}`);
		paso('Firmando en Komodo (stack agents-firma)');
		await firmar(refs, sha);
		paso('Verificando y moviendo :beta');
		for (const r of refs) await verificar(r, sha);
		for (const a of nuevos) await promover(a, digests.get(a.clave)!, texto(elegidas.get(a.clave)!));
	}

	paso(`Komodo: el compose de ${corto(sha)} al stack ${STACK} y Deploy`);
	await desplegar(e.compose, digests.has('app') ? sha : (e.prod?.sha ?? null));

	paso('Tags');
	const tags: string[] = [];
	for (const a of nuevos) {
		const x = e.analisis.find((y) => y.artefacto.clave === a.clave)!;
		const v = elegidas.get(a.clave)!;
		const tag = etiqueta(a, v);
		await $`git tag -a ${tag} ${sha} -m ${notas(a, v, digests.get(a.clave)!, sha, x.cambios)}`.quiet();
		tags.push(tag);
	}
	if (!tags.length) log.success('sin versiones nuevas: no hay tags que crear');
	else if ((await $`git push -q origin ${tags.map((t) => `refs/tags/${t}`)}`.quiet().nothrow()).exitCode !== 0)
		falla(`Desplegado, pero no pude subir ${tags.join(', ')}: git push origin ${tags.join(' ')}`);
	else log.success(tags.map(negrita).join('  '));

	outro(
		`${verde('✓')} En producción: ${e.analisis
			.map(
				(x) =>
					`${x.artefacto.titulo.toLowerCase()} ${texto(elegidas.get(x.artefacto.clave) ?? x.publicada?.version ?? { mayor: 0, menor: 0, parche: 0 })}`,
			)
			.join(' · ')}`,
	);
}

// ------------------------------------------------------------------ plan

async function plan() {
	intro(styleText(['bgCyan', 'black'], ' Agents · plan de despliegue ') + tenue('  sólo lee'));
	const s = girar('Revisando wip, producción, el registry y Komodo');
	// Sólo lee: desde donde estés, sin exigir wip limpio (eso lo revisa `just deploy`).
	await $`git fetch -q --tags origin ${RAMA}`.quiet().nothrow();
	const head = await gitTexto('rev-parse', 'HEAD');
	acceso = await credenciales(true);
	const conKomodo = !!acceso.llave;
	if (!conKomodo) acceso = null;
	const e = await leerEstado(head, conKomodo);
	s.stop('Lo que hay hoy');
	girando = null;
	mostrarEstado(e);
	for (const x of e.analisis) {
		const a = x.artefacto;
		if (!x.cambio) log.success(`${negrita(a.titulo)} ${tenue(a.detalle)} · sin cambios desde ${desde(x.publicada)}`);
		else
			log.info(
				[
					`${negrita(a.titulo)} ${tenue(a.detalle)} · cambió desde ${desde(x.publicada)} · sugerida ${negrita(etiqueta(a, x.sugerida))} ${tenue(`(${x.nivel})`)}`,
					...listaDeCambios(x),
				].join('\n'),
			);
	}
	const app = e.analisis.find((x) => x.artefacto.clave === 'app')!;
	if (app.cambio && app.publicada) {
		const m = await migracionesNuevas(app.publicada.commit, head);
		if (m.length)
			log.warn(
				[
					`${m.length} migraciones nuevas: corren al arrancar y no se deshacen al volver`,
					...m.map((f) => `  ${f}`),
				].join('\n'),
			);
	}
	if (!e.komodoLeido) log.warn('No pude leer el compose del stack en Komodo (sin credenciales): sin su diff');
	else if (e.diff.length) log.info([`El compose del stack ${STACK} cambia:`, ...pintarDiff(e.diff)].join('\n'));
	else log.success(`El compose del stack ${STACK} ya es el de ${corto(head)}`);
	outro(tenue('Para desplegar: just deploy'));
}

// ------------------------------------------------------------------ volver

async function volver() {
	if (!process.stdin.isTTY || !process.stdout.isTTY) falla('just deploy volver es interactivo');
	intro(styleText(['bgYellow', 'black'], ' Agents · volver a una versión '));
	const s = girar('Leyendo las versiones publicadas, :beta y producción');
	acceso = await credenciales();
	const [prod, todas, beta] = await Promise.all([
		salud(),
		Promise.all(ARTEFACTOS.map((a) => versiones(a))),
		Promise.all(ARTEFACTOS.map((a) => digestDe(`${REGISTRY}/${a.imagen}:beta`))),
	]);
	s.stop('Lo que hay hoy');
	girando = null;
	linea(
		`prod    ${prod?.ready ? `${negrita(prod.version ?? '?')} ${tenue(`(${corto(prod.sha ?? '')})`)}` : ambar('no responde')}`,
	);

	const elegidas = new Map<Clave, { p: Publicada; digest: string }>();
	for (const [i, a] of ARTEFACTOS.entries()) {
		const lista = todas[i]!.slice(0, 12);
		const digests = await Promise.all(lista.map((p) => digestPublicado(a, p)));
		const actual = lista.findIndex((_, j) => digests[j] && digests[j] === beta[i]);
		const r = salir(
			await select<number>({
				message: `${a.titulo} ${tenue(a.detalle)}`,
				initialValue: -1,
				maxItems: 8,
				options: [
					{ value: -1, label: 'Dejar como está', hint: actual >= 0 ? `:beta es ${lista[actual]!.tag}` : ':beta' },
					...lista.map((p, j) => ({
						value: j,
						label: p.tag,
						hint: [
							j === actual ? 'en :beta' : '',
							p.heredada ? 'heredada' : '',
							corto(p.commit),
							digests[j] ? '' : 'no está en el registry',
						]
							.filter(Boolean)
							.join(' · '),
					})),
				],
			}),
		);
		if (r === -1 || r === actual) continue;
		if (!digests[r]) falla(`${lista[r]!.tag}: su imagen no está en el registry`);
		elegidas.set(a.clave, { p: lista[r]!, digest: digests[r]! });
	}
	if (!elegidas.size) {
		outro('Nada cambia');
		process.exit(0);
	}
	const app = elegidas.get('app');
	// El compose del commit de la app que va a correr (el que ya corre, si la app no cambia).
	const commitCompose = app?.p.commit ?? prod?.sha ?? (await gitTexto('rev-parse', 'HEAD'));
	const compose = (
		await $`git show ${`${commitCompose}:deploy/agents.compose.yaml`}`.quiet().nothrow()
	).stdout.toString();
	if (!compose) falla(`No encuentro deploy/agents.compose.yaml en ${corto(commitCompose)}`);
	note(
		[
			...[...elegidas].map(
				([c, x]) => `${ancho(ARTEFACTOS.find((a) => a.clave === c)!.titulo, 13)}→ ${negrita(x.p.tag)}`,
			),
			'',
			tenue(`compose de ${corto(commitCompose)}; las migraciones ya aplicadas se quedan`),
		].join('\n'),
		'Volver',
	);
	await confirmarProd(`Volver ${[...elegidas.values()].map((x) => x.p.tag).join(', ')} en ${URL_PROD}`);
	pasos = 2;
	paso('Verificando y moviendo :beta');
	for (const [c, x] of elegidas) {
		const a = ARTEFACTOS.find((y) => y.clave === c)!;
		await verificar(`${REGISTRY}/${a.imagen}@${x.digest}`, x.p.commit);
		await promover(a, x.digest);
	}
	paso(`Komodo: el compose de ${corto(commitCompose)} al stack ${STACK} y Deploy`);
	await desplegar(compose, app?.p.commit ?? prod?.sha ?? null);
	outro(`${verde('✓')} ${[...elegidas.values()].map((x) => x.p.tag).join(' · ')}`);
}

// ------------------------------------------------------------------ main

// Un despliegue a la vez (el bridge de las pruebas y el stack de firma son únicos).
const [modo, ...resto] = process.argv.slice(2);
if (modo === 'plan' || resto.length) {
	if (resto.length) falla(`Uso: just deploy [plan | volver]; sobra «${resto.join(' ')}»`);
	await plan();
} else {
	const candado = join(
		(await $`git rev-parse --git-common-dir`.quiet()).stdout.toString().trim(),
		'agents-release.lock',
	);
	try {
		closeSync(openSync(candado, 'wx', 0o600));
	} catch {
		falla(`Ya hay un despliegue corriendo (${candado}); si no es así, bórralo`);
	}
	// También cuando falla() sale con process.exit (que no pasa por un finally).
	process.on('exit', () => rmSync(candado, { force: true }));
	if (!modo) await publicar();
	else if (modo === 'volver') await volver();
	else falla(`Uso: just deploy [plan | volver]; «${modo}» no es ninguno`);
}
