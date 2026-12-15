// Conversaciones simuladas (Angel 9-nov-2026): its owner's switch, and the simulator where they write as the
// agent's contacts (Canales → Contactos). While on, what the agent would say by WhatsApp to a contact, in their
// group or one to one, shows here instead, and what is written here reaches it the way that
// person's message would. What it tells its owner stays real: they talk to it from their own WhatsApp. Since
// 11-dic-2026 it all lives in the agent's Conversaciones (agent-chats.tsx): each contact's simulated chat in the
// same row as its real one, a «WhatsApp | Simulación» tab in its header (the switch, for the whole agent), and its
// persona, goal and model edited right there.
import { useEffect, useState } from 'react';
import { api } from '@/api';

export type SimContact = Chat;
type Chat = {
	chat: string;
	kind: 'group' | 'external';
	role: 'person' | 'external';
	name: string;
	shown: string;
	last: {
		id: number;
		direction: 'in' | 'out';
		author: string;
		text: string;
		actor: boolean;
		created_at: number;
	} | null;
	/** GPT playing this contact; on «auto» it answers the agent until the conversation is done. */
	actor: Actor | null;
};
type Actor = {
	chat: string;
	persona: string | null;
	goal: string | null;
	auto: boolean;
	replies: number;
	max_replies: number;
	stopped: string | null;
	/** Why it answered or kept quiet, last time. */
	note: string | null;
};
export const initials = (name: string) =>
	name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0]!.toUpperCase())
		.join('') || '?';

/** Its simulated chats (each contact switched on for it, with its last line and its AI actor), polled while shown. */
export function useSimChats(agentId: number, enabled = true) {
	const [chats, setChats] = useState<Chat[] | null>(null);
	/** The model that plays its contacts; null: the agent's own. */
	const [model, setModel] = useState<string | null>(null);
	const [actors, setActors] = useState<Actor[] | null>(null);
	const [error, setError] = useState('');
	const [version, setVersion] = useState(0);
	useEffect(() => {
		if (!enabled) return;
		let gone = false;
		const load = () =>
			api<{ chats: Chat[]; model: string | null; actors: Actor[] }>(`/agents/${agentId}/sim`)
				.then((r) => {
					if (gone) return;
					setChats(r.chats);
					setModel(r.model);
					setActors(r.actors);
					setError('');
				})
				.catch((e) => !gone && setError((e as Error).message));
		void load();
		const timer = setInterval(load, 4_000);
		return () => {
			gone = true;
			clearInterval(timer);
		};
	}, [agentId, enabled, version]);
	return { chats, model, actors, error, reload: () => setVersion((v) => v + 1) };
}
