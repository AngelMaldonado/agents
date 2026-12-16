// Las versiones de lo que `just deploy` publica: tres imágenes, cada una con su propia versión (angel, 11-dic-2026).
//
//   app       agents-app      el servidor, la web y WhatsApp   tags app/vX.Y.Z
//   sandbox   agents-sandbox  la computadora de cada agente     tags sandbox/vX.Y.Z
//   proxy     agents-proxy    el proxy de salida de las keys    tags proxy/vX.Y.Z
//
// Un artefacto pide versión nueva sólo si cambió lo que entra a su imagen (sus `rutas`, sin pruebas) desde el commit
// de su última versión. La versión se elige a mano; la sugerida sale de los commits convencionales de esas rutas.
// El tag anotado guarda el digest publicado y el commit del que salió: con eso se vuelve atrás y se verifica la firma.
//
// Antes de esto las tres compartían un tag vX.Y.Z-beta (hasta v0.0.10-beta): un artefacto sin tag propio hereda el
// último de ésos (su versión sin -beta, su commit, y la imagen :<sha12> de ese commit).
import { $ } from 'bun';

export type Version = { mayor: number; menor: number; parche: number };
export type Nivel = 'patch' | 'minor' | 'major';

export const ARTEFACTOS = [
	{
		clave: 'app',
		imagen: 'agents-app',
		titulo: 'App',
		detalle: 'servidor, web y WhatsApp',
		// El contexto de build es todo el repo; esto es lo que copia su Dockerfile (y .dockerignore).
		arbol: '',
		rutas: [
			'Dockerfile',
			'.dockerignore',
			'package.json',
			'bun.lock',
			'server',
			'web',
			'shared',
			'whatsapp',
			'sandbox/harness.ts',
		],
	},
	{
		clave: 'sandbox',
		imagen: 'agents-sandbox',
		titulo: 'Computadora',
		detalle: 'la imagen de la computadora de cada agente',
		arbol: 'sandbox',
		rutas: ['sandbox'],
	},
	{
		clave: 'proxy',
		imagen: 'agents-proxy',
		titulo: 'Proxy',
		detalle: 'el proxy de salida de las keys',
		arbol: 'proxy',
		rutas: ['proxy'],
	},
	{
		clave: 'pocketbase',
		imagen: 'agents-pocketbase',
		titulo: 'PocketBase',
		detalle: 'la imagen aislada de PocketBase por agente',
		arbol: 'pocketbase',
		rutas: ['pocketbase'],
	},
] as const;
export type Artefacto = (typeof ARTEFACTOS)[number];
export type Clave = Artefacto['clave'];

/** Lo que no entra a ninguna imagen aunque viva en sus carpetas: las pruebas. */
const SIN_PRUEBAS = [
	':(exclude,glob)**/*.test.ts',
	':(exclude,glob)**/*.test.tsx',
	':(exclude,glob)**/*_test.py',
	':(exclude)web/tests',
];
export const rutasDe = (a: Artefacto) => [...a.rutas, ...SIN_PRUEBAS];

// ------------------------------------------------------------------ semver

export const texto = (v: Version) => `${v.mayor}.${v.menor}.${v.parche}`;
export const etiqueta = (a: Pick<Artefacto, 'clave'>, v: Version) => `${a.clave}/v${texto(v)}`;

export function leer(t: string): Version | null {
	const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(t.trim());
	return m ? { mayor: Number(m[1]), menor: Number(m[2]), parche: Number(m[3]) } : null;
}

export const comparar = (a: Version, b: Version) => a.mayor - b.mayor || a.menor - b.menor || a.parche - b.parche;
export const mayorQue = (a: Version, b: Version) => comparar(a, b) > 0;

export function subir(v: Version, nivel: Nivel): Version {
	if (nivel === 'major') return { mayor: v.mayor + 1, menor: 0, parche: 0 };
	if (nivel === 'minor') return { mayor: v.mayor, menor: v.menor + 1, parche: 0 };
	return { mayor: v.mayor, menor: v.menor, parche: v.parche + 1 };
}

