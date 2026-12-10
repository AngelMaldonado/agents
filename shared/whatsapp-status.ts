// The health of WhatsApp for the app header (server/src/whatsapp-status.ts). GET /api/whatsapp/status gives it
// to anyone; the header shows it only when `inUse`. Changes also come over the app's socket (/ws) as
// { t: 'whatsapp_status', ...WhatsAppStatusPush }: everyone gets the overall state, admins also the details.

/** ok: everything connected; degraded: a shared number is not; down: the agents' number (or all) is not. */
export type WhatsAppHealth = 'ok' | 'degraded' | 'down';

export type WhatsAppNumberHealth = {
	id: number;
	label: string;
	/** 'bridge': Agents' own WhatsApp bridge; 'cuby': the company number (cuby-whatsapp). */
	provider: 'bridge' | 'cuby';
	scope: 'personal' | 'public' | 'private';
	/** The number the agents use (groups «Agentes …», contacts). */
	groups: boolean;
	/** needs_qr: its WhatsApp session ended; someone has to link it again with the QR. */
	state: 'connected' | 'connecting' | 'disconnected' | 'needs_qr';
	error: string | null;
	/** In this state since (epoch ms; at most the server's start). */
	since: number;
};

export type WhatsAppStatusPush = {
	overall: WhatsAppHealth;
	/** The overall state since (epoch ms). */
	since: number;
	checkedAt: number;
	/** One line in Spanish for the indicator's tooltip. */
	summary: string;
	/** Admins only. */
	bridge?: { configured: boolean; reachable: boolean; error: string | null; since: number };
	/** Admins only. */
	numbers?: WhatsAppNumberHealth[];
};

export type WhatsAppStatus = WhatsAppStatusPush & {
	/** This person uses WhatsApp here (admin, a linked phone, a number of their own, or an agent with contacts). */
	inUse: boolean;
};

export const WHATSAPP_STATUS_EVENT = 'whatsapp_status';
