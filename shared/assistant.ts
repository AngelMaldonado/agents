// Asistente (M11, agents#30): a new agent from one prompt. The owner writes what they want; if it is vague, a few
// easy questions with chips (each skippable); then the agent is created with a short contract, the default
// harness and three idea cards for its empty chat. The designer interview (designs.ts) stays beside it.

import type { AgentContactInput } from './agent-contacts';

/** «Detalles» always asks: 3–5 questions so that everything is 100% clear, and the chips per question. */
export const ASSISTANT_MIN_QUESTIONS = 3;
export const ASSISTANT_MAX_QUESTIONS = 5;
export const ASSISTANT_MIN_OPTIONS = 2;
export const ASSISTANT_MAX_OPTIONS = 6;
export const ASSISTANT_PROMPT_CHARS = 4000;
export const ASSISTANT_OTHER_CHARS = 300;
/** The UI's labels: every question can be skipped, and `other` questions take free text. */
export const ASSISTANT_SKIP_LABEL = 'Ahora no';
export const ASSISTANT_OTHER_LABEL = 'Algo más';

export type AssistantOption = { id: string; label: string };
export type AssistantQuestion = {
	id: string;
	title: string;
	selectionMode: 'single' | 'multi';
	/** 2–6 chips. */
	options: AssistantOption[];
	/** Offers «Algo más» (free text) besides the chips. */
	other: boolean;
};

/** POST /api/assistant/questions */
export type AssistantQuestionsRequest = { prompt: string; model?: string };
/** Empty: the prompt is clear enough, create straight away. */
export type AssistantQuestionsResponse = { questions: AssistantQuestion[] };

/** One answered question; a skipped one («Ahora no») is left out. `selected` may be empty with `other`. */
export type AssistantAnswer = { questionId: string; selected: string[]; other?: string };

/** POST /api/assistant/agents: the questions as received (for their wording) and the answers given. */
export type AssistantCreateRequest = {
	prompt: string;
	questions?: AssistantQuestion[];
	answers?: AssistantAnswer[];
	model?: string;
};

/** A card in the new agent's empty chat; tapping it sends `title` as the owner's message. */
export type IdeaCard = { kind: 'now' | 'recurring'; title: string; description: string };

export type AssistantCreateResponse = {
	agent: { id: number; name: string; role: string; model: string };
	/** Its main conversation, where the chat opens. */
	conversationId: number;
	/** One `now` first, then two `recurring`. */
	ideas: IdeaCard[];
	/**
	 * From a wizard draft only: what could not be set up once the agent existed (an access not granted, a contact not
	 * added), one sentence each. The agent was created anyway; fix them in its settings. Absent or [] when all went in.
	 */
	problems?: string[];
};

/** GET /api/agents/:id/ideas: the cards while its chat has no message yet; [] after (or for older agents). */
export type AgentIdeasResponse = { ideas: IdeaCard[] };

// ---------- the wizard (M11 + M12): a draft that lives in «Borradores» until it is created ----------
// ① Pedido → ② Detalles → ③ Apps (secrets asked here, only those needed) → ④ WhatsApp → ⑤ Revisar y crear.
// Secrets never live in the draft: each one is saved at once as the person's key and granted on create.

export const ASSISTANT_STEPS = ['pedido', 'detalles', 'apps', 'whatsapp', 'revisar'] as const;
export type AssistantStep = (typeof ASSISTANT_STEPS)[number];

/** A secret the prompt needs (an API key of the owner's), asked by the model together with the questions. */
export type AssistantSecretRequest = { name: string; description: string; domains: string[] };

/** A catalog app suggested for the owner's problem. */
export type AssistantAppSuggestion = { slug: string; reason: string };

/** An access of the person's to grant the new agent on create (ids from their accesses). */
export type AssistantAccess = { kind: 'mcp' | 'key' | 'site'; id: number };

/** Whether the new agent gets its own PocketBase instance on create (suggested by refine or toggled by owner). */
export type AssistantPocketBase = {
	enabled: boolean;
	/** Model's one-line reason when it proposed PocketBase, or null. */
	reason: string | null;
	/** Optional custom subdomain slug; empty/null uses the agent's slugified name. */
	slug: string | null;
	/** True once the owner explicitly toggled it, so re-refining preserves their choice. */
	edited?: boolean;
};