// ------------------------------------------------------------------ commits

export type Cambios = { rompe: string[]; feat: string[]; fix: string[]; otros: string[] };

/** Los asuntos de los commits, por tipo convencional (`feat:`, `fix(web):`, `feat!:` o BREAKING CHANGE). */
export function clasificar(registros: { asunto: string; cuerpo: string }[]): Cambios {
	const c: Cambios = { rompe: [], feat: [], fix: [], otros: [] };
	for (const { asunto, cuerpo } of registros) {
		if (!asunto) continue;
		const m = /^(\w+)(\([^)]*\))?(!)?:\s*(.+)$/.exec(asunto);
		if (m?.[3] || /^BREAKING[ -]CHANGE:/m.test(cuerpo)) c.rompe.push(asunto);
		else if (m?.[1] === 'feat') c.feat.push(asunto);
		else if (m?.[1] === 'fix' || m?.[1] === 'perf') c.fix.push(asunto);
		else c.otros.push(asunto);
	}
	return c;
}

/**
 * El nivel que sugieren los cambios de un artefacto que cambió. Mientras sea 0.x, lo que rompe sube la menor y todo
 * lo demás el parche; desde 1.0, semver estricto. Sin feat ni fix también es parche: su imagen cambió igual.
 */
export function nivelSugerido(desde: Version, c: Cambios): Nivel {
	if (desde.mayor === 0) return c.rompe.length ? 'minor' : 'patch';
	return c.rompe.length ? 'major' : c.feat.length ? 'minor' : 'patch';
}

/** «3 feat, 2 fix, 1 otro», para decir de dónde sale la sugerencia. */
export const resumen = (c: Cambios) =>
	[
		c.rompe.length && `${c.rompe.length} rompe`,
		c.feat.length && `${c.feat.length} feat`,
		c.fix.length && `${c.fix.length} fix`,
		c.otros.length && `${c.otros.length} ${c.otros.length === 1 ? 'otro' : 'otros'}`,
	]
		.filter(Boolean)
		.join(', ') || 'sin commits';

// ------------------------------------------------------------------ el tag anotado

/** El mensaje del tag: con qué digest y de qué commit salió, y lo que trae. */
export function notas(a: Artefacto, v: Version, digest: string, commit: string, c: Cambios): string {
	const bloque = (titulo: string, xs: string[]) => (xs.length ? ['', `${titulo}:`, ...xs.map((x) => `- ${x}`)] : []);
	return [
		`${a.imagen} ${texto(v)}`,
		'',
		`digest: ${digest}`,
		`commit: ${commit}`,
		...bloque('Rompe', c.rompe),
		...bloque('Nuevo', c.feat),
		...bloque('Corregido', c.fix),
		...bloque('Otros', c.otros),
	].join('\n');
}

/** El digest y el commit que guarda un tag anotado (null en uno sin ellos). */
export function leerNotas(t: string): { digest: string; commit: string } | null {
	const digest = /^digest: (sha256:[0-9a-f]{64})$/m.exec(t)?.[1];
	const commit = /^commit: ([0-9a-f]{40})$/m.exec(t)?.[1];
	return digest && commit ? { digest, commit } : null;
}

// ------------------------------------------------------------------ git

const git = async (...a: string[]) => {
	const r = await $`git ${a}`.quiet().nothrow();
	return r.exitCode === 0 ? r.stdout.toString().trim() : '';
};

export type Publicada = {
	version: Version;
	tag: string;
	/** El commit del que salió su imagen. */
	commit: string;
	/** El digest publicado (del tag anotado); null en una heredada, que se busca en el registry por :<sha12>. */
	digest: string | null;
	/** Viene de un tag vX.Y.Z-beta compartido, de antes de las versiones por artefacto. */
	heredada: boolean;
};

const BETA = /^v(\d+\.\d+\.\d+)-beta$/;

