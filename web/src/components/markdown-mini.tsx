// A small markdown editor (CodeMirror, as the brain's RoleEditor, without line numbers): grows with its
// text between a few lines and a cap, for short prompts such as a schedule's message.
// «/» at a line's start or after a space opens the agent's commands (its skills, as in the chat):
// ↑↓ to move, Enter or Tab to insert, Esc to close. Vim (off by default, remembered per browser) is the
// RoleEditor's extension, loaded only when turned on.
import { useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { useTheme } from '@/lib/theme';

/** One entry of the «/» menu: what it shows and the text it leaves in place of «/query». */
export type SlashItem = { id: string; label: string; description?: string; insert: string };

type VimModule = typeof import('@replit/codemirror-vim');

const VIM_KEY = 'agents.markdown-mini.vim';
const savedVim = () => {
	try {
		return localStorage.getItem(VIM_KEY) === '1';
	} catch {
		return false;
	}
};

/**
 * For the onEscapeKeyDown of a dialog around the editor: Esc closes its «/» menu or leaves Vim's insert
 * mode, not the dialog (Radix hears Escape on the document before CodeMirror does).
 */
export function keepOpenForMiniEditor(event: KeyboardEvent) {
	const target = event.target as Element | null;
	if (target?.closest?.('.markdown-mini[data-vim="true"] .cm-editor, .markdown-mini[data-menu="true"] .cm-editor'))
		event.preventDefault();
}

const theme = {
	'&': {
		backgroundColor: 'transparent',
		color: 'var(--foreground)',
		fontSize: 'var(--text-sm)',
	},
	'.cm-scroller': { fontFamily: 'var(--font-sans)', lineHeight: '1.6', overflow: 'auto' },
	'.cm-content': { padding: '.5rem .75rem', minHeight: '6rem', caretColor: 'var(--primary)' },
	'.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--primary)' },
	'&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
		backgroundColor: 'color-mix(in srgb, var(--primary) 25%, transparent)',
	},
	'.cm-placeholder': { color: 'var(--muted-foreground)' },
	'.cm-vimCursorLayer .cm-fat-cursor': { backgroundColor: 'var(--primary)', opacity: '.55' },
	'.cm-panels': { backgroundColor: 'var(--muted)', color: 'var(--foreground)', borderColor: 'var(--border)' },
	'&.cm-focused': { outline: 'none' },
};

type Menu = { from: number; to: number; items: SlashItem[]; index: number; top: number; left: number };

/** What Vim's :w, :wq, :x, :q and :q! do in one editor (its dialog's save and close). */
type ExHandlers = { save?: () => void; close?: () => void; dirty?: boolean };
// Vim's Ex commands are global to the package: each one finds its editor's handlers here.
const exHandlers = new WeakMap<EditorView, { current: ExHandlers }>();
let exDefined = false;
function defineExCommands(m: VimModule) {
	if (exDefined) return;
	exDefined = true;
	type Cm = Parameters<Parameters<VimModule['Vim']['defineEx']>[2]>[0];
	const of = (cm: Cm) => exHandlers.get((cm as unknown as { cm6: EditorView }).cm6)?.current;
	const say = (cm: Cm, text: string) => {
		const note = document.createElement('span');
		note.className = 'cm-vim-message';
		note.textContent = text;
		(cm as unknown as { openNotification?: (n: Node, o: object) => void }).openNotification?.(note, {
			bottom: true,
			duration: 4000,
		});
	};
	const save = (cm: Cm) => {
		const h = of(cm);
		if (h?.save) h.save();
		else say(cm, 'Aquí no hay nada que guardar');
	};
	// Saving closes the dialog when it succeeds (as its button), so :w, :wq and :x save the same way.
	m.Vim.defineEx('write', 'w', save);
	m.Vim.defineEx('wq', 'wq', save);
	m.Vim.defineEx('xit', 'x', save);
	m.Vim.defineEx('quit', 'q', (cm, params) => {
		const h = of(cm);
		if (!h?.close) return say(cm, 'Aquí no hay nada que cerrar');
		if (params.argString?.trim() === '!' || !h.dirty) h.close();
		else say(cm, 'Hay cambios sin guardar; usa :q! o :wq');
	});
}

