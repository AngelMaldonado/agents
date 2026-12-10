// What an agent asked for in one help round: a key to paste, a question to answer. Each is settled on its own (or
// dismissed); settling one makes its alternatives unnecessary, and the round goes back to the agent once nothing is
// left. While it waits, its items are a pile above the composer (HelpPile, as asterion's PilaAvisos): one in front,
// whole, the next ones peeking behind; ‹ › walks them and «Ver todos» lists them. Its message keeps a summary.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Circle, Minus, X } from 'lucide-react';
import type { InterviewAnswers, Question, SecretRequest, TaskEvent } from '@/api';
import { Button } from '@/components/ui/button';
import { SecretCard } from './design-findings';
import { Questionnaire, type QuestionDraft } from './questionnaire';

export type HelpItemState = {
	id: string;
	state: 'done' | 'dismissed';
	answer?: { selected: string[]; other: string };
	by?: string;
};
type Item = { id: string; title: string; secret?: SecretRequest; question?: Question };
export type HelpRound = { secrets: SecretRequest[]; questions: Question[]; alternatives: string[][] };

/** Each item's state in this round, from its `help_item` events. */
export function helpItemStates(events: TaskEvent[], round: number) {
	return new Map<string, HelpItemState>(
		events.filter((e) => e.kind === 'help_item' && e.data.round === round).map((e) => [e.data.id, e.data]),
	);
}

/** Its round as the blocked event carries it. */
export function helpRound(data: any): HelpRound {
	return {
		secrets: Array.isArray(data?.secrets) ? data.secrets : [],
		questions: Array.isArray(data?.questions) ? data.questions : [],
		alternatives: Array.isArray(data?.alternatives) ? data.alternatives : [],
	};
}

const itemsOf = (r: HelpRound): Item[] => [
	...r.secrets.map((k) => ({ id: k.name, title: k.name, secret: k })),
	...r.questions.map((q) => ({ id: q.id, title: q.title, question: q })),
];

/** In its message: what was settled, and what is still waiting above the chat. */
export function HelpSummary({
	round,
	help,
	states,
	open,
}: {
	round: number;
	help: HelpRound;
	states: Map<string, HelpItemState>;
	/** Still waiting for its person (not answered in the chat, not ended). */
	open: boolean;
}) {
	const items = itemsOf(help);
	const title = (id: string) => items.find((i) => i.id === id)?.title ?? id;
	return (
		<div className="help-summary" data-help-stack={round}>
			{items.map((item) => {
				const s = states.get(item.id);
				if (s) return <Settled key={item.id} item={item} state={s} by={s.by ? title(s.by) : ''} />;
				return (
					<p key={item.id} className="help-item-line text-muted-foreground">
						{open ? (
							<Circle className="size-3 shrink-0 text-warning" aria-hidden="true" />
						) : (
							<Minus className="size-3.5 shrink-0" aria-hidden="true" />
						)}
						<span>
							{item.secret ? <code>{item.title}</code> : item.title}
							{open ? ' · pendiente, arriba del chat' : ' · sin resolver'}
						</span>
					</p>
				);
			})}
		</div>
	);
}

/** Above the composer: the round's pending items, one card each, in a pile. */
export function HelpPile({
	id,
	round,
	help,
	states,
	disabled,
	owns,
	working,
	unsent,
	drafts,
	update,
	onSecret,
	onItem,
}: {
	id: string;
	round: number;
	help: HelpRound;
	states: Map<string, HelpItemState>;
	disabled: boolean;
	owns: boolean;
	working: boolean;
	unsent: boolean;
	drafts: Record<string, QuestionDraft>;
	update: (questionId: string, patch: Partial<QuestionDraft>) => void;
	onSecret: (name: string, value: string, domains: string[]) => Promise<void>;
	onItem: (item: string, body: { dismiss: true } | { answer: InterviewAnswers['values'][string] }) => Promise<void>;
}) {
	const items = itemsOf(help);
	const title = (itemId: string) => items.find((i) => i.id === itemId)?.title ?? itemId;
	const hint = (itemId: string) => {
		// What settling this one makes unnecessary.
		const others = [...new Set(help.alternatives.filter((g) => g.includes(itemId)).flat())].filter(
			(other) => other !== itemId && !states.has(other),
		);
		return others.length ? (
			<p className="text-2xs text-muted-foreground">
				Si resuelves esto, ya no hace falta: {others.map((o) => `«${title(o)}»`).join(', ')}.
			</p>
		) : null;
	};
	const dismiss = (itemId: string) => (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			disabled={disabled}
			onClick={() => onItem(itemId, { dismiss: true }).catch(() => {})}
		>
			<X aria-hidden="true" />
			Descartar
		</Button>
	);
	const cards = items
		.filter((i) => !states.has(i.id))
		.map((item) => ({
			id: item.id,
			node: (
				<div className="help-pile-card">
					{item.secret ? (
						<SecretCard
							request={item.secret}
							blocked={!owns || disabled}
							onSave={onSecret}
							note={
								<>
									{owns
										? 'Queda como tu key, en la Bóveda de este agente. Nunca la pegues en el chat.'
										: 'Sólo el dueño del agente puede darle esta key.'}
									{hint(item.id)}
								</>
							}
							actions={owns ? dismiss(item.id) : null}
						/>
					) : (
						<>
							<Questionnaire
								id={`${id}:${item.id}`}
								round={round}
								questions={[item.question!]}
								draft={drafts[item.id] ?? { value: {}, other: {} }}
								update={(patch) => update(item.id, patch)}
								onAnswer={(a) => onItem(item.id, { answer: a.values[item.id] })}
								blocked={disabled}
								working={working}
								unsent={unsent}
								legend={item.title}
								actions={dismiss(item.id)}
							/>
							{hint(item.id)}
						</>
					)}
				</div>
			),
		}));
	return <Pile label="Lo que te pide el agente" items={cards} />;
}

