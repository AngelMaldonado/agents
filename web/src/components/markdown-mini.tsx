// A small markdown editor (CodeMirror, as the brain's RoleEditor, without line numbers): grows with its
// text between a few lines and a cap, for short prompts such as a schedule's message.
// «/» at a line's start or after a space always opens the agent's commands by category (Skills · MCP · Recetas,
// as asterion's «@»; an empty one says so): ↑↓ to move, → or Enter to enter a category, ← (or Backspace with
// nothing typed) back to the categories, Enter or Tab to insert, Esc to close. Typing after «/» searches every
// category at once.
// Vim (off by default, remembered per browser) is the RoleEditor's extension, loaded only when turned on.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTheme } from '@/lib/theme';
import { SLASH_KINDS as KINDS, type SlashItem, type SlashKind } from '@/lib/agent-commands';

export type { SlashItem, SlashKind };

const order = (kind: SlashKind) => KINDS.findIndex((k) => k.kind === kind);

type Entry = { type: 'category'; kind: SlashKind } | { type: 'item'; item: SlashItem; title?: string };

/**
 * What the menu lists: its three categories (nothing typed, none entered), or the entries of the entered one,
 * or what matches the query in every category (with a title per category when more than one has results).
 */
function entriesOf(commands: SlashItem[], query: string, category: SlashKind | null): Entry[] {
	const q = query.toLowerCase();
	if (!category && !q) return KINDS.map((k) => ({ type: 'category', kind: k.kind }));
	const items = commands
		.filter(
			(c) =>
				(!category || c.kind === category) &&
				(c.label.toLowerCase().includes(q) || !!c.description?.toLowerCase().includes(q)),
		)
		.sort((a, b) => order(a.kind) - order(b.kind));
	const several = new Set(items.map((i) => i.kind)).size > 1;
	return items.map((item, i) => ({
		type: 'item',
		item,
		title: several && item.kind !== items[i - 1]?.kind ? KINDS[order(item.kind)].label : undefined,
	}));
}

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