export function MarkdownMini({
	value,
	onChange,
	label,
	placeholder,
	disabled,
	maxLength,
	commands = [],
	onSave,
	onClose,
	dirty,
}: {
	value: string;
	onChange: (value: string) => void;
	label: string;
	placeholder?: string;
	disabled?: boolean;
	maxLength?: number;
	/** What «/» offers; none, no menu. */
	commands?: SlashItem[];
	/** Vim's :w, :wq and :x. */
	onSave?: () => void;
	/** Vim's :q (only when not `dirty`) and :q!. */
	onClose?: () => void;
	dirty?: boolean;
}) {
	const { mode } = useTheme();
	const box = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView | null>(null);
	const [menu, setMenu] = useState<Menu | null>(null);
	const [vimOn, setVimOn] = useState(savedVim);
	const [vimModule, setVimModule] = useState<VimModule | null>(null);
	// The editor's handlers are built once: they read the latest menu and commands from refs.
	const menuRef = useRef(menu),
		commandsRef = useRef(commands),
		ex = useRef<ExHandlers>({});
	menuRef.current = menu;
	commandsRef.current = commands;
	ex.current = { save: onSave, close: onClose, dirty };
	useEffect(() => {
		if (vimModule) defineExCommands(vimModule);
	}, [vimModule]);
	const listId = useMemo(() => `slash-${Math.random().toString(36).slice(2)}`, []);
	const vim = vimOn && vimModule ? vimModule : null;

	// Vim's code is only fetched once it is turned on.
	useEffect(() => {
		if (!vimOn || vimModule) return;
		let alive = true;
		import('@replit/codemirror-vim').then(
			(m) => alive && setVimModule(m),
			() => alive && setVimOn(false),
		);
		return () => {
			alive = false;
		};
	}, [vimOn, vimModule]);
	const toggleVim = () => {
		const next = !vimOn;
		setVimOn(next);
		try {
			localStorage.setItem(VIM_KEY, next ? '1' : '0');
		} catch {
			/* a convenience only */
		}
	};

	const pick = (v: EditorView, item: SlashItem) => {
		const m = menuRef.current;
		if (!m) return;
		v.dispatch({
			changes: { from: m.from, to: m.to, insert: item.insert },
			selection: { anchor: m.from + item.insert.length },
		});
		setMenu(null);
		v.focus();
	};

	const extensions = useMemo(() => {
		// The «/query» right before the cursor, at a line's start or after a space.
		const track = EditorView.updateListener.of((u) => {
			if (!u.docChanged && !u.selectionSet && !u.focusChanged) return;
			const { state, view: v } = u;
			const sel = state.selection.main;
			if (!v.hasFocus || !sel.empty || !commandsRef.current.length) return setMenu(null);
			const line = state.doc.lineAt(sel.head);
			const m = /(^|\s)\/([^\s/]*)$/.exec(line.text.slice(0, sel.head - line.from));
			if (!m) return setMenu(null);
			const q = m[2].toLowerCase();
			const items = commandsRef.current.filter(
				(c) => c.label.toLowerCase().includes(q) || c.description?.toLowerCase().includes(q),
			);
			if (!items.length) return setMenu(null);
			const from = sel.head - m[2].length - 1;
			const at = v.coordsAtPos(from),
				outer = box.current?.getBoundingClientRect();
			setMenu((old) => ({
				from,
				to: sel.head,
				items,
				index: old && old.from === from ? Math.min(old.index, items.length - 1) : 0,
				top: at && outer ? at.bottom - outer.top + 4 : 32,
				left: at && outer ? Math.max(4, Math.min(at.left - outer.left, outer.width - 200)) : 8,
			}));
		});
		// Above Vim's own keys: while the menu is open, these keys are the menu's.
		const keys = Prec.highest(
			keymap.of([
				{
					key: 'ArrowDown',
					run: () => {
						const m = menuRef.current;
						if (!m) return false;
						setMenu({ ...m, index: (m.index + 1) % m.items.length });
						return true;
					},
				},
				{
					key: 'ArrowUp',
					run: () => {
						const m = menuRef.current;
						if (!m) return false;
						setMenu({ ...m, index: (m.index - 1 + m.items.length) % m.items.length });
						return true;
					},
				},
				...['Enter', 'Tab'].map((key) => ({
					key,
					run: (v: EditorView) => {
						const m = menuRef.current;
						if (!m) return false;
						pick(v, m.items[m.index]);
						return true;
					},
				})),
			]),
		);
		return [
			...(vim ? [vim.vim({ status: true })] : []),
			markdown(),
			EditorView.lineWrapping,
			keys,
			track,
			Prec.high(EditorView.theme(theme, { dark: mode === 'dark' })),
			EditorView.contentAttributes.of({
				'aria-label': label,
				role: 'textbox',
				'aria-multiline': 'true',
				'aria-autocomplete': 'list',
			}),
		];
	}, [mode, label, vim]);

	useEffect(() => {
		if (disabled) setMenu(null);
	}, [disabled]);

	return (
		<div
			className="markdown-mini"
			ref={box}
			data-vim={!!vim}
			data-menu={!!menu}
			// Esc closes the menu first; with Vim, it then leaves insert mode. Never the dialog around it
			// (its onEscapeKeyDown uses keepOpenForMiniEditor).
			onKeyDownCapture={(e) => {
				if (e.key !== 'Escape' || !(e.target as Element).closest('.cm-editor')) return;
				if (menuRef.current) {
					e.preventDefault();
					e.stopPropagation();
					setMenu(null);
					return;
				}
				if (vim && view.current) {
					const cm = vim.getCM(view.current);
					if (cm) vim.Vim.handleKey(cm, '<Esc>', 'user');
					e.preventDefault();
					e.stopPropagation();
				}
			}}
		>
			<CodeMirror
				onCreateEditor={(v) => {
					view.current = v;
					exHandlers.set(v, ex);
				}}
				value={value}
				extensions={extensions}
				theme={mode}
				maxHeight="16rem"
				placeholder={placeholder}
				editable={!disabled}
				readOnly={disabled}
				indentWithTab={false}
				onChange={(next) => onChange(maxLength ? next.slice(0, maxLength) : next)}
				basicSetup={{
					lineNumbers: false,
					foldGutter: false,
					autocompletion: false,
					highlightActiveLine: false,
					highlightActiveLineGutter: false,
				}}
			/>
			{menu && (
				<ul
					id={listId}
					role="listbox"
					aria-label="Comandos"
					className="slash-menu"
					style={{ top: menu.top, left: menu.left }}
				>
					{menu.items.map((item, i) => (
						<li
							key={item.id}
							role="option"
							aria-selected={i === menu.index}
							className="slash-item"
							// mousedown, not click: the editor keeps its focus and selection.
							onMouseDown={(e) => {
								e.preventDefault();
								if (view.current) pick(view.current, item);
							}}
							onMouseEnter={() => setMenu({ ...menu, index: i })}
						>
							<span className="slash-item-label">{item.label}</span>
							{item.description && <span className="slash-item-description">{item.description}</span>}
						</li>
					))}
				</ul>
			)}
			<span className="markdown-mini-foot">
				<span className="markdown-mini-meta">
					{commands.length ? 'Markdown · / para comandos' : 'Markdown'}
					<button
						type="button"
						className="markdown-mini-vim"
						aria-pressed={vimOn}
						disabled={disabled}
						onClick={toggleVim}
						title={vimOn ? 'Vim activado: Esc para modo normal, i para insertar' : 'Activar Vim'}
					>
						{vimOn && <span aria-hidden="true">✓</span>}
						Vim
					</button>
				</span>
				{maxLength && (
					<span className="tabular-nums">
						{value.length.toLocaleString('es-MX')} / {maxLength.toLocaleString('es-MX')}
					</span>
				)}
			</span>
		</div>
	);
}