/**
 * Several cards in a pile: one in front, whole; behind it, up to two sheets of the next ones. ‹ › walks them and
 * «Ver todos» lists them. The front one is kept by its id, so it does not jump when one before it is settled.
 */
function Pile({ label, items }: { label: string; items: { id: string; node: ReactNode }[] }) {
	const [all, setAll] = useState(false);
	const [front, setFront] = useState<string | null>(null);
	if (!items.length) return null;
	const i = Math.max(
		0,
		items.findIndex((p) => p.id === front),
	);
	const go = (d: number) => setFront(items[(i + d + items.length) % items.length].id);
	const behind = [1, 2].flatMap((k) => (k < items.length ? [items[(i + k) % items.length]] : []));
	return (
		<section className="help-pile" aria-label={label}>
			{all || items.length === 1 ? (
				<div className="help-pile-list">
					{items.map((p) => (
						<div key={p.id} className="min-w-0">
							{p.node}
						</div>
					))}
				</div>
			) : (
				<div className="help-pile-stack" style={{ '--behind': behind.length } as CSSProperties}>
					{behind.map((h, k) => (
						<span key={h.id} className="help-pile-sheet" data-k={k + 1} aria-hidden="true" />
					))}
					<div key={items[i].id} className="help-pile-front">
						{items[i].node}
					</div>
				</div>
			)}
			{/* Below, right: the pile grows upwards from the composer, so these stay put while its cards change. */}
			{items.length > 1 && (
				<div className="flex items-center justify-end gap-1.5 px-0.5 text-xs text-muted-foreground">
					<span className="mr-1 font-medium text-foreground">{label}</span>
					{!all && (
						<>
							<Button
								type="button"
								variant="outline"
								size="icon-sm"
								onClick={() => go(-1)}
								aria-label="El anterior"
								title="El anterior"
							>
								<ChevronLeft aria-hidden="true" />
							</Button>
							<span className="min-w-12 text-center tabular-nums" aria-live="polite">
								{i + 1} de {items.length}
							</span>
							<Button
								type="button"
								variant="outline"
								size="icon-sm"
								onClick={() => go(1)}
								aria-label="El siguiente"
								title="El siguiente"
							>
								<ChevronRight aria-hidden="true" />
							</Button>
						</>
					)}
					<Button type="button" variant="ghost" size="sm" className="text-xs" onClick={() => setAll((a) => !a)}>
						<ChevronDown className={all ? 'rotate-180' : undefined} aria-hidden="true" />
						{all ? 'Apilar' : 'Ver todos'}
					</Button>
				</div>
			)}
		</section>
	);
}

function Settled({ item, state, by }: { item: Item; state: HelpItemState; by: string }) {
	if (state.state === 'dismissed')
		return (
			<p className="help-item-line text-muted-foreground">
				<Minus className="size-3.5 shrink-0" aria-hidden="true" />
				<span>
					{item.secret ? <code>{item.title}</code> : item.title}
					{by ? ` · ya no hace falta (resolviste «${by}»)` : ' · descartada'}
				</span>
			</p>
		);
	const answer = item.question
		? (state.answer?.selected ?? [])
				.map((o) =>
					o === 'other' ? state.answer!.other : (item.question!.options.find((x) => x.id === o)?.label ?? o),
				)
				.join('; ')
		: '';
	return (
		<p className="help-item-line text-success">
			<Check className="size-3.5 shrink-0" aria-hidden="true" />
			<span>
				{item.secret ? (
					<>
						<code>{item.title}</code> guardada en tu Bóveda
					</>
				) : (
					`${item.title} ${answer}`
				)}
			</span>
		</p>
	);
}
