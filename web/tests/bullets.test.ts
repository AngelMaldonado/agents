import { expect, test } from 'bun:test';
import { bulletsToMarkdown } from '../src/lib/bullets';

test('«•» lines become a markdown list; code blocks stay as they are', () => {
	expect(bulletsToMarkdown('opciones:\n\n• Viva: $1,053\n• Volaris: $1,253\n\nfin')).toBe(
		'opciones:\n\n- Viva: $1,053\n- Volaris: $1,253\n\nfin',
	);
	expect(bulletsToMarkdown('```\n• no\n```\n  · sí')).toBe('```\n• no\n```\n  - sí');
	expect(bulletsToMarkdown('precio · 2 adultos')).toBe('precio · 2 adultos');
});
