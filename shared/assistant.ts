// Asistente (M11, agents#30): a new agent from one prompt. The owner writes what they want; if it is vague, a few
// easy questions with chips (each skippable); then the agent is created with a short contract, the default
// harness and three idea cards for its empty chat. The designer interview (designs.ts) stays beside it.

/** How many questions a vague prompt gets (a clear one gets none), and the chips per question. */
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
};

/** GET /api/agents/:id/ideas: the cards while its chat has no message yet; [] after (or for older agents). */
export type AgentIdeasResponse = { ideas: IdeaCard[] };
