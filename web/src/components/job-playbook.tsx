// Aprendizajes and trabajos (BW-30 M9): the types of a note or a procedure as the server sends them (lessons.ts),
// their states, and a trabajo's «Aprendizajes» tab: what it learned there (still as it is now, with the owner's
// words it came from) and what it worked with (its playbook, and why each one). Each links to it in Ajustes.
import {
	Archive,
	BadgeCheck,
	BookOpen,
	Check,
	Clock,
	ListChecks,
	MessageCircle,
	Minus,
	Search,
	Star,
	X,
	type LucideIcon,
} from 'lucide-react';

export type Status = 'mencionada' | 'aprendida' | 'confirmada' | 'procedimiento' | 'archivada';
export type Why = 'confirmada' | 'relevante' | 'útil' | 'reciente';
export type LessonSource = {
	message: number;
	conversation: number;
	quote: string | null;
	at: number;
	principal: boolean;
};
export type LessonView = {
	id: number;
	kind: 'note' | 'procedure';
	title: string | null;
	text: string;
	stated: boolean;
	sources: LessonSource[];
	conversation_id: number | null;
	helpful: number;
	harmful: number;
	owner_edited: boolean;
	archived_at: number | null;
	archived_reason: string | null;
	created_at: number;
	updated_at: number;
	status: Status;
	/** Where it came from: the Principal, a trabajo, or nowhere (written by its owner, imported). */
	origin: { conversation: number; principal: boolean } | null;
	/** How many trabajos carried it in their playbook. */
	used: number;
};
export type PlaybookEntry = LessonView & { why: Why };
export type Taught = {
	op:
		| 'remember'
		| 'infer'
		| 'support'
		| 'teach'
		| 'forget'
		| 'learn'
		| 'add'
		| 'update'
		| 'helpful'
		| 'harmful'
		| 'remove';
	id: number | null;
	text: string;
	at: number;
};

export const STATUS: Record<Status, { label: string; icon: LucideIcon; hint: string }> = {
	mencionada: {
		label: 'Mencionado una vez',
		icon: MessageCircle,
		hint: 'Lo dedujo de un mensaje tuyo: lo usa como probable.',
	},
	aprendida: { label: 'Aprendido', icon: BookOpen, hint: 'Lo dijiste en dos o más mensajes.' },
	confirmada: { label: 'Confirmado', icon: BadgeCheck, hint: 'Le pediste recordarlo, lo escribiste o lo confirmaste.' },
	procedimiento: { label: 'Procedimiento', icon: ListChecks, hint: 'Cómo hace algo; lo escribió él al trabajar.' },
	archivada: { label: 'Olvidado', icon: Archive, hint: 'Ya no lo usa; lo puedes traer de vuelta.' },
};
const WHY: Record<Why, { icon: LucideIcon; label: string }> = {
	confirmada: { icon: BadgeCheck, label: 'confirmado' },
	relevante: { icon: Search, label: 'relevante' },
	útil: { icon: Star, label: 'útil' },
	reciente: { icon: Clock, label: 'reciente' },
};
/** What a trabajo changed on what it already knew (what it learned there is listed apart, as it is now). */
const CHANGES: Partial<Record<Taught['op'], { icon: LucideIcon; label: string; tone?: 'good' | 'bad' }>> = {
	support: { icon: Check, label: 'lo volviste a decir', tone: 'good' },
	update: { icon: ListChecks, label: 'lo corrigió' },
	helpful: { icon: Check, label: 'le sirvió', tone: 'good' },
	harmful: { icon: X, label: 'causó un error', tone: 'bad' },
	remove: { icon: Minus, label: 'lo dejó de usar', tone: 'bad' },
	forget: { icon: Archive, label: 'le pediste olvidarlo', tone: 'bad' },
};

export const lessonHref = (agentId: number, id: number) => `#/agent/${agentId}/ajustes/aprendizajes/${id}`;
const nameOf = (l: Pick<LessonView, 'title' | 'text'>) => l.title ?? l.text;

/** A trabajo's «Aprendizajes»: what it learned there and what it worked with. */
export function JobLessons({
	agentId,
	jobId,
	playbook = [],
	learned = [],
	taught = [],
}: {
	agentId: number;
	jobId: number;
	playbook?: PlaybookEntry[];
	learned?: LessonView[];
	taught?: Taught[];
}) {
	const changes = taught.filter((t) => CHANGES[t.op] && !learned.some((l) => l.id === t.id && t.op === 'update'));
	if (!playbook.length && !learned.length && !changes.length)
		return (
			<p className="muted small">
				Todavía no usó ni aprendió nada aquí. Lo que le dices de ti queda como nota cuando se lo pides o al cerrar el
				trabajo; cómo resolvió algo, como procedimiento.
			</p>
		);
	return (
		<div className="job-playbook">
			<strong>Aprendió en este trabajo</strong>
			{learned.length ? (
				<ul className="job-playbook-list">
					{learned.map((l) => {
						const S = STATUS[l.status];
						const quote = l.sources.find((s) => s.conversation === jobId && s.quote)?.quote;
						return (
							<li key={l.id}>
								<S.icon className={`job-playbook-icon is-${l.status}`} aria-hidden="true" />
								<span className="grid min-w-0 flex-1 gap-0.5">
									<a href={lessonHref(agentId, l.id)} className="break-words text-foreground">
										{nameOf(l)}
									</a>
									{quote && <q className="job-playbook-quote">{quote}</q>}
								</span>
								<span className="job-playbook-meta">{S.label}</span>
							</li>
						);
					})}
				</ul>
			) : (
				<p className="muted small">Nada nuevo.</p>
			)}
			{changes.length > 0 && (
				<>
					<strong>Cambió en lo que ya sabía</strong>
					<ul className="job-playbook-list">
						{changes.map((t, i) => {
							const o = CHANGES[t.op]!;
							return (
								<li key={`${t.at}-${i}`}>
									<o.icon className={`job-playbook-icon ${o.tone ? `is-${o.tone}` : ''}`} aria-hidden="true" />
									<span className="min-w-0 flex-1 break-words">
										{t.id ? <a href={lessonHref(agentId, t.id)}>{t.text}</a> : t.text}
									</span>
									<span className="job-playbook-meta">{o.label}</span>
								</li>
							);
						})}
					</ul>
				</>
			)}
			<strong>Lo que usó (su playbook)</strong>
			{playbook.length ? (
				<ul className="job-playbook-list">
					{playbook.map((e) => {
						const w = WHY[e.why];
						return (
							<li key={e.id}>
								<w.icon className={`job-playbook-icon is-${e.why}`} aria-hidden="true" />
								<a href={lessonHref(agentId, e.id)} className="min-w-0 flex-1 break-words text-foreground">
									{nameOf(e)}
								</a>
								<span className="job-playbook-meta">
									{STATUS[e.status].label}
									{e.why !== 'confirmada' ? ` · ${w.label}` : ''}
									{e.origin && !e.origin.principal && e.origin.conversation !== jobId
										? ` · de #${e.origin.conversation}`
										: ''}
								</span>
							</li>
						);
					})}
				</ul>
			) : (
				<p className="muted small">Empezó sin notas ni procedimientos.</p>
			)}
		</div>
	);
}
