// The work's peek in Chat (agents#30): a small live view (the browser, or the latest activity when the
// work does not use it), always there while the chat has work, that opens the work's modal on click.
// It lives in a layer over the whole page (the viewport, with a margin), not inside the chat, so no
// clipping cuts it. It can be dragged anywhere in that area (pointer or touch) or nudged with the
// arrow keys. Dropped
// mostly (60 % or more) on one of the four corners' outlines, it glides into that corner; anywhere else, flush
// to the nearest edge, where it was along it: it never floats (angel, 10-dic-2026). The arrow keys walk it along
// the edges. While it is hovered or dragged the corners show as soft outlines, exactly where it would land,
// and the edges as thin lines (the one it would stick to, stronger). Its place (a
// corner, or a spot on an edge as fractions of the room, so it stays there when the page resizes) is
// remembered per browser; by default, top right. It is part of Chat: another section unmounts it.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const KEY = 'agents:work-peek';
/** Its distance from the viewport's edges. */
const MARGIN = 12;
/** How much of the peek has to lie on a corner's outline for it to snap there. */
const SNAP_SHARE = 0.6;
/** Arrow keys move it this much (Shift: five times). */
const NUDGE = 24;
type Corner = 'tl' | 'tr' | 'bl' | 'br';
type Edge = 'l' | 'r' | 't' | 'b';
const CORNERS: Corner[] = ['tl', 'tr', 'bl', 'br'];
/** A corner, or a free spot as fractions (0–1) of the room it can move in. */
type Place = { corner: Corner } | { fx: number; fy: number };
const DEFAULT: Place = { corner: 'tr' };
const unit = (v: number) => Math.min(1, Math.max(0, v));
function read(): Place {
	try {
		const p = JSON.parse(localStorage.getItem(KEY) ?? 'null');
		if (p && CORNERS.includes(p.corner)) return { corner: p.corner };
		if (p && Number.isFinite(p.fx) && Number.isFinite(p.fy)) return { fx: unit(p.fx), fy: unit(p.fy) };
		// The eight spots of before: a corner stays one, a side's middle becomes a free spot there.
		if (p && [0, 1, 2].includes(p.col) && [0, 1, 2].includes(p.row)) {
			if (p.col !== 1 && p.row !== 1) return { corner: `${p.row ? 'b' : 't'}${p.col ? 'r' : 'l'}` as Corner };
			return { fx: p.col / 2, fy: p.row / 2 };
		}
	} catch {
		// blocked storage or an odd value: the default
	}
	return DEFAULT;
}
function write(p: Place) {
	try {
		localStorage.setItem(KEY, JSON.stringify(p));
	} catch {
		// storage may be blocked: the place lasts for this page
	}
}