/** The open menu: where «/query» is, what was typed after «/», the entered category and the highlighted row. */
type Menu = {
	from: number;
	to: number;
	query: string;
	category: SlashKind | null;
	index: number;
	top: number;
	left: number;
};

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
	commands: commandsProp = [],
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
	/** What «/» offers; none, no menu. `false`: plain text, no «/» at all (nor its hint). */
	commands?: SlashItem[] | false;
	/** Vim's :w, :wq and :x. */
	onSave?: () => void;
	/** Vim's :q (only when not `dirty`) and :q!. */
	onClose?: () => void;
	dirty?: boolean;
}) {
	const { mode } = useTheme();
	const slash = commandsProp !== false;
	const commands = commandsProp || [];
	const box = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLUListElement>(null);
	const view = useRef<EditorView | null>(null);
	const [menu, setMenu] = useState<Menu | null>(null);
	const [vimOn, setVimOn] = useState(savedVim);
	const [vimModule, setVimModule] = useState<VimModule | null>(null);
	// The editor's handlers are built once: they read the latest menu and commands from refs.
	const menuRef = useRef(menu),
		commandsRef = useRef(commands),
		slashRef = useRef(slash),
		ex = useRef<ExHandlers>({});
	menuRef.current = menu;
	commandsRef.current = commands;
	slashRef.current = slash;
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
	const enter = (m: Menu, kind: SlashKind) => setMenu({ ...m, category: kind, index: 0 });
	// Back to the categories, the one it came from highlighted.
	const back = (m: Menu) => setMenu({ ...m, category: null, index: m.category ? order(m.category) : 0 });
	// The highlighted row of the open menu (its rows come from the latest commands).
	const current = () => {
		const m = menuRef.current;
		if (!m) return null;
		const entries = entriesOf(commandsRef.current, m.query, m.category);
		return { m, entries, entry: entries[Math.min(m.index, entries.length - 1)] };
	};
	// Enter and Tab: into the highlighted category, or its item into the text.
	const choose = (v: EditorView, entry: Entry, m: Menu) => {
		if (entry.type === 'category') enter(m, entry.kind);
		else pick(v, entry.item);
	};

	const extensions = useMemo(() => {
		// The «/query» right before the cursor, at a line's start or after a space.
		const track = EditorView.updateListener.of((u) => {
			if (!u.docChanged && !u.selectionSet && !u.focusChanged) return;
			const { state, view: v } = u;
			const sel = state.selection.main;
			if (!slashRef.current || !v.hasFocus || !sel.empty) return setMenu(null);
			const line = state.doc.lineAt(sel.head);
			const m = /(^|\s)\/([^\s/]*)$/.exec(line.text.slice(0, sel.head - line.from));
			if (!m) return setMenu(null);
			const query = m[2];
			const from = sel.head - query.length - 1;
			const at = v.coordsAtPos(from),
				outer = box.current?.getBoundingClientRect();
			// The same «/»: it keeps its category, and its highlight while the query stays.
			setMenu((old) => {
				const same = old && old.from === from;
				return {
					from,
					to: sel.head,
					query,
					category: same ? old.category : null,
					index: same && old.query === query ? old.index : 0,
					top: at && outer ? at.bottom - outer.top + 4 : 32,
					left: at && outer ? Math.max(4, Math.min(at.left - outer.left, outer.width - 200)) : 8,
				};
			});
		});
		const move = (step: number) => () => {
			const c = current();
			if (!c?.entries.length) return false;
			const n = c.entries.length;
			setMenu({ ...c.m, index: (Math.min(c.m.index, n - 1) + step + n) % n });
			return true;
		};
		// Above Vim's own keys: while the menu is open, these keys are the menu's.
		const keys = Prec.highest(
			keymap.of([
				{ key: 'ArrowDown', run: move(1) },
				{ key: 'ArrowUp', run: move(-1) },
				{
					key: 'ArrowRight',
					run: () => {
						const c = current();
						if (!c || c.entry?.type !== 'category') return false;
						enter(c.m, c.entry.kind);
						return true;
					},
				},
				{
					key: 'ArrowLeft',
					run: () => {
						const m = menuRef.current;
						if (!m?.category) return false;
						back(m);
						return true;
					},
				},
				{
					key: 'Backspace',
					run: () => {
						const m = menuRef.current;
						if (!m?.category || m.query) return false;
						back(m);
						return true;
					},
				},
				...['Enter', 'Tab'].map((key) => ({
					key,
					run: (v: EditorView) => {
						const c = current();
						if (!c) return false;
						// Nothing to pick: inside a category the keys stay the menu's; searching, they fall through.
						if (!c.entry) return !!c.m.category;
						choose(v, c.entry, c.m);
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

	const entries = menu ? entriesOf(commands, menu.query, menu.category) : [];
	const highlighted = menu ? Math.min(menu.index, entries.length - 1) : -1;
	// The highlighted row stays in sight as the arrows move it.
	useEffect(() => {
		list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	}, [highlighted, menu?.category, menu?.query]);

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
					ref={list}
					role="listbox"
					aria-label="Comandos"
					className="slash-menu"
					style={{ top: menu.top, left: menu.left }}
					// mousedown, not click: the editor keeps its focus and selection.
					onMouseDown={(e) => e.preventDefault()}
				>
					{menu.category && (
						<li role="presentation" className="slash-back" onMouseDown={() => back(menu)}>
							<ChevronLeft aria-hidden="true" />
							Atrás
						</li>
					)}
					{!entries.length && (
						<li role="presentation" className="slash-empty">
							{menu.category && !commands.some((c) => c.kind === menu.category)
								? KINDS[order(menu.category)].empty
								: 'Nada coincide.'}
						</li>
					)}
					{entries.map((entry, i) => {
						const hover = () => i !== highlighted && setMenu({ ...menu, index: i });
						if (entry.type === 'category') {
							const k = KINDS[order(entry.kind)];
							const count = commands.filter((c) => c.kind === entry.kind).length;
							return (
								<li
									key={`category:${entry.kind}`}
									role="option"
									aria-selected={i === highlighted}
									className="slash-item slash-category"
									onMouseDown={() => enter(menu, entry.kind)}
									onMouseEnter={hover}
								>
									<span className="slash-icon">
										<k.icon aria-hidden="true" />
									</span>
									<span className="min-w-0 flex-1 truncate">{k.label}</span>
									<span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{count || 'vacío'}</span>
									<ChevronRight className="slash-chevron" aria-hidden="true" />
								</li>
							);
						}
						const { item, title } = entry;
						return (
							<Fragment key={item.id}>
								{title && (
									<li role="presentation" className="slash-group">
										{title}
									</li>
								)}
								<li
									role="option"
									aria-selected={i === highlighted}
									className="slash-item"
									onMouseDown={() => view.current && pick(view.current, item)}
									onMouseEnter={hover}
								>
									<span className="slash-item-label">{item.label}</span>
									{item.description && <span className="slash-item-description">{item.description}</span>}
								</li>
							</Fragment>
						);
					})}
				</ul>
			)}
			<span className="markdown-mini-foot">
				<span className="markdown-mini-meta">
					{slash && 'Markdown · / para comandos'}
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
