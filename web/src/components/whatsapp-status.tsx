// WhatsApp's health in the app header (agents#30): its logo with a state badge (no text), only for whoever uses
// WhatsApp here (the server says so: `inUse`). Its tooltip says what is wrong and since when; admins
// also open a popover with the bridge and each number, and a link to Configuración › WhatsApp.
// It loads from GET /api/whatsapp/status and then follows the live feed's pushes (live.ts).
import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import type { ComponentType, SVGProps } from 'react';
import { ago, api } from '@/api';
import { onWhatsAppStatus, useConnected, useTick } from '@/live';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { WhatsAppHealth, WhatsAppNumberHealth, WhatsAppStatus as Status } from '../../../shared/whatsapp-status';

/** A «!» drawn like lucide's icons (lucide has no bare exclamation mark). */
const Bang = (props: SVGProps<SVGSVGElement>) => (
	<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" {...props}>
		<path d="M12 5v9" />
		<path d="M12 19h.01" />
	</svg>
);
// The badge on the logo: its own icon per state (a check, a «!», a cross), not only its color.
type Icon = ComponentType<SVGProps<SVGSVGElement>>;
const HEALTH: Record<WhatsAppHealth, { label: string; icon: Icon; tone: string }> = {
	ok: { label: 'conectado', icon: Check, tone: 'bg-success text-white' },
	degraded: { label: 'con problemas', icon: Bang, tone: 'bg-warning text-warning-foreground' },
	down: { label: 'sin conexión', icon: X, tone: 'bg-destructive text-white' },
};
const NUMBER_STATE: Record<WhatsAppNumberHealth['state'], string> = {
	connected: 'Conectado',
	connecting: 'Conectando…',
	disconnected: 'Desconectado',
	needs_qr: 'Hay que vincularlo otra vez con el QR',
};

/** The state from the server, kept current by the live feed (refetched after a reconnect). */
export function useWhatsAppStatus() {
	const [status, setStatus] = useState<Status | null>(null);
	const connected = useConnected();
	useEffect(() => {
		let alive = true;
		api<Status>('/whatsapp/status')
			.then((s) => alive && setStatus(s))
			.catch(() => {
				/* No state, no indicator: the header stays as it was. */
			});
		return () => {
			alive = false;
		};
	}, [connected]);
	useEffect(() => onWhatsAppStatus((push) => setStatus((s) => (s ? { inUse: s.inUse, ...push } : s))), []);
	return status;
}

export function WhatsAppStatus({ admin }: { admin: boolean }) {
	useTick(30_000); // «desde hace 5 min» moves on
	const status = useWhatsAppStatus();
	const [open, setOpen] = useState(false);
	if (!status?.inUse) return null;
	const health = HEALTH[status.overall];
	const label = `WhatsApp: ${health.label}`;
	// Only the logo and its badge; the words are for screen readers and the tooltip.
	const face = (
		<>
			<span className="relative inline-flex">
				<img src="/api/apps/logos/whatsapp" alt="" className="size-5" />
				<span
					className={cn(
						'absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full ring-2 ring-background',
						health.tone,
					)}
					aria-hidden="true"
				>
					<health.icon className="size-2!" strokeWidth={3} />
				</span>
			</span>
			<span className="sr-only">{label}</span>
		</>
	);
	const tip = (
		<TooltipContent side="bottom" className="max-w-xs">
			<p className="font-medium">{label}</p>
			<p>{status.summary}</p>
			<p className="opacity-70">Desde {ago(status.since)}</p>
		</TooltipContent>
	);
	if (!admin)
		return (
			<Tooltip>
				<TooltipTrigger asChild>
					<span role="status" tabIndex={0} className="whatsapp-status" data-health={status.overall}>
						{face}
					</span>
				</TooltipTrigger>
				{tip}
			</Tooltip>
		);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip>
				<TooltipTrigger asChild>
					<PopoverTrigger asChild>
						<Button variant="ghost" size="sm" className="whatsapp-status" data-health={status.overall}>
							{face}
						</Button>
					</PopoverTrigger>
				</TooltipTrigger>
				{tip}
			</Tooltip>
			<PopoverContent align="end" className="w-80 text-sm">
				<WhatsAppDetail status={status} onLeave={() => setOpen(false)} />
			</PopoverContent>
		</Popover>
	);
}

/** Admins: the bridge and each number, with what is wrong and since when. */
function WhatsAppDetail({ status, onLeave }: { status: Status; onLeave: () => void }) {
	const bridge = status.bridge;
	return (
		<div className="grid gap-3">
			<p className="font-medium">{status.summary}</p>
			{bridge && (
				<div className="grid gap-0.5">
					<p className="flex items-center justify-between gap-2">
						<span>Puente de WhatsApp</span>
						<span className={cn('text-xs', bridge.reachable ? 'text-success' : 'text-destructive')}>
							{!bridge.configured ? 'Sin configurar' : bridge.reachable ? 'En línea' : 'Sin respuesta'}
						</span>
					</p>
					{bridge.error && <p className="text-xs break-words text-muted-foreground">{bridge.error}</p>}
					<p className="text-2xs text-muted-foreground">Desde {ago(bridge.since)}</p>
				</div>
			)}
			{!!status.numbers?.length && (
				<ul className="grid gap-2 border-t pt-3">
					{status.numbers.map((n) => (
						<li key={n.id} className="grid gap-0.5">
							<p className="flex items-center justify-between gap-2">
								<span className="min-w-0 truncate">
									{n.label}
									{n.groups && <span className="text-muted-foreground"> · el de los agentes</span>}
								</span>
								<span
									className={cn(
										'shrink-0 text-xs',
										n.state === 'connected'
											? 'text-success'
											: n.state === 'connecting'
												? 'text-muted-foreground'
												: 'text-destructive',
									)}
								>
									{NUMBER_STATE[n.state]}
								</span>
							</p>
							{n.error && <p className="text-xs break-words text-muted-foreground">{n.error}</p>}
							<p className="text-2xs text-muted-foreground">Desde {ago(n.since)}</p>
						</li>
					))}
				</ul>
			)}
			<a
				href="#/settings/whatsapp"
				onClick={onLeave}
				className="text-sm font-medium text-primary underline-offset-2 hover:underline"
			>
				Abrir Configuración › WhatsApp
			</a>
		</div>
	);
}