export function WorkPeek({ onOpen, children }: { onOpen: () => void; children: ReactNode }) {
	const ref = useRef<HTMLButtonElement>(null);
	const [place, setPlace] = useState<Place>(read);
	/** While dragged: its offset inside the room (px). */
	const [free, setFree] = useState<{ x: number; y: number } | null>(null);
	const [hover, setHover] = useState(false);
	const [snapping, setSnapping] = useState(false);
	const [, setSize] = useState(0); // re-render when the area or the peek change size
	const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
	const dragged = useRef(false);
	useLayoutEffect(() => {
		const resized = () => setSize((n) => n + 1);
		const observer = new ResizeObserver(resized);
		if (ref.current) observer.observe(ref.current);
		window.addEventListener('resize', resized);
		return () => {
			observer.disconnect();
			window.removeEventListener('resize', resized);
		};
	}, []);
	/** The room it moves in, measured now: the viewport (without its scrollbars) less the margin. */
	const measure = () => {
		const el = ref.current;
		if (!el) return null;
		const view = document.documentElement;
		return {
			ox: MARGIN,
			oy: MARGIN,
			w: Math.max(0, view.clientWidth - el.offsetWidth - 2 * MARGIN),
			h: Math.max(0, view.clientHeight - el.offsetHeight - 2 * MARGIN),
			pw: el.offsetWidth,
			ph: el.offsetHeight,
		};
	};
	const r = measure();
	// Measured once it is in the layer (the first render has no element yet).
	useLayoutEffect(() => {
		if (!r) setSize((n) => n + 1);
	});
	const cornerAt = (c: Corner) => (r ? { x: c[1] === 'r' ? r.w : 0, y: c[0] === 'b' ? r.h : 0 } : { x: 0, y: 0 });
	/** Where a place puts it: a corner, or flush to the edge nearest its spot (a spot saved floating, before). */
	const spotOf = (p: Place) =>
		'corner' in p ? cornerAt(p.corner) : r ? nearest({ x: p.fx * r.w, y: p.fy * r.h }).at : { x: 0, y: 0 };
	/** The corner it lies mostly on (SNAP_SHARE of its area on that corner's outline), if any. */
	const snapOf = (p: { x: number; y: number }, share = SNAP_SHARE) => {
		if (!r) return null;
		for (const c of CORNERS) {
			const s = cornerAt(c),
				ow = Math.max(0, r.pw - Math.abs(p.x - s.x)),
				oh = Math.max(0, r.ph - Math.abs(p.y - s.y));
			if (ow * oh >= share * r.pw * r.ph) return c;
		}
		return null;
	};
	/** The edge nearest to `p`, and `p` flush to it (where it was along it). */
	function nearest(p: { x: number; y: number }) {
		if (!r) return { edge: 'l' as Edge, at: p };
		const d: [Edge, number][] = [
			['l', p.x],
			['r', r.w - p.x],
			['t', p.y],
			['b', r.h - p.y],
		];
		const edge = d.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
		return {
			edge,
			at: { x: edge === 'l' ? 0 : edge === 'r' ? r.w : p.x, y: edge === 't' ? 0 : edge === 'b' ? r.h : p.y },
		};
	}
	/** Left at `p`: into a corner it mostly lies on, else flush to the nearest edge; it never floats. */
	const leave = (p: { x: number; y: number }, share = SNAP_SHARE) => {
		const c = snapOf(p, share);
		const q = c ? cornerAt(c) : nearest(p).at;
		const next: Place = c ? { corner: c } : { fx: r && r.w ? unit(q.x / r.w) : 0, fy: r && r.h ? unit(q.y / r.h) : 0 };
		if (q.x !== p.x || q.y !== p.y) {
			setSnapping(true);
			setTimeout(() => setSnapping(false), 280);
		}
		setFree(null);
		setPlace(next);
		write(next);
	};
	const at = free ?? spotOf(place);
	const style: CSSProperties = r ? { left: r.ox + at.x, top: r.oy + at.y } : { visibility: 'hidden' };
	const on = free ? snapOf(free) : 'corner' in place ? place.corner : null;
	const near = free && !on ? nearest(free).edge : null;
	const LINE = 3;
	const layer = (
		<>
			{r && (hover || free) && (
				<div className="work-peek-spots" aria-hidden="true">
					{CORNERS.map((c) => {
						const s = cornerAt(c);
						return (
							<span
								key={c}
								className="work-peek-spot"
								data-on={on === c || undefined}
								style={{ left: r.ox + s.x, top: r.oy + s.y, width: r.pw, height: r.ph }}
							/>
						);
					})}
					{free &&
						(['l', 'r', 't', 'b'] as const).map((e) => (
							<span
								key={e}
								className="work-peek-edge"
								data-on={near === e || undefined}
								style={
									e === 'l' || e === 'r'
										? {
												left: e === 'l' ? 2 : r.ox * 2 + r.w + r.pw - 2 - LINE,
												top: r.oy,
												width: LINE,
												height: r.h + r.ph,
											}
										: {
												top: e === 't' ? 2 : r.oy * 2 + r.h + r.ph - 2 - LINE,
												left: r.ox,
												height: LINE,
												width: r.w + r.pw,
											}
								}
							/>
						))}
				</div>
			)}
			{/* The whole preview is one real button (Enter / Space open it). It only captures the pointer
			    once a drag starts: capturing on press sent the click elsewhere and the modal did not open. */}
			<button
				ref={ref}
				type="button"
				className="work-peek"
				aria-label="Ver el turno"
				aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
				title="Ver el turno (arrástrala o usa las flechas para moverla)"
				style={style}
				data-dragging={free ? '' : undefined}
				data-snapping={snapping || undefined}
				onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(true)}
				onPointerLeave={() => setHover(false)}
				onPointerDown={(e) => {
					if (e.button !== 0) return;
					drag.current = { x: e.clientX, y: e.clientY, left: at.x, top: at.y, moved: false };
				}}
				onPointerMove={(e) => {
					const d = drag.current,
						m = measure();
					if (!d || !m) return;
					const dx = e.clientX - d.x,
						dy = e.clientY - d.y;
					if (!d.moved && Math.hypot(dx, dy) < 4) return; // a click, not a drag
					if (!d.moved) {
						try {
							ref.current?.setPointerCapture(e.pointerId); // keep the moves even when the pointer leaves it
						} catch {
							// a pointer that is already gone: the drag simply ends
						}
					}
					d.moved = true;
					setFree({
						x: Math.min(m.w, Math.max(0, d.left + dx)),
						y: Math.min(m.h, Math.max(0, d.top + dy)),
					});
				}}
				onPointerCancel={() => {
					drag.current = null;
					if (free) leave(free);
				}}
				onPointerUp={(e) => {
					const d = drag.current;
					drag.current = null;
					if (!d?.moved) return;
					try {
						ref.current?.releasePointerCapture(e.pointerId);
					} catch {
						// not captured
					}
					dragged.current = true; // the click that follows a drag does not open the modal
					setTimeout(() => (dragged.current = false), 0);
					if (e.pointerType !== 'mouse') setHover(false);
					if (free) leave(free);
				}}
				onKeyDown={(e) => {
					const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
					if (!step || !r) return;
					e.preventDefault();
					const n = NUDGE * (e.shiftKey ? 5 : 1);
					// Along the edges: the axis it moves on keeps the move, the other goes flush to its nearer side.
					const moved = {
						x: Math.min(r.w, Math.max(0, at.x + step[0] * n)),
						y: Math.min(r.h, Math.max(0, at.y + step[1] * n)),
					};
					const p = step[0]
						? { x: moved.x, y: moved.y < r.h / 2 ? 0 : r.h }
						: { x: moved.x < r.w / 2 ? 0 : r.w, y: moved.y };
					leave(p, 1);
				}}
				onClick={() => {
					if (dragged.current) {
						dragged.current = false;
						return;
					}
					onOpen();
				}}
			>
				<span className="work-peek-open">{children}</span>
			</button>
		</>
	);
	return createPortal(layer, document.body);
}
