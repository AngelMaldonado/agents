// WhatsApp per agent, simplified (agents#30): one switch for its WhatsApp channel and its own contact list, apart
// from the global configuration (the Cuby WhatsApp numbers and the owner's own phone stay global). The owner's phone
// shows as a read-only «Yo». A contact will later link to a person of the agent's memory (M9/M10).

export type AgentContact = {
	/** null for «Yo» (derived from the owner's linked phone, not stored per agent). */
	id: number | null;
	name: string;
	/** E.164: «+525512345678». */
	phone: string;
	note: string;
	/** «Yo»: the owner's own phone, edited in their WhatsApp link, not here. */
	readOnly: boolean;
};

/** GET /api/agents/:id/contacts and the reply of every change (owner only). */
export type AgentContactsResponse = {
	/** The agent's WhatsApp channel: off, nothing goes in or out for it. */
	enabled: boolean;
	/** Whether this instance has a WhatsApp number for agents at all. */
	available: boolean;
	contacts: AgentContact[];
};

/** POST /api/agents/:id/contacts, PATCH /api/agents/:id/contacts/:contactId (fields to change). */
export type AgentContactInput = { name: string; phone: string; note?: string };
/** PUT /api/agents/:id/contacts/channel */
export type AgentChannelInput = { enabled: boolean };

export const OWNER_CONTACT_NAME = 'Yo';
export const MAX_AGENT_CONTACTS = 200;