/** Sus versiones publicadas, de la más nueva a la más vieja; las heredadas (vX.Y.Z-beta) van después de las propias. */
export async function versiones(a: Artefacto): Promise<Publicada[]> {
	const propias: Publicada[] = [];
	for (const linea of (await git('tag', '--list', `${a.clave}/v*`, '--format=%(refname:short)')).split('\n')) {
		const v = leer(linea.slice(a.clave.length + 1));
		if (!v) continue;
		const n = leerNotas(await git('tag', '--list', linea, '--format=%(contents)'));
		const commit = n?.commit ?? (await git('rev-list', '-n', '1', linea));
		if (commit) propias.push({ version: v, tag: linea, commit, digest: n?.digest ?? null, heredada: false });
	}
	const heredadas: Publicada[] = [];
	if (a.clave !== 'pocketbase') {
		for (const linea of (await git('tag', '--list', 'v*-beta')).split('\n')) {
			const m = BETA.exec(linea);
			const v = m && leer(m[1]!);
			const commit = v && (await git('rev-list', '-n', '1', linea));
			if (v && commit) heredadas.push({ version: v, tag: linea, commit, digest: null, heredada: true });
		}
	}
	const orden = (x: Publicada, y: Publicada) => comparar(y.version, x.version);
	return [...propias.sort(orden), ...heredadas.sort(orden)];
}

/** Si cambió lo que entra a su imagen entre esos dos commits. */
export async function cambio(a: Artefacto, desde: string, hasta: string): Promise<boolean> {
	const r = await $`git diff --quiet ${desde} ${hasta} -- ${rutasDe(a)}`.quiet().nothrow();
	return r.exitCode === 1;
}

/** Los commits que tocan su imagen entre esos dos commits (sin merges), por tipo. */
export async function cambiosDe(a: Artefacto, desde: string, hasta: string): Promise<Cambios> {
	const crudo = await git('log', '--no-merges', '--format=%s%x1f%b%x1e', `${desde}..${hasta}`, '--', ...rutasDe(a));
	return clasificar(
		crudo
			.split('\x1e')
			.map((r) => r.trim().split('\x1f'))
			.map(([asunto = '', cuerpo = '']) => ({ asunto: asunto.trim(), cuerpo })),
	);
}

export type Analisis = {
	artefacto: Artefacto;
	/** Su última versión (la más alta), o null si nunca se publicó. */
	publicada: Publicada | null;
	cambio: boolean;
	cambios: Cambios;
	sugerida: Version;
	nivel: Nivel;
};

/** Qué pasó con un artefacto desde su última versión hasta `sha`. */
export async function analizar(a: Artefacto, sha: string): Promise<Analisis> {
	const publicada = (await versiones(a))[0] ?? null;
	const base = publicada?.version ?? { mayor: 0, menor: 0, parche: 0 };
	if (!publicada) {
		const cambios = await cambiosDe(a, (await git('rev-list', '--max-parents=0', sha)).split('\n')[0]!, sha);
		return { artefacto: a, publicada, cambio: true, cambios, sugerida: subir(base, 'patch'), nivel: 'patch' };
	}
	const [hay, cambios] = await Promise.all([cambio(a, publicada.commit, sha), cambiosDe(a, publicada.commit, sha)]);
	const nivel = nivelSugerido(base, cambios);
	return { artefacto: a, publicada, cambio: hay, cambios, sugerida: subir(base, nivel), nivel };
}

/** Las migraciones nuevas entre dos commits: corren solas al arrancar la app y no se deshacen al volver atrás. */
export async function migracionesNuevas(desde: string, hasta: string): Promise<string[]> {
	const r = await git('diff', '--name-only', '--diff-filter=A', desde, hasta, '--', 'server/migrations');
	return r
		.split('\n')
		.filter(Boolean)
		.map((f) => f.replace('server/migrations/', ''));
}

/** Si ya existe ese tag. */
export const existe = async (tag: string) =>
	(await $`git rev-parse -q --verify ${`refs/tags/${tag}`}`.quiet().nothrow()).exitCode === 0;
