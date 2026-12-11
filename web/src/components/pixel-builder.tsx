// «Nuevo agente»'s mascot: a pixel worker (the same 32-unit grid and palette as the agents' avatars,
// Character.tsx) taps a little bot together on a workbench with a hammer while sparks pop. Inline SVG, stepped
// CSS animation (sections.css, .pixel-builder); `working` speeds it up; reduced motion shows it finished.
import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import '@/sections.css';

type R = [x: number, y: number, w: number, h: number];
const rects = (list: R[], fill: string) =>
	list.map(([x, y, w, h]) => <rect key={`${x},${y},${w},${h}`} x={x} y={y} width={w} height={h} style={{ fill }} />);
// A four-armed spark around (x, y).
const spark = (x: number, y: number): R[] => [
	[x, y - 1, 1, 1],
	[x - 1, y, 1, 1],
	[x + 1, y, 1, 1],
	[x, y + 1, 1, 1],
];

const SKIN = '#f1c7a3',
	HAIR = '#5a3a22',
	SHIRT = '#3d7be0',
	WOOD = '#6b4a2f',
	WOOD_DARK = '#4f3622',
	STEEL = '#9aa3ad',
	INK = '#1b1b1b';

export function PixelBuilder({
	size = 96,
	working = false,
	className,
}: {
	size?: number;
	working?: boolean;
	className?: string;
}) {
	return (
		<svg
			viewBox="0 0 32 32"
			width={size}
			height={size}
			shapeRendering="crispEdges"
			className={cn('pixel-builder shrink-0', className)}
			data-working={working || undefined}
			aria-hidden="true"
		>
			{/* Workbench. */}
			{rects([[1, 24, 30, 2]], WOOD)}
			{rects(
				[
					[3, 26, 2, 6],
					[27, 26, 2, 6],
				],
				WOOD_DARK,
			)}
			{/* The worker: body, head, hair, the arm that rests on the bench. */}
			{rects([[4, 16, 9, 8]], SHIRT)}
			{rects(
				[
					[5, 7, 7, 8],
					[7, 16, 3, 1],
				],
				SKIN,
			)}
			{rects(
				[
					[5, 6, 7, 2],
					[4, 7, 1, 4],
					[12, 7, 1, 3],
				],
				HAIR,
			)}
			{rects([[8, 13, 2, 1]], '#9b5c4a')}
			{rects([[2, 18, 2, 5]], SHIRT)}
			{rects([[2, 23, 2, 1]], SKIN)}
			{/* Eyes on the bot it builds; now and then a blink. */}
			<g className="pb-eyes-open">
				{rects(
					[
						[6, 10, 2, 2],
						[9, 10, 2, 2],
					],
					'#ffffff',
				)}
				{rects(
					[
						[7, 11, 1, 1],
						[10, 11, 1, 1],
					],
					INK,
				)}
			</g>
			<g className="pb-eyes-closed">
				{rects(
					[
						[6, 11, 2, 1],
						[9, 11, 2, 1],
					],
					INK,
				)}
			</g>
			{/* The hammer arm: raised, then down on the bot. */}
			<g className="pb-arm-up">
				{rects([[13, 14, 3, 2]], SHIRT)}
				{rects([[16, 12, 2, 2]], SKIN)}
				{rects([[17, 9, 1, 3]], WOOD)}
				{rects([[15, 7, 4, 2]], STEEL)}
			</g>
			<g className="pb-arm-down">
				{rects([[13, 17, 3, 2]], SHIRT)}
				{rects([[16, 17, 2, 2]], SKIN)}
				{rects([[18, 17, 1, 1]], WOOD)}
				{rects([[19, 15, 2, 4]], STEEL)}
			</g>
			{/* The bot, layer by layer: base, body, face, head, antenna. */}
			<g className="pb-l0">{rects([[21, 22, 8, 2]], 'var(--primary)')}</g>
			<g className="pb-l1">{rects([[21, 20, 8, 2]], 'var(--primary)')}</g>
			<g className="pb-l2">
				{rects([[21, 18, 8, 2]], 'var(--primary)')}
				{rects(
					[
						[23, 18, 1, 2],
						[26, 18, 1, 2],
					],
					'var(--primary-foreground)',
				)}
			</g>
			<g className="pb-l3">{rects([[22, 16, 6, 2]], 'var(--primary)')}</g>
			<g className="pb-l4">
				{rects([[24, 14, 2, 2]], 'var(--primary)')}
				{rects([[24, 13, 2, 1]], 'var(--primary-foreground)')}
			</g>
			{/* Sparks, one per tap, where the hammer lands. */}
			<g className="pb-spark" style={{ '--k': 0 } as CSSProperties}>
				{rects(spark(21, 13), 'var(--primary-foreground)')}
			</g>
			<g className="pb-spark" style={{ '--k': 1 } as CSSProperties}>
				{rects(spark(23, 11), 'var(--primary-foreground)')}
			</g>
			<g className="pb-spark" style={{ '--k': 2 } as CSSProperties}>
				{rects(spark(29, 13), 'var(--primary-foreground)')}
			</g>
		</svg>
	);
}
