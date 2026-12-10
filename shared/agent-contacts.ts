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
	/**
	 * Their group «Agentes <owner>», only for a contact who is a person of Agents on the number's allow list (the
	 * only ones with a group) while the agent's WhatsApp is on; null for everyone else (one to one).
	 */
	group: ContactGroup | null;
};

/**
 * open: fine. creating: being made. failed: WhatsApp did not make it (`problem` says why). out: they are not in it
 * (`problem` says why). missing: there should be one and there is none (yet, or it closed).
 */
export type ContactGroupState = 'open' | 'creating' | 'failed' | 'out' | 'missing';
export type ContactGroup = {
	state: ContactGroupState;
	/** Readable, for failed, out and missing; null otherwise. */
	problem: string | null;
	/** Whether «Reintentar» can do something (not for who left the group on their own). */
	retry: boolean;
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
/** POST /api/agents/:id/contacts/:contactId/retry: its group asked for again; the reply is the new view. */
/** PUT /api/agents/:id/contacts/channel */
export type AgentChannelInput = { enabled: boolean };

export const OWNER_CONTACT_NAME = 'Yo';
export const MAX_AGENT_CONTACTS = 200;