export type AssistantDraft = {
	id: string;
	step: AssistantStep;
	prompt: string;
	/** null until asked; then 3–5 (ASSISTANT_MIN_QUESTIONS–ASSISTANT_MAX_QUESTIONS). */
	questions: AssistantQuestion[] | null;
	answers: AssistantAnswer[];
	/** The secrets the problem needs (from the «afinar» call, after the answers). */
	secrets: AssistantSecretRequest[];
	/** Names of those already saved as the person's keys (their values are never in the draft). */
	savedSecrets: string[];
	accesses: AssistantAccess[];
	pocketbase: AssistantPocketBase;
	whatsapp: { enabled: boolean };
	/** Who it attends by WhatsApp besides «Yo» (agent-contacts: they may write first). */
	contacts: AgentContactInput[];
	/** The name shown in «Revisar»; empty = the one the model picks on create. */
	name: string;
	/** Its pixel avatar (Character's seed): random on a new draft, the owner may pick another. */
	avatarSeed: string;
	/**
	 * The MINI CONTRATO: 1–2 short paragraphs telling the agent what it does (CLAUDE.md style: concise, specific,
	 * no fluff). null until composed in «Revisar»; the owner may edit it. Changing the prompt or the answers clears
	 * it unless the owner edited it.
	 */
	contract: string | null;
	contractEdited: boolean;
	/** The owner's problem, rewritten clearly by the model from the prompt + answers (shown before the contract). */
	problemStatement: string | null;
	/** Catalog apps (APP_CATALOG slugs) suggested for this problem, with why; shown first in «Apps». */
	suggestions: AssistantAppSuggestion[];
	/** The idea cards composed with the contract (shown after create). */
	ideas: IdeaCard[];
	/** Set once created: the draft leaves «Borradores». */
	createdAgentId: number | null;
	updatedAt: number;
};

/** POST /api/assistant/drafts {prompt} → AssistantDraft (no model call). */
export type AssistantDraftCreate = { prompt: string };
/**
 * PATCH /api/assistant/drafts/:id → AssistantDraft. Changing `prompt` clears questions, answers and secrets
 * (saved keys stay the person's). Accesses must be the person's own.
 */
export type AssistantDraftPatch = Partial<
	Pick<
		AssistantDraft,
		| 'step'
		| 'prompt'
		| 'answers'
		| 'accesses'
		| 'pocketbase'
		| 'whatsapp'
		| 'contacts'
		| 'name'
		| 'avatarSeed'
		| 'contract'
	>
>;
// POST /api/assistant/drafts/:id/questions → AssistantDraft: one model call, fills questions + secrets
//   (no new call while the prompt is unchanged).
// POST /api/assistant/drafts/:id/refine → AssistantDraft: the «afinar» call, made when leaving «Detalles»: one model
//   call that writes problemStatement, the mini contract, a name (when empty), the idea cards, the app suggestions
//   and the secrets the problem needs. Body `{ regenerate?: boolean }`: without it, a contract the owner edited
//   (contractEdited) and its ideas are kept while the rest refreshes; `regenerate: true` («Regenerar») replaces the
//   contract too. Saved keys always stay. Changing the prompt or the answers clears all of it (an edited contract
//   stays). `/contract` remains as an alias of `/refine` with `regenerate: true`.
// POST /api/assistant/drafts/:id/secrets {name, value, domains?} → AssistantDraft: saves the person's key,
//   adds it to savedSecrets and to accesses.
/** The mini contract's limits (server-validated, also on the owner's edits). */
export const MINI_CONTRACT_MAX_CHARS = 900;
export const MINI_CONTRACT_MAX_PARAGRAPHS = 2;
// POST /api/assistant/drafts/:id/create → AssistantCreateResponse: creates the agent with the draft's mini contract,
//   name, avatar and ideas (composing them first only if missing),
//   grants `accesses`, sets its WhatsApp channel and contacts; idempotent (a second call returns the same agent).
// DELETE /api/assistant/drafts/:id
// GET /api/assistant/drafts/:id → AssistantDraft
/** In GET /api/sidebar `drafts`: `kind` says where it opens (#/new/<id> or #/new/asistente/<id>). */
export type SidebarDraft = { id: string; name: string; updated_at: number; kind: 'design' | 'assistant' };
