import { describe, expect, test } from 'bun:test';
import { ARTEFACTOS, clasificar, leer, leerNotas, nivelSugerido, notas, subir, texto } from './versions';

const c = (...asuntos: string[]) => clasificar(asuntos.map((asunto) => ({ asunto, cuerpo: '' })));

describe('versiones por artefacto', () => {
	test('el bump sugerido: 0.x sube el parche salvo lo que rompe; desde 1.0, semver', () => {
		const cero = leer('0.0.10')!;
		expect(nivelSugerido(cero, c('chore: algo'))).toBe('patch');
		expect(nivelSugerido(cero, c('feat(web): nuevo'))).toBe('patch');
		expect(nivelSugerido(cero, c('feat!: rompe'))).toBe('minor');
		const uno = leer('v1.2.3')!;
		expect(nivelSugerido(uno, c('fix: x'))).toBe('patch');
		expect(nivelSugerido(uno, c('fix: x', 'feat: y'))).toBe('minor');
		expect(nivelSugerido(uno, clasificar([{ asunto: 'refactor: z', cuerpo: 'BREAKING CHANGE: adiós' }]))).toBe('major');
		expect(texto(subir(cero, 'minor'))).toBe('0.1.0');
	});

	test('el tag anotado guarda el digest y el commit, y se leen de vuelta', () => {
		const sandbox = ARTEFACTOS.find((a) => a.clave === 'sandbox')!;
		const digest = `sha256:${'a'.repeat(64)}`;
		const commit = 'b'.repeat(40);
		const t = notas(sandbox, leer('0.0.11')!, digest, commit, c('feat: remember', 'fix: túnel', 'chore: x'));
		expect(t.split('\n')[0]).toBe('agents-sandbox 0.0.11');
		expect(t).toContain('Nuevo:\n- feat: remember');
		expect(leerNotas(t)).toEqual({ digest, commit });
		expect(leerNotas('agents 0.0.10-beta')).toBeNull();
	});
});
