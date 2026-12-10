import { expect, test } from 'bun:test';
import { validateContract, validateSchedules, INIT_STEPS } from './design-format';
test('contract validates without silently truncating the prompt', () => {
	expect(validateContract({ name: ' Compras ', prompt: '# Objetivo\nComparar fuentes.' })).toEqual({
		name: 'Compras',
		prompt: '# Objetivo\nComparar fuentes.',
	});
	expect(() => validateContract({ name: 'x'.repeat(41), prompt: 'a' })).toThrow();
	// No length limit: a long contract is kept whole (the panel only warns).
	expect(validateContract({ name: 'a', prompt: 'x'.repeat(16001) }).prompt).toHaveLength(16001);
	expect(() => validateContract({ name: 'a', prompt: '  ' })).toThrow('necesita un prompt');
});
test('initialization ends with readiness, not with merely opening Chrome', () => {
	expect(INIT_STEPS.map((s) => s.id)).toEqual(['contract', 'computer', 'workspace', 'tools', 'browser', 'ready']);
});
test('schedules: null keeps the current ones; proposals are checked cron by cron', () => {
	expect(validateSchedules(null)).toBeNull();
	expect(validateSchedules([])).toEqual([]);
	expect(
		validateSchedules([
			{ cron: ' 0  9 * * 1-5 ', message: ' Revisa precios ' },
			{ cron: '*/30 8-18 * * *', message: 'Vigila la cola' },
		]),
	).toEqual([
		{ cron: '0 9 * * 1-5', message: 'Revisa precios' },
		{ cron: '*/30 8-18 * * *', message: 'Vigila la cola' },
	]);
	expect(() => validateSchedules([{ cron: '0 9 * *', message: 'x' }])).toThrow('5 campos');
	expect(() => validateSchedules([{ cron: '0 25 * * *', message: 'x' }])).toThrow('inválido');
	expect(() => validateSchedules([{ cron: '0 9 * * MON', message: 'x' }])).toThrow('inválido');
	expect(() => validateSchedules([{ cron: '* * * * *', message: 'x' }])).toThrow('15 minutos');
	expect(() => validateSchedules([{ cron: '*/5 * * * *', message: 'x' }])).toThrow('15 minutos');
	expect(() => validateSchedules([{ cron: '0 9 * * *', message: ' ' }])).toThrow('mensaje');
	expect(() =>
		validateSchedules([
			{ cron: '0 9 * * *', message: 'a' },
			{ cron: '0 9 * * *', message: 'a' },
		]),
	).toThrow('repetido');
	expect(() =>
		validateSchedules(Array.from({ length: 11 }, (_, i) => ({ cron: `${i} 9 * * *`, message: 'a' }))),
	).toThrow('10');
});
